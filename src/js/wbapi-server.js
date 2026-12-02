#!/usr/bin/env node
// SPDX-License-Identifier: MIT — Copyright (c) 2026 Paul Richeson
// Copyright (c) 2026 Paul Richeson — CodexOfConquest.com
// ============================================================
// wbapi-server.js — Codex of Conquest World Builder API Server
// MIT License — Copyright (c) 2026 Paul Richeson
// SPDX-License-Identifier: MIT
// ============================================================
'use strict';
// Local REST API for play.html — reads and writes the HTML file
// directly.  The game is fully self-contained in that one file.
// Lifecycle: ./bin/wbapi [start|stop|restart|status]
// curl:   curl http://localhost:1367/api/ping
//
// ── CLI DIRECTIVE ────────────────────────────────────────────
// Prefer api.sh over raw curl for all day-to-day operations.
// api.sh is the official CLI wrapper: it handles nonces, retry/
// backoff, queued requests, and pipe-safe JSON output.
//
//   ./bin/api ping                     health check
//   ./bin/api get quest <id>           fetch any entity
//   ./bin/api list npc --q egil        search by name
//   ./bin/api put quest <id> k=v       patch a field
//   ./bin/api post npc key=x name=y    create an entity
//   ./bin/api import file.json         bulk import (nodes+quests+npcs)
//   ./bin/api audit                    integrity scan
//   ./bin/api --help                   full command reference (always current)
//
// GET /api/help/cli  — runs ./bin/api --help and returns live output.
// ─────────────────────────────────────────────────────────────

const http      = require('http');
const https     = require('https');
const fs        = require('fs');
const path      = require('path');
const crypto    = require('crypto');
const WBAPI     = require('./wbapi-core');
const Mover     = require('./mover');   // §WALK-2 shared movement kernel (also inlined in play.html)
const Rooms     = require('./rooms');   // §NAV-01f shared room-description kernel (also inlined in play.html)
const Duel      = require('./duel');
const { questContext, proveDraft, cellOf } = require('./quest-context');   // §EDITOR-04 questline neighbourhood    // §MESH-01j shared duel-resolution kernel (also inlined in play.html)
const TP = require('./textpack');
const Anthropic = require('@anthropic-ai/sdk');

// ── Repo layout (this file lives in js/; assets/data are one level up) ────────
const ROOT = path.resolve(__dirname, '..', '..');          // repo root
const CFG  = path.join(ROOT, 'src', 'config');              // config/ — data + config files

// ── Nonce registry (one-time delete tokens, 5-min TTL) ───────────────────────
const NONCES   = new Map(); // token → { type, key, expires }
const NONCE_TTL = 5 * 60 * 1000;

function nonceIssue(type, key) {
  purgeNonces();
  const salt  = crypto.randomBytes(16).toString('hex');
  const token = crypto.createHash('sha512').update(`${type}:${key}:${salt}`).digest('hex').slice(0, 16);
  NONCES.set(token, { type, key, expires: Date.now() + NONCE_TTL });
  return token;
}
function nonceConsume(token, type, key) {
  purgeNonces();
  const rec = NONCES.get(token);
  if (!rec)                                    return { ok:false, error:'Nonce invalid or expired. Request a new one via POST /api/nonce.' };
  if (rec.type !== type || rec.key !== key)    return { ok:false, error:`Nonce was issued for ${rec.type}:${rec.key}, not ${type}:${key}.` };
  NONCES.delete(token);
  return { ok:true };
}
function purgeNonces() {
  const now = Date.now();
  for (const [t, r] of NONCES) if (r.expires < now) NONCES.delete(t);
}

// ── §CELL-07: In-memory session store + SSE broadcast ────────────────────────
const SESSIONS    = new Map(); // sessionId → { id, playerName, r, c, nodeCode, state, lastSeen }
const SSE_CLIENTS = new Map(); // sessionId → Response (SSE stream)
// 30-minute idle timeout. SESSION_TTL_MS env override exists ONLY so the MUD
// harness (tests/mud-harness.mjs §D) can exercise the prune path in ms; unset
// in every real deployment, so this is identically the 30-minute default there.
const SESSION_TTL = parseInt(process.env.SESSION_TTL_MS || '', 10) || 30 * 60 * 1000;

// ── §MESH-01h — sentry bots ──────────────────────────────────────────────────
// Server-owned bot sessions stationed at a road junction. They live in SESSIONS
// (bot:true, kind:'sentry') so they ride EVERY presence surface for free — a
// co-located player sees them in buildLook.players / who / player_arrived, and
// the client reads that to suppress encounters + auto-assist battles in the
// sentry's cell (play.html §MESH-01h). Single-writer holds: only THIS
// origin mutates its own sentries, exactly like a player session. Bots never
// idle-expire (sessionPrune skips them) and never roll encounters (they never
// call /session/move) — they are recalled explicitly via POST /api/sentry/recall.
const SENTRY_DEFAULTS = { dailyFee: 20 };
function sentryAt(r, c) {
  for (const s of SESSIONS.values()) if (s.bot && s.r === r && s.c === c) return s;
  return null;
}

function sessionPrune() {
  const now = Date.now();
  for (const [id, s] of SESSIONS) {
    if (s.bot) continue;   // §MESH-01h: sentry bots never idle-expire
    if (now - s.lastSeen > SESSION_TTL) {
      SESSIONS.delete(id);
      // §MESH-01c: a pruned ghost also departs, locally and to the mesh
      const evt = presenceEvt(id, s.playerName, { r: s.r, c: s.c }, null);
      broadcastCell(s.r, s.c, 'player_left', evt, id);
      broadcastAll('player_moved', evt, id);
      emitMeshEvent('player_left', evt, s.r, s.c);
      emitMeshEvent('player_moved', evt, s.r, s.c);
      const sse = SSE_CLIENTS.get(id);
      if (sse) { try { sse.end(); } catch {} SSE_CLIENTS.delete(id); }
    }
  }
}

function sseSend(res, event, data) {
  try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch {}
}

// §MESH-01-FU 3 — the player id every presence surface carries: origin server +
// session, never the display name (two "Bob"s must never misattribute a leave).
// Matches the remote-replica id shape (`oid8:sid8`) so local and remote players
// key identically client-side.
function pidOf(sessionId) { return getServerId().slice(0, 8) + ':' + String(sessionId).slice(0, 8); }

// One envelope for every presence event — {pid, name, from, to} built in
// exactly one place so the surfaces can never drift apart (the FU 3
// name-keying bug was payload drift between hand-built emit sites). Sites
// spread in extras (`node`) where an arrival carries them.
function presenceEvt(sessionId, name, from, to) {
  const s = SESSIONS.get(sessionId);
  return { pid: pidOf(sessionId), name, from, to, ...(s && s.player8 ? { ledgerPid: ledgerPidOf(sessionId) } : {}) };
}

function broadcastCell(r, c, event, data, excludeId) {
  for (const [id, s] of SESSIONS) {
    if (s.r === r && s.c === c && id !== excludeId) {
      const sse = SSE_CLIENTS.get(id);
      if (sse) sseSend(sse, event, data);
    }
  }
}
// §MESH-01-FU 4 — worldwide broadcast for the DISPLAY layer (`player_moved`):
// map dots need moves the watcher's cell never hears about. Cell-scoped
// arrive/left/chat semantics (the §WALK-5 co-presence property) are untouched —
// this is a separate event type, filtered client-side by viewport.
function broadcastAll(event, data, excludeId) {
  for (const [id] of SESSIONS) {
    if (id === excludeId) continue;
    const sse = SSE_CLIENTS.get(id);
    if (sse) sseSend(sse, event, data);
  }
}

// §MESH-01-FU 13 — chat backlog on join. SSE fanout only reaches sessions that
// are ALREADY at the cell, so a joining player used to get no history. Every
// chat line (local say + fresh remote mesh chat) lands in one bounded ring;
// buildLook serves the last MESH_CHAT_BACKLOG lines at the session's cell, so
// start/move/look/pos all carry it (the one-look-surface rule). Display-only:
// nothing here is consulted by the mover or quest code.
const MESH_CHAT_BACKLOG = (() => { const v = parseInt(process.env.MESH_CHAT_BACKLOG || '', 10); return Number.isFinite(v) ? Math.max(0, Math.min(50, v)) : 10; })();
const CHAT_LOG = [];   // {ts, name, msg, r, c, pid?, server?} — ring, cap 200
function pushChat(entry) {
  CHAT_LOG.push(entry);
  if (CHAT_LOG.length > 200) CHAT_LOG.shift();
}
function chatBacklogAt(r, c) {
  if (!MESH_CHAT_BACKLOG) return [];
  const out = [];
  for (let i = CHAT_LOG.length - 1; i >= 0 && out.length < MESH_CHAT_BACKLOG; i--)
    if (CHAT_LOG[i].r === r && CHAT_LOG[i].c === c) out.push(CHAT_LOG[i]);
  return out.reverse();   // oldest → newest, reading order
}

// §MESH-02(j) — footprints. Every step (session/move + session/pos) stamps the
// ARRIVAL cell with {pid, name, ts}; one entry per player per cell (a re-pass
// refreshes the ts), newest-last, ≤8 per cell, 30-min TTL. buildLook carries
// the current cell's fresh prints so a later arrival reads "X passed through
// here recently" in chat. Display-only, like all presence — the mover and the
// quest code never consult footprints (Free-Movement invariant).
const FOOTPRINT_TTL = 30 * 60 * 1000, FOOTPRINT_PER_CELL = 8;
const FOOTPRINTS = new Map();   // "r,c" → [{pid, name, ts}]
function recordFootprint(pid, name, r, c) {
  const k = `${r},${c}`;
  let arr = FOOTPRINTS.get(k);
  if (!arr) { arr = []; FOOTPRINTS.set(k, arr); }
  const i = arr.findIndex(f => f.pid === pid);
  if (i >= 0) arr.splice(i, 1);
  arr.push({ pid, name, ts: Date.now() });
  if (arr.length > FOOTPRINT_PER_CELL) arr.shift();
  // Bounded by construction per cell; a rare full sweep keeps the key count sane.
  if (FOOTPRINTS.size > 4000) {
    const now = Date.now();
    for (const [key, a] of FOOTPRINTS) {
      const live = a.filter(f => now - f.ts < FOOTPRINT_TTL);
      if (live.length) FOOTPRINTS.set(key, live); else FOOTPRINTS.delete(key);
    }
  }
}
function footprintsAt(r, c) {
  const k = `${r},${c}`, now = Date.now();
  const live = (FOOTPRINTS.get(k) || []).filter(f => now - f.ts < FOOTPRINT_TTL);
  if (live.length) FOOTPRINTS.set(k, live); else FOOTPRINTS.delete(k);
  return live.map(f => ({ pid: f.pid, name: f.name, agoMs: now - f.ts }));
}

// ── Config ──────────────────────────────────────────────────────────────────
const PORT      = parseInt(process.env.PORT || '1367');
// §MESH-01-FU 1 — LAN/WAN reachability. Default bind stays loopback (a solo dev
// server is never exposed by accident); a cross-machine mesh needs BOTH:
//   --bind 0.0.0.0            (or BIND_ADDR env)      — accept remote dials
//   --advertise <lan-ip>:port (or ADVERTISE_ADDR env) — what peers/trackers dial back
const BIND_ADDR = process.env.BIND_ADDR
  || process.argv.find((a, i) => process.argv[i-1] === '--bind')
  || '127.0.0.1';
// §MESH-03f — TLS: both files, or plain http. A peer that advertises https://host:port is dialed over TLS.
const argOf = (flag) => process.argv.find((a, i) => process.argv[i-1] === flag);
const TLS_CERT = process.env.TLS_CERT || argOf('--tls-cert') || '';
const TLS_KEY  = process.env.TLS_KEY  || argOf('--tls-key')  || '';
if (!!TLS_CERT !== !!TLS_KEY) { console.error('TLS needs both --tls-cert and --tls-key (or TLS_CERT and TLS_KEY).'); process.exit(64); }
const TLS = TLS_CERT ? { cert: fs.readFileSync(TLS_CERT), key: fs.readFileSync(TLS_KEY) } : null;
// Every request body, mesh ingress included, is refused with 413 past this size before it is parsed.
const BODY_MAX = parseInt(process.env.BODY_MAX_BYTES || '', 10) || 1024 * 1024;
// §MESH-01-FU 2 — human-facing server name for tracker announces / the server
// browser (the tracker already stores + returns a `name` per announce record).
const SERVER_NAME = String(process.env.SERVER_NAME
  || process.argv.find((a, i) => process.argv[i-1] === '--name')
  || require('os').hostname() || 'coc-server').slice(0, 60);
const GAME_FILE = process.env.CODEXOFCONQUEST_FILE
  || process.argv.find((a, i) => process.argv[i-1] === '--file')
  || path.join(ROOT, 'play.html');

// ══ §MESH-01 b/c — identity · world manifest · ACL · gossip mesh ═════════════
// Design: lab-reports/lab-report-mesh-multiuser.md. Presence records are
// SINGLE-WRITER (only the origin server mutates its own sessions); receivers
// dedup with a per-origin version vector; a periodic full snapshot per origin
// is the anti-entropy floor (event loss can delay but never corrupt state).
const MESH_PROTO = 3;

// Persistent identity. MESH_SERVER_ID env override exists ONLY so the
// harness can boot several servers from one directory; prod uses the id file.
// A server with no id yet takes sha256(its public key), so its id proves its key.
const SERVER_ID_FILE = process.env.SERVER_ID_FILE || path.join(ROOT, '.wbapi-server-id');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
let _serverKey = null;
function getServerKey() {
  if (_serverKey) return _serverKey;
  const envId = /^[0-9a-f]{32}$/.test(process.env.MESH_SERVER_ID || '') ? process.env.MESH_SERVER_ID : null;
  const file = process.env.MESH_KEY_FILE || (envId
    ? path.join(ROOT, 'build', 'mesh-keys', `${envId}.pem`)
    : path.join(path.dirname(SERVER_ID_FILE), '.wbapi-server-key.pem'));
  let priv = null;
  try { priv = crypto.createPrivateKey(fs.readFileSync(file, 'utf8')); } catch {}
  if (!priv || priv.asymmetricKeyType !== 'ed25519') {
    priv = crypto.generateKeyPairSync('ed25519').privateKey;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, priv.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
    } catch (e) { log('WARN', `mesh: could not persist the server key (${e.message}); it will change on restart`); }
  }
  const raw = crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(ED25519_SPKI_PREFIX.length);
  return (_serverKey = { priv, pub: raw.toString('base64') });
}
const keyIdOf = (pubB64) => crypto.createHash('sha256').update(Buffer.from(pubB64, 'base64')).digest('hex').slice(0, 32);
let _serverId = null;
function getServerId() {
  if (_serverId) return _serverId;
  if (/^[0-9a-f]{32}$/.test(process.env.MESH_SERVER_ID || '')) return (_serverId = process.env.MESH_SERVER_ID);
  try { _serverId = (fs.readFileSync(SERVER_ID_FILE, 'utf8').trim().match(/^[0-9a-f]{32}$/) || [])[0] || null; } catch {}
  if (!_serverId) {
    _serverId = keyIdOf(getServerKey().pub);
    try { fs.writeFileSync(SERVER_ID_FILE, _serverId + '\n'); } catch {}
  }
  return _serverId;
}

// ══ §MESH-01i — no-dupe economy ledger (single-server mint+trade slice) ══════
// Design: lab-reports/lab-report-mesh-multiuser.md §6.1–6.2. Unlike the
// presence ring (bounded 500, display-only), ledger events are DURABLE economy
// facts: an append-only, per-origin hash-chained log persisted to
// ledger/<originServerId>.jsonl (one JSON line per event, fsync on append), no
// TTL, no size cap. Every event carries per-player {height,prevHash} chain
// linkage, an Ed25519 signature by its author origin with the public key beside
// it (§MESH-03a), and a sha256 identity hash over
// canonical sorted-key JSON. Ownership + double-spend fork-choice
// (lowest-hash wins, losers voided) are PURE functions of the merged event set
// — every server reaches the identical verdict with zero coordination.
// SLICE 1: local chains + mint + same-origin trade + resolver + a validated
// /ledger/ingest. SLICE 2 (server half): durable player identity (persistent
// playerKey → pid = origin8:player8, lab report §6.4) + the parallel durable
// gossip channel — ledger version vectors piggyback on presence gossip
// payloads (`ledgerVV`); a mismatch triggers anti-entropy per-origin range
// PULL (POST /api/ledger/sync) and/or PUSH (POST /api/ledger/ingest), so
// replication converges regardless of which side is dialable. CROSS-ORIGIN
// co-signed trades (the last rung): parties on different servers — the
// proposer's origin relays the offer to the counterparty's origin over
// POST /api/trade/relay, the accept relays back, and the proposer's origin
// authors ONE event carrying both players' chain links and the counterparty
// origin's signed assent to the terms.
const LEDGER_DIR = process.env.LEDGER_DIR || path.join(ROOT, 'build', 'ledger');
const PATCH_DIR = process.env.PATCH_DIR || path.join(ROOT, 'build', 'milepoints', 'patches');
const TRADE_TTL = parseInt(process.env.LEDGER_TRADE_TTL_MS || '', 10) || 60 * 1000;
const LEDGER = {
  loaded: false,
  seq: 0,             // OUR origin's monotonic event seq (max own seq on load)
  events: [],         // every accepted event, all origins
  byHash: new Map(),  // hash → event (dedup + lookup)
  vv: new Map(),      // originServerId → max seq seen (version vector, gossip dedup)
  tips: new Map(),    // pid → {height, hash} — each player's chain tip (for OUR appends)
};
const TRADES = new Map();  // tradeId → {from, to, give, want, expires} — pending proposals (no event until accept)

// ── §MESH-01i slice 2 — durable player identity (lab report §6.4) ────────────
// A session is rented (30-min idle TTL) but a ledger chain is permanent, so
// chains key on pid = origin8:player8 where player8 = sha256(playerKey).slice(0,8)
// — the client generates S_story.playerKey once (32 hex) and presents it on
// every session/start. The raw key is never stored; the full sha256 is kept in
// ledger/players.json so a player8 collision is detected across restarts
// (first-writer wins, refused loudly). Keyless sessions fall back to the
// session-scoped pid: still mintable, but the chain strands with the session.
const PLAYER_KEYS = { loaded: false, map: new Map() };   // player8 → full sha256, or {h, pub} once bound (§MESH-03a)
function playerKeysFile() { return path.join(LEDGER_DIR, 'players.json'); }
function playerKeysLoad() {
  if (PLAYER_KEYS.loaded) return;
  PLAYER_KEYS.loaded = true;
  try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(playerKeysFile(), 'utf8')))) PLAYER_KEYS.map.set(k, v); } catch {}
}
function playerKeyRegister(playerKey) {
  playerKeysLoad();
  const full = crypto.createHash('sha256').update(playerKey).digest('hex');
  const player8 = full.slice(0, 8);
  const known = PLAYER_KEYS.map.get(player8);
  const knownH = known && typeof known === 'object' ? known.h : known;
  if (knownH && knownH !== full) return { error: `player8 collision on ${player8} — this key maps to an id already claimed by a different key` };
  if (known && typeof known === 'object') return { status: 401, error: `player ${player8} is bound to a key — sign the session start (pub, nonce, sig) instead of presenting playerKey alone` };
  if (!known) { PLAYER_KEYS.map.set(player8, full); playerKeysSave(); }
  return { player8 };
}
// §MESH-03a (player half): a player proves a key pair instead of presenting a
// bearer string. The client signs `codex-session-v1\n<serverId>\n<nonce>` with a
// non-extractable WebCrypto key (Ed25519, or ECDSA P-256 where Ed25519 is
// missing); the nonce is single-use and short-lived, so a captured start cannot
// be replayed. A keyed player's id is sha256(pubId)[:8]. A legacy playerKey
// holder signs once with the key presented beside it, which binds the old
// player8 to the key; from then on the bare string is refused for that id.
// players.json values: a string (legacy full sha256, unbound) or
// {h, pub} (h = the full sha256 the player8 was cut from).
const REQUIRE_PLAYER_SIG = process.env.MESH_REQUIRE_PLAYER_SIG === '1';
const SESSION_NONCE_TTL = 60 * 1000;
const SESSION_NONCES = new Map();   // nonce → expires
function sessionNonceIssue() {
  const now = Date.now();
  for (const [n, exp] of SESSION_NONCES) if (exp < now) SESSION_NONCES.delete(n);
  const nonce = crypto.randomBytes(16).toString('hex');
  SESSION_NONCES.set(nonce, now + SESSION_NONCE_TTL);
  return nonce;
}
function sessionNonceTake(nonce) {
  const exp = SESSION_NONCES.get(nonce);
  SESSION_NONCES.delete(nonce);
  return exp != null && exp >= Date.now();
}
function playerPubId(jwk) {
  if (!jwk || typeof jwk !== 'object') return null;
  const b64u = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{16,}$/.test(s);
  if (jwk.kty === 'OKP' && jwk.crv === 'Ed25519' && b64u(jwk.x)) return 'ed25519:' + jwk.x;
  if (jwk.kty === 'EC' && jwk.crv === 'P-256' && b64u(jwk.x) && b64u(jwk.y)) return 'p256:' + jwk.x + '.' + jwk.y;
  return null;
}
function playerPubJwk(pubId) {
  const [alg, rest] = pubId.split(':');
  if (alg === 'ed25519') return { kty: 'OKP', crv: 'Ed25519', x: rest };
  const [x, y] = rest.split('.');
  return { kty: 'EC', crv: 'P-256', x, y };
}
function playerSigVerify(pubId, message, sigB64u) {
  try {
    const key = crypto.createPublicKey({ key: playerPubJwk(pubId), format: 'jwk' });
    const sig = Buffer.from(String(sigB64u), 'base64url');
    const data = Buffer.from(message);
    return pubId.startsWith('ed25519:')
      ? crypto.verify(null, data, key, sig)
      : crypto.verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, sig);
  } catch { return false; }
}
// A transfer certificate {from, to, sig}: the key bound to a character signs
// `codex-transfer-v1\n<h>\n<toPubId>` to hand the character to another
// browser's key. Walked from the key this server has bound, so a chain from an
// earlier key works on a server that has seen none of its middle links.
function playerTransferWalk(h, boundPub, transfers) {
  let cur = boundPub;
  if (!Array.isArray(transfers)) return cur;
  for (const t of transfers.slice(0, 16)) {
    const from = playerPubId(t && t.from), to = playerPubId(t && t.to);
    if (from === cur && to && playerSigVerify(cur, `codex-transfer-v1\n${h}\n${to}`, t.sig)) cur = to;
  }
  return cur;
}
// §MESH-03f (4): a session that proved a key signs every ledger action, so its
// bearer session id alone cannot trade, mint or duel. Each action carries a
// per-session seq and a timestamp; a seq is accepted once, within a window of
// ACTION_SEQ_WINDOW below the highest seen (parallel requests arrive out of
// order), and never outside ACTION_TS_WINDOW_MS of now.
const PLAYER_ACTIONS = new Set(['ledger/mint', 'trade/propose', 'trade/accept', 'trade/cancel', 'duel/challenge', 'duel/accept', 'duel/reveal']);
const ACTION_SEQ_WINDOW = 64;
const ACTION_TS_WINDOW_MS = 60 * 1000;
function playerActionMessage(route, sessionId, seq, ts, rest) {
  return `codex-action-v1\n${getServerId()}\n${route}\n${sessionId}\n${seq}\n${ts}\n${ledgerCanonical(rest)}`;
}
function playerActionCheck(route, body) {
  if (!PLAYER_ACTIONS.has(route)) return null;
  const s = body && body.sessionId && SESSIONS.get(body.sessionId);
  if (!s || !s.playerPub) return null;
  const { act, ...rest } = body;
  if (!act || !Number.isInteger(act.seq) || act.seq < 1 || !Number.isFinite(act.ts) || typeof act.sig !== 'string')
    return { status: 401, error: 'this session proved a player key, so its ledger actions must be signed: body.act {seq, ts, sig}' };
  if (Math.abs(Date.now() - act.ts) > ACTION_TS_WINDOW_MS) return { status: 401, error: `act.ts is outside the ${ACTION_TS_WINDOW_MS / 1000} s window` };
  if (!s.actSeen) { s.actSeen = new Set(); s.actMax = 0; }
  if (act.seq <= s.actMax - ACTION_SEQ_WINDOW || s.actSeen.has(act.seq)) return { status: 409, error: `replayed action: seq ${act.seq} was already used or is too old` };
  if (!playerSigVerify(s.playerPub, playerActionMessage(route, body.sessionId, act.seq, act.ts, rest), act.sig))
    return { status: 401, error: 'action signature does not verify against the session key' };
  s.actSeen.add(act.seq);
  if (act.seq > s.actMax) s.actMax = act.seq;
  for (const q of s.actSeen) if (q <= s.actMax - ACTION_SEQ_WINDOW) s.actSeen.delete(q);
  return null;
}
function playerSessionMessage(nonce) { return `codex-session-v1\n${getServerId()}\n${nonce}`; }

// §MESH-03f-FU — private messages, end to end. A keyed player publishes an ECDH
// key (X25519, or P-256 where X25519 is missing) signed with their session key,
// and a sender encrypts to it with a fresh ephemeral key per message:
// ECDH(epk, xpub) → HKDF-SHA256 (empty salt, info "codex-dm-v1\n<from>\n<to>") →
// AES-256-GCM. The envelope {v, to, from, ts, epk, iv, ct} is signed by the
// sender's player key. Servers route it by `to` and never hold a key that opens
// it. Nothing is stored for an absent recipient: the sender is told, and resends.
function playerXpubId(jwk) {
  if (!jwk || typeof jwk !== 'object') return null;
  const b64u = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{16,}$/.test(v);
  if (jwk.kty === 'OKP' && jwk.crv === 'X25519' && b64u(jwk.x)) return 'x25519:' + jwk.x;
  if (jwk.kty === 'EC' && jwk.crv === 'P-256' && b64u(jwk.x) && b64u(jwk.y)) return 'p256:' + jwk.x + '.' + jwk.y;
  return null;
}
const DM_ID_RE = /^(x25519:[A-Za-z0-9_-]{16,}|p256:[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,})$/;
const DM_PID_RE = /^[0-9a-f]{8}:[0-9a-f]{8}$/;
const DM_CT_MAX = 4096;
const DM_TS_WINDOW_MS = 60 * 1000;
const DM_SEEN = new Map();   // envelope sig → expiry; a delivered envelope is not delivered twice
function dmMessage({ v, to, from, ts, epk, iv, ct }) { return 'codex-dm-v1\n' + ledgerCanonical({ v, to, from, ts, epk, iv, ct }); }
function dmEnvelopeCheck(env, fromPub) {
  if (!env || typeof env !== 'object') return { status: 400, error: 'body.env required: {v, to, from, ts, epk, iv, ct, sig}' };
  if (env.v !== 1 || !DM_PID_RE.test(env.to || '') || !DM_PID_RE.test(env.from || '') || !DM_ID_RE.test(env.epk || '')
      || !/^[A-Za-z0-9_-]{16}$/.test(env.iv || '') || !/^[A-Za-z0-9_-]{22,}$/.test(env.ct || '') || typeof env.sig !== 'string')
    return { status: 400, error: 'malformed envelope: v 1, to/from ledgerPids, epk an ECDH key id, iv 12 bytes and ct as base64url, sig' };
  if (env.ct.length > DM_CT_MAX) return { status: 413, error: `ciphertext over ${DM_CT_MAX} characters` };
  if (!Number.isFinite(env.ts) || Math.abs(Date.now() - env.ts) > DM_TS_WINDOW_MS) return { status: 401, error: `env.ts is outside the ${DM_TS_WINDOW_MS / 1000} s window` };
  if (!fromPub || !playerSigVerify(fromPub, dmMessage(env), env.sig)) return { status: 401, error: 'envelope signature does not verify against the sender\'s key' };
  const now = Date.now();
  for (const [k, exp] of DM_SEEN) if (exp < now) DM_SEEN.delete(k);
  if (DM_SEEN.has(env.sig)) return { status: 409, error: 'replayed envelope: already delivered' };
  return null;
}
function dmDeliver(to, data) {
  let n = 0;
  for (const [id] of SESSIONS)
    if (ledgerPidOf(id) === to) { const sse = SSE_CLIENTS.get(id); if (sse) { sseSend(sse, 'dm', data); n++; } }
  if (n) DM_SEEN.set(data.env.sig, Date.now() + 2 * DM_TS_WINDOW_MS);
  return n;
}
function dmKeyOf(pid) {
  const [o8, p8] = String(pid).split(':');
  if (o8 === getServerId().slice(0, 8)) {
    for (const s of SESSIONS.values())
      if (s.playerXpub && s.player8 === p8) return { pid, name: s.playerName, pub: s.playerPub, xpub: s.playerXpub, xsig: s.playerXsig, server: o8 };
    return null;
  }
  for (const [oid, rec] of MESH.remote) {
    if (oid.slice(0, 8) !== o8 || Date.now() - rec.lastSeen > MESH_ORIGIN_TTL) continue;
    for (const [, p] of rec.sessions)
      if (p.p8 === p8 && p.xpub) return { pid, name: p.name, pub: p.pub, xpub: p.xpub, xsig: p.xsig, server: o8 };
  }
  return null;
}
function playerKeysSave() {
  try {
    fs.mkdirSync(LEDGER_DIR, { recursive: true });
    fs.writeFileSync(playerKeysFile(), JSON.stringify(Object.fromEntries(PLAYER_KEYS.map), null, 2));
  } catch (e) { log('WARN', `ledger: could not persist players.json (${e.message})`); }
}
// {pub, nonce, sig, playerKey?, transfers?} → {player8} | {status, error}
function playerKeyProve(body) {
  const pubId = playerPubId(body.pub);
  if (!pubId) return { status: 400, error: 'body.pub must be an Ed25519 or P-256 public JWK.' };
  if (!sessionNonceTake(String(body.nonce || ''))) return { status: 401, error: 'nonce unknown, used or expired — POST /api/session/nonce for a fresh one.' };
  if (!playerSigVerify(pubId, playerSessionMessage(body.nonce), body.sig)) return { status: 401, error: 'signature does not verify against body.pub.' };
  playerKeysLoad();
  let full;
  if (body.playerKey != null && body.playerKey !== '') {
    const pk = String(body.playerKey).trim().toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(pk)) return { status: 400, error: 'body.playerKey must be 32 lowercase hex chars.' };
    full = crypto.createHash('sha256').update(pk).digest('hex');
  } else {
    full = crypto.createHash('sha256').update(pubId).digest('hex');
  }
  const player8 = full.slice(0, 8);
  const known = PLAYER_KEYS.map.get(player8);
  const knownH = known && typeof known === 'object' ? known.h : known;
  if (knownH && knownH !== full) return { status: 409, error: `player8 collision on ${player8} — this key maps to an id already claimed by a different key` };
  if (known && typeof known === 'object' && known.pub !== pubId) {
    if (playerTransferWalk(full, known.pub, body.transfers) !== pubId) return { status: 409, error: `player ${player8} is bound to a different key` };
    PLAYER_KEYS.map.set(player8, { h: full, pub: pubId });
    playerKeysSave();
    return { player8, pubId };
  }
  if (!known || typeof known !== 'object') { PLAYER_KEYS.map.set(player8, { h: full, pub: pubId }); playerKeysSave(); }
  return { player8, pubId };
}

// The pid ledger/duel chains key on. Durable when the session presented a
// playerKey; otherwise the same origin8:session8 string as presence pidOf.
function ledgerPidOf(sessionId) {
  const s = SESSIONS.get(sessionId);
  return getServerId().slice(0, 8) + ':' + ((s && s.player8) || String(sessionId).slice(0, 8));
}

// Canonical JSON: recursive stable key order, so client/server/peers compute
// identical digests (the worldHash discipline). No undefined/functions in events.
function ledgerCanonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(ledgerCanonical).join(',') + ']';
  return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + ledgerCanonical(v[k])).join(',') + '}';
}
// hash preimage excludes `hash` only (so it covers sig); sig preimage excludes
// both `sig` and `hash` — the order pinned in the lab report §6.1 envelope.
function ledgerHashOf(evt) {
  const { hash, ...rest } = evt;
  return crypto.createHash('sha256').update(ledgerCanonical(rest)).digest('hex');
}
function ledgerPreimage(evt) {
  const { sig, hash, ...rest } = evt;
  return Buffer.from(ledgerCanonical(rest));
}
const signCanonical = (v) => crypto.sign(null, Buffer.isBuffer(v) ? v : Buffer.from(ledgerCanonical(v)), getServerKey().priv).toString('base64');
const _pubKeys = new Map();
function verifyCanonical(v, pubB64, sigB64) {
  try {
    let key = _pubKeys.get(pubB64);
    if (!key) {
      const raw = Buffer.from(String(pubB64), 'base64');
      if (raw.length !== 32) return false;
      key = crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
      if (_pubKeys.size < 1024) _pubKeys.set(pubB64, key);
    }
    return crypto.verify(null, Buffer.isBuffer(v) ? v : Buffer.from(ledgerCanonical(v)), key, Buffer.from(String(sigB64), 'base64'));
  } catch { return false; }
}

// Which key speaks for an origin. An id equal to sha256(key) proves itself; any
// other id is bound to the first key seen for it (trust on first use), persisted
// in ledger/keys.json, and a different key for it afterwards is refused. A key-derived
// id looks like any other, so only MESH_REQUIRE_SELF_CERT=1 stops a first-seen forgery
// of one: it refuses every origin whose id is not the hash of its key.
const REQUIRE_SELF_CERT = process.env.MESH_REQUIRE_SELF_CERT === '1';
const KEY_PINS = { loaded: false, map: new Map() };
function keyPinsFile() { return path.join(LEDGER_DIR, 'keys.json'); }
function keyBinding(originId, pubB64) {
  if (keyIdOf(pubB64) === originId) return 'self';
  if (REQUIRE_SELF_CERT) return null;
  if (!KEY_PINS.loaded) {
    KEY_PINS.loaded = true;
    try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(keyPinsFile(), 'utf8')))) KEY_PINS.map.set(k, v); } catch {}
  }
  const pinned = KEY_PINS.map.get(originId);
  if (pinned) return pinned === pubB64 ? 'pinned' : null;
  return 'new';
}
function keyPin(originId, pubB64) {
  if (keyIdOf(pubB64) === originId || KEY_PINS.map.has(originId)) return;
  KEY_PINS.map.set(originId, pubB64);
  try {
    fs.mkdirSync(LEDGER_DIR, { recursive: true });
    fs.writeFileSync(keyPinsFile(), JSON.stringify(Object.fromEntries(KEY_PINS.map), null, 2));
  } catch (e) { log('WARN', `ledger: could not persist keys.json (${e.message})`); }
}
// A gossip payload is signed over its JSON text minus `sig` and the response's `ok`.
// JSON.parse keeps key order, so the receiver's JSON.stringify of what arrived is the
// signed text, at native speed; gossip runs every MESH_GOSSIP_MS on every peer.
// Its serverId is bound to its key exactly as a ledger origin is.
const envelopeText = ({ sig, ok, ...rest }) => Buffer.from(JSON.stringify(rest));
function signEnvelope(p) {
  const body = JSON.parse(JSON.stringify({ ...p, pub: getServerKey().pub }));
  return { ...body, sig: signCanonical(envelopeText(body)) };
}
function verifyEnvelope(p) {
  if (!p.pub || !p.sig) return 'unsigned';
  if (!verifyCanonical(envelopeText(p), p.pub, p.sig)) return 'bad-sig';
  if (!keyBinding(p.serverId, p.pub)) return 'key-mismatch';
  return null;
}
function pinEnvelope(p) { keyPin(p.serverId, p.pub); }
// What a counterparty origin signs to agree to a cross-origin trade; rebuilt from
// the event's transfers at validation, so the assent cannot be moved to other terms.
function tradeTerms(tradeId, from, to, give, want) {
  return { tradeId, from, to, give: [...give].sort(), want: [...want].sort() };
}
const mintKeyOf = (mintId) => Array.isArray(mintId) ? `${mintId[0]}:${mintId[1]}` : String(mintId || '');

function ledgerFileFor(originId) { return path.join(LEDGER_DIR, originId + '.jsonl'); }

// Index an already-validated event into memory (no disk write).
function ledgerIndex(evt) {
  LEDGER.events.push(evt);
  LEDGER.byHash.set(evt.hash, evt);
  const [oid, seq] = evt.id;
  if ((LEDGER.vv.get(oid) || 0) < seq) LEDGER.vv.set(oid, seq);
  if (oid === getServerId() && seq > LEDGER.seq) LEDGER.seq = seq;
  for (const [pid, link] of Object.entries(evt.chain || {})) {
    const tip = LEDGER.tips.get(pid);
    if (!tip || link.height > tip.height) LEDGER.tips.set(pid, { height: link.height, hash: evt.hash });
  }
}

// Load every ledger/<origin>.jsonl once (lazy — a server that never trades
// never touches the directory). A line whose hash doesn't recompute is skipped
// with a warning, never fatal: the resolver treats broken lineage as unowned.
function ledgerLoad() {
  if (LEDGER.loaded) return;
  LEDGER.loaded = true;
  let files = [];
  try { files = fs.readdirSync(LEDGER_DIR).filter((f) => f.endsWith('.jsonl')); } catch { return; }
  for (const f of files) {
    let src = '';
    try { src = fs.readFileSync(path.join(LEDGER_DIR, f), 'utf8'); } catch { continue; }
    for (const line of src.split('\n')) {
      if (!line.trim()) continue;
      let evt = null;
      try { evt = JSON.parse(line); } catch {}
      if (!evt || !evt.hash || evt.hash !== ledgerHashOf(evt)) { log('WARN', `ledger: corrupt line skipped in ${f}`); continue; }
      if (LEDGER.byHash.has(evt.hash)) continue;
      ledgerIndex(evt);
    }
  }
}

// Append: persist to the event's ORIGIN file (fsync — the durability floor),
// then index. Both local appends and ingested replicas land here.
function ledgerAppend(evt) {
  try { fs.mkdirSync(LEDGER_DIR, { recursive: true }); } catch {}
  const fd = fs.openSync(ledgerFileFor(evt.id[0]), 'a');
  try { fs.writeSync(fd, JSON.stringify(evt) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  ledgerIndex(evt);
}

// Author a new event on THIS origin: assign [serverId, ++seq], link each
// participant's chain tip, sign, hash, persist. Single-writer holds — this is
// the only author of our origin's events. A cross-origin trade carries the
// counterparty origin's signed assent in body.assent, verified at every ingest.
function ledgerEvent(kind, pids, body) {
  ledgerLoad();
  const deps = ledgerDepsOf(kind, body);
  if (deps.length) body = { ...body, deps };
  const oid = getServerId();
  const evt = { kind, id: [oid, LEDGER.seq + 1], ts: Date.now(), chain: {}, body, sig: {} };
  for (const pid of pids) {
    const tip = LEDGER.tips.get(pid) || { height: -1, hash: null };
    evt.chain[pid] = { height: tip.height + 1, prevHash: tip.hash };
  }
  if (kind === 'mint') evt.body = { ...body, mintId: evt.id };   // mintId === event.id (§6.2)
  evt.pub = { [oid]: getServerKey().pub };
  evt.sig[oid] = signCanonical(ledgerPreimage(evt));
  evt.hash = ledgerHashOf(evt);
  ledgerAppend(evt);
  return evt;
}

// Validate a foreign event for ingest (the gossip receive path): the author
// origin's Ed25519 signature under a key bound to that origin (keyBinding), and
// for a trade whose parties span origins, each other origin's signed assent.
function ledgerValidate(evt) {
  if (!evt || typeof evt !== 'object') return 'not-an-object';
  if (evt.kind !== 'mint' && evt.kind !== 'trade' && evt.kind !== 'duel') return 'bad-kind';
  if (!Array.isArray(evt.id) || !/^[0-9a-f]{32}$/.test(evt.id[0] || '') || !Number.isInteger(evt.id[1]) || evt.id[1] < 1) return 'bad-id';
  if (!evt.chain || typeof evt.chain !== 'object' || !Object.keys(evt.chain).length) return 'bad-chain';
  if (!evt.body || typeof evt.body !== 'object') return 'bad-body';
  if (evt.hash !== ledgerHashOf(evt)) return 'bad-hash';
  const oid = evt.id[0];
  if (!evt.sig || typeof evt.sig !== 'object' || Object.keys(evt.sig).join() !== oid) return 'bad-sig';
  if (!evt.pub || typeof evt.pub !== 'object' || Object.keys(evt.pub).join() !== oid) return 'bad-key';
  if (!verifyCanonical(ledgerPreimage(evt), evt.pub[oid], evt.sig[oid])) return 'bad-sig';
  if (!keyBinding(oid, evt.pub[oid])) return 'key-mismatch';
  if (evt.kind === 'trade') {
    const parties = Array.isArray(evt.body.parties) ? evt.body.parties : [];
    const foreign = [...new Set(parties.map((p) => String(p).split(':')[0]))].filter((o8) => o8 !== oid.slice(0, 8));
    const assent = evt.body.assent && typeof evt.body.assent === 'object' ? evt.body.assent : {};
    if (foreign.length || Object.keys(assent).length) {
      const [from, to] = parties;
      const tr = Array.isArray(evt.body.transfers) ? evt.body.transfers : [];
      const terms = tradeTerms(evt.body.tradeId, from, to,
        tr.filter((t) => t.from === from).map((t) => mintKeyOf(t.mintId)),
        tr.filter((t) => t.from === to).map((t) => mintKeyOf(t.mintId)));
      for (const o8 of foreign) {
        const entry = Object.entries(assent).find(([aid]) => aid.slice(0, 8) === o8);
        if (!entry || !entry[1] || !verifyCanonical(terms, entry[1].pub, entry[1].sig)) return 'bad-assent';
        if (!keyBinding(entry[0], entry[1].pub)) return 'key-mismatch';
      }
    }
  }
  return null;
}
function ledgerPinKeys(evt) {
  keyPin(evt.id[0], evt.pub[evt.id[0]]);
  for (const [aid, a] of Object.entries((evt.kind === 'trade' && evt.body.assent) || {})) keyPin(aid, a.pub);
}

// §MESH-03e — an event on pack content names its packs in body.deps. An item
// depends on pack P when a reward bit in one of P's quests grants it and no
// quest outside the local packs does; a trade inherits its mints' deps. Local
// packs = applied here, or published from here (the author's own quests are
// base content on its own server).
function packsLocal() {
  const ids = new Set([...packsAccepted().applied.map((a) => a.id), ...packsPublishedIds()]);
  return [...ids].map((id) => [id, packRead(id)]).filter(([, p]) => p);
}
function ledgerDepsOf(kind, body) {
  if (kind === 'trade') {
    const want = new Set((body.transfers || []).map((t) => mintKeyOf(t.mintId)));
    const deps = new Set();
    for (const e of LEDGER.events)
      if (e.kind === 'mint' && want.has(mintKeyOf(e.body.mintId))) for (const d of e.body.deps || []) deps.add(d);
    return [...deps].sort();
  }
  if (kind !== 'mint' || !body.item) return [];
  const local = packsLocal();
  if (!local.length) return [];
  const key = body.item.key;
  const deps = local.filter(([, p]) => Object.values(p.quests).some((q) => PACKS.rewardItemKeys(q).includes(key))).map(([id]) => id);
  if (!deps.length) return [];
  const inPacks = new Set(local.flatMap(([, p]) => Object.keys(p.quests)));
  for (const [qid, q] of Object.entries(WBAPI.questDb || {}))
    if (!inPacks.has(qid) && PACKS.rewardItemKeys(q).includes(key)) return [];
  return deps.sort();
}
// §MESH-03e-FU — a pack item is legitimate only as the reward of a pack quest: the mint
// cites the quest, and the item count minted against one (origin, player, quest, key) may
// not pass what that quest's reward bits grant. The minting server enforces it at
// /api/ledger/mint and every receiver re-checks it against its own copy of the pack.
function ledgerMintCiteError(evt) {
  if (evt.kind !== 'mint' || !evt.body || !evt.body.item) return null;
  // The receiver's own packs decide too, so an origin cannot skip the cite by omitting deps.
  const deps = [...new Set([...(evt.body.deps || []), ...ledgerDepsOf('mint', evt.body)])];
  if (!deps.length) return null;
  const quest = evt.body.cite && evt.body.cite.quest;
  if (!quest) return 'uncited';
  const key = evt.body.item && evt.body.item.key;
  const q = deps.map(packRead).filter(Boolean).map((p) => p.quests && p.quests[quest]).find(Boolean);
  if (!q) return 'cite-not-in-pack';
  const owed = PACKS.rewardItemQty(q, key);
  if (!owed) return 'cite-grants-nothing';
  let minted = 0;
  for (const e of LEDGER.events)
    if (e.kind === 'mint' && e.hash !== evt.hash && e.id[0] === evt.id[0] && e.body.player === evt.body.player
        && e.body.cite && e.body.cite.quest === quest && e.body.item && e.body.item.key === key) minted += e.body.item.qty || 1;
  return minted + (evt.body.item.qty || 1) > owed ? 'over-reward' : null;
}
// The base-content floor: no pack to cite, so a receiver caps how fast one origin may mint
// one item key, by the events' signed timestamps over a rolling hour.
const MINT_RATE_PER_HOUR = Math.max(1, +process.env.MINT_RATE_PER_HOUR || 300);
function ledgerMintRateError(evt) {
  if (evt.kind !== 'mint' || !evt.body || !evt.body.item || (evt.body.deps || []).length || ledgerDepsOf('mint', evt.body).length) return null;
  const key = evt.body.item && evt.body.item.key, t = +evt.ts || 0;
  let n = 0;
  for (const e of LEDGER.events)
    if (e.kind === 'mint' && e.id[0] === evt.id[0] && e.body.item && e.body.item.key === key
        && !(e.body.deps || []).length && +e.ts > t - 3600e3 && +e.ts <= t) n++;
  return n >= MINT_RATE_PER_HOUR ? 'mint-rate' : null;
}

// A foreign event whose deps are not all applied here is HELD, durably: the
// version vector records only each origin's highest seq, so an event dropped
// here would never be offered again. It is released once every dep is applied.
const LEDGER_HELD = { loaded: false, byHash: new Map() };
const PACK_FETCHING = new Set();
function ledgerHeldFile() { return path.join(LEDGER_DIR, 'held.jsonl'); }
function ledgerHeldLoad() {
  if (LEDGER_HELD.loaded) return;
  LEDGER_HELD.loaded = true;
  try {
    for (const line of fs.readFileSync(ledgerHeldFile(), 'utf8').split('\n'))
      if (line.trim()) { const e = JSON.parse(line); LEDGER_HELD.byHash.set(e.hash, e); }
  } catch {}
}
function ledgerHeldSave() {
  fs.mkdirSync(LEDGER_DIR, { recursive: true });
  fs.writeFileSync(ledgerHeldFile(), [...LEDGER_HELD.byHash.values()].map((e) => JSON.stringify(e) + '\n').join(''));
}
function ledgerMissingDeps(evt) {
  const deps = Array.isArray(evt.body.deps) ? evt.body.deps.map(String) : [];
  if (!deps.length) return [];
  const have = new Set(packsLocal().map(([id]) => id));
  return deps.filter((d) => !have.has(d));
}
function packDepState(id) {
  if (!PACKS.PACK_ID.test(id)) return 'malformed';
  const st = packsAccepted();
  if (st.queued.includes(id)) return 'accepted, applies at the next restart';
  const failed = st.failed.find((f) => f.id === id);
  if (failed) return 'failed to apply: ' + failed.error;
  if (packRead(id)) return 'not accepted';
  return PACK_FETCHING.has(id) ? 'fetching' : 'unavailable';
}
function packFetchForHeld(id) {
  if (!PACKS.PACK_ID.test(id) || PACK_FETCHING.has(id) || packRead(id)) return;
  PACK_FETCHING.add(id);
  packFetch(id).catch(() => {}).finally(() => PACK_FETCHING.delete(id));
}
function ledgerHeldList() {
  ledgerHeldLoad();
  return [...LEDGER_HELD.byHash.values()].map((e) => ({ hash: e.hash, kind: e.kind, id: e.id,
    deps: ledgerMissingDeps(e).map((d) => ({ pack: d, state: packDepState(d) })) }));
}
function ledgerAdmit(evt) {
  ledgerPinKeys(evt);
  ledgerAppend(evt);
  // §MESH-01i cross-origin trades: a locally-hosted party hears about their
  // trade on FIRST ingest, whichever channel delivered it (the relay-accept
  // response or, if that reply was lost, the durable gossip catch-up).
  // Hash-dedup guarantees this fires at most once per event.
  if (evt.kind === 'trade' && evt.body.tradeId)
    for (const pid of Object.keys(evt.chain || {}))
      ledgerNotifyPid(pid, 'trade_completed', { tradeId: evt.body.tradeId, event: evt });
}
function ledgerReleaseHeld() {
  ledgerLoad(); ledgerHeldLoad();
  let released = 0, dropped = 0;
  for (const [hash, evt] of LEDGER_HELD.byHash) {
    if (ledgerMissingDeps(evt).length) continue;
    LEDGER_HELD.byHash.delete(hash);
    if (LEDGER.byHash.has(hash)) continue;
    const unearned = ledgerMintCiteError(evt);
    if (unearned) { dropped++; logRow('ledger', `dropped held ${evt.kind} ${hash.slice(0, 12)}…: ${unearned}`); continue; }
    ledgerAdmit(evt); released++;
  }
  if (released || dropped) { ledgerHeldSave(); if (released) logRow('ledger', `released ${released} held event${released === 1 ? '' : 's'}`); }
  return released;
}

// Shared ingest loop: validate + dedup + persist a batch of foreign events.
// Used by POST /api/ledger/ingest (inbound push) and the anti-entropy pull.
function ledgerIngestEvents(events) {
  ledgerLoad(); ledgerHeldLoad();
  ledgerReleaseHeld();
  let accepted = 0, dup = 0, held = 0;
  const rejected = [];
  for (const evt of (Array.isArray(events) ? events : [])) {
    if (evt && (LEDGER.byHash.has(evt.hash) || LEDGER_HELD.byHash.has(evt.hash))) { dup++; continue; }
    const bad = ledgerValidate(evt);
    if (bad) { rejected.push({ hash: evt && evt.hash || null, reason: bad }); continue; }
    if (evt.id[0] === getServerId()) { rejected.push({ hash: evt.hash, reason: 'own-origin' }); continue; }   // single-writer: nobody authors OUR events
    const missing = ledgerMissingDeps(evt);
    if (missing.length) {
      LEDGER_HELD.byHash.set(evt.hash, evt);
      ledgerHeldSave();
      missing.forEach(packFetchForHeld);
      held++;
      continue;
    }
    const unearned = ledgerMintCiteError(evt) || ledgerMintRateError(evt);
    if (unearned) { rejected.push({ hash: evt.hash, reason: unearned }); continue; }
    ledgerAdmit(evt);
    accepted++;
  }
  return { accepted, dup, held, rejected };
}

// ── §MESH-01i slice 2 — the parallel durable gossip channel (anti-entropy) ───
// The ledger does NOT ride the bounded presence ring: its version vector
// piggybacks on every presence gossip payload (`ledgerVV`), and a mismatch
// triggers per-origin RANGE transfer — pull what the peer holds above our vv
// (POST their /api/ledger/sync), push what we hold above theirs (POST their
// /api/ledger/ingest). Both directions run so replication converges even when
// only one side can dial (NAT'd server pushes out; joiner pulls history).
// No TTL, no age cap — a server joining years late back-fills everything.
const LEDGER_SYNC_CAP = 500;   // events per response; the next round continues (vv advances)
function ledgerVVObj() { ledgerLoad(); return Object.fromEntries(LEDGER.vv); }
function ledgerEventsSince(vv, cap = LEDGER_SYNC_CAP) {
  ledgerLoad();
  const out = [];
  for (const e of LEDGER.events) { const [o, q] = e.id; if (q > ((vv || {})[o] || 0)) out.push(e); }
  out.sort((a, b) => (a.id[0] < b.id[0] ? -1 : a.id[0] > b.id[0] ? 1 : a.id[1] - b.id[1]));
  return { events: out.slice(0, cap), truncated: out.length > cap };
}
const _ledgerSyncBusy = new Map();   // addr → in-flight promise (awaitable, so a trade relay can block on it)
async function ledgerSyncWith(addr, peerVV) {
  if (!addr) return;
  if (_ledgerSyncBusy.has(addr)) return _ledgerSyncBusy.get(addr);
  const ours = ledgerVVObj();
  const peerHasMore = Object.entries(peerVV || {}).some(([o, q]) => q > (ours[o] || 0));
  const missing = ledgerEventsSince(peerVV);
  if (!peerHasMore && !missing.events.length) return;
  const run = (async () => {
  try {
    const m = getManifest();
    if (peerHasMore) {
      const resp = await fetch(`${meshUrl(addr)}/api/ledger/sync`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverId: getServerId(), proto: m.proto, engineVer: m.engineVer,
          worldHash: m.worldHash, universeHash: m.universeHash, addr: meshAdvertise(), vv: ours }),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.ok) {
        const r = ledgerIngestEvents(data.events);
        pushTraffic('in', 'ledger', addr, true, `pulled ${r.accepted} ev · ${r.dup} dup · ${r.held} held · ${r.rejected.length} rejected${data.truncated ? ' (more queued)' : ''}`);
      } else pushTraffic('in', 'ledger', addr, false, `pull refused: ${data.reason || resp.status}`);
    }
    if (missing.events.length) {
      const resp = await fetch(`${meshUrl(addr)}/api/ledger/ingest`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverId: getServerId(), proto: m.proto, engineVer: m.engineVer,
          worldHash: m.worldHash, universeHash: m.universeHash, addr: meshAdvertise(), events: missing.events }),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.ok) pushTraffic('out', 'ledger', addr, true, `pushed ${data.accepted} ev · ${data.dup} dup${missing.truncated ? ' (more queued)' : ''}`);
      else pushTraffic('out', 'ledger', addr, false, `push refused: ${resp.status}`);
    }
  } catch (e) {
    pushTraffic('out', 'ledger', addr, false, e.code || 'unreachable');
  } finally { _ledgerSyncBusy.delete(addr); }
  })();
  _ledgerSyncBusy.set(addr, run);
  return run;
}
// §MESH-01i cross-origin trades: one direct PULL from a specific peer — POST
// their /api/ledger/sync with our vv, ingest what comes back. Used by a
// cross-origin propose to see the counterparty's freshest mints before the
// ownership verdict (the background channel would deliver them a round later).
async function ledgerPullFrom(addr) {
  const m = getManifest();
  const resp = await fetch(`${meshUrl(addr)}/api/ledger/sync`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverId: getServerId(), proto: m.proto, engineVer: m.engineVer,
      worldHash: m.worldHash, universeHash: m.universeHash, addr: meshAdvertise(), vv: ledgerVVObj() }),
    signal: AbortSignal.timeout(5000),
  });
  const data = await resp.json().catch(() => ({}));
  if (resp.ok && data.ok) {
    const r = ledgerIngestEvents(data.events);
    if (r.accepted) pushTraffic('in', 'ledger', addr, true, `pulled ${r.accepted} ev (pre-trade)`);
  }
}
// §MESH-01i cross-origin trades: block until our replica COVERS the caller's
// advertised frontier (an in-flight background sync may have started before
// the peer's newest events, so awaiting it once is not enough — re-check and
// re-pull, bounded). Used by the trade relay before any ownership verdict.
async function ledgerSyncCover(addr, peerVV) {
  for (let i = 0; i < 3; i++) {
    const ours = ledgerVVObj();
    if (!Object.entries(peerVV || {}).some(([o, q]) => q > (ours[o] || 0))) return true;
    await ledgerSyncWith(addr, peerVV);
  }
  return !Object.entries(peerVV || {}).some(([o, q]) => q > (ledgerVVObj()[o] || 0));
}

// ── Ownership resolution + fork-choice — a PURE function of LEDGER.events ────
// owner(mintId) = endpoint of the longest valid transfer path rooted at the
// mint event (each hop: priorEventHash === previous owning event's hash AND
// from === previous owner). Conflict (two transfers off one priorEventHash) =
// double-spend → LOWEST event hash wins; the losers and everything transitively
// descending from them are voided. Fixpoint loop makes the verdict independent
// of iteration order: identical on every server, no coordination.
function ledgerResolve() {
  ledgerLoad();
  const mints = new Map();          // mintKey → mint event
  const transfers = [];             // {evt, t}
  for (const e of LEDGER.events) {
    if (e.kind === 'mint' && e.body.mintId) mints.set(mintKeyOf(e.body.mintId), e);
    else if (e.kind === 'trade' && Array.isArray(e.body.transfers))
      for (const t of e.body.transfers) transfers.push({ evt: e, t });
  }
  const voided = new Set();
  const voidBranch = (h) => {   // void an event + all transfer-lineage descendants
    if (voided.has(h)) return;
    voided.add(h);
    for (const { evt, t } of transfers) if (t.priorEventHash === h) voidBranch(evt.hash);
  };
  const owners = new Map();         // mintKey → {owner, tipHash, hops, item}
  let prevVoided = -1;
  while (voided.size !== prevVoided) {
    prevVoided = voided.size;
    owners.clear();
    for (const [key, mintEvt] of mints) {
      let owner = mintEvt.body.player, tip = mintEvt.hash, hops = 0;
      for (;;) {
        const next = transfers.filter(({ evt, t }) =>
          mintKeyOf(t.mintId) === key && t.priorEventHash === tip && t.from === owner && !voided.has(evt.hash));
        if (!next.length) break;
        next.sort((a, b) => (a.evt.hash < b.evt.hash ? -1 : 1));
        for (const lose of next.slice(1)) voidBranch(lose.evt.hash);
        owner = next[0].t.to; tip = next[0].evt.hash; hops++;
      }
      owners.set(key, { owner, tipHash: tip, hops, item: mintEvt.body.item });
    }
  }
  return { owners, voided };
}

function tradePrune() {
  const now = Date.now();
  for (const [id, t] of TRADES) if (t.expires < now) TRADES.delete(id);
}
// SSE-notify a party if they have a live local session (client rung wiring).
// Matches on the LEDGER pid — a durable identity can have any live session.
function ledgerNotifyPid(pid, event, data) {
  for (const [id] of SESSIONS)
    if (ledgerPidOf(id) === pid) { const sse = SSE_CLIENTS.get(id); if (sse) sseSend(sse, event, data); }
}

// ── §MESH-01j — consensual PvP duels (lab report §6.3) ───────────────────────
// Challenge → accept → COMMIT (hash only) → REVEAL → DUEL:CORE pure resolver →
// outcome event (kind:'duel') into BOTH players' chains. The commit-reveal
// seed (sha256(nonceA‖nonceB‖duelId)) means neither party alone steers the
// RNG; the bounds check at reveal rejects impossible statBlocks; and because
// DUEL.run is a pure function of committed inputs, any server that replays
// the event MUST agree on the winner. Free-Movement holds absolutely: a duel
// is a modal overlay — walking off the shared cell forfeits (the resolver
// records it), the step itself is NEVER refused. Same-origin parties in v1
// (both sessions on this server); cross-origin duels can reuse the trade
// relay + cosigner machinery later.
const DUEL_TTL = parseInt(process.env.DUEL_TTL_MS || '', 10) || 30 * 1000;   // per phase
const DUELS = new Map();   // duelId → {from,to,cell:{r,c},phase,commits:{},reveals:{},expires}
function duelPrune() {
  const now = Date.now();
  for (const [id, d] of DUELS)
    if (d.expires < now) {
      DUELS.delete(id);
      ledgerNotifyPid(d.from, 'duel_cancelled', { duelId: id, reason: 'expired' });
      ledgerNotifyPid(d.to, 'duel_cancelled', { duelId: id, reason: 'expired' });
    }
}
// Author + fan out the outcome event. statA/statB carry pid (the §6.3 replay
// contract: winner/loser in the event ARE pids, derivable by re-running
// DUEL.run on the recorded inputs).
function duelComplete(duelId, d, body) {
  const evt = ledgerEvent('duel', [d.from, d.to], { duelId, parties: [d.from, d.to], ...body });
  DUELS.delete(duelId);
  ledgerNotifyPid(d.from, 'duel_completed', { duelId, event: evt });
  ledgerNotifyPid(d.to, 'duel_completed', { duelId, event: evt });
  logRow('duel', `${body.forfeit ? 'forfeit' : 'resolved'} ${duelId.slice(0, 8)}…  ·  winner ${body.winner}  ·  ${body.rounds} round(s)  ·  evt ${evt.hash.slice(0, 12)}…`);
  return evt;
}
// Forfeit hook — called AFTER a successful move/pos step (never before, never
// blocking: Free-Movement). Leaving the duel cell mid-handshake = flee: a
// challenged-phase walk-off just cancels (no event); once anyone has
// committed, the walker forfeits and the stayer wins on the record.
function duelForfeitCheck(sessionId, r, c) {
  const pid = ledgerPidOf(sessionId);
  for (const [id, d] of DUELS) {
    if (d.from !== pid && d.to !== pid) continue;
    if (d.cell.r === r && d.cell.c === c) continue;
    if (d.phase === 'challenged' && !Object.keys(d.commits).length) {
      DUELS.delete(id);
      ledgerNotifyPid(d.from, 'duel_cancelled', { duelId: id, reason: 'walked-away' });
      ledgerNotifyPid(d.to, 'duel_cancelled', { duelId: id, reason: 'walked-away' });
      continue;
    }
    const winner = d.from === pid ? d.to : d.from;
    duelComplete(id, d, {
      forfeit: true, winner, loser: pid, rounds: 0, duelSeed: null,
      statA: (d.reveals[d.from] && d.reveals[d.from].statBlock) || null,
      statB: (d.reveals[d.to] && d.reveals[d.to].statBlock) || null,
    });
  }
}

// Raw source span of `const NAME = {…} / […] / new Set([…])` — comment- and
// string-aware bracket scan (same discipline as wbapi-core extractObj), used to
// hash the data collections exactly as they sit in the file.
function rawSpan(src, name) {
  const m = new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*`).exec(src);
  if (!m) return null;
  let i = m.index + m[0].length;
  while (i < src.length && !'{[('.includes(src[i])) {
    if (src[i] === '\n' || src[i] === ';') return null;   // scalar/other — not a collection literal
    i++;
  }
  if (i >= src.length) return null;
  const open = src[i], close = { '{': '}', '[': ']', '(': ')' }[open];
  let depth = 0, inStr = null, j = i;
  while (j < src.length) {
    const c = src[j];
    if (inStr) {
      if (c === '\\' && inStr !== '`') { j += 2; continue; }
      if (c === inStr) inStr = null;
    } else if (c === '/' && src[j + 1] === '/') { while (j < src.length && src[j] !== '\n') j++; continue; }
    else if (c === '/' && src[j + 1] === '*') { j += 2; while (j < src.length && !(src[j] === '*' && src[j + 1] === '/')) j++; j += 2; continue; }
    else {
      if (c === '"' || c === "'" || c === '`') inStr = c;
      else if (c === open) depth++;
      else if (c === close) { depth--; if (depth === 0) return src.slice(m.index, j + 1); }
    }
    j++;
  }
  return null;
}

// World manifest. engineVer is ENGINE_VER's label plus a hash of the parity-fenced
// kernels. universeHash = engineVer + the map (UNIVERSE_PARTS): presence, movement and
// chat, ledger sync and trade relay require it equal. contentHash = the story
// (CONTENT_PARTS): advertised, and allowed to differ, because a receiver bounds every mint
// itself — a pack item by the reward it cites, a base item by a per-origin rate
// (§MESH-03e-FU). worldHash = engineVer + every part. Per-part hashes show WHERE two worlds
// differ.
function meshCompatible(b, m) {
  return !!b && b.proto === m.proto && b.engineVer === m.engineVer && sameUniverse(b, m);
}
const sha16 = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const UNIVERSE_PARTS = ['NODE_MAP', 'NODE_COORDS', 'SEA_RUNS', 'SEA_LANES', 'ROAD_RUNS'];
const CONTENT_PARTS = ['QUEST_DB', 'MONSTER_POOL', 'WORLD_DB'];
const MANIFEST_PARTS = [...UNIVERSE_PARTS, ...CONTENT_PARTS];
const ENGINE_CORES = ['MOVER', 'ROOMS', 'DUEL', 'QUEST'];
function engineCoreHash(src) {
  return sha16(ENGINE_CORES.map((n) => {
    const a = src.indexOf(`// ◆◆◆ ${n}:CORE:START ◆◆◆`), b = src.indexOf(`// ◆◆◆ ${n}:CORE:END ◆◆◆`);
    return a >= 0 && b > a ? src.slice(a, b) : 'missing';
  }).join('|')).slice(0, 8);
}
let _maniSrc = null, _mani = null;
function getManifest() {
  const src = WBAPI._rawSrc || '';
  if (src === _maniSrc && _mani) return _mani;
  _maniSrc = src;
  const parts = {};
  for (const name of MANIFEST_PARTS) {
    const span = rawSpan(src, name);
    parts[name.toLowerCase()] = span ? sha16(span) : 'missing';
  }
  const evm = src.match(/const\s+ENGINE_VER\s*=\s*['"]([^'"]+)['"]/);
  const engineVer = ((evm && evm[1]) || 'unversioned') + '~' + engineCoreHash(src);
  // §MESH-01-FU: WORLD_NAME is a DISPLAY tag parsed from the game file (mods
  // rename their world there). Deliberately NOT hashed — renaming a world never
  // forks the swarm; identity stays (proto, engineVer, worldHash).
  const wnm = src.match(/const\s+WORLD_NAME\s*=\s*['"]([^'"]+)['"]/);
  const worldName = ((wnm && wnm[1]) || 'world').slice(0, 40);
  const of = (names) => names.map((n) => parts[n.toLowerCase()]).join('|');
  // MESH_WORLDHASH_OVERRIDE exists ONLY for the harness: it stands for a different universe.
  const worldHash = process.env.MESH_WORLDHASH_OVERRIDE || sha16(engineVer + '|' + of(MANIFEST_PARTS));
  const universeHash = process.env.MESH_WORLDHASH_OVERRIDE || sha16(engineVer + '|' + of(UNIVERSE_PARTS));
  const contentHash = sha16(of(CONTENT_PARTS));
  _mani = { proto: MESH_PROTO, engineVer, worldName, worldTag: worldTag(worldName, worldHash), worldHash,
    universeHash, contentHash, parts, pub: getServerKey().pub };
  return _mani;
}
// The human-facing world handle: `NextWorldMod-131ea` — easy name + enough
// hash to tell two same-named (or renamed same-data) worlds apart at a glance.
function worldTag(name, hash) { return `${name || 'world'}-${String(hash).slice(0, 5)}`; }

// ══ §MESH-01 mesh layer → mesh.js (§MESH-01-REVIEW extraction) ═══════════════
// ACL · rate limit · presence gossip · tracker/federation/bootstrap now live in
// mesh.js (the mover.js/rooms.js precedent). The factory receives this server's
// live surfaces; destructuring the same names back keeps every call site below
// unchanged. All deps are defined above this line — order matters.
const {
  MESH, TRACKER,
  MESH_GOSSIP_MS, MESH_ORIGIN_TTL, MESH_ANNOUNCE_MS, MESH_RATE_LIMIT, MESH_RATE_BURST,
  TRACKER_MODE, TRACKER_TTL, TRACKER_PERSIST_MS, TRACKER_MAX_RECORDS,
  TRACKER_URLS, MESH_TRACKER_URLS, TRACKER_PEER_URLS, ACL_FILE,
  getAcl, aclAllows, sameUniverse, meshRateAllows,
  pushTraffic, meshAdvertise, meshConfigured, meshReachabilityWarnings, MESH_ADDR, meshAddrNorm, meshUrl,
  emitMeshEvent, remotePlayersAt, meshAddrForOrigin8, meshIngest, meshGossipRound,
  addTrackerUrl, loadStaticPeers, persistPeerCache, fetchBootstrapUrls,
  trackerSweep, trackerPersist, trackerLoadCache, trackerMarkDirty,
  trackerRecordsOut, trackerMergeRecords, trackerFederateRound, trackerAnnounceRound, cleanPacks,
} = require('./mesh')({
  PORT, BIND_ADDR, SERVER_NAME, SESSIONS,
  getManifest, getServerId,
  broadcastCell, broadcastAll, pushChat,
  ledgerVVObj, ledgerSyncWith,
  signEnvelope, verifyEnvelope, pinEnvelope,
  publishedPacks: () => packsPublished(),
  TLS_ON: !!TLS,
});

// §MESH-03d — content packs, stored as PACKS_DIR/<id>.json.
const WORLD_DIFF = require('../scripts/world-diff');
const PACKS = require('./pack')({ canonical: ledgerCanonical, sign: signCanonical, verify: verifyCanonical,
  pub: () => getServerKey().pub });
const PACKS_DIR = process.env.PACKS_DIR || path.join(ROOT, 'build', 'packs');
function packCreate(ids) {
  ids = [...new Set((ids || []).map(String))];
  if (!ids.length) return { status: 400, body: { ok: false, error: 'quests: a non-empty list of quest ids is required' } };
  const quests = {}, monsters = {}, refused = [];
  for (const id of ids) {
    const r = WBAPI.shareable('quest', id);
    if (!r.ok) { refused.push({ id, reasons: [r.error] }); continue; }
    if (!r.shareable) { refused.push({ id: r.key, reasons: r.reasons }); continue; }
    quests[r.key] = WBAPI.entryWithFns('quest', r.key).entry;
  }
  for (const key of Object.values(quests).flatMap(PACKS.monsterRefs)) {
    const m = WBAPI.entryWithFns('monster', key);
    if (!m.ok || m.fnCount) refused.push({ id: `monster:${key}`, reasons: [m.ok ? 'carries a function value' : m.error] });
    else monsters[key] = m.entry;
  }
  if (refused.length) return { status: 422, body: { ok: false, error: 'not shareable', refused } };
  const { id, pack } = PACKS.makePack({ quests, monsters, base: getManifest().contentHash });
  fs.mkdirSync(PACKS_DIR, { recursive: true });
  fs.writeFileSync(path.join(PACKS_DIR, id + '.json'), JSON.stringify(pack, null, 2) + '\n');
  return { status: 201, body: { ok: true, id, base: pack.base, quests: Object.keys(quests), monsters: Object.keys(monsters) } };
}
function packRead(id) {
  if (!PACKS.PACK_ID.test(id || '')) return null;
  try { return JSON.parse(fs.readFileSync(path.join(PACKS_DIR, id + '.json'), 'utf8')); } catch { return null; }
}
const PACKS_PUBLISHED = () => path.join(PACKS_DIR, 'published.json');
function packSummary(id, p) {
  return { id, author: p.author || null, base: p.base || null,
    quests: Object.keys(p.quests || {}).length, monsters: Object.keys(p.monsters || {}).length };
}
function packsPublishedIds() {
  try { return JSON.parse(fs.readFileSync(PACKS_PUBLISHED(), 'utf8')).filter((id) => PACKS.PACK_ID.test(id)); } catch { return []; }
}
function packsPublished() {
  return packsPublishedIds().map((id) => [id, packRead(id)]).filter(([, p]) => p).map(([id, p]) => packSummary(id, p));
}
// Announcing is what publishes: the next announce round carries the pack to every tracker.
async function packPublish(id) {
  const pack = packRead(id);
  if (!pack) return { status: 404, body: { ok: false, error: `no pack ${String(id).slice(0, 64)} here` } };
  const bad = PACKS.verifyPack(pack, id);
  if (bad) return { status: 422, body: { ok: false, error: `pack fails verification: ${bad}` } };
  const ids = packsPublishedIds();
  if (!ids.includes(id)) fs.writeFileSync(PACKS_PUBLISHED(), JSON.stringify([...ids, id], null, 2) + '\n');
  const trackers = [...new Set([...TRACKER_URLS, ...MESH_TRACKER_URLS])];
  await trackerAnnounceRound();
  return { status: 200, body: { ok: true, id, trackers } };
}
function trackerPackIndex() {
  const byId = new Map();
  for (const [serverId, r] of TRACKER)
    for (const p of r.packs || []) {
      if (!byId.has(p.id)) byId.set(p.id, { ...p, servers: [] });
      byId.get(p.id).servers.push({ serverId, addr: r.addr, name: r.name, universeHash: r.universeHash });
    }
  return [...byId.values()];
}
async function packIndexFromTrackers() {
  const out = [];
  for (const u of new Set([...TRACKER_URLS, ...MESH_TRACKER_URLS])) {
    try {
      const d = await (await fetch(u.replace(/\/+$/, '') + '/api/tracker/packs', { signal: AbortSignal.timeout(5000) })).json();
      out.push({ tracker: u, packs: Array.isArray(d.packs) ? d.packs : [] });
    } catch (e) { out.push({ tracker: u, error: e.code || e.name || 'unreachable', packs: [] }); }
  }
  return out;
}
const PACK_FETCH_MAX = 8 * 1024 * 1024;
// Any holder may serve the pack; it is stored only if it re-hashes to the id asked for.
async function packFetch(id, from) {
  if (!PACKS.PACK_ID.test(id || '')) return { status: 400, body: { ok: false, error: 'id: a 64-hex pack id is required' } };
  if (packRead(id)) return { status: 200, body: { ok: true, id, already: true } };
  let sources = from ? [String(from)] : [];
  if (!from) for (const t of await packIndexFromTrackers())
    for (const p of t.packs) if (p && p.id === id) for (const sv of p.servers || []) if (sv && sv.addr && sv.addr !== meshAdvertise()) sources.push(sv.addr);
  sources = [...new Set(sources)];
  if (!sources.length) return { status: 404, body: { ok: false, error: `no tracker lists a server holding pack ${id.slice(0, 12)}` } };
  const attempts = [];
  for (const src of sources) {
    const base = /^https?:\/\//.test(src) ? src.replace(/\/+$/, '') : meshUrl(src);
    try {
      const resp = await fetch(`${base}/api/pack/${id}`, { signal: AbortSignal.timeout(10000) });
      const text = await resp.text();
      if (!resp.ok) { attempts.push({ from: src, error: `http-${resp.status}` }); continue; }
      if (text.length > PACK_FETCH_MAX) { attempts.push({ from: src, error: 'too-large' }); continue; }
      let pack; try { pack = JSON.parse(text).pack; } catch { attempts.push({ from: src, error: 'format' }); continue; }
      const bad = PACKS.verifyPack(pack, id);
      if (bad) { attempts.push({ from: src, error: bad }); continue; }
      fs.mkdirSync(PACKS_DIR, { recursive: true });
      fs.writeFileSync(path.join(PACKS_DIR, id + '.json'), JSON.stringify(pack, null, 2) + '\n');
      const trusted = (getAcl().allowAuthors || []).includes(pack.author);
      const auto = trusted ? packAccept(id) : null;
      return { status: 201, body: { ok: true, id, from: src, author: pack.author, attempts,
        autoAccepted: !!(auto && auto.status === 200), ...(auto && auto.status !== 200 ? { autoAcceptRefused: auto.body.error } : {}) } };
    } catch (e) { attempts.push({ from: src, error: (e && e.name === 'TimeoutError') ? 'timeout' : (e && e.code) || 'unreachable' }); }
  }
  return { status: 422, body: { ok: false, error: `no source served pack ${id.slice(0, 12)} intact`, attempts } };
}
// Accepted packs wait in PACKS_DIR/accepted.json and are applied at the next boot.
const PACKS_ACCEPTED = () => path.join(PACKS_DIR, 'accepted.json');
function packsAccepted() {
  let j = {}; try { j = JSON.parse(fs.readFileSync(PACKS_ACCEPTED(), 'utf8')); } catch {}
  const arr = (v) => (Array.isArray(v) ? v : []);
  return { queued: arr(j.queued), applied: arr(j.applied), failed: arr(j.failed) };
}
function packsAcceptedWrite(st) {
  fs.mkdirSync(PACKS_DIR, { recursive: true });
  fs.writeFileSync(PACKS_ACCEPTED(), JSON.stringify(st, null, 2) + '\n');
}
function packAccept(id) {
  const r = packReview(id);
  if (r.status !== 200) return r;
  if (!r.body.acceptable) return { status: 422, body: { ok: false, error: 'not acceptable: ' + (r.body.integrity
    || [...r.body.quests, ...r.body.monsters].filter((e) => !e.shareable).map((e) => `${e.key}: ${e.reasons.join('; ')}`).join(' · ')) } };
  const st = packsAccepted();
  if (st.applied.some((a) => a.id === id)) return { status: 200, body: { ok: true, id, already: 'applied' } };
  if (!st.queued.includes(id)) st.queued.push(id);
  st.failed = st.failed.filter((f) => f.id !== id);
  packsAcceptedWrite(st);
  return { status: 200, body: { ok: true, id, queued: st.queued } };
}
// Each entry goes through this server's own routes, so every fence a hand write meets
// applies here. A pack lands whole or not at all: any refusal restores the file.
async function packApply(id) {
  const pack = packRead(id);
  const review = packReview(id).body;
  if (!pack || !review.acceptable) return { ok: false, error: review.error || 'no longer acceptable here' };
  const host = ['0.0.0.0', '::'].includes(BIND_ADDR) ? '127.0.0.1' : BIND_ADDR;
  // Loopback to this process: under TLS its certificate names a host, not 127.0.0.1.
  const call = (method, p, body, headers = {}) => new Promise((resolve, reject) => {
    const text = body ? JSON.stringify(body) : '';
    const r = (TLS ? https : http).request({ host, port: PORT, path: `/api${p}`, method, rejectUnauthorized: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), ...headers } }, (resp) => {
      let raw = ''; resp.on('data', (c) => { raw += c; });
      resp.on('end', () => {
        let d = {}; try { d = JSON.parse(raw); } catch {}
        if (resp.statusCode >= 400) reject(new Error(`${method} /api${p} → ${resp.statusCode}: ${d.error || raw.slice(0, 200)}`));
        else resolve(d);
      });
    });
    r.on('error', reject);
    r.end(text);
  });
  const prevText = fs.readFileSync(GAME_FILE, 'utf8');
  const steps = [];
  try {
    for (const [type, list, coll] of [['monster', review.monsters, pack.monsters], ['quest', review.quests, pack.quests]])
      for (const e of list) {
        const entry = coll[e.key], at = `/${type}/${encodeURIComponent(e.key)}`;
        if (e.status === 'same') continue;
        if (e.status === 'new') {
          await call('POST', `/${type}`, type === 'monster' ? { key: e.key, ...entry } : entry);
          steps.push(`${type} ${e.key}: created`);
          continue;
        }
        const local = WBAPI.entryWithFns(type, e.key).entry;
        const set = Object.fromEntries(Object.entries(entry).filter(([k, v]) => WORLD_DIFF.canon(local[k]) !== WORLD_DIFF.canon(v)));
        if (Object.keys(set).length) await call('PUT', at, set);
        const gone = Object.keys(local).filter((k) => !(k in entry));
        for (const k of gone) {
          const { nonce } = await call('POST', '/nonce', { type, id: e.key });
          await call('DELETE', `${at}/field/${encodeURIComponent(k)}`, null, { 'X-Nonce': nonce });
        }
        steps.push(`${type} ${e.key}: ${[...Object.keys(set).map((k) => 'set ' + k), ...gone.map((k) => 'removed ' + k)].join(', ')}`);
      }
  } catch (err) {
    const tmp = `${GAME_FILE}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, prevText);
    fs.renameSync(tmp, GAME_FILE);
    refreshSourceDigest();
    WBAPI.load(GAME_FILE);
    return { ok: false, error: err.message, undone: steps };
  }
  return { ok: true, steps };
}
async function packApplyQueued() {
  const st = packsAccepted();
  if (!st.queued.length) return;
  for (const id of [...st.queued]) {
    const r = await packApply(id);
    st.queued = st.queued.filter((q) => q !== id);
    if (r.ok) st.applied.push({ id, at: new Date().toISOString(), steps: r.steps });
    else st.failed.push({ id, at: new Date().toISOString(), error: r.error });
    logRow('pack', r.ok ? `applied ${id.slice(0, 12)} · ${r.steps.length} entr${r.steps.length === 1 ? 'y' : 'ies'}` : `${C.red}✗ ${id.slice(0, 12)} not applied: ${r.error}${C.reset}`);
    packsAcceptedWrite(st);
  }
}
function hasFnValue(v) {
  if (!v || typeof v !== 'object') return false;
  if (!Array.isArray(v) && typeof v.__fn === 'string') return true;
  return Object.values(v).some(hasFnValue);
}
// What accepting the pack would change here, and whether each quest could land at all.
function packReview(id) {
  const pack = packRead(id);
  if (!pack) return { status: 404, body: { ok: false, error: `no pack ${String(id).slice(0, 64)} here` } };
  const integrity = PACKS.verifyPack(pack, id);
  const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const diffOf = (type, db, key, entry) => {
    if (!own(db, key)) return { key, status: 'new', fields: [] };
    const local = WBAPI.entryWithFns(type, key).entry;
    const fields = WORLD_DIFF.fieldDiffs(local, entry);
    return { key, status: fields.length ? 'changed' : 'same', fields };
  };
  const has = WBAPI.shareUniverse(pack);
  const quests = Object.entries(pack.quests || {}).map(([k, q]) => {
    const reasons = WBAPI.questShareable(q, has);
    return { ...diffOf('quest', WBAPI.questDb, k, q), shareable: !reasons.length, reasons };
  });
  const monsters = Object.entries(pack.monsters || {}).map(([k, m]) => {
    const reasons = hasFnValue(m) ? ['carries a function value'] : [];
    return { ...diffOf('monster', WBAPI.monsterPool, k, m), shareable: !reasons.length, reasons };
  });
  const contentHash = getManifest().contentHash;
  const acceptable = !integrity && [...quests, ...monsters].every((e) => e.shareable);
  return { status: 200, body: { ok: true, id, integrity, author: pack.author || null, mine: pack.author === getServerKey().pub,
    base: pack.base || null, contentHash, baseMatches: pack.base === contentHash, acceptable, quests, monsters } };
}

// ── §NAV-01g — roads-pins.json (worldbuilder pins: forced road links + locked cities) ──
// Schema (plan.md §NAV-01 locked shapes): { pins:[{r,c}], links:[["r,c","r,c"]], locked:["CODE",…] }.
// scripts/build-roads.js consumes pins/links at reweave (§NAV-01h); `locked` is honored
// by POST /api/layout/geo-seed — locked codes keep their coords through regeneration.
// Mutated ONLY via PUT /api/roads/lock (worldbuilder 🔒 toggle); env override for tests.
const ROADS_PINS_FILE = process.env.ROADS_PINS_FILE || path.join(CFG, 'roads-pins.json');
function readRoadsPins() {
  try {
    const p = JSON.parse(fs.readFileSync(ROADS_PINS_FILE, 'utf8'));
    return { pins: p.pins || [], links: p.links || [], locked: p.locked || [] };
  } catch { return { pins: [], links: [], locked: [] }; }
}
// §NAV-01h — one reweave at a time (PUT /api/roads shells out to build-roads.js)
const REWEAVE = { busy: false };

// ── GEO-anchored node codes (single source of truth for geo-seed + rip-and-connect) ──
// These nodes have authoritative lat/lon positions; rip-and-connect must NOT relocate them.
// Update this set whenever a new entry is added to the GEO2 / GEO tables.
const GEO_ANCHORED = new Set([
  // Iceland / Norse
  'HHL','ISL','NID','LYG','ODD','VS','SIG',
  // British Isles
  'LHR','GLA','EDI','YRK','GWN','MGL','TWY','SHF','HVY','HFD','LDN','LON','BRK','MSE','ACT',
  'LCY','STN','MAN','BHD','INV','GCI','GIB',
  // W/C Europe
  'AMS','CDG','NUE','GVA','ZRH','VIE','MUC','FRK','HAM','BRU','LIS','MAD','BCN',
  // Scandinavia extended
  'TRD','GOT','VBY','MOL','KSU','BOO','MJF',
  // E Europe / Balkans
  'ATH','BEG','WAW','SOF','TLL','OTP','RIX','VNO','KBP','BUD','PRG','WRO2',
  // Caucasus / Russia
  'SVO','TBS','LCA',
  // Middle East / N Africa
  'DAM','JRS','CAI','ADA','FEZ','DOH','RUH','ALP','IST','ANK',
  // Atlantic Islands
  'ACE','PDL','RAI','SID','CVP',
  // Iberian
  'SDR','MAD',
  // Baltic / Eastern
  'HEO','KOE',
  // Samarkand / Eastern extent
  'SAM',
]);

// ── Runtime mode config ──────────────────────────────────────────────────────
// Modes: fast (quiet) | debug (verbose) | trace (verbose + full algorithm trace)
// Persisted in build/milepoints/wbapi-config.json; changed live via POST /api/mode.
// Env vars WBAPI_VERBOSE / WBAPI_TRACE override the config on startup only.
const CONFIG_FILE = path.join(ROOT, 'build', 'milepoints', 'wbapi-config.json');
const MODES = {
  fast:  { verbose: false, trace: false },
  debug: { verbose: true,  trace: false },
  trace: { verbose: true,  trace: true  },
};
let VERBOSE     = false;
let TRACE       = false;
let currentMode = 'trace';

function _applyMode(mode, save) {
  if (!MODES[mode]) return false;
  currentMode = mode;
  VERBOSE     = MODES[mode].verbose;
  TRACE       = MODES[mode].trace;
  if (save) {
    try {
      fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
      fs.writeFileSync(CONFIG_FILE, JSON.stringify({ mode }, null, 2) + '\n');
    } catch (_) {}
  }
  return true;
}

(function _loadConfig() {
  let mode = 'trace'; // default: debug + trace on
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    if (cfg.mode && MODES[cfg.mode]) mode = cfg.mode;
  } catch (_) {}
  // env vars override config for one-off testing
  if      (process.env.WBAPI_TRACE   === '1') mode = 'trace';
  else if (process.env.WBAPI_VERBOSE === '1') mode = 'debug';
  _applyMode(mode, false);
}());

// ── Placeholder node codes that are never valid geographic locations ─────────
const PLACEHOLDER_NODES = new Set(['QUEST','TBD','TODO','UNKNOWN','NONE','XXX','PLACEHOLDER']);

// ── Logging ──────────────────────────────────────────────────────────────────
const LOG_FILE       = path.join(ROOT, 'build', 'milepoints', 'wbapi-server.log');
const ERROR_FILE     = path.join(ROOT, 'build', 'milepoints', 'wbapi-server.error');
const SPEAK_LOG_FILE = path.join(ROOT, 'build', 'milepoints', 'npc-speak.log');
// build/ is generated, so a fresh clone has no milepoints dir and the stream would
// ENOENT before the server ever listens.
try { fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true }); } catch (_) {}
const logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });

function writeError(msg, detail) {
  const ts = new Date().toISOString();
  const body = `${ts}  ${msg}${detail ? '\n' + detail : ''}\n`;
  try { fs.writeFileSync(ERROR_FILE, body); } catch (_) {}
  console.error(`[wbapi-server] ERROR: ${msg}`);
  logStream.write(`${ts} [ERROR   ] ${msg}${detail ? '\n' + detail : ''}\n`);
}
function clearError() {
  try { if (fs.existsSync(ERROR_FILE)) fs.unlinkSync(ERROR_FILE); } catch (_) {}
}

const C = {
  reset:  '\x1b[0m',  bold:    '\x1b[1m',  dim:     '\x1b[2m',
  cyan:   '\x1b[36m', green:   '\x1b[32m', yellow:  '\x1b[33m',
  red:    '\x1b[31m', blue:    '\x1b[34m', magenta: '\x1b[35m',
  white:  '\x1b[37m', orange:  '\x1b[38;5;214m',
};

// Per-request timing
let _t0 = 0;

// Method colors for the header line
const METHOD_C = { GET:C.green, POST:C.blue, PUT:C.yellow, DELETE:C.red, OPTIONS:C.dim };

function _ts() { return new Date().toISOString().slice(0, 23).replace('T', ' '); }

// ── log() — for startup / load / error events (not per-request) ─────────────
function log(level, msg, data) {
  const ts = _ts();
  const levelColors = {
    INFO:  C.blue   + '[INFO]    ' + C.reset,
    ERROR: C.red    + '[ERROR]   ' + C.reset,
    LOAD:  C.magenta+ '[LOAD]    ' + C.reset,
  };
  // In debug/trace (VERBOSE=true): all levels go to console for log↔console parity.
  // In fast mode: LOGIC and REQUEST are file-only to reduce noise.
  const dataStr = data !== undefined ? ' ' + (typeof data === 'string' ? data : JSON.stringify(data)) : '';
  if (VERBOSE || (level !== 'LOGIC' && level !== 'REQUEST')) {
    const prefix = levelColors[level] || `${C.dim}[${level}]${C.reset}`;
    console.log(`${C.dim}${ts}${C.reset} ${prefix} ${msg}${dataStr}`);
  }
  logStream.write(`${ts} [${level.padEnd(8)}] ${msg}${dataStr}\n`);
}

// ── logReq() — prints the ┌─ request breadcrumb header ──────────────────────
function logReq(method, pathname, queryStr) {
  _t0 = Date.now();
  const ts   = _ts();
  const mc   = METHOD_C[method] || C.white;
  const qs   = queryStr ? `${C.dim}?${queryStr}${C.reset}` : '';
  const path = pathname.replace(/^\/api\//, '');
  console.log(`\n${C.dim}${ts}${C.reset}  ${C.bold}${mc}${method.padEnd(6)}${C.reset}  ${C.cyan}${path}${C.reset}${qs}`);
  logStream.write(`\n${ts}  ${method.padEnd(6)}  ${path}${queryStr ? '?'+queryStr : ''}\n`);
}

// ── logRow() — prints a ├─ detail line under the current request ─────────────
function logRow(label, value) {
  const lbl = value !== undefined ? `${C.dim}${label}:${C.reset} ` : '';
  const val = value !== undefined ? String(value) : String(label);
  console.log(`  ${C.dim}├─${C.reset}  ${lbl}${val}`);
  logStream.write(`  ├─  ${value !== undefined ? label + ': ' : ''}${val}\n`);
}

// ── logResponse() — the └─ closing line with elapsed time ───────────────────
function logResponse(_method, _url, status, summary) {
  const elapsed = Date.now() - _t0;
  const col = status < 300 ? C.green : status < 500 ? C.yellow : C.red;
  const timeStr = elapsed < 10 ? `${elapsed}ms` : elapsed < 100 ? `${C.yellow}${elapsed}ms${C.reset}` : `${C.red}${elapsed}ms${C.reset}`;
  console.log(`  ${C.dim}└─${C.reset}  ${col}${C.bold}${status}${C.reset}  ${summary}  ${C.dim}[${timeStr}${C.dim}]${C.reset}`);
  logStream.write(`  └─  ${status}  ${summary}  [${elapsed}ms]\n`);
}

// ── logTrace() — ultra-verbose algorithm decision trace ──────────────────────
// Shows input→decision→output for every significant processing step.
// Always written to log file; also to terminal when TRACE=true.
function logTrace(op, detail) {
  const line = `  ·· [TRACE] ${op}: ${detail}`;
  logStream.write(line + '\n');
  if (TRACE) console.log(`  ${C.dim}··${C.reset} ${C.dim}[TRACE]${C.reset} ${op}${detail ? ': ' + detail : ''}`);
}

// ── logBody() — pretty-print JSON body; always to file, console only in verbose
function logBody(direction, obj) {
  const label = direction === 'in' ? '→ body' : '← resp';
  const lines  = JSON.stringify(obj, null, 2).split('\n');
  const clipped = lines.length > 40;
  const fileLines = clipped ? [...lines.slice(0, 40), `  … ${lines.length - 40} more lines`] : lines;

  // Always write to log file (strip ANSI)
  logStream.write(`  │  ${label}\n`);
  for (const l of fileLines) logStream.write(`  │  ${l}\n`);

  // Console only in verbose mode
  if (!VERBOSE) return;
  const arrow = direction === 'in' ? `${C.blue}→ body${C.reset}` : `${C.green}← resp${C.reset}`;
  console.log(`  ${C.dim}│${C.reset}  ${arrow}`);
  for (const l of lines.slice(0, 40))
    console.log(`  ${C.dim}│${C.reset}  ${C.dim}${l}${C.reset}`);
  if (clipped)
    console.log(`  ${C.dim}│  … ${lines.length - 40} more lines${C.reset}`);
}

// ── sample() — first N items joined, with "+M more" suffix ──────────────────
function sample(arr, n = 4) {
  if (!arr || arr.length === 0) return '(none)';
  const shown = arr.slice(0, n).map(x => (typeof x === 'object' ? (x.id || x.key || x.code || x.name || JSON.stringify(x)) : String(x)));
  return arr.length > n ? shown.join(' · ') + `  ${C.dim}+${arr.length - n} more${C.reset}` : shown.join(' · ');
}

// ── Load ────────────────────────────────────────────────────────────────────
// §DX-02aa — CONTRIBUTING Hazard #1, enforced rather than taught. The server holds the
// whole file text from the moment it loaded it and rewrites all of it on every data write,
// so a write issued from a server that predates a hand-edit restores the pre-edit bytes
// with no error. The fs.watch auto-reload narrows the window to its 200 ms debounce; it
// does not close it, and a missed watch event reopens it entirely.
//
// The digest is taken of WBAPI._rawSrc at the moments it is known to equal the file:
// straight after a load, and straight after a save, since WBAPI.save() writes _rawSrc
// verbatim. Hashing the held text rather than re-reading the file costs no I/O on those
// paths — which matters, because the MUD harness starts 44 servers in one run — and is
// the stricter question: it compares disk against what the server actually parsed.
// Refreshed by reload(), which is also what the fs.watch auto-reload calls, so an edit
// the server has already caught up with is not a conflict.
let _sourceDigest = null;
const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
function digestOnDisk() {
  try { return sha1(fs.readFileSync(GAME_FILE)); }
  catch { return null; }
}
function refreshSourceDigest() { _sourceDigest = WBAPI._rawSrc ? sha1(WBAPI._rawSrc) : null; }

function reload() {
  if (!fs.existsSync(GAME_FILE))
    throw new Error(`Game file not found: ${GAME_FILE}`);
  WBAPI.load(GAME_FILE);
  const stats = {
    nodes:    Object.keys(WBAPI.nodeMap).length,
    quests:   Object.keys(WBAPI.questDb).length,
    monsters: Object.keys(WBAPI.monsterPool).length,
    npcs:     Object.keys(WBAPI.birkaNpcs).length,
    terrains: Object.keys(WBAPI.worldDb).length,
  };
  refreshSourceDigest();
  log('LOAD', `Loaded ${path.basename(GAME_FILE)}`, stats);
}
reload();

// §CELL-06: cardinal grid offsets — index order: N,S,E,W (matches DIR_NAMES below)
const MOVES4    = [[-1,0],[1,0],[0,1],[0,-1]];
const DIR_NAMES = ['N','S','E','W'];

// §CELL-06: "r,c" → node code reverse lookup (module-level; promoted from §CELL-02 audit scope)
function buildCellGrid(nm, coords) {
  const g = {};
  for (const code of Object.keys(nm)) {
    const coord = coords[code] || { r: nm[code].r, c: nm[code].c };
    // §WALK-2: first-wins (not last-wins) so the primary at a collided 1° cell
    // matches the client's CELL_GRID[key][0] and the mover's locale grid.
    if (coord && coord.r != null && coord.c != null && g[`${coord.r},${coord.c}`] === undefined)
      g[`${coord.r},${coord.c}`] = code;
  }
  return g;
}

// Each occupied cell with its heat: how many of its four neighbour cells are occupied.
function gridHeatCells(nm, cg) {
  const cells = [];
  for (const [key, code] of Object.entries(cg)) {
    const [r, c] = key.split(',').map(Number);
    let heat = 0;
    for (const [dr, dc] of MOVES4) if (cg[`${r+dr},${c+dc}`]) heat++;
    cells.push({ r, c, code, terrain: nm[code]?.name || null, heat });
  }
  return cells.sort((a, b) => a.r - b.r || a.c - b.c);
}

// Cached wrapper — rebuilds only when WBAPI.nodeMap or nodeCoords reference changes (i.e. after reload)
let _cgCacheNm = null, _cgCacheCoords = null, _cgCache = null;
function getCellGrid() {
  const nm = WBAPI.nodeMap, coords = WBAPI.nodeCoords;
  if (nm !== _cgCacheNm || coords !== _cgCacheCoords) {
    _cgCacheNm = nm; _cgCacheCoords = coords;
    _cgCache = buildCellGrid(nm, coords);
  }
  return _cgCache;
}

// The code in each of a node's four neighbour cells, or null — "what is next to this place".
function cellNeighbours(code) {
  const cell = cellOf(WBAPI, code), cg = getCellGrid(), out = {};
  if (cell) for (const [d, dr, dc] of [['N',-1,0],['S',1,0],['E',0,1],['W',0,-1]]) out[d] = cg[`${cell.r+dr},${cell.c+dc}`] || null;
  return out;
}

// N/S/E/W and diagonal link fields still on a node. §CELL-01 stripped them all, and
// /api/audit/map reports the count so one that reappears is seen.
function linkFieldCount(nm) {
  let n = 0;
  for (const node of Object.values(nm || {}))
    for (const d of ['N','S','E','W','NW','NE','SW','SE']) if (node && node[d] != null) n++;
  return n;
}

// ── §WALK-2 — server geo-grid for the shared mover kernel (mover.js) ──────────
// The kernel needs a locale-list grid (first-wins primary, matching the client's
// CELL_GRID) and the IMPASSABLE set. Both are cached and rebuild on reload.

// IMPASSABLE_CELLS parsed from the game's SEA_RUNS literal — the same set the
// client builds at load (play.html). Closes the latent bug where the
// server move ignored sea cells (lab report §8). Cached by raw-source reference.
let _seaCacheSrc = null, _seaCache = null;
function getImpassable() {
  const src = WBAPI._rawSrc || '';
  if (src !== _seaCacheSrc) {
    _seaCacheSrc = src;
    const set = new Set();
    const m = src.match(/const\s+SEA_RUNS\s*=\s*(\{[\s\S]*?\});/);
    if (m) {
      let runs = null;
      try { runs = (new Function('return ' + m[1]))(); } catch { runs = null; }  // trusted local source
      if (runs) for (const r of Object.keys(runs))
        for (const [a, b] of runs[r]) for (let c = a; c <= b; c++) set.add(`${r},${c}`);
    }
    _seaCache = set;
  }
  return _seaCache;
}

// The land a player can walk from (r0,c0): 4-connected, sea impassable, longitude wraps,
// latitude clamps — the passability the mover walks (§WALK-3).
const WALK_ROWS = 90, WALK_COLS = 360;
function landPassable(r, c) { return r >= 0 && r < WALK_ROWS && !getImpassable().has(`${r},${c}`); }
function landFloodCells(r0, c0) {
  const seen = new Set();
  if (!landPassable(r0, c0)) return seen;
  seen.add(`${r0},${c0}`);
  const stack = [[r0, c0]];
  while (stack.length) {
    const [r, c] = stack.pop();
    for (const [dr, dc] of MOVES4) {
      const nr = r + dr, nc = ((c + dc) % WALK_COLS + WALK_COLS) % WALK_COLS;
      const k = `${nr},${nc}`;
      if (seen.has(k) || !landPassable(nr, nc)) continue;
      seen.add(k); stack.push([nr, nc]);
    }
  }
  return seen;
}

// First-wins locale-list grid: "r,c" → [code,…] in NODE_MAP key order (so the
// primary, list[0], matches the client's CELL_GRID at collided 1° cells).
let _lgCacheNm = null, _lgCacheCoords = null, _lgCache = null;
function getLocaleGrid() {
  const nm = WBAPI.nodeMap, coords = WBAPI.nodeCoords;
  if (nm !== _lgCacheNm || coords !== _lgCacheCoords) {
    _lgCacheNm = nm; _lgCacheCoords = coords;
    const g = {};
    for (const code of Object.keys(nm)) {
      const coord = coords[code] || { r: nm[code].r, c: nm[code].c };
      if (coord && coord.r != null && coord.c != null)
        (g[`${coord.r},${coord.c}`] ??= []).push(code);
    }
    _lgCache = g;
  }
  return _lgCache;
}

// §WALK-5 Inc 1 — SEA_LANES parsed from the game's `new Set([...])` literal (the
// same set the client builds at load). Sea-lane cells are passable carved channels
// that _inferTerrain renders as 'ocean'. Cached by raw-source reference.
let _laneCacheSrc = null, _laneCache = null;
function getSeaLanes() {
  const src = WBAPI._rawSrc || '';
  if (src !== _laneCacheSrc) {
    _laneCacheSrc = src;
    let set = new Set();
    const m = src.match(/const\s+SEA_LANES\s*=\s*new Set\(\s*(\[[\s\S]*?\])\s*\)\s*;/);
    if (m) { try { set = new Set((new Function('return ' + m[1]))()); } catch { set = new Set(); } }  // trusted local source
    _laneCache = set;
  }
  return _laneCache;
}

// §NAV-01b — ROAD_RUNS parsed from the game's generated RLE literal (same shape as
// SEA_RUNS). Road cells infer 'road' (encounter rate 0) on both client and server;
// scripts/check-terrain-parity.js asserts the parse round-trips. Cached by source ref.
let _roadCacheSrc = null, _roadCache = null;
function getRoadCells() {
  const src = WBAPI._rawSrc || '';
  if (src !== _roadCacheSrc) {
    _roadCacheSrc = src;
    const set = new Set();
    const m = src.match(/const\s+ROAD_RUNS\s*=\s*(\{[\s\S]*?\});/);
    if (m) {
      try {
        const runs = (new Function('return ' + m[1]))();  // trusted local source
        for (const [r, rr] of Object.entries(runs))
          for (const [a, b] of rr) for (let c = a; c <= b; c++) set.add(`${r},${c}`);
      } catch { /* leave empty */ }
    }
    _roadCache = set;
  }
  return _roadCache;
}

// §NAV-01h — intersection/T-junction census over the parsed road set: a road
// cell with ≥3 neighbours in road∪settlement (same rule as build-roads.js).
// Grid topology: 90 rows clamp, 360 cols wrap (kernel topology).
function roadJunctionCount() {
  const roads = getRoadCells(), grid = getCellGrid();
  let n = 0;
  for (const k of roads) {
    const ci = k.indexOf(','), r = +k.slice(0, ci), c = +k.slice(ci + 1);
    const nb = [`${r},${(c + 1) % 360}`, `${r},${(c + 359) % 360}`];
    if (r > 0)  nb.push(`${r - 1},${c}`);
    if (r < 89) nb.push(`${r + 1},${c}`);
    let deg = 0;
    for (const kk of nb) if (roads.has(kk) || grid[kk] !== undefined) deg++;
    if (deg >= 3) n++;
  }
  return n;
}

// §WALK-5 Inc 1 — TERRAIN_ENCOUNTER_RATE parsed from the game literal (a flat
// numeric table with a `_default`). The server keeps no copy of its own so it
// cannot drift; scripts/check-terrain-parity.js asserts the parse round-trips.
let _rateCacheSrc = null, _rateCache = null;
function getEncounterRateTable() {
  const src = WBAPI._rawSrc || '';
  if (src !== _rateCacheSrc) {
    _rateCacheSrc = src;
    let tbl = { _default: 0.15 };
    const m = src.match(/const\s+TERRAIN_ENCOUNTER_RATE\s*=\s*(\{[\s\S]*?\});/);
    if (m) { try { tbl = (new Function('return ' + m[1]))(); } catch { tbl = { _default: 0.15 }; } }  // trusted local source
    _rateCache = tbl;
  }
  return _rateCache;
}

// §WALK-5 Inc 1 — server-side terrain inference, mirrors the client _inferTerrain
// (play.html): a sea-lane cell is 'ocean'; otherwise the majority terrain
// among the 4 orthogonal PRIMARY neighbours (NODE_MAP[code].name), strict-> tie-break
// so the first terrain seen in N,S,E,W order wins ties; no named neighbour →
// 'midlands'. Same neighbour order (MOVES4) + tie-break as the client for parity.
function terrainAt(r, c) {
  if (getSeaLanes().has(`${r},${c}`)) return 'ocean';
  if (getRoadCells().has(`${r},${c}`)) return 'road';   // §NAV-01b
  const lg = getLocaleGrid(), nm = WBAPI.nodeMap;
  const names = [];
  for (const [dr, dc] of MOVES4) {
    const codes = lg[`${r + dr},${c + dc}`];
    const name = codes && codes.length ? (nm[codes[0]] && nm[codes[0]].name) : null;  // primary only (= client cellCode)
    if (name) names.push(name);
  }
  if (!names.length) return 'midlands';
  const freq = {};
  let best = 'midlands', bestN = 0;
  for (const t of names) { freq[t] = (freq[t] || 0) + 1; if (freq[t] > bestN) { bestN = freq[t]; best = t; } }
  return best;
}

// Read-only world snapshot handed to Mover.move(). §WALK-5 Inc 1 wires terrainAt +
// encounterRate so the kernel populates encounter.{eligible,baseRate} on empty cells
// (the per-session roll that reads it lands in §WALK-5 Inc 2). There is no ferry
// data: §WALK-5-FU removed the inert kernel ferry-edge hook, since §WALK-1.5 carries
// every water crossing as a SEA_LANES land bridge (a passable cell), not a ferry edge.
function getMoverWorld() {
  const lg = getLocaleGrid(), imp = getImpassable(), rates = getEncounterRateTable();
  return {
    proj: { ROWS: 90, COLS: 360 },   // §2.1 equirectangular 1° (matches client GEO_PROJ)
    impassable: imp,
    cellCodes: (r, c) => lg[`${r},${c}`] || [],
    terrainAt,
    encounterRate: (key) => rates[key] ?? rates._default,
  };
}

// §NAV-01f — room world: the mover world plus the lookups describeCell needs.
// Mirrors the client _roomWorld() (play.html) field-for-field — same
// fallbacks, same label sources — so the server's room text is byte-equal to
// the client's for the same cell (asserted by mud-harness section [M]).
function getRoomWorld() {
  const w = getMoverWorld();
  w.roadCells = getRoadCells();
  w.laneCells = getSeaLanes();
  w.nodeLabel = (code) => (WBAPI.nodeMap[code] && WBAPI.nodeMap[code].label) || code;
  w.terrainInfo = (key) => {
    const t = WBAPI.worldDb[key] || WBAPI.worldDb.midlands;
    return { label: (t && t.label) || key, icon: (t && t.icon) || '·' };
  };
  return w;
}

// ── §WALK-5 Inc 2: per-session instanced encounter resolution ────────────────
// Each session carries its own RNG stream (s.rngState), so an encounter roll reads
// and writes ONLY s.* — never cell or other-session state. Instancing is therefore
// structural: client A's fight can never appear in B's trace, and a deterministic
// seed makes the whole trace replayable in the §WALK-5 harness.

// mulberry32 — tiny deterministic PRNG; advances s.rngState, returns [0,1).
function seededNext(s) {
  let t = (s.rngState = (s.rngState + 0x6D2B79F5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// Flat tier weights = _notorietyWeights at base notoriety (n≤5, i.e. a fresh level-1
// player). The MUD session tracks no progression, so weights don't scale with
// notoriety the way the SP client's _weightedMonsterPick does — a known SP/MP
// divergence logged in lab-report-walk5-mud-harness.md §4.3.
const BASE_TIER_WEIGHTS = { trivial: 40, easy: 35, medium: 20, hard: 4, deadly: 1 };

// Mirrors the client _weightedMonsterPick (tier-weighted draw, midlands fallback)
// but flat-weighted and driven by the session RNG instead of Math.random.
function pickMonster(terrain, s) {
  let pool = WBAPI.monsters.byTerrain(terrain);
  if (!pool || !pool.length) pool = WBAPI.monsters.byTerrain('midlands') || [];
  const weighted = [];
  for (const m of pool) {
    const w = BASE_TIER_WEIGHTS[m.tier] || 10;
    for (let i = 0; i < w; i++) weighted.push(m);
  }
  if (!weighted.length) return null;
  const m = weighted[Math.floor(seededNext(s) * weighted.length)];
  return { key: m.key, name: m.name, tier: m.tier };
}

// ═══════════════════════════════════════════════════════════════════════════
// Connection enrichment — every GET returns entity + connections + _meta
// ═══════════════════════════════════════════════════════════════════════════
function nodeConnections(key) {
  const node = WBAPI.nodeMap[key]; if (!node) return null;
  const deps = WBAPI._deps.node(key);
  const quests = WBAPI.quests.byNode(key);
  const npcs   = WBAPI.npcs.byNode(key);
  return {
    entity: { ...node, id: key },
    connections: {
      terrain:     node.name || null,
      monsters:    node.name ? WBAPI.monsters.byTerrain(node.name).map(m => ({ key:m.key, name:m.name, tier:m.tier })) : [],
      quests:      quests.map(q => ({ id:q.id, title:q.title, type:q.type })),
      npcs:        npcs.map(n => ({ key:n.key, name:n.name })),
      derived_exits: (function() {
        const coord = WBAPI.nodeCoords[key]; if (!coord) return {};
        const cg = getCellGrid();
        const result = {};
        for (let i = 0; i < DIR_NAMES.length; i++) {
          const nb = cg[`${coord.r+MOVES4[i][0]},${coord.c+MOVES4[i][1]}`];
          if (nb) result[DIR_NAMES[i]] = nb;
        }
        return result;
      }()),
    },
    _meta: {
      canDelete:  deps.quests.length === 0 && deps.npcs.length === 0,
      blockedBy:  (deps.quests.length || deps.npcs.length) ? deps : null,
    },
  };
}

function questConnections(key) {
  const quest = WBAPI.questDb[key]; if (!quest) return null;
  const chain = WBAPI.quests.chain(key);
  const deps  = WBAPI._deps.quest(key);
  return {
    entity: { ...quest, id: key },
    connections: {
      activateNode: quest.activateNode ? { code:quest.activateNode, label:WBAPI.nodeMap[quest.activateNode]?.label } : null,
      waypointNode: quest.waypointNode ? { code:quest.waypointNode, label:WBAPI.nodeMap[quest.waypointNode]?.label } : null,
      npc:          quest.npc ? WBAPI.npcs.get(quest.npc) : null,
      arc:          key.replace(/_\d+$/, ''),
      upstream:     chain.upstream.map(id => ({ id, title:WBAPI.questDb[id]?.title })),
      downstream:   chain.downstream.map(id => ({ id, title:WBAPI.questDb[id]?.title })),
    },
    _meta: {
      canDelete:  deps.downstream.length === 0,
      blockedBy:  deps.downstream.length ? deps : null,
    },
  };
}

function monsterConnections(key) {
  const monster = WBAPI.monsterPool[key]; if (!monster) return null;
  const deps    = WBAPI._deps.monster(key);
  return {
    entity: { ...monster, key },
    connections: {
      terrains: (WBAPI._monsterToTerrains[key] || []).map(tk => ({
        key:   tk,
        label: WBAPI.worldDb[tk]?.label || tk,
        nodes: Object.entries(WBAPI.nodeMap)
          .filter(([,n]) => n.name === tk)
          .map(([code, n]) => ({ code, label:n.label })),
      })),
      drop: WBAPI.monsterDrops[key] || null,
    },
    _meta: {
      canDelete:  deps.terrains.length === 0,
      blockedBy:  deps.terrains.length ? deps : null,
    },
  };
}

function npcConnections(key) {
  const npc  = WBAPI.birkaNpcs[key]; if (!npc) return null;
  const deps = WBAPI._deps.npc(key);
  const nodeData = WBAPI.nodeMap[npc.node] || null;
  const questRefs = WBAPI.quests.all().filter(q => q.npc === key || q.npc === npc.name);
  return {
    entity: { ...npc, key },
    connections: {
      node:    nodeData ? { code:npc.node, label:nodeData.label, terrain:nodeData.name } : null,
      quests:  questRefs.map(q => ({ id:q.id, title:q.title, type:q.type,
        activateNode:q.activateNode, waypointNode:q.waypointNode })),
      nearbyNpcs: WBAPI.npcs.byNode(npc.node).filter(n => n.key !== key).map(n => ({ key:n.key, name:n.name })),
    },
    _meta: {
      canDelete:  deps.quests.length === 0,
      blockedBy:  deps.quests.length ? deps : null,
    },
  };
}

function locationConnections(key) {
  const k = WBAPI._findKey(WBAPI.nodeMap, key); if (!k) return null;
  return WBAPI.location.get(k);
}

// ── Connection dispatcher ────────────────────────────────────────────────────
const CONNECT = { node:nodeConnections, quest:questConnections, monster:monsterConnections, npc:npcConnections };

// ═══════════════════════════════════════════════════════════════════════════
// Schema — canonical field reference derived from play.html
// ═══════════════════════════════════════════════════════════════════════════
const SCHEMAS = {
  _version: '1.0',
  _source: 'play.html',
  _anchors: {
    MONSTER_POOL:  '// ◆◆◆ WORLDBUILDER:MONSTER_POOL:START ◆◆◆',
    MONSTER_DROPS: '// ◆◆◆ WORLDBUILDER:MONSTER_DROPS:START ◆◆◆',
    WORLD_DB:      '// ◆◆◆ WORLDBUILDER:WORLD_DB:START ◆◆◆',
    NODE_MAP:      '// ◆◆◆ WORLDBUILDER:NODE_MAP:START ◆◆◆',
    NODE_COORDS:   '// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆',
    QUEST_DB:      '// ◆◆◆ WORLDBUILDER:QUEST_DB:START ◆◆◆',
    BIRKA_NPC:     '// ◆◆◆ WORLDBUILDER:BIRKA_NPC:START ◆◆◆',
  },
  monster: {
    _section: 'MONSTER_POOL',
    _description: 'Combat opponents. Every entry in MONSTER_POOL is a potential encounter. Referenced by WORLD_DB terrain .monsters arrays.',
    fields: {
      key:       { type:'string',   required:true,  editable:false, note:'Internal key — matches the MONSTER_POOL property name. Never change this key directly; use fork+swap for terrain variants.' },
      name:      { type:'string',   required:true,  editable:true,  note:'Display name shown in combat and bestiary. Changing name is safe globally; key is unchanged.' },
      ac:        { type:'number',   required:true,  editable:true,  note:'Armor Class. Determines attack roll needed to hit. Typical range: 5–22.' },
      hp:        { type:'number',   required:true,  editable:true,  note:'Hit Points. Monster health pool. Typical ranges: trivial 4–10, easy 10–30, medium 20–80, hard 50–180, deadly 100–600.' },
      atk:       { type:'number',   required:true,  editable:true,  note:'Attack bonus. Added to d20 roll to hit player. Typical range: 0–17.' },
      dmgDie:    { type:'number',   required:true,  editable:true,  note:'Damage die size. Common values: 3, 4, 6, 8, 10, 12. Formula: dmgCount·d(dmgDie) + dmgFlat.' },
      dmgCount:  { type:'number',   required:true,  editable:true,  note:'Number of damage dice rolled per attack. Usually 1–4.' },
      dmgFlat:   { type:'number',   required:true,  editable:true,  note:'Flat damage bonus added after dice roll. Can be 0.' },
      tier:      { type:'string',   required:true,  editable:true,  values:['trivial','easy','medium','hard','deadly'],
                   note:'Difficulty tier. Controls encounter scaling, XP recommendations, and UI badge color.' },
      voidTainted:{type:'boolean',  required:false, editable:true,  note:'Read by the enemy-AI Void classifier; when absent the classifier falls back to a name match. Carried by 3 monsters (§DX-02iy).' },
    },
    related: {
      drop: { section:'MONSTER_DROPS', type:'object', note:'Trophy drop. {icon:string, name:string, sell:number(gp)}. Separate from MONSTER_POOL for cleaner editing.' },
    },
  },
  terrain: {
    _section: 'WORLD_DB',
    _description: 'Terrain types. Define which monsters appear where. Nodes point to terrain via node.name field.',
    fields: {
      label:            { type:'string',  required:true,  editable:true,  note:'Display name shown in game UI and worldbuilder sidebar.' },
      icon:             { type:'string',  required:true,  editable:true,  note:'Emoji icon used in UI. One character.' },
      monsters:         { type:'array',   required:true,  editable:false, note:'Array of P.monsterKey references. Populated via worlds.swapMonster() to avoid breaking P.proxy refs.' },
      isEpicBattleground:{ type:'boolean',required:false, editable:false, note:'If true, monster array is unused — boss loaded from EPIC_BOSS_POOL instead.' },
    },
  },
  node: {
    _section: 'NODE_MAP',
    _description: 'World map nodes. Each node is a location the player can visit. Adjacency is coordinate proximity through CELL_GRID (§CELL-01), not the N/S/E/W fields below.',
    fields: {
      code:     { type:'string',  required:true,  editable:false, note:'Node code (BK, LHR, etc.). 2–3 characters. Use MOVE to rename.' },
      num:      { type:'number',  required:true,  editable:false, note:'Sequential number for map ordering. Assigned at creation.' },
      name:     { type:'string',  required:true,  editable:true,  note:'Terrain key. Must match a WORLD_DB key. This is what the game uses to look up which monsters appear here.' },
      label:    { type:'string',  required:true,  editable:true,  note:'Display name shown on the map and in game dialogue.' },
      act:      { type:'number',  required:true,  editable:true,  note:'Story act (1–7). Controls which nodes are visible as the player progresses.' },
      text:     { type:'string',  required:false, editable:true,  note:'Location description text shown when arriving. Flavour prose.' },
      npc:      { type:'string',  required:false, editable:true,  note:'Inline NPC display name at this node. For full NPC profiles, see BIRKA_NPC.' },
      battle:   { type:'object',  required:false, editable:false, note:'Fixed encounter. {label:string, key:monsterKey, count:number}. null = random encounter pool instead.' },
      loot:     { type:'string',  required:false, editable:true,  note:'Loot text shown on encounter completion.' },
      sleep:    { type:'boolean', required:false, editable:true,  note:'If true, player can rest here to restore HP.' },
      sleepCost:{ type:'number',  required:false, editable:true,  note:'Gold cost to sleep. Only present when sleep:true.' },
      textVariants:{type:'array', required:false, editable:true,  note:'[{flag,text}] — the first entry whose S_story flag is set replaces `text` on arrival.' },
      isEpicBattleground:{type:'boolean',required:false,editable:true, note:'Epic battleground: the encounter is EPIC_BOSS_POOL[bossKey], not the terrain roster.' },
      bossKey:  { type:'string',  required:false, editable:true,  note:'EPIC_BOSS_POOL key loaded when isEpicBattleground is true.' },
      board:    { type:'boolean', required:false, editable:true,  note:"Forces or forbids a Warrant's Board here; absent, `_boardHost` falls back to `sleep`." },
      isFishingLake:{type:'boolean',required:false,editable:true, note:'Offers the fishing card at this node.' },
      finalBattle:{type:'object', required:false, editable:true,  note:'{minLevel, minShards} — the entry requirement for the final encounter.' },
      N:        { type:'string',  required:false, editable:true,  classified:'written-not-carried',
                  note:'Retired as a node field by §CELL-01 — 0 of 416 nodes carry it and nothing reads it; adjacency is CELL_GRID. Still WRITTEN by the graph endpoints (connect, spawn-junction, cluster-bridge), which is why it is classified rather than removed (§DX-02kv).' },
      S:        { type:'string',  required:false, editable:true,  classified:'written-not-carried', note:'See N.' },
      E:        { type:'string',  required:false, editable:true,  classified:'written-not-carried', note:'See N.' },
      W:        { type:'string',  required:false, editable:true,  classified:'written-not-carried', note:'See N.' },
    },
    coordinates: { section:'NODE_COORDS', note:'Canvas x/y stored separately in NODE_COORDS. Updated by the map canvas UI.' },
  },
  quest: {
    _section: 'QUEST_DB',
    _description: 'Quest database (UQF-1.0). Declarative gate/bits/completion/onComplete are JSON — fully editable via API. The legacy activateCond function body is preserved as raw JS (escape hatch, not editable); completeFn/onPass/onFail roots are RETIRED (§ARCH-01 W7d).',
    fields: {
      title:       { type:'string',  required:true,  editable:true,  note:'Display title shown in quest log.' },
      type:        { type:'string',  required:true,  editable:true,
                     values:['skill_check','side','combat','delivery','epic','escort','hybrid','main','dialogue'],
                     note:'Quest type. main: gated by story flags. skill_check: DC roll. epic: dungeon boss chain. combat: direct battle. delivery: a hand-over beat, resolved by its bits. escort: move NPC. dialogue: NPC conversation. hybrid: mixed mechanic. Every type the corpus carries; the audits read this list. mission_bit is a bit kind, never a quest type.' },
      id:          { type:'string',  required:true,  editable:false, note:'Quest id — matches the QUEST_DB property name. Carried by all 2,853.' },
      desc:        { type:'string',  required:false, editable:true,  note:'Mission description shown in the quest log. Carried by 2,806.' },
      hint:        { type:'string',  required:false, editable:true,  note:'Intro/hook text shown when quest becomes available.' },
      passText:    { type:'string',  required:false, editable:true,  note:'Success outcome text shown on quest completion.' },
      failText:    { type:'string',  required:false, editable:true,  note:'Failure outcome text.' },
      disposition: { type:'string',  required:false, editable:true,  note:'Contextual quote, often from an NPC.' },
      npc:         { type:'string',  required:false, editable:true,  note:'NPC key who gives or is involved in this quest.' },
      activateNode:{ type:'string',  required:false, editable:true,  note:'Node code where quest first becomes available.' },
      waypointNode:{ type:'string',  required:false, editable:true,  note:'Node code where quest objective is located.' },
      xpAward:     { type:'number',  required:false, editable:true,  note:'XP granted on completion.' },
      reward:      { type:'number',  required:false, editable:true,  note:'Gold reward on completion.' },
      schema:      { type:'string',  required:false, editable:true,  note:"'UQF-1.0' — quests without it have NO completion path post-W7d (only the deliberate math/blq holdouts)." },
      gate:        { type:'object',  required:false, editable:true,  note:'UQF activation gate (JSON): flags/flagsAny/notFlags/flagEquals/nodes/questsDone/questsAttempted/favorMin/battles/notBattles/shardsMin/restedAtMin/sleptAt/flagsPath/countMin. {} = always listed.' },
      bits:        { type:'array',   required:false, editable:true,  note:'UQF mission bits (JSON). skill_check quests carry [{kind:"skill_check",stat,skill?,dc,onPass:[…],onFail:[…]}] — resolved via the roll card.' },
      completion:  { type:'object',  required:false, editable:true,  note:'UQF completion gate (JSON): flags/flagsAny/notFlags/items/itemsAll/itemsMinAny/battles/questsComplete/atNode/flagsPath/countMin. Required for a side quest to ever complete.' },
      onComplete:  { type:'array',   required:false, editable:true,  note:'UQF completion bit chain (JSON array): reward/narrative/flag_write/mission_bit/favor/unlock/… executed once when the completion gate passes.' },
      vignetteText:{ type:'string',  required:false, editable:true,  note:'Board vignette prose; falls back to `hint` when absent. Carried by 94.' },
      vignetteTextAlt:{type:'string',required:false, editable:true,  note:'Alternate vignette shown when the quest has already been failed once. Carried by 1.' },
      rumor:       { type:'string',  required:false, editable:true,  note:"Authored Warrant's Board hook; absent, the board synthesizes one from the destination terrain. Carried by 25." },
      boardExempt: { type:'boolean', required:false, editable:true,  note:"True keeps a personal or arc-scripted quest off the Warrant's Board entirely (§VM-01-G3). Carried by 3." },
      retryable:   { type:'boolean', required:false, editable:true,  note:'A failed attempt may be retried after the retry gate elapses. Carried by 121.' },
      retryGateDays:{type:'number',  required:false, editable:true,  note:'Days after a failed attempt before a retryable quest is offered again; defaults to 1. Carried by 21.' },
      onActivate:  { type:'object',  required:false, editable:true,  note:'{msg, delayMs?} — a story message posted when the quest activates. Carried by 20.' },
      itemChain:   { type:'array',   required:false, editable:true,  note:'[{action,name,icon,…}] grant/take item steps run by the item-chain resolver (§EDITOR-01-D). Carried by 27.' },
      killGoals:   { type:'array',   required:false, editable:true,  note:'[{key,need,label}] per-monster kill targets rendered as quest progress. Carried by 11.' },
      killCounter: { type:'string',  required:false, editable:true,  note:'S_story counter name the killGoals progress is read from; defaults to catKills. Carried by 6.' },
      activateCond:{ type:'function',required:false, editable:false, note:'Legacy JS gate () => bool — still evaluated, but prefer gate:{…}. Not editable via API — edit in source. Carried by 30.' },
    },
  },
  fish: {
    _section: 'FISH_DB',
    _description: 'Yugurt Lake fish pool — FISH_POOL (ranks 1–20, day) and NIGHT_FISH_POOL (ranks 6–14, nocturnal). Each entry is a combatable creature that drops a MONSTER_DROPS entry matching its key.',
    fields: {
      key:    { type:'string', required:true,  editable:false, note:'Fish key. Matches MONSTER_POOL and MONSTER_DROPS key. Format: fish_01–fish_20 (day) or night_01–night_05 (night).' },
      rank:   { type:'number', required:true,  editable:true,  note:'Rank 1–20. Controls which size tier can catch this fish. Higher rank = harder fight + more valuable drop.' },
      name:   { type:'string', required:true,  editable:true,  note:'Display name shown during fishing reveal.' },
      desc:   { type:'string', required:false, editable:true,  note:'Flavor text shown in the fishing reveal card.' },
      isNight:{ type:'boolean',required:false, editable:false, classified:'derived',
                note:'Not stored on any entry — derived from which pool the fish lives in (FISH_POOL vs NIGHT_FISH_POOL).' },
    },
    related: {
      drop:    { section:'MONSTER_DROPS', note:'Trophy item dropped on defeat. Must share key with MONSTER_DROPS.' },
      monster: { section:'MONSTER_POOL',  note:'Combat stats. Must share key with MONSTER_POOL.' },
    },
  },
  lake_magic: {
    _section: 'LAKE_MAGIC',
    _description: 'Magic items found via high-rank fishing at Yugurt Lake. Stat bonuses scale with player level and luck modifier using the formula: bonus = base + floor(level × levelScale) + floor(luckMod × luckScale).',
    fields: {
      key:        { type:'string', required:true,  editable:false, note:'Internal key. lake_mag_01 … lake_mag_N.' },
      name:       { type:'string', required:true,  editable:true,  note:'Display name in inventory.' },
      icon:       { type:'string', required:true,  editable:true,  note:'Emoji icon. One character.' },
      desc:       { type:'string', required:false, editable:true,  note:'Flavor/lore text shown in inventory tooltip.' },
      type:       { type:'string', required:true,  editable:false, note:'Always "lake_magic".' },
      sell:       { type:'number', required:true,  editable:true,  note:'Gold value if sold. Usually 0 (not sellable).' },
      effect:     { type:'string', required:true,  editable:true,  values:['ac_bonus','atk_bonus','fishing_dc','first_strike','night_type','all_ability'],
                    note:'What stat this item affects. Determines which game formula reads base+levelScale+luckScale.' },
      base:       { type:'number', required:true,  editable:true,  note:'Flat base bonus before any scaling.' },
      levelScale: { type:'number', required:true,  editable:true,  note:'Bonus per player level. floor(level × levelScale) added to base.' },
      luckScale:  { type:'number', required:true,  editable:true,  note:'Multiplier on luckMod. floor(luckMod × luckScale) added to base.' },
      minRank:    { type:'number', required:true,  editable:true,  note:'Minimum fish rank required to have a chance of finding this item.' },
      minLevel:   { type:'number', required:true,  editable:true,  note:'Minimum player level required to receive this item.' },
    },
  },
  npc: {
    _section: 'BIRKA_NPC',
    _description: 'Named NPC profiles (the Birka Six). Full dialogue trees with favorability levels. Inline NPCs (node.npc strings) are simpler and edited via node.put().',
    fields: {
      key:        { type:'string', required:true,  editable:false, note:'Internal key. Matches the BIRKA_NPC_PROFILES property name.' },
      name:       { type:'string', required:true,  editable:true,  note:'Full display name.' },
      occupation: { type:'string', required:true,  editable:true,  note:'Role shown in NPC list.' },
      node:       { type:'string', required:true,  editable:true,  note:'Node code where NPC is found.' },
      neutral:    { type:'object', required:true,  editable:true,  note:'Dialogue at neutral favorability. {greeting:string, dialogue:string}.' },
      friendly:   { type:'object', required:false, editable:true,  note:'Dialogue at friendly level. {greeting, dialogue, special?}.' },
      dearFriend: { type:'object', required:false, editable:true,  note:'Dialogue at highest favorability. {greeting, dialogue}.' },
    },
  },
};

// §DX-02gy — the field vocabulary the write path did not have.
//
// `put monster desert_wanderer dropName=… dropIcon=… dropSell=16` returned `ok:true` with
// `verified: [{dropName, ok:true}, {dropIcon, ok:true}]` and appended all three to the
// MONSTER_POOL row, where nothing reads any of them. `verified` only ever asked whether the
// text was PRESENT, which is why a typo came back green.
//
// The vocabulary is DERIVED from the loaded corpus and unioned with what SCHEMAS declares —
// never taken from SCHEMAS alone. A whitelist read off the schema would have refused `id` on
// all 2,853 quests and `desc` on 2,806; a field a collection already uses is writable by
// definition, and a field in neither is a typo. `check:schema` (§DX-02kv) holds the two sets
// together, so the union is now a narrow one rather than a workaround for schema rot.
//
// STATED LIMIT: this rejects names nothing has ever used, not names used wrongly.
const VOCAB_COLLECTION = { node:'nodeMap', quest:'questDb', monster:'monsterPool', npc:'birkaNpcs', terrain:'worldDb' };

function fieldVocabulary(type) {
  const sc = SCHEMAS[type] || {};
  const out = new Set([...Object.keys(sc.fields || {}), ...Object.keys(sc.related || {})]);
  const col = WBAPI[VOCAB_COLLECTION[type]];
  if (col) {
    for (const entry of Object.values(col)) {
      if (entry && typeof entry === 'object') for (const k of Object.keys(entry)) out.add(k);
    }
  }
  return out;
}

// A `related` field declares the section it actually lives in. `put` ignored that and
// appended it to the entity's own literal — §DX-02gy defect (b): `put monster … drop='{…}'`
// wrote `drop:{…}` onto the pool row rather than into MONSTER_DROPS.
function relatedSection(type, field) {
  const rel = (SCHEMAS[type] || {}).related || {};
  return rel[field] && rel[field].section ? rel[field].section : null;
}

function resolveId(type, raw) {
  const col = { node:WBAPI.nodeMap, quest:WBAPI.questDb, monster:WBAPI.monsterPool, npc:WBAPI.birkaNpcs }[type];
  if (!col) return raw;
  const resolved = WBAPI._findKey(col, raw) || raw;
  if (resolved !== raw) log('LOGIC', `Key resolved: "${raw}" → "${resolved}" (type=${type})`);
  return resolved;
}

// ═══════════════════════════════════════════════════════════════════════════
// HTTP helpers
// ═══════════════════════════════════════════════════════════════════════════
function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,PUT,DELETE,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Nonce');
  // §MESH-01d3: let the worldbuilder read world-download identity headers cross-origin.
  // X-COC-* is the name; X-R2H-* rides alongside for peers that still read it (§DX-02hj).
  res.setHeader('Access-Control-Expose-Headers', 'X-COC-ServerId, X-COC-WorldHash, X-COC-EngineVer, X-R2H-ServerId, X-R2H-WorldHash, X-R2H-EngineVer, Content-Disposition');
}

function json(res, status, body) {
  cors(res);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  logBody('out', body);
  res.end(JSON.stringify(body, null, 2));
}

// §DX-02k — the per-write persist. It used to be `WBAPI.save()` argless, which
// wrote a dated ~5.4 MB snapshot into the process CWD, copied THAT onto the game
// file, and left the snapshot behind — one per successful PUT/POST/DELETE, for
// the life of the repo. The dated snapshot was never a backup of the pre-write
// state (it holds the NEW text); its only job was to be the byte source for the
// copy. So: write a temp beside the game file and rename it into place. Rename
// on the same filesystem is atomic — a reader never sees a half-written game
// file — and it leaves nothing to sweep. A dated backup is now something you ASK
// for: `POST /api/save` (→ `WBAPI.saveStamped()`), which is what
// archive-snapshots.sh / monitor-snapshots.py consume.
// On failure the temp is KEPT and its path returned, so the write is recoverable.
function saveGameFile() {
  const onDisk = digestOnDisk();
  if (_sourceDigest && onDisk && onDisk !== _sourceDigest)
    return { ok:false, stale:true,
      error:`server source is stale — ${path.basename(GAME_FILE)} changed on disk since this server loaded it, and writing would revert that change. Restart the server (./run.sh restart) or POST /api/reload, then reissue.` };
  const tmp = `${GAME_FILE}.tmp-${process.pid}`;
  const r = WBAPI.save(tmp);
  if (!r.ok) return r;
  try { fs.renameSync(r.path, GAME_FILE); }
  catch (e) { return { ok:false, error:`overwrite failed: ${e.message}`, savePath: r.path, overwrite:true }; }
  refreshSourceDigest();
  return { ok:true, path: GAME_FILE };
}

// §DX-02l — the dated files `saveStamped()` writes BESIDE THE GAME FILE.
// `play-2*.html` is gitignored, so nothing in the repo will ever mention
// them: §DX-02k found six (~32 MB) that had accumulated invisibly. This is the
// read side of that surface — the server owns it because the server is what
// knows where `GAME_FILE` actually lives (`--file`/`CODEXOFCONQUEST_FILE` move it).
//
// `archived` means the snapshot is already folded into the build/milepoints/patches
// chain, which is what archive-snapshots.sh builds — and that script `rm`s each
// file after patching it, so the honest disposal path produces a delta first.
// A snapshot that is NOT archived is unrecorded history: deleting it discards
// the only copy of that state. (The chain's very first entry is the gzip base,
// whose filename the chain does not record — `_last.name` covers the newest and
// the `.patch` files cover the rest, so at most that one oldest snapshot reads
// as unarchived when it isn't. `force` is the escape hatch.)
function listSnapshots() {
  const dir  = path.dirname(path.resolve(GAME_FILE));
  const base = path.basename(GAME_FILE, '.html').replace(/(-\d{8}-\d{6})+$/, '');
  const re   = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{8}-\\d{6}\\.html$`);

  const patchDir = PATCH_DIR;
  const archived = new Set();
  try {
    for (const f of fs.readdirSync(patchDir))
      if (f.endsWith('.patch')) archived.add(`${f.slice(0, -'.patch'.length)}.html`);
  } catch {}
  try {
    const last = fs.readFileSync(path.join(patchDir, '_last.name'), 'utf8').trim();
    if (last) archived.add(last);
  } catch {}

  const snapshots = [];
  for (const f of fs.readdirSync(dir)) {
    if (!re.test(f)) continue;
    const full = path.join(dir, f);
    // Inverse guard: the stamp suffix already makes this impossible, but the one
    // file this must never be able to name is the game itself.
    if (path.resolve(full) === path.resolve(GAME_FILE)) continue;
    let st; try { st = fs.statSync(full); } catch { continue; }
    snapshots.push({ name:f, bytes:st.size, mtime:st.mtime.toISOString(), archived:archived.has(f) });
  }
  snapshots.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { dir, snapshots, totalBytes: snapshots.reduce((n, s) => n + s.bytes, 0) };
}

// A section whose parse fails loads as an EMPTY collection rather than throwing (§DX-02fi),
// so a reload proves nothing by succeeding. A collection populated before a write and empty
// after it means the write destroyed that section: the previous file is put back.
const GUARDED_COLLECTIONS = ['questDb', 'nodeMap', 'nodeCoords', 'monsterPool', 'monsterDrops', 'worldDb',
  'birkaNpcs', 'fishPool', 'nightFishPool', 'lakeMagicDb', 'npcDialogues', 'npcDialogue', 'ebNpcDialogue', 'conditionItems'];
const collectionSize = (v) => (v && typeof v === 'object' ? (Array.isArray(v) ? v.length : Object.keys(v).length) : 0);
function collectionSizes() {
  const out = {};
  for (const k of GUARDED_COLLECTIONS) out[k] = collectionSize(WBAPI[k]);
  return out;
}
function reloadGuarded(before, prevText) {
  let unreadable = null;
  try { WBAPI.load(GAME_FILE); } catch (e) { unreadable = e.message; }
  const emptied = unreadable ? [] : GUARDED_COLLECTIONS.filter((k) => before[k] > 0 && collectionSize(WBAPI[k]) === 0);
  if (!unreadable && !emptied.length) return null;
  const tmp = `${GAME_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, prevText);
  fs.renameSync(tmp, GAME_FILE);
  refreshSourceDigest();
  WBAPI.load(GAME_FILE);
  if (unreadable) {
    logRow('reload', `${C.red}✗ ${unreadable} — previous file restored${C.reset}`);
    return { ok:false, emptied, error:`refused: after the write ${unreadable}; ${path.basename(GAME_FILE)} is restored to its state before the write` };
  }
  logRow('reload', `${C.red}✗ ${emptied.join(', ')} parsed empty after the write — previous file restored${C.reset}`);
  return { ok:false, emptied, error:`refused: the write left ${emptied.join(', ')} unparseable (${emptied.map((k) => `${k} ${before[k]} → 0`).join(', ')}); ${path.basename(GAME_FILE)} is restored to its state before the write` };
}

// The older save shape: a dated file beside the game file, copied over it, then reloaded under the
// same guard. Returns saveStamped's {ok, path}, or the guard's refusal with the stamped path.
function saveStampedGuarded() {
  const before = collectionSizes();
  const prevText = fs.readFileSync(GAME_FILE, 'utf8');
  const r = WBAPI.saveStamped();
  if (!r.ok) return r;
  fs.copyFileSync(r.path, GAME_FILE);
  const bad = reloadGuarded(before, prevText);
  return bad ? { ...bad, path: r.path } : r;
}

// After every successful write: save to disk, hot-reload in memory, respond — no process restart.
function saveAndRestart(res, status, payload) {
  const before = collectionSizes();
  const prevText = fs.readFileSync(GAME_FILE, 'utf8');
  const r = saveGameFile();
  if (!r.ok) {
    logRow('autoSave', `${C.red}ERROR: ${r.error}${C.reset}`);
    if (r.stale) return json(res, 409, { ok:false, stale:true, error: r.error });
    return json(res, 500, { ok:false, error: r.overwrite ? r.error : `save failed: ${r.error}`, ...(r.savePath ? { savePath:r.savePath } : {}) });
  }
  logRow('autoSave', r.path);
  try {
    const bad = reloadGuarded(before, prevText);
    if (bad) return json(res, 500, bad);
    logRow('reload', 'memory refreshed from disk');
  } catch(e) {
    return json(res, 500, { ok:false, error:`reload failed after save: ${e.message}`, savePath: r.path });
  }
  cors(res);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  const out = { ...payload, autoSaved: true, savePath: r.path };
  logBody('out', out);
  res.end(JSON.stringify(out, null, 2));
}

// Save to disk, soft-reload in memory, verify the written entity — no process restart.
// Returns the full HTTP response on the same connection.
// expectedFields: { fieldName: expectedStringValue } — verified against reloaded data.
// connectType/connectKey: optional, recomputed after reload for fresh connection metadata.
// §DX-01d/i — `postVerify` runs AFTER the disk reload and returns extra payload
// fields (or `{ok:false,error}` to fail the response). Deletes need it: their
// proof of success is an ABSENCE in the re-parsed collections, which nothing in
// the expectedFields path can express.
function saveAndVerify(res, status, payload, expectedFields, connectType, connectKey, postVerify) {
  // 1. Save to disk (§DX-02k — temp + atomic rename, no dated snapshot left behind)
  const before = collectionSizes();
  const prevText = fs.readFileSync(GAME_FILE, 'utf8');
  const r = saveGameFile();
  if (!r.ok) {
    logRow('autoSave', `${C.red}ERROR: ${r.error}${C.reset}`);
    if (r.stale) return json(res, 409, { ok:false, stale:true, error: r.error });
    return json(res, 500, { ok:false, error: r.overwrite ? r.error : `save failed: ${r.error}`, ...(r.savePath ? { savePath:r.savePath } : {}) });
  }
  logRow('autoSave', r.path);

  // 2. Soft reload — re-parse all collections from the saved file (keeps process alive)
  try {
    const bad = reloadGuarded(before, prevText);
    if (bad) return json(res, 500, bad);
    logRow('reload', 'memory refreshed from disk');
  } catch(e) {
    return json(res, 500, { ok:false, error:`reload failed after save: ${e.message}`, savePath: r.path });
  }

  // 3. Verify written fields by reading them back from the freshly loaded data
  const COL_MAP = { node:WBAPI.nodeMap, quest:WBAPI.questDb, monster:WBAPI.monsterPool, npc:WBAPI.birkaNpcs };
  const col = connectType ? COL_MAP[connectType] : null;
  const entity = col && connectKey ? col[connectKey] : null;

  const verified = [];
  const mismatches = [];
  if (entity && expectedFields) {
    for (const [field, expected] of Object.entries(expectedFields)) {
      const actual = entity[field];
      const ok = actual === expected;
      verified.push({ field, ok, ...(ok ? {} : { expected, actual }) });
      if (!ok) mismatches.push(field);
    }
  }

  const verifyOk = mismatches.length === 0;
  if (verified.length > 0) {
    logRow('verify', verifyOk
      ? `${C.green}✓ ${verified.length} field(s) confirmed on disk${C.reset}`
      : `${C.red}✗ mismatch after reload: ${mismatches.join(', ')}${C.reset}`);
  }

  // 4. Recompute connection metadata from freshly loaded data
  const connections = (connectType && connectKey && CONNECT[connectType])
    ? CONNECT[connectType](connectKey)
    : {};

  // 4b. Caller-supplied post-reload assertion (see §DX-01d/i note above)
  const extra = postVerify ? (postVerify() || {}) : {};
  const postOk = extra.ok !== false;

  cors(res);
  const httpStatus = (verifyOk && postOk) ? status : (postOk ? 422 : 500);
  res.writeHead(httpStatus, { 'Content-Type': 'application/json' });
  const out = {
    ...payload,
    ...connections,
    autoSaved: true,
    savePath: r.path,
    ...(verified.length > 0 ? { verified } : {}),
    ...(verifyOk ? {} : { ok:false, error:`field mismatch after reload: ${mismatches.join(', ')}` }),
    ...extra,
  };
  logBody('out', out);
  res.end(JSON.stringify(out, null, 2));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '', bytes = 0, over = false;
    req.on('data', c => {
      if (over) return;
      bytes += c.length;
      if (bytes > BODY_MAX) { over = true; buf = ''; return reject(Object.assign(new Error('Body too large'), { status: 413 })); }
      buf += c;
    });
    req.on('end', () => {
      if (over) return;
      try {
        const parsed = JSON.parse(buf || '{}');
        // §DX-02cs: `null`, `5`, `"x"` and `[]` are valid JSON, and every handler reads its body as an
        // object. Reject them here, and all 44 call sites answer with their existing 400.
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
          throw new Error('request body must be a JSON object');
        logBody('in', parsed);
        resolve(parsed);
      } catch(e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// Source mutation helpers  (used by create routes + flag insertion)
// ═══════════════════════════════════════════════════════════════════════════

// §DX-01c — the closing brace is located by WBAPI._sectionCloseIdx, which stops at
// the first NESTED section START. This used to be `lastIndexOf('\n};', endAnchor)`,
// and MONSTER_POOL's END anchor sits after MONSTER_DROPS:END — so every created
// monster was spliced into the trophy-drops map (Hazard #2). MONSTER_POOL is the
// only live nest today; the helper keeps the class from recurring if another
// section is ever wrapped.
function insertBeforeSectionClose(section, entry) {
  const endAnchor = `// ◆◆◆ WORLDBUILDER:${section}:END ◆◆◆`;
  if (WBAPI._rawSrc.indexOf(endAnchor) === -1) return { ok:false, error:`${section} END anchor not found` };
  const closingIdx = WBAPI._sectionCloseIdx(WBAPI._rawSrc, section);
  if (closingIdx === -1) return { ok:false, error:`${section} closing }; not found` };
  WBAPI._rawSrc = WBAPI._rawSrc.slice(0, closingIdx + 1) + entry + WBAPI._rawSrc.slice(closingIdx + 1);
  return { ok:true };
}

// insertAfterLastParsedNode: inserts a new NODE_MAP entry immediately after the node
// with the highest `num` in the currently-parsed WBAPI.nodeMap.  This keeps new nodes
// inside the portion of the section that parseSimple can evaluate, avoiding the
// "new node invisible after restart" problem caused by malformed multi-line junction
// entries that appear later in the section and break JS evaluation.
// Falls back to insertBeforeSectionClose if no anchor is found.
function insertAfterLastParsedNode(entry) {
  // Find the last node by num in the current in-memory map.
  let lastKey = null, lastNum = -1;
  for (const [k, n] of Object.entries(WBAPI.nodeMap)) {
    const num = n.num || 0;
    if (num > lastNum) { lastNum = num; lastKey = k; }
  }
  if (!lastKey) return insertBeforeSectionClose('NODE_MAP', entry);

  const S = '// ◆◆◆ WORLDBUILDER:NODE_MAP:START ◆◆◆';
  const E = '// ◆◆◆ WORLDBUILDER:NODE_MAP:END ◆◆◆';
  const sStart = WBAPI._rawSrc.indexOf(S) + S.length;
  const eIdx   = WBAPI._rawSrc.indexOf(E);
  if (sStart < S.length || eIdx < 0) return insertBeforeSectionClose('NODE_MAP', entry);
  const sectionSrc = WBAPI._rawSrc.slice(sStart, eIdx);

  // Locate the entry for lastKey using brace-depth tracking.
  const keyRe = new RegExp(`^([ \\t]*)${lastKey}\\s*:\\s*\\{`, 'gm');
  const km = keyRe.exec(sectionSrc);
  if (!km) return insertBeforeSectionClose('NODE_MAP', entry);

  const openEnd = km.index + km[0].length;
  let depth = 1, i = openEnd, inStr = null;
  while (i < sectionSrc.length) {
    const c = sectionSrc[i];
    if (inStr) {
      if (c === '\\' && inStr !== '`') { i += 2; continue; }
      if (c === inStr) inStr = null;
    } else if (c === '/' && sectionSrc[i + 1] === '/') {
      while (i < sectionSrc.length && sectionSrc[i] !== '\n') i++;
      continue;
    } else {
      if (c === '"' || c === "'" || c === '`') inStr = c;
      else if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) break; }
    }
    i++;
  }
  if (depth !== 0) return insertBeforeSectionClose('NODE_MAP', entry);

  // i is at the closing } of the last node entry.  Skip past },\n in the raw source.
  let insertAt = sStart + i + 1; // one past the }
  while (insertAt < WBAPI._rawSrc.length && WBAPI._rawSrc[insertAt] !== '\n') insertAt++;
  if (insertAt < WBAPI._rawSrc.length) insertAt++; // include the \n

  WBAPI._rawSrc = WBAPI._rawSrc.slice(0, insertAt) + entry + WBAPI._rawSrc.slice(insertAt);
  return { ok:true };
}

// §DX-02ch — fields serializeQuestLiteral can write that SCHEMAS.quest does not declare.
// POST has no field vocabulary the way PUT does, so anything here lands in QUEST_DB and
// check:schema then reports it as carried-and-undeclared. Each entry states why it stays;
// check:schema rejects a reason it does not know and a classification on a declared field.
//   'legacy-passthrough' — retired at runtime (UQF W7d/W8a), still passed through for old
//                          callers; the validate/advise layer flags it at authoring time.
//   'derived'            — computed from the id, never authored as stored data.
const QUEST_POST_UNDECLARED = {
  arc:               'derived',
  checkAbility:      'legacy-passthrough',
  checkDC:           'legacy-passthrough',
  checkLabel:        'legacy-passthrough',
  checkPassFlag:     'legacy-passthrough',
  checkSkill:        'legacy-passthrough',
  checkStat:         'legacy-passthrough',
  completeFn:        'legacy-passthrough',
  onPass:            'legacy-passthrough',
  onFail:            'legacy-passthrough',
};

// Keys a POST body carries that are the request's, not the quest's (§DX-02lc).
const QUEST_POST_ENVELOPE = ['nonce', 'id'];

// The node, terrain, monster and npc creates serialize a fixed list and omit the rest, so a
// body key outside `writes` would vanish under a 201. Each create refuses it instead
// (§DX-02lc-FU); `envelope` is the request's own keys.
const NODE_CREATE_FIELDS = { STR:['name','label','text','npc','loot','N','S','E','W'], NUM:['act','sleepCost'], BOOL:['sleep','junction'] };
const CREATE_KEEPS = {
  node:    { writes: () => [...NODE_CREATE_FIELDS.STR, ...NODE_CREATE_FIELDS.NUM, ...NODE_CREATE_FIELDS.BOOL, 'battle', 'num'],
             envelope: ['nonce', 'code', 'r', 'c', 'locale'], after: 'PUT /api/node/{code}' },
  terrain: { writes: () => ['monsters', 'label', 'icon'], envelope: ['nonce', 'key'], after: 'PUT /api/terrain/{key}' },
  monster: { writes: () => ['key', 'name', ...WBAPI.monsters.STATS, 'tier', 'voidTainted'], envelope: ['nonce'],
             after: 'POST /api/monster/{key}/drop for `drop`, PUT /api/monster/{key} otherwise' },
  npc:     { writes: () => ['key', 'name', 'occupation', 'node', 'neutral', 'friendly', 'dearFriend'], envelope: ['nonce'],
             after: 'PUT /api/npc/{key}' },
};

// A cell is a locale: the nodes on it are ordered by NODE_MAP key order, and only the first is
// ever arrived at (cellOf). Sharing an occupied cell is therefore opt-in, and the answer names
// the primary and every node the placement leaves unstandable.
function coordPlacement(code, r, c, locale) {
  const at = k => WBAPI.nodeCoords[k] || WBAPI.nodeMap[k] || {};
  const occupiedBy = Object.keys(WBAPI.nodeMap).filter(k => k !== code && at(k).r === r && at(k).c === c);
  if (!occupiedBy.length) return { ok:true, locale:null };
  if (locale !== true) return { ok:false, occupiedBy,
    error:`r:${r} c:${c} is held by ${occupiedBy.join(', ')} — send "locale":true to share the cell; only the first node in NODE_MAP order can be arrived at` };
  const order = Object.keys(WBAPI.nodeMap).filter(k => k === code || occupiedBy.includes(k));
  if (!order.includes(code)) order.push(code);
  return { ok:true, locale:{ r, c, primary:order[0], unstandable:order.slice(1) } };
}

function refuseUnkeptCreateFields(type, body, method, url, res) {
  const spec = CREATE_KEEPS[type];
  const keeps = new Set([...spec.writes(), ...spec.envelope]);
  const refused = Object.keys(body).filter((f) => !keeps.has(f));
  if (!refused.length) return false;
  const vocab = fieldVocabulary(type);
  const notOnCreate = refused.filter((f) => vocab.has(f));
  const unknown = refused.filter((f) => !vocab.has(f));
  const why = [];
  if (unknown.length) why.push(`No ${type} in the corpus carries ${unknown.join(', ')} and the field schema does not declare ${unknown.length === 1 ? 'it' : 'them'}.`);
  if (notOnCreate.length) why.push(`${notOnCreate.join(', ')} ${notOnCreate.length === 1 ? 'is a' : 'are'} ${type} field${notOnCreate.length === 1 ? '' : 's'} the create does not write — create without ${notOnCreate.length === 1 ? 'it' : 'them'}, then ${spec.after}.`);
  logResponse(method, url.pathname, 400, `${type} create: unkept field(s): ${refused.join(', ')}`);
  json(res, 400, { ok:false,
    error: `${type} create would drop ${refused.join(', ')} and answer 201. ${why.join(' ')}`,
    unknownFields: refused,
    ...(notOnCreate.length ? { notOnCreate } : {}),
    accepted: [...keeps].sort(),
    hint: `GET /api/schema/${type} for what each field means.` });
  return true;
}

function serializeQuestLiteral(id, body) {
  // §EDITOR-03 (UQF W8b): UQF quests carry schema/gate/bits/completion/onComplete —
  // pure-JSON structures serialized verbatim. The legacy check*/completeFn root
  // fields are RETIRED at runtime (W7d/W8a) but the writer still passes the check*
  // strings through untouched for old callers; they author dead fields and the
  // validate/advise layer flags them.
  const STR  = ['schema','type','title','arc','desc','hint','passText','failText',
    'disposition','npc','activateNode','waypointNode','checkAbility','checkLabel',
    'checkStat','checkSkill','checkPassFlag','vignetteText','vignetteTextAlt','rumor','killCounter'];
  const NUM  = ['xpAward','reward','checkDC','retryGateDays'];
  const BOOL = ['retryable','boardExempt'];
  const JSONF = ['gate','bits','completion','itemChain','killGoals','onActivate'];
  const FN   = ['activateCond','completeFn','onPass','onFail'];
  const parts = [`  ${id}: { id:${JSON.stringify(id)}`];
  for (const f of STR)  if (body[f] !== undefined) parts.push(`${f}:${JSON.stringify(body[f])}`);
  for (const f of NUM)  if (body[f] !== undefined) parts.push(`${f}:${Number(body[f])}`);
  for (const f of BOOL) if (body[f] !== undefined) parts.push(`${f}:${!!body[f]}`);
  for (const f of JSONF) if (body[f] !== undefined) parts.push(`${f}:${JSON.stringify(body[f])}`);
  // onComplete: an ARRAY is a UQF completion bit chain (JSON); a string falls
  // through to the FN passthrough below (legacy closure source — dead post-W7d).
  if (Array.isArray(body.onComplete)) parts.push(`onComplete:${JSON.stringify(body.onComplete)}`);
  for (const f of FN) {
    if (typeof body[f] !== 'string') continue;
    const v = body[f].trimStart();
    // Plain flag name (no JS syntax) → wrap as S_story check; already-valid JS passes through
    const isBareIdent = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(v);
    parts.push(`${f}:${isBareIdent ? `() => !!S_story.${v}` : v}`);
  }
  return parts.join(', ') + ' },\n';
}

function serializeNodeLiteral(code, body) {
  const maxNum = Object.values(WBAPI.nodeMap).reduce((m, n) => Math.max(m, n.num || 0), 0);
  const num = body.num !== undefined ? Number(body.num) : maxNum + 1;
  const { STR, NUM, BOOL } = NODE_CREATE_FIELDS;
  const parts = [`  ${code}: { num:${num}`];
  for (const f of STR)  if (body[f] !== undefined) parts.push(`${f}:${JSON.stringify(body[f])}`);
  for (const f of NUM)  if (body[f] !== undefined) parts.push(`${f}:${Number(body[f])}`);
  for (const f of BOOL) if (body[f] !== undefined) parts.push(`${f}:${!!body[f]}`);
  if (body.battle) parts.push(`battle:${JSON.stringify(body.battle)}`);
  return parts.join(', ') + ' },\n';
}

function serializeTerrainLiteral(key, body) {
  const monsterKeys = Array.isArray(body.monsters) ? body.monsters : [];
  const mStr = monsterKeys.map(mk => `P.${mk}`).join(', ');
  const icon  = body.icon  ? `, icon:${JSON.stringify(body.icon)}`  : '';
  const label = body.label ? `, label:${JSON.stringify(body.label)}` : '';
  return `  ${key}: { monsters:[${mStr}]${label}${icon} },\n`;
}

// §DX-01c — serializeMonsterLiteral is RETIRED. It wrote a schema the game does not
// have: `dmg`/`xp`/`size`/`cr`/`desc` (fields no MONSTER_POOL entry carries), no `key`,
// no dmgDie/dmgCount/dmgFlat, and `tier` through Number() → `tier:NaN`. The live shape
// and its validation now live in WBAPI.monsters.serialize / .validate / .create.

// §DX-02hd — MONSTER_DROPS carries two shapes: 386 single trophies and 13 weighted
// tables (arrays). A log line that knows only the object shape prints
// "undefined  ·  0gp" for the other 13. Both drop readers format through here.
function dropLogLine(drop) {
  if (Array.isArray(drop))
    return `weighted table \u00d7${drop.length}  ·  ${drop.map(e => e.name).join(', ')}`;
  return `${drop.icon||''}  ${drop.name}  ·  ${drop.sell||0}gp`;
}

function serializeDropLiteral(key, body) {
  return `  ${key}: { icon:${JSON.stringify(body.icon||'📦')}, name:${JSON.stringify(body.name)}, sell:${Number(body.sell||0)} },\n`;
}

function serializeNpcDialogueLiteral(key, body) {
  const parts = [];
  const m = body.meta || {};
  const metaEntries = Object.entries(m).filter(([,v]) => v !== undefined && v !== null && v !== '');
  if (metaEntries.length) {
    const mp = metaEntries.map(([k, v]) => `${k}:${JSON.stringify(v)}`);
    parts.push(`meta: { ${mp.join(', ')} }`);
  }
  for (const arr of ['impartial','questActive','friendly','dearFriend'])
    if (Array.isArray(body[arr]) && body[arr].length) parts.push(`${arr}: ${JSON.stringify(body[arr])}`);
  parts.push(`quote: ${JSON.stringify(body.quote||'')}`);
  return `  ${key}: { ${parts.join(', ')} },\n`;
}

function serializeNpcDialoguesSection() {
  const entries = Object.entries(WBAPI.npcDialogues)
    .map(([k, v]) => serializeNpcDialogueLiteral(k, v))
    .join('');
  return `\n// GENERATED by serializeNpcDialoguesSection() in src/js/wbapi-server.js — any write to a /api/npc/*/dialogue route re-emits this header, edits made here do not survive one.\n// Keyed by NPC key (brynn, yael…); the per-node resident voices are the singular NPC_DIALOGUE.\nconst NPC_DIALOGUES = { // → doc: docs/story/story-arc-npc-dialogues.md\n${entries}};\n`;
}

function serializeNpcLiteral(key, body) {
  const tier = (obj, indent) => {
    if (!obj || typeof obj !== 'object') return null;
    const parts = [];
    if (obj.greeting) parts.push(`greeting:${JSON.stringify(obj.greeting)}`);
    if (obj.dialogue) parts.push(`dialogue:${JSON.stringify(obj.dialogue)}`);
    if (obj.special)  parts.push(`special:${JSON.stringify(obj.special)}`);
    return parts.length ? `{ ${parts.join(', ')} }` : null;
  };
  const parts = [`  ${key}: { key:${JSON.stringify(key)}, name:${JSON.stringify(body.name)}`];
  if (body.occupation) parts.push(`occupation:${JSON.stringify(body.occupation)}`);
  if (body.node)       parts.push(`node:${JSON.stringify(body.node)}`);
  const neutral    = tier(body.neutral);
  const friendly   = tier(body.friendly);
  const dearFriend = tier(body.dearFriend);
  if (neutral)    parts.push(`neutral:${neutral}`);
  if (friendly)   parts.push(`friendly:${friendly}`);
  if (dearFriend) parts.push(`dearFriend:${dearFriend}`);
  return parts.join(', ') + ' },\n';
}

function insertBeforeArrayClose(section, entry) {
  const endAnchor = `// ◆◆◆ WORLDBUILDER:${section}:END ◆◆◆`;
  const anchorIdx = WBAPI._rawSrc.indexOf(endAnchor);
  if (anchorIdx === -1) return { ok:false, error:`${section} END anchor not found` };
  const closingIdx = WBAPI._rawSrc.lastIndexOf('\n];', anchorIdx);
  if (closingIdx === -1) return { ok:false, error:`${section} closing ]; not found` };
  WBAPI._rawSrc = WBAPI._rawSrc.slice(0, closingIdx + 1) + entry + WBAPI._rawSrc.slice(closingIdx + 1);
  return { ok:true };
}

function serializeFishEntry(body) {
  const STR  = ['key','name','desc'];
  const NUM  = ['rank'];
  const parts = [];
  for (const f of ['rank','key','name','desc'])
    if (body[f] !== undefined)
      parts.push(`${f}:${typeof body[f]==='number' ? body[f] : JSON.stringify(body[f])}`);
  const pad = body.rank < 10 ? ' ' : '';
  return `  { ${parts.join(', ')} },\n`;
}

function serializeLakeMagicEntry(key, body) {
  const STR  = ['key','name','icon','desc','type','effect'];
  const NUM  = ['sell','base','levelScale','luckScale','minRank','minLevel'];
  const parts = [`  ${key}: { key:${JSON.stringify(key)}`];
  for (const f of STR) if (body[f] !== undefined && f !== 'key') parts.push(`${f}:${JSON.stringify(body[f])}`);
  for (const f of NUM) if (body[f] !== undefined) parts.push(`${f}:${Number(body[f])}`);
  return parts.join(', ') + ' },\n';
}

function replaceSection(section, newContent) {
  const startAnchor = `// ◆◆◆ WORLDBUILDER:${section}:START ◆◆◆`;
  const endAnchor   = `// ◆◆◆ WORLDBUILDER:${section}:END ◆◆◆`;
  const startIdx = WBAPI._rawSrc.indexOf(startAnchor);
  if (startIdx === -1) return { ok:false, error:`${section} START anchor not found` };
  const endIdx = WBAPI._rawSrc.indexOf(endAnchor, startIdx);
  if (endIdx === -1) return { ok:false, error:`${section} END anchor not found` };
  WBAPI._rawSrc = WBAPI._rawSrc.slice(0, startIdx + startAnchor.length) + newContent + WBAPI._rawSrc.slice(endIdx);
  return { ok:true };
}

function serializeD100Table(entries) {
  const total = entries.reduce((s, e) => s + e.weight, 0);
  const rows = entries.map(e => {
    const magic = e._magic !== undefined ? `, _magic:${e._magic}` : '';
    return `  { weight:${e.weight}, _type:${JSON.stringify(e._type)}${magic} },`;
  }).join('\n');
  return `\n// GENERATED by serializeD100Table() in src/js/wbapi-server.js — any write to /api/loot re-emits this header, edits made here do not survive one.\n// Unified d100 drop table — each entry: { weight, _type, _magic? }\n// _type: 'potion_minor'|'potion'|'potion_greater'|'potion_superior'|'scroll'|'flashbang'|'dagger'|'mainweapon'|'gold'\n// A 'dagger' or 'mainweapon' row REQUIRES _magic: _rollD100Loot() gates it on _magicTierAllowed(row._magic), and an absent _magic compares against NaN, so the row never drops and never errors.\nconst _D100_TABLE = [ // → doc: docs/mechanics/mechanics-combat.md §Loot Table\n${rows}\n]; // total weight = ${total}\n`;
}

function lootAnnotate(entries) {
  let cursor = 0;
  return entries.map((e, i) => {
    const from = cursor + 1;
    cursor += e.weight;
    return { index:i, weight:e.weight, _type:e._type, ...(e._magic !== undefined ? { _magic:e._magic } : {}), rollRange:`${from}–${cursor}` };
  });
}

function lootSuggestions(gap) {
  if (gap <= 0) return [];
  const out = [];
  if (gap >= 10) {
    out.push({ weight:gap, _type:'potion_minor', reason:`fills gap to 100 — safe common filler` });
    out.push({ weight:gap, _type:'gold',         reason:`fills gap to 100 — neutral reward` });
    if (gap >= 20) out.push({ weight:Math.floor(gap/2), _type:'potion_minor', reason:`split: +${Math.floor(gap/2)} potions, leave ${gap-Math.floor(gap/2)} for a second entry` });
  } else {
    out.push({ weight:gap, _type:'potion_minor', reason:`fill remaining ${gap} — small gap, potions recommended` });
  }
  return out;
}

function parseSDefaultsBody() {
  // Handles both `function _S_DEFAULTS() { return {...}; }` and `const _S_DEFAULTS = () => ({...})`
  const declIdx = WBAPI._rawSrc.indexOf('_S_DEFAULTS');
  if (declIdx === -1) return { ok:false, error:'_S_DEFAULTS not found in source' };
  // Find the opening { of the returned object (could be `return {` or `=> ({`)
  const openBrace = WBAPI._rawSrc.indexOf('{', declIdx);
  if (openBrace === -1) return { ok:false, error:'Opening brace not found after _S_DEFAULTS' };
  let depth = 1, closeIdx = -1;
  for (let i = openBrace + 1; i < WBAPI._rawSrc.length; i++) {
    const ch = WBAPI._rawSrc[i];
    if (ch === '{') depth++;
    else if (ch === '}') { if (--depth === 0) { closeIdx = i; break; } }
  }
  if (closeIdx === -1) return { ok:false, error:'Could not locate closing brace of _S_DEFAULTS return object' };
  return { ok:true, openBrace, closeIdx, body: WBAPI._rawSrc.slice(openBrace + 1, closeIdx) };
}

// ═══════════════════════════════════════════════════════════════════════════
// Router
// ═══════════════════════════════════════════════════════════════════════════
async function route(req, res) {
  const url    = new URL(req.url, `http://localhost:${PORT}`);
  const parts  = url.pathname.replace(/^\/api\//, '').split('/');
  const method = req.method.toUpperCase();

  // ── OPTIONS preflight ──
  if (method === 'OPTIONS') {
    cors(res); res.writeHead(204); res.end();
    log('LOGIC', 'CORS preflight — 204');
    return;
  }

  // ── §MESH-01d: tracker mode — rendezvous only, never a relay, never an API ──
  if (TRACKER_MODE && !['ping', 'manifest', 'tracker', 'help'].includes(parts[0])
      // status stays visible for the 🌐 Mesh tab; a tracker has an ACL + shareable blocklist too (§MESH-02)
      && !(parts[0] === 'mesh' && ['status', 'acl', 'blocklist', 'connect'].includes(parts[1]))) {
    logResponse(method, url.pathname, 410, 'tracker-mode');
    return json(res, 410, { ok: false, error: 'tracker-mode: only /api/ping, /api/manifest, /api/tracker/* are served here' });
  }

  const qs = url.search ? url.search.slice(1) : '';
  logReq(method, url.pathname, qs);

  // ── Help ──
  if (parts[0] === 'help' && method === 'GET') {
    const topic = (parts[1] || 'index').toLowerCase().replace(/-/g,'_');
    logRow('topic', topic);
    const b = `http://localhost:${PORT}`;
    const HELP = {
      index: {
        title: 'WBAPI Help Index',
        body: [
          'Codex of Conquest World Builder API — man-page style reference.',
          '',
          'TOPICS',
          '  GET /api/help/overview        — what this API is and how it works',
          '  GET /api/help/modes           — read-only vs. guided-write mode',
          '  GET /api/help/nonce           — how write-protection and nonces work',
          '  GET /api/help/read            — all safe read-only endpoints',
          '  GET /api/help/write           — all write endpoints and their requirements',
          '  GET /api/help/quest           — quest schema, fields, and lifecycle',
          '  GET /api/help/node            — node schema, fields, and connections',
          '  GET /api/help/monster         — monster schema and terrain linkage',
          '  GET /api/help/terrain         — terrain schema and monster arrays',
          '  GET /api/help/mission_bit     — mission-bit token pattern for quests',
          '  GET /api/help/export          — exporting arrays as JSON / JS / module',
          '  GET /api/help/wizard          — full workflow: terrain→node→monster→quest',
          '  GET /api/help/audit           — integrity scan and fixing errors',
          '  GET /api/next-error           — first failing validation item with fix action + context',
          '  GET /api/help/coords          — coordinate system, 4x expansion, and node placement',
          '  GET /api/help/import          — 1367 quest import workflow and node placement strategy',
          '  GET /api/help/curl            — curl cheat sheet for every operation',
          '  GET /api/help/cli             — the WBAPI CLI reference (live: runs ./bin/api --help)',
          '  GET /api/help/workflow        — search→inspect→edit cycle for every entity type',
          '',
          'PREFERRED TOOL — USE ./bin/api, NOT curl',
          '  ./bin/api handles nonces, retry/backoff, pipe-safe JSON, and queued writes.',
          '  Raw curl is a fallback only (graph/coords endpoints not yet wrapped).',
          '  Run:  ./bin/api --help         for the full, always-current command reference.',
          '  Run:  GET /api/help/workflow  for the common search→inspect→edit cycle.',
          '',
          `Server: ${b}`,
          'Source: Paul Richeson — MIT License',
        ].join('\n'),
      },

      overview: {
        title: 'Overview',
        body: [
          'OVERVIEW',
          '  play.html is the single source of truth for the entire game.',
          '  All data (nodes, quests, monsters, terrain, NPCs, fish, lake magic)',
          '  is stored as JavaScript literals inside that one HTML file.',
          '',
          '  wbapi-server.js reads the HTML text directly and parses it in memory.',
          '  Every write endpoint mutates the in-memory objects, then serialises',
          '  them back into the HTML file before it answers.',
          '',
          '  The game is fully playable in a browser with only play.html —',
          '  no Node, no server, no dependencies.',
          '',
          'ARCHITECTURE',
          '  Browser ─── play.html (game engine + all data)',
          '  Dev tool ── edit.html (reads game via API, never touched by game)',
          '  API server ─ wbapi-server.js  (parses + writes play.html in-place)',
          '',
          'TYPICAL WORKFLOW',
          '  1. ./bin/wbapi start',
          `  2. curl ${b}/api/ping             # confirm server is up`,
          `  3. curl ${b}/api/node/BK           # read anything safely`,
          '  4. Plan the write; get a nonce',
          `  5. NONCE=$(curl -s -XPOST ${b}/api/nonce \\`,
          `       -H \'Content-Type: application/json\'`,
          `       -d \'{"type":"quest","id":"quest_new_01"}\' | jq -r .nonce)`,
          `  6. curl -XPOST ${b}/api/quest -H "X-Nonce: $NONCE" ...`,
          `  7. curl -XPOST ${b}/api/save`,
          '',
          'See: GET /api/help/modes  |  GET /api/help/curl',
        ].join('\n'),
      },

      modes: {
        title: 'Read-Only vs. Guided-Write Mode',
        body: [
          'MODES',
          '',
          '1. READ-ONLY MODE (safe — no side effects)',
          '   All GET requests. Nothing is written to disk.',
          '   Suitable for exploration, auditing, and automation.',
          '',
          '   Examples:',
          `     curl ${b}/api/ping`,
          `     curl ${b}/api/node/BK`,
          `     curl ${b}/api/quest/quest_wis_01`,
          `     curl ${b}/api/list/monster`,
          `     curl ${b}/api/audit`,
          `     curl ${b}/api/export/quest_db?format=json`,
          '',
          '2. GUIDED-WRITE MODE (requires nonce)',
          '   POST / PUT / DELETE endpoints that mutate play.html.',
          '   Every write operation is two-step:',
          '',
          '   Step A — request a nonce (expires in 5 minutes):',
          `     curl -s -XPOST ${b}/api/nonce \\`,
          `       -H \'Content-Type: application/json\'`,
          `       -d \'{"type":"quest","id":"quest_new_01"}\'`,
          '     → { "nonce": "ab12cd34ef56gh78", "type": "quest", "id": "quest_new_01",',
          '         "expiresAt": "2026-09-07T04:11:00.000Z" }',
          '',
          '   Step B — send the write with the nonce header:',
          `     curl -XPOST ${b}/api/quest \\`,
          '       -H \'Content-Type: application/json\' \\',
          '       -H \'X-Nonce: ab12cd34ef56gh78\' \\',
          '       -d \'{"id":"quest_new_01","title":"...","type":"combat",...}\'',
          '',
          '   Writes auto-save. There is no save step.',
          `     curl -XPOST ${b}/api/save     # a dated SNAPSHOT beside the game file,`,
          '                                        # not a flush of pending work',
          '',
          '   NOTE: The nonce is tied to one {type, id} pair. Reuse is rejected.',
          '   DELETE always requires a nonce. POST and PUT accept nonces but some',
          '   POST endpoints (terrain, monster) are currently nonce-optional.',
          '   See: GET /api/help/nonce',
        ].join('\n'),
      },

      nonce: {
        title: 'Nonces — Write Protection',
        body: [
          'NONCE — WRITE PROTECTION',
          '',
          '  A nonce is a single-use 16-character token that proves intent.',
          '  It is required for DELETE and recommended for destructive PUT/POST.',
          '',
          'REQUEST A NONCE',
          `  POST ${b}/api/nonce`,
          '  Body: { "type": "<entity-type>", "id": "<entity-id>" }',
          '',
          '  type: node | quest | monster | npc | snapshot',
          '  id:   the exact key/code/id of the entity you intend to modify',
          '',
          '  Response: { "nonce": "ab12cd34ef56gh78", "type": "quest", "id": "quest_new_01",',
          '               "expiresAt": "2026-09-07T04:11:00.000Z" }',
          '  Nonces expire 5 minutes after issue. Read expiresAt — there is no',
          '  `expires` field, and .expires reads undefined into an empty header.',
          '',
          'USING THE NONCE',
          '  Add header:  X-Nonce: <nonce>',
          '  The server validates type+id match before executing the write.',
          '',
          'EXAMPLE — delete a node with nonce',
          `  NONCE=$(curl -s -XPOST ${b}/api/nonce \\`,
          `    -H \'Content-Type: application/json\'`,
          `    -d \'{"type":"node","id":"XX"}\' | jq -r .nonce)`,
          `  curl -XDELETE ${b}/api/node/XX -H "X-Nonce: $NONCE"`,
          '',
          'WHY NONCES?',
          '  Writes are permanent (no undo). The nonce forces a two-step review:',
          '  read first, confirm the target, then write. It also prevents',
          '  accidental writes from mis-typed curl commands or browser tab replays.',
        ].join('\n'),
      },

      read: {
        title: 'Read-Only Endpoints (GET)',
        body: [
          'READ-ONLY ENDPOINTS — All are GET, no nonce required',
          '',
          `GET ${b}/api/ping`,
          '  Health check. Returns counts of all loaded collections.',
          '',
          `GET ${b}/api/source`,
          '  Raw HTML source of play.html. Pipe to file to download.',
          `  curl ${b}/api/source -o backup.html`,
          '',
          `GET ${b}/api/audit`,
          '  Integrity scan. Returns errors, warnings, suggestions.',
          '  Errors = broken references; warnings = style issues.',
          '',
          `GET ${b}/api/schema[/{type}]`,
          '  Canonical field schema for node, quest, monster, npc, terrain.',
          '',
          `GET ${b}/api/flags`,
          '  List all _S_DEFAULTS flags and their default values.',
          '',
          `GET ${b}/api/list/{type}[?node=&terrain=&type=]`,
          '  type: node | quest | monster | npc | terrain | fish | lake-magic',
          '  Optional filters narrow results.',
          '',
          `GET ${b}/api/{node|quest|monster|npc|terrain|npcdialogue}/{id}[?fns=1]`,
          '  Full entity detail including cross-references and connections.',
          `  e.g.  curl ${b}/api/quest/quest_wis_01`,
          "  fns=1 carries function values as {__fn:'<source>'} instead of null (§DX-02iv),",
          '  which is the shape PUT accepts back without dropping the closure.',
          '',
          `GET ${b}/api/quest/{id}/chain`,
          '  Upstream and downstream quest chain for a quest.',
          '',
          `GET ${b}/api/location/{code}[?with=quests,monsters,npcs,waypointQuests,flagReads,flagWrites|all][:summary]`,
          '  Composite view: node + terrain + coords + neighbours + counts, and pointers to the',
          '  verbs that return the rest. The four entity collections and the two flag lists',
          '  (the quest-chain flags the node\'s quests read and write) are OPT-IN (§DX-02kn):',
          '  inlining them cost 327 KB at NUE (177 full quest bodies) against 2 KB now, and',
          '  ?with=monsters restores terrain.monsters with them. ?with=all is the old shape,',
          '  byte for byte. Quest bodies alone: GET /api/list/quest?node={code}.',
          '  A :summary depth inlines ids and titles only (§DX-02kr): ?with=quests:summary,',
          '  or ?with=all:summary — {id,title} per quest, {key,name} per monster and npc, flags as-is.',
          '',
          `GET ${b}/api/export/{collection}[?format=json|js|module]`,
          '  Dump a full array as JSON, JS literal, or CommonJS module.',
          '  collection: node_map | node_coords | quest_db | monster_pool |',
          '              monster_drops | world_db | npc_profiles | npc_dialogues |',
          '              npc_dialogue | eb_npc_dialogue | fish_pool | lake_magic |',
          '              condition_items | d100_table | all',
          `  e.g.  curl '${b}/api/export/quest_db?format=json' -o quests.json`,
          '',
          `GET ${b}/api/fish[/{key}][?rank=&night=]`,
          '  Fish pool entries. Filter by rank or night flag.',
          '',
          `GET ${b}/api/loot`,
          '  d100 consumable table (potions/scrolls/flashbangs/gold) — annotated with rollRange, totalWeight, gap.',
          '  Magic weapons (+1–+4) are fishing-only. Monster weapon quality via d6 (see GET /api/loot-drop).',
          '',
          `GET ${b}/api/loot-drop[?terrain=&monster=&fishing=&bonus=&name=]`,
          '  Unified loot-drop query. Combines monster trophy/weapon drops and fishing magic items.',
          '  fishing=true → fishing drops only (lake magic + fish trophies)',
          '  fishing=false → monster drops only',
          '  terrain=<key> → filter by terrain key (shows monsters in that terrain)',
          '  monster=<key> → filter by monster key',
          '  bonus=<n>     → n≤0 filters monster weapon quality; n>0 filters lake magic base bonus',
          '  name=<q>      → substring search on monster name, trophy name, or magic item name',
          '',
          `GET ${b}/api/lake-magic[/{key}][?effect=&minRank=]`,
          '  Lake magic item list or single entry.',
        ].join('\n'),
      },

      write: {
        title: 'Write Endpoints (POST / PUT / DELETE)',
        body: [
          'WRITE ENDPOINTS — All mutate play.html, and each saves before it answers.',
          '',
          'CREATE',
          `  POST ${b}/api/node          body: {code, label, act, name?, desc?, ...}`,
          `  POST ${b}/api/quest         body: {id, type, title, activateNode, startText, ...}`,
          `  POST ${b}/api/monster       body: {key, name, ac, hp, atk, dmgDie, dmgCount, dmgFlat, tier}  (all required; tier is trivial|easy|medium|hard|deadly)`,
          `  POST ${b}/api/terrain       body: {key, label, icon?, monsters:[key,...]}`,
          `  POST ${b}/api/npc           body: {key, name, node, occupation?, neutral?, friendly?, dearFriend?}`,
          `  POST ${b}/api/fish          body: {key, name, rank, desc?, isNight?}`,
          `  POST ${b}/api/lake-magic    body: {key, name, effect, ...}`,
          `  POST ${b}/api/flags         body: {name, defaultValue, comment?}`,
          '',
          'UPDATE',
          `  PUT  ${b}/api/node/{code}   body: {label?, act?, name?, desc?, ...}`,
          `  PUT  ${b}/api/quest/{id}    body: {title?, type?, startText?, failText?, ...}`,
          `  PUT  ${b}/api/monster/{key} body: {name?, ac?, hp?, atk?, dmg?, xp?, tier?}`,
          `  PUT  ${b}/api/terrain/{key} body: {label?, icon?, monsters?:[key,...]}`,
          `  PUT  ${b}/api/npcdialogue/{code} body: {name?, quote?}`,
          '       the node-keyed Talk registry. 41 of 74 entries render through a quoteFn',
          '       closure and fourteen of those write S_story; quoteFn is not writable here',
          '       (?fns=1 reads it), because a string write would insert a second one.',
          `  PUT  ${b}/api/npc/{key}     body: {name?, role?, desc?}`,
          `  PUT  ${b}/api/loot          body: {entries:[{weight,_type,_magic?},...]}  (full replace)`,
          `  PUT  ${b}/api/loot/{index}  body: {weight?,_type?,_magic?}  (single entry)`,
          '  A structured-field write replaces the whole literal, so a comment inside that',
          "  value is deleted with it and JSON has no term to carry one back (§DX-02ix).",
          '  Such a write is REFUSED, naming what it would delete; add ?dropComments=1 to',
          '  accept the loss, and the response reports droppedComments.',
          '',
          'RENAME / FORK',
          `  POST ${b}/api/monster/{key}/rename   body: {name}`,
          `  POST ${b}/api/monster/{key}/fork     body: {newKey, overrides?}`,
          `  POST ${b}/api/terrain/{key}/swap     body: {oldKey, newKey}`,
          `  POST ${b}/api/node/{code}/move       body: {newCode}`,
          '',
          'DELETE (nonce required)',
          `  DELETE ${b}/api/node/{code}      X-Nonce: <token>`,
          `  DELETE ${b}/api/quest/{id}       X-Nonce: <token>`,
          `  DELETE ${b}/api/monster/{key}    X-Nonce: <token>`,
          `  DELETE ${b}/api/npc/{key}        X-Nonce: <token>`,
          '',
          'SYSTEM',
          `  POST ${b}/api/save      — serialise all in-memory edits back to play.html`,
          `  POST ${b}/api/reload    — re-parse play.html from disk (auto-reload already active via fs.watch — manual call is redundant)`,
          `  POST ${b}/api/restart   — exit(0); external process handles relaunch`,
          '',
          'See: GET /api/help/nonce  |  GET /api/help/wizard',
        ].join('\n'),
      },

      quest: {
        title: 'Quest Schema',
        body: [
          'QUEST SCHEMA',
          '',
          '  id            string   unique snake_case identifier  (e.g. quest_delivery_01)',
          '  type          string   combat | explore | trade | social | mission_bit | skill_check',
          '  title         string   display title shown to player',
          '  activateNode  string   node code where quest appears on map',
          '  waypointNode  string?  optional destination node',
          '  npc           string?  NPC key who gives the quest',
          '  startText     string   narrative shown when quest is accepted (BEFORE state)',
          '  failText      string?  shown on failure; player retries next hour',
          '  passText      string?  shown on success; world changes',
          '  reqLevel      number?  minimum player level to accept',
          '  reqQuest      string?  prerequisite quest ID that must be complete',
          '  retryable     boolean  true = player may retry (costs 1 hour each attempt)',
          '  retryGateDays number   days to wait before retry (0 = retry same hour)',
          '  missionBitKey string?  mission_bit item key granted at quest start',
          '  chain         string?  quest ID this unlocks on completion',
          '  xp            number?  XP reward on pass',
          '  gold          number?  gold reward on pass',
          '',
          'LIFECYCLE',
          '  LOCKED → AVAILABLE (reqQuest done, reqLevel met, activateNode visited)',
          '  AVAILABLE → ACTIVE (player accepts; if missionBitKey, item is granted)',
          '  ACTIVE → FAIL (attempt fails; retryable quests stay ACTIVE)',
          '  ACTIVE → PASS (attempt succeeds; missionBitKey item is taken)',
          '  PASS → unlocks chain quest if chain is set',
          '',
          'EXAMPLE — create via curl',
          `  curl -XPOST http://localhost:${PORT}/api/quest \\`,
          `    -H \'Content-Type: application/json\' \\`,
          `    -d \'{"id":"quest_chest_01","type":"mission_bit","title":"The Sealed Chest",`,
          `         "activateNode":"BK","startText":"A merchant presses a locked chest...","failText":"The docks are crawling...",`,
          `         "passText":"The temple priest accepts the chest...","retryable":true,"retryGateDays":0,`,
          `         "missionBitKey":"sealed_merchant_chest"}\'`,
          '',
          'See: GET /api/help/mission_bit',
        ].join('\n'),
      },

      node: {
        title: 'Node Schema',
        body: [
          'NODE SCHEMA',
          '',
          '  code    string   2–3 char map code (e.g. BK, LHR, VBY)',
          '  label   string   display name shown on map',
          '  name    string?  terrain key from WORLD_DB (e.g. scholars_qtr)',
          '  act     number   story act (1–8)',
          '  desc    string?  narrative description shown when entering',
          '  x, y    number?  map pixel coordinates',
          '  locked  boolean? true = hidden until unlocked',
          '',
          'CONNECTIONS (read-only, derived)',
          '  quests   — quests with activateNode === this code',
          '  npcs     — NPCs assigned to this node',
          '  monsters — monsters in this node\'s terrain',
          '',
          'EXAMPLE — create',
          `  curl -XPOST http://localhost:${PORT}/api/node \\`,
          `    -H \'Content-Type: application/json\' \\`,
          `    -d \'{"code":"SD","label":"Sunken Docks","act":1,"name":"docks",`,
          `         "desc":"Fog-shrouded docks where sailors speak in whispers."}\'`,
        ].join('\n'),
      },

      monster: {
        title: 'Monster Schema',
        body: [
          'MONSTER SCHEMA (MONSTER_POOL)',
          '',
          '  key     string   snake_case identifier (e.g. dock_rat)',
          '  name    string   display name',
          '  ac      number   armour class',
          '  hp      number   hit points',
          '  atk     number   attack bonus',
          '  dmg     number   average damage per hit',
          '  xp      number   XP awarded on defeat',
          '  tier    number   encounter tier 1–5',
          '  cr      string?  challenge rating (e.g. "1/8", "2")',
          '  size    string?  Tiny | Small | Medium | Large | Huge | Gargantuan',
          '  type    string?  beast | undead | humanoid | fiend | ...',
          '  align   string?  e.g. "neutral evil"',
          '  speed   string?  e.g. "30 ft"',
          '  desc    string?  flavour description',
          '',
          'TERRAIN LINKAGE',
          '  Monsters belong to terrains via WORLD_DB entries.',
          '  To add a monster to a terrain after creating it:',
          `  PUT http://localhost:${PORT}/api/terrain/{terrainKey}`,
          '  body: { "monsters": ["existing_key", "new_monster_key"] }',
          '',
          'EXAMPLE',
          `  curl -XPOST http://localhost:${PORT}/api/monster \\`,
          `    -H \'Content-Type: application/json\' \\`,
          `    -d \'{"key":"dock_rat","name":"Dock Rat","ac":11,"hp":6,`,
          `         "atk":2,"dmgDie":4,"dmgCount":1,"dmgFlat":0,"tier":"trivial"}\'`,
        ].join('\n'),
      },

      terrain: {
        title: 'Terrain Schema',
        body: [
          'TERRAIN SCHEMA (WORLD_DB)',
          '',
          '  key       string   snake_case identifier (e.g. market_quarter)',
          '  label     string   display name',
          '  icon      string?  emoji or short string shown on map',
          '  monsters  array    list of MONSTER_POOL keys that can spawn here',
          '',
          'NODES ↔ TERRAIN',
          '  A node\'s "name" field is its terrain key.',
          '  Monsters in that terrain can appear when the player is at that node.',
          '',
          'EXAMPLE — create terrain',
          `  curl -XPOST http://localhost:${PORT}/api/terrain \\`,
          `    -H \'Content-Type: application/json\' \\`,
          `    -d \'{"key":"fog_docks","label":"Fog Docks","icon":"🌫","monsters":["dock_rat","drowned_sailor"]}\'`,
          '',
          'EXAMPLE — add a monster to existing terrain',
          `  curl -XPUT http://localhost:${PORT}/api/terrain/fog_docks \\`,
          `    -H \'Content-Type: application/json\' \\`,
          `    -d \'{"monsters":["dock_rat","drowned_sailor","goblin"]}\'`,
        ].join('\n'),
      },

      mission_bit: {
        title: 'Mission Bit Token Pattern',
        body: [
          'MISSION BIT TOKEN',
          '',
          '  A mission bit token is an inventory item of type "mission_bit".',
          '  It represents the physical burden of a quest — the thing the player',
          '  carries. The item is granted when the quest starts and taken when',
          '  the quest passes.',
          '',
          'ITEM SHAPE',
          `  { type: 'mission_bit',`,
          `    id:   'sealed_merchant_chest',`,
          `    name: 'Sealed Merchant Chest',`,
          `    desc: 'A locked chest you were paid to deliver. You dare not look inside.',`,
          `    checkPassFlag: 'sealed_merchant_chest_done' }`,
          '',
          'QUEST WIRING',
          '  Set missionBitKey in the quest to the item\'s id.',
          '  The engine calls _grantMissionBit(player, item) on quest accept',
          '  and _takeMissionBit(player, item) on quest pass.',
          '',
          'RETRY PATTERN',
          '  Most mission_bit quests should be retryable:',
          '  retryable: true, retryGateDays: 0',
          '  → each attempt costs 1 hour; fail text explains the delay.',
          '',
          'FAIL TEXT CONVENTION',
          '  Fail text should describe a plausible in-world reason for delay:',
          '  patrols, weather, a locked gate, a suspicious guard.',
          '  The player keeps the token and tries again next hour.',
          '',
          'See: GET /api/help/quest',
        ].join('\n'),
      },

      coords: {
        title: 'Coordinate System and 4x Expansion',
        body: [
          'COORDINATE SYSTEM',
          '',
          '  NODE_COORDS stores {r, c} (row, column) for each node.',
          '  The worldbuilder renders the map at mapScale px per cell.',
          '  Canvas size auto-computes from max(r) and max(c) in the data.',
          '',
          '4x EXPANSION (applied 2026-06-03)',
          '  All coordinates were multiplied by 4:',
          '    original maxR:48, maxC:60  →  new maxR:192, maxC:240',
          '  Original adjacent nodes are now 4 cells apart.',
          '  3 empty slots exist between every pair of adjacent original nodes.',
          '',
          'ENDPOINTS',
          `  GET  ${b}/api/coords                  — full coordinate map + bounds`,
          `  GET  ${b}/api/coords/near/{code}       — nearby nodes + available slots`,
          `  PUT  ${b}/api/coords/{code}            — body: {r, c}  (updates existing)`,
          '  POST /api/node  body: {code,...,r,c}   — creates node + inserts coords',
          '',
          'PLACEMENT WORKFLOW (inserting between nodes)',
          '  1. GET /api/coords/near/{startingNode}?radius=8',
          '     → returns nearby[] (occupied) and available[] (empty slots)',
          '  2. Choose a slot from available[] that is close to the starting node',
          '     and does not conflict with existing nodes.',
          '  3. POST /api/node with r and c set to the chosen slot.',
          '     → NODE_MAP + NODE_COORDS both updated and saved in one call.',
          '',
          'COLLISION CHECK',
          '  POST /api/node with r,c, PUT /api/coords/{code}, POST /api/coords/{code}/nudge and',
          '  POST /api/graph/move answer 409 naming the occupants when the target cell is held,',
          '  and write nothing. A cell is a locale: send "locale":true to share it. Only the first',
          '  node in NODE_MAP order is ever arrived at, so the answer carries',
          '  locale:{primary, unstandable[]} — every node listed there cannot be reached.',
          '',
          'See: GET /api/help/import',
        ].join('\n'),
      },

      import: {
        title: '1367 Quest Import Workflow — 8-Step Ordered Procedure',
        body: [
          '1367 QUEST IMPORT — ALL PHASES OF QUEST BOOK ANALYSIS',
          'Mandatory ordered procedure. Run once per quest act. Do not skip steps.',
          '',
          'PRE-IMPORT (before any API call)',
          '  Read: 1367-sources/{CODE}-{title}.md  (vignette seeds + UQF cycles)',
          '  Read: 1367-sources/index.md           (canonical nodes, airport codes, terrain)',
          '  Location info MUST match the story. Do not invent geography.',
          '  NODE NAMING — TWO TIERS:',
          '  TIER 1 (city/town): 3-letter IATA airport code of nearest major airport.',
          '    If taken → nearest alternate. No airport → 3-char city abbrev in index.md.',
          '    Examples: PSA (Florence/Pisa), NAP (Naples), EMA (Nottingham)',
          '  TIER 2 (specific place: market, court, inn, palace, field, guard shack...):',
          '    4–6 char code: {CITY}{LOC}. Self-explanatory. Record in index.md.',
          '    Examples: BIRGS (Birka Guard Shack), PSAGLD (Florence guild), NAPCRT (Naples court)',
          '  RULE: City → 3-letter. Named place inside city → 4-6 char Tier 2 code.',
          '  Label must explain WHY the location exists in the story.',
          `  Verify uniqueness: curl ${b}/api/list/node`,
          '',
          'STEP 1 — Verify the primary location',
          `    curl ${b}/api/location/{code}`,
          '  If missing: find slot → create node with r,c coords',
          `    curl '${b}/api/coords/near/{anchor}?radius=8'`,
          `    curl -XPOST ${b}/api/node -d '{"code":"EMA","label":"...","name":"city","r":48,"c":116}'`,
          '  Confirm terrain + label match story before continuing.',
          '',
          'STEP 2 — Verify the quest NPC exists',
          `    curl ${b}/api/npc/{id}`,
          '  If missing: create NPC at the node from Step 1',
          `    curl -XPOST ${b}/api/npc -d '{"id":"friar_tuck","name":"Friar Tuck","node":"EMA",...}'`,
          '  NPC name and role come from the source text — use the character as written.',
          '',
          'STEP 3 — Verify NPC is at the location',
          '  Confirm NPC node field = node from Step 1.',
          `  If wrong: curl -XPUT ${b}/api/npc/{id} -d '{"node":"EMA"}'`,
          '  NPC must be resident at the node where the quest fires.',
          '',
          'STEP 4 — Verify all other locations the quest touches',
          '  Each act may reference waypoints, handoff cities, destinations.',
          `  For each: curl ${b}/api/location/{code}`,
          '  Add missing nodes (Step 1 procedure). ALL activateNode codes must exist first.',
          '',
          'STEP 5 — Add the quest via NPC',
          '  Include all text fields: title, text (arrival/location desc), passText, failText.',
          '  type: combat | explore | trade | social | mission_bit | skill_check',
          `    curl -XPOST ${b}/api/quest -d '{`,
          '      "id":"stn_01_act1","type":"skill_check",',
          '      "title":"...","text":"arrival description...",',
          '      "activateNode":"SHW","checkStat":"wis","checkDC":12,',
          '      "passText":"...","failText":"...","checkPassFlag":"stnAct1Done"',
          '    }\'',
          '  Act 2+: add "activateCond":"stnAct1Done" (prev act checkPassFlag — serialized as () => !!S_story.stnAct1Done)',
          '  Final act: add "questComplete":true',
          '',
          'STEP 6 — Chain via mission bits',
          '  Create missing flags:',
          `    curl -XPOST ${b}/api/flags -d '{"name":"stnAct1Done","defaultValue":false}'`,
          '  Verify chain resolves end-to-end:',
          `    curl ${b}/api/quest/stn_01_act1/chain`,
          '',
          'STEP 7 — Validate after insert',
          `    curl ${b}/api/audit | jq '.errors'`,
          '  Fix ALL errors before proceeding. Clean audit = required before save.',
          '',
          'STEP 8 — Review unresolved items, mark done, speak, then repeat',
          '  Report: missing source data, ambiguous codes, NPC conflicts, unresolvable geography.',
          '  Ask user to resolve before continuing.',
          '  When act complete + audit clean:',
          `    curl -XPOST ${b}/api/save`,
          '  If user confirms good:',
          '    1. Mark vignette IMPORTED in plan.md §IMPORT-01 (QUEUED → IMPORTED — {date})',
          '    2. say "Cycle imported. Ready to continue. Say yes to proceed to the next quest."',
          '    3. Wait for user confirmation, then return to Step 1 for the next act.',
          '',
          'IMPORT QUEUE',
          '  See 1367-sources/plan.md §IMPORT-01 for per-book queue and node lists.',
        ].join('\n'),
      },

      export: {
        title: 'Export Endpoints',
        body: [
          'EXPORT',
          '',
          `GET ${b}/api/export/{collection}[?format=json|js|module]`,
          '',
          '  Dumps a full in-memory collection as a downloadable artifact.',
          '',
          'COLLECTIONS',
          '  node_map        — NODE_MAP object',
          '  quest_db        — QUEST_DB object',
          '  monster_pool    — MONSTER_POOL object',
          '  world_db        — WORLD_DB (terrain) object',
          '  fish_pool       — { day: [...], night: [...] }',
          '  lake_magic      — LAKE_MAGIC_DB object',
          '  monster_drops   — MONSTER_DROPS object',
          '  condition_items — CONDITION_ITEMS array',
          '  node_coords     — NODE_COORDS object, {code:{r,c}}',
          '  npc_profiles    — BIRKA_NPC_PROFILES object',
          '  npc_dialogues   — NPC_DIALOGUES object, keyed by NPC key (the favor-tier profiles)',
          '  npc_dialogue    — NPC_DIALOGUE object, keyed by NODE code (the Talk voices)',
          '  eb_npc_dialogue — EB_NPC_DIALOGUE object',
          '  d100_table      — D100_TABLE array',
          '  all             — every collection above, each under its section name.',
          '                    A world exported this way can be walked and talked to:',
          '                    coordinates and NPCs travel with it.',
          '',
          'FORMATS',
          '  json    (default) — standard JSON',
          '  js      — assignment: const QUEST_DB = {...};',
          '  module  — CommonJS: module.exports = {...};',
          '',
          'EXAMPLES',
          `  curl '${b}/api/export/quest_db?format=json' -o quests.json`,
          `  curl '${b}/api/export/monster_pool?format=js' -o monsters.js`,
          `  curl '${b}/api/export/all?format=module' -o game-data.js`,
        ].join('\n'),
      },

      wizard: {
        title: 'Full Creation Workflow',
        body: [
          'FULL CREATION WORKFLOW (terrain → node → monster → quest)',
          '',
          'This is the API-first sequence for adding a new quest with a new',
          'location and a new monster.',
          '',
          `SERVER=http://localhost:${PORT}`,
          '',
          '# 1. Check current state',
          `curl $SERVER/api/ping`,
          `curl $SERVER/api/audit`,
          '',
          '# 2. Create terrain (if new)',
          `curl -XPOST $SERVER/api/terrain \\`,
          `  -H 'Content-Type: application/json' \\`,
          `  -d '{"key":"fog_docks","label":"Fog Docks","icon":"🌫","monsters":[]}'`,
          '',
          '# 3. Create node',
          `curl -XPOST $SERVER/api/node \\`,
          `  -H 'Content-Type: application/json' \\`,
          `  -d '{"code":"FD","label":"Fog Docks","act":1,"name":"fog_docks","desc":"..."}'`,
          '',
          '# 4. Create monster',
          `curl -XPOST $SERVER/api/monster \\`,
          `  -H 'Content-Type: application/json' \\`,
          `  -d '{"key":"dock_rat","name":"Dock Rat","ac":11,"hp":6,"atk":2,"dmgDie":4,"dmgCount":1,"dmgFlat":0,"tier":"trivial"}'`,
          '',
          '# 5. Add monster to terrain',
          `curl -XPUT $SERVER/api/terrain/fog_docks \\`,
          `  -H 'Content-Type: application/json' \\`,
          `  -d '{"monsters":["dock_rat"]}'`,
          '',
          '# 6. Create quest with mission bit',
          `curl -XPOST $SERVER/api/quest \\`,
          `  -H 'Content-Type: application/json' \\`,
          `  -d '{"id":"quest_chest_01","type":"mission_bit","title":"The Sealed Chest",`,
          `       "activateNode":"FD","retryable":true,"retryGateDays":0,`,
          `       "missionBitKey":"sealed_chest",`,
          `       "startText":"...","failText":"...","passText":"..."}'`,
          '',
          '# 7. Save to file',
          `curl -XPOST $SERVER/api/save`,
          '',
          '# 8. Restart server to reload',
          `curl -XPOST $SERVER/api/restart`,
          '',
          'TIP: Use edit.html → ✦ Wizard tab for a guided UI version.',
          'See: GET /api/help/mission_bit  |  GET /api/help/nonce',
        ].join('\n'),
      },

      audit: {
        title: 'Audit — Data Integrity',
        body: [
          'AUDIT',
          '',
          `GET ${b}/api/audit`,
          '',
          '  Scans the in-memory game data for integrity issues.',
          '  Returns a list of findings grouped by severity:',
          '',
          '  error       — broken reference; will cause bugs at runtime',
          '  warning     — style issue or likely mistake; game still works',
          '  suggestion  — improvement; not required',
          '  parse       — section could not be parsed; data may be missing',
          '',
          'COMMON ERRORS',
          '  node quest ref  — quest.activateNode points to a missing node code',
          '  monster key ref — terrain monster list references missing MONSTER_POOL key',
          '  quest chain ref — quest.chain points to a missing quest ID',
          '  npc node ref    — NPC.node points to a missing node code',
          '  quest no npc    — quest.npc is missing (every quest must have an NPC anchor)',
          '',
          'COMMON WARNINGS',
          '  npc no quests   — NPC exists but has no quests (no gameplay function)',
          '  npc no dialogue — NPC has no NPC_DIALOGUES entry',
          '  terrain no mon  — terrain has no monsters defined',
          '',
          'FIXING ERRORS',
          '  1. Run audit to get the error list',
          '  2. For broken references: create the missing entity or fix the key',
          '  3. For typos in existing keys: use /rename or /swap endpoints',
          '  4. Run audit again to confirm errors dropped to zero',
          '',
          `  e.g. ./bin/api audit`,
          `      ./bin/api audit --raw | jq '.errors'`,
        ].join('\n'),
      },

      curl: {
        title: 'curl Cheat Sheet',
        body: [
          `CURL CHEAT SHEET  —  ${b}`,
          '',
          '# Health & info',
          `curl ${b}/api/ping`,
          `curl ${b}/api/audit`,
          `curl ${b}/api/schema`,
          `curl ${b}/api/flags`,
          '',
          '# Read entities',
          `curl ${b}/api/node/BK`,
          `curl ${b}/api/quest/quest_wis_01`,
          `curl ${b}/api/monster/goblin`,
          `curl ${b}/api/terrain/forest`,
          `curl ${b}/api/location/BK`,
          `curl ${b}/api/quest/quest_wis_01/chain`,
          '',
          '# List',
          `curl ${b}/api/list/node`,
          `curl ${b}/api/list/quest`,
          `curl ${b}/api/list/monster`,
          `curl ${b}/api/list/terrain`,
          `curl '${b}/api/list/quest?node=BK'`,
          '',
          '# Export',
          `curl '${b}/api/export/quest_db?format=json'`,
          `curl '${b}/api/export/all?format=module'`,
          '',
          '# Create',
          `curl -XPOST ${b}/api/node    -H 'Content-Type: application/json' -d '{"code":"XX","label":"New Node","act":1}'`,
          `curl -XPOST ${b}/api/quest   -H 'Content-Type: application/json' -d '{"id":"quest_xx_01","type":"combat","title":"...","activateNode":"XX"}'`,
          `curl -XPOST ${b}/api/monster -H 'Content-Type: application/json' -d '{"key":"new_mob","name":"New Mob","ac":12,"hp":10,"atk":3,"dmgDie":4,"dmgCount":1,"dmgFlat":1,"tier":"easy"}'`,
          `curl -XPOST ${b}/api/terrain -H 'Content-Type: application/json' -d '{"key":"new_terrain","label":"New Terrain","monsters":["new_mob"]}'`,
          '',
          '# Update',
          `curl -XPUT ${b}/api/node/XX    -H 'Content-Type: application/json' -d '{"label":"Updated Label"}'`,
          `curl -XPUT ${b}/api/quest/q_01 -H 'Content-Type: application/json' -d '{"failText":"..."}'`,
          '',
          '# Delete (nonce required)',
          `NONCE=$(curl -s -XPOST ${b}/api/nonce -H 'Content-Type: application/json' -d '{"type":"node","id":"XX"}' | jq -r .nonce)`,
          `curl -XDELETE ${b}/api/node/XX -H "X-Nonce: $NONCE"`,
          '',
          '# Save / restart',
          `curl -XPOST ${b}/api/save`,
          `curl -XPOST ${b}/api/restart`,
          '',
          '# Help topics',
          `curl ${b}/api/help`,
          `curl ${b}/api/help/modes`,
          `curl ${b}/api/help/nonce`,
          `curl ${b}/api/help/quest`,
          `curl ${b}/api/help/wizard`,
        ].join('\n'),
      },

      workflow: {
        title: 'api.sh Workflow — Search → Inspect → Edit',
        body: [
          'PREFERRED TOOL',
          '  Always use ./bin/api for day-to-day work. Raw curl is a fallback only.',
          '  api.sh handles nonces, retry/backoff, pipe-safe JSON, and queued writes.',
          '  Run  ./bin/api --help  for the full command reference.',
          '  Run  GET /api/help/cli  for the live api.sh manual from this server.',
          '',
          'THE COMMON CYCLE — search → inspect → edit',
          '  Never guess an ID. Search first, fetch full details, then edit.',
          '',
          '── QUESTS ───────────────────────────────────────────────────────',
          '',
          '  # 1. Find by keyword or filter',
          '  ./bin/api list quest --q "ledger"',
          '  ./bin/api list quest --arc shk --q "merchant"',
          '  ./bin/api list quest --node BK --type skill_check',
          '',
          '  # 2. Fetch all fields',
          '  ./bin/api get quest shk6_act1',
          '  #  → desc, passText, failText, npc, activateNode, checkDC …',
          '',
          '  # 3. Patch the field(s) you need',
          '  ./bin/api put quest shk6_act1 desc="Egil Thorvaldsen, a Birka wool factor..."',
          '  ./bin/api put quest shk6_act1 npc=egil_thorvaldsen checkDC=14',
          '  # Multi-field via JSON pipe:',
          '  echo \'{"desc":"...","passText":"...","failText":"..."}\' | ./bin/api put quest shk6_act1',
          '',
          '── NODES ────────────────────────────────────────────────────────',
          '',
          '  # 1. Find the node',
          '  ./bin/api list node --q "weimar"',
          '  ./bin/api list node --terrain scholars_qtr',
          '',
          '  # 2. Composite view — node + quests + NPCs + monsters',
          '  ./bin/api location NUE',
          '  ./bin/api get node NUE   # → label, terrain, coords, N/E/S/W, quest list',
          '',
          '  # 3. Edit',
          '  ./bin/api put node NUE label="Scholar\'s Quarter — Weimar (Revised)"',
          '  ./bin/api put node NUE N=BMA S=KRN',
          '',
          '── NPCs ─────────────────────────────────────────────────────────',
          '',
          '  # 1. Find the NPC',
          '  ./bin/api list npc --q "egil"',
          '  ./bin/api list npc --node BK',
          '  ./bin/api list npc --occupation "clerk"',
          '',
          '  # 2. Fetch details — quests linked, node, occupation',
          '  ./bin/api get npc egil_thorvaldsen',
          '',
          '  # 3. Edit or link a quest',
          '  ./bin/api put npc egil_thorvaldsen occupation="wool factor and Hanseatic broker"',
          '  ./bin/api put quest shk6_act1 npc=egil_thorvaldsen',
          '',
          '── MONSTERS ─────────────────────────────────────────────────────',
          '',
          '  # 1. Find by terrain or keyword',
          '  ./bin/api list monster --terrain crypt',
          '  ./bin/api list monster --q "shadow" --tier easy',
          '',
          '  # 2. Inspect stat block',
          '  ./bin/api get monster shadow',
          '',
          '  # 3. Tune stats',
          '  ./bin/api put monster shadow hp=22 ac=13 tier=medium',
          '',
          '── TERRAIN ──────────────────────────────────────────────────────',
          '',
          '  # 1. Find terrain key (needed when creating nodes)',
          '  ./bin/api list terrain --q "scholar"',
          '  ./bin/api list terrain --ids',
          '',
          '  # 2. See which monsters are assigned',
          '  ./bin/api get terrain scholars_qtr',
          '  ./bin/api list monster --terrain scholars_qtr',
          '',
          '  # 3. Edit',
          '  ./bin/api put terrain scholars_qtr label="Scholar\'s Quarter"',
          '',
          '── CREATE → VERIFY → COMMIT ─────────────────────────────────────',
          '',
          '  ./bin/api post npc key=marta_vby name="Marta" node=VBY occupation="Flemish intake clerk"',
          '  ./bin/api get npc marta_vby                   # confirm it landed',
          '  ./bin/api list quest --arc shk --q "format"   # find quest ID',
          '  ./bin/api put quest shk6_act2 npc=marta_vby   # link it',
          '  ./bin/api audit --raw | jq \'{errors:.errors|length,warnings:.warnings|length}\'',
          '',
          '── BULK SEARCH WITH jq ──────────────────────────────────────────',
          '',
          '  # Quests missing desc',
          '  ./bin/api export quest_db --raw | jq \'[to_entries[]|select(.value.desc==""or.value.desc==null)|.key]\'',
          '',
          '  # All quests for a specific NPC',
          '  ./bin/api list quest --npc egil_thorvaldsen',
          '',
          '  # Nodes in act 2 with no quests',
          '  ./bin/api list node --act 2 --has-quests false',
          '',
          '  # NPC keys at a node',
          '  ./bin/api list npc --node NUE --ids',
          '',
          'MORE',
          '  ./bin/api --help             full command reference',
          `  GET ${b}/api/help/cli    live ./bin/api --help output from server`,
          `  GET ${b}/api/help/wizard full create workflow`,
          `  GET ${b}/api/help/audit  fixing errors and warnings`,
        ].join('\n'),
      },
    };

    // cli topic — run ./bin/api --help live and return current output
    if (topic === 'cli') {
      const { execFile } = require('child_process');
      const CLI = './bin/api --help';
      const apiCli = path.join(ROOT, 'bin', 'api');
      return new Promise(resolve => {
        execFile(apiCli, ['--help'], { timeout: 8000, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
          const output = (stdout || '') + (stderr || '');
          const title  = 'WBAPI CLI Reference';
          const plain  = (url.searchParams.get('format') || 'text') === 'text';
          // A live topic that carries nothing is a failure, not an empty page: the whole
          // claim of this topic is that it ran something.
          if (err || !output.trim()) {
            const error = `${CLI} produced no output${err ? `: ${err.message}` : ''}`;
            logResponse(method, url.pathname, 502, error);
            if (plain) {
              cors(res);
              res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
              return resolve(res.end(`\n${error}\n\n`));
            }
            return resolve(json(res, 502, { ok: false, error, topic, source: CLI }));
          }
          logResponse(method, url.pathname, 200, title);
          if (plain) {
            cors(res);
            res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
            return resolve(res.end(`\n${title}\n${'─'.repeat(title.length)}\n\n${output}\n`));
          }
          resolve(json(res, 200, { topic, title, text: output, live: true, source: CLI }));
        });
      });
    }

    // `cli` is served above and is not a HELP key, so the servable set is not Object.keys(HELP).
    const TOPIC_NAMES = [...Object.keys(HELP), 'cli'];
    const plain = method === 'GET' && (url.searchParams.get('format') || 'text') === 'text';
    const entry = HELP[topic];
    if (!entry) {
      const error = `unknown help topic '${topic}'`;
      logResponse(method, url.pathname, 404, error);
      if (plain) {
        cors(res);
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(`\n${error}\n\nTOPICS\n${TOPIC_NAMES.map(t => '  ' + t).join('\n')}\n\nGET /api/help   for the index.\n\n`);
      }
      return json(res, 404, { ok: false, error, topic, topics: TOPIC_NAMES });
    }
    logResponse(method, url.pathname, 200, entry.title);
    if (plain) {
      cors(res);
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(`\n${entry.title}\n${'─'.repeat(entry.title.length)}\n\n${entry.body}\n\n`);
    }
    return json(res, 200, { topic, title: entry.title, text: entry.body, topics: TOPIC_NAMES });
  }

  // ── 67 ──
  if (parts[0] === '67') {
    logResponse(method, url.pathname, 200, '⁶⁷');
    return json(res, 200, {
      ok: true,
      year: 1367,
      leet: 1337,
      port: PORT,
      node: 'LXVII67',
      note: '67 > 69. self-serve. double dab. taps chest.',
      faith: 'faith_folk',
      puzzle: 'two must arrive alone and answer the same question without conferring. the jester does not ask it aloud.',
      dab: '⁶⁷',
    });
  }

  // ── Health ──
  if (parts[0] === 'ping') {
    const nNodes = Object.keys(WBAPI.nodeMap).length;
    const nQuests = Object.keys(WBAPI.questDb).length;
    const nMonsters = Object.keys(WBAPI.monsterPool).length;
    const nTerrains = Object.keys(WBAPI.worldDb).length;
    const nFish = WBAPI.fishPool.length + WBAPI.nightFishPool.length;
    const resp = { ok:true, pid: process.pid, loaded: WBAPI.loaded, file: path.basename(GAME_FILE),
      nodes:nNodes, quests:nQuests, monsters:nMonsters,
      fish:nFish, lakeMagic:Object.keys(WBAPI.lakeMagicDb).length };
    logRow(`${nNodes} nodes  ·  ${nQuests} quests  ·  ${nMonsters} monsters  ·  ${nTerrains} terrains  ·  ${nFish} fish`);
    logResponse(method, url.pathname, 200, 'ok');
    return json(res, 200, resp);
  }

  // ── §MESH-01: world manifest (compatibility identity + per-part mod diagnosis) ──
  if (parts[0] === 'manifest' && method === 'GET') {
    const m = getManifest();
    logResponse(method, url.pathname, 200, `manifest ${m.engineVer} wh:${m.worldHash}`);
    return json(res, 200, { ok: true, serverId: getServerId(), addr: meshAdvertise(), ...m,
      peers: [...MESH.peers.keys()], remoteOrigins: MESH.remote.size });
  }

  // ── §MESH-01d: tracker routes — announce + peers (rendezvous only) ──
  if (parts[0] === 'tracker' && parts[1] === 'announce' && method === 'POST') {
    if (!meshRateAllows(req.socket.remoteAddress)) {
      logResponse(method, url.pathname, 429, 'tracker/announce: rate limited');
      return json(res, 429, { ok: false, reason: 'rate' });
    }
    let tb;
    try { tb = await readBody(req); } catch { return json(res, 400, { ok: false, error: 'Invalid JSON' }); }
    trackerSweep();
    const { serverId, addr, proto, engineVer, worldHash, universeHash, contentHash } = tb || {};
    if (!/^[0-9a-f]{32}$/.test(serverId || '') || !MESH_ADDR.test(addr || '') || !proto || !engineVer || !worldHash) {
      logResponse(method, url.pathname, 400, 'tracker/announce: bad fields');
      return json(res, 400, { ok: false, error: 'serverId, addr, proto, engineVer, worldHash required' });
    }
    if (!aclAllows({ serverId, ip: req.socket.remoteAddress, worldHash, universeHash })) {
      logResponse(method, url.pathname, 403, `tracker/announce refused by ACL: ${serverId.slice(0, 8)}`);
      return json(res, 403, { ok: false, reason: 'acl' });
    }
    if (!TRACKER.has(serverId) && TRACKER.size >= TRACKER_MAX_RECORDS) {
      logResponse(method, url.pathname, 503, 'tracker full');
      return json(res, 503, { ok: false, reason: 'tracker-full' });
    }
    TRACKER.set(serverId, { addr, proto, engineVer, worldHash, universeHash, contentHash, playerCount: (tb.playerCount | 0),
      name: String(tb.name || '').slice(0, 60), worldName: String(tb.worldName || '').slice(0, 40),
      packs: cleanPacks(tb.packs), lastSeen: Date.now() });
    trackerMarkDirty();   // §MESH-01-FU 12 (flag lives in mesh.js)
    pushTraffic('in', 'announce', addr, true, `${serverId.slice(0, 8)} · wh:${String(worldHash).slice(0, 8)} · ${tb.playerCount | 0} player(s)`);
    // Same-group peers only — incompatible worlds are segregated, never mixed.
    const group = [];
    for (const [id, r] of TRACKER)
      if (id !== serverId && r.proto === proto && r.engineVer === engineVer && sameUniverse(r, { worldHash, universeHash }))
        group.push({ serverId: id, addr: r.addr, playerCount: r.playerCount });
    const peers = group.sort(() => 0.5 - Math.random()).slice(0, 8);
    logResponse(method, url.pathname, 200, `announce ${serverId.slice(0, 8)} @${addr} wh:${String(worldHash).slice(0, 8)} → ${peers.length} peer(s)`);
    return json(res, 200, { ok: true, peers, ttlMs: TRACKER_TTL });
  }
  // ── §MESH-01d2: tracker↔tracker federation sync (bidirectional exchange) ──
  if (parts[0] === 'tracker' && parts[1] === 'sync' && method === 'POST') {
    if (!meshRateAllows(req.socket.remoteAddress)) {
      logResponse(method, url.pathname, 429, 'tracker/sync: rate limited');
      return json(res, 429, { ok: false, reason: 'rate' });
    }
    let sb;
    try { sb = await readBody(req); } catch { return json(res, 400, { ok: false, error: 'Invalid JSON' }); }
    if (!/^[0-9a-f]{32}$/.test((sb && sb.serverId) || '')) {
      logResponse(method, url.pathname, 400, 'tracker/sync: bad serverId');
      return json(res, 400, { ok: false, error: 'serverId required' });
    }
    if (!aclAllows({ serverId: sb.serverId, ip: req.socket.remoteAddress })) {
      pushTraffic('in', 'federate', sb.serverId.slice(0, 8), false, 'refused: ACL');
      logResponse(method, url.pathname, 403, 'tracker/sync refused by ACL');
      return json(res, 403, { ok: false, reason: 'acl' });
    }
    trackerSweep();
    const merged = trackerMergeRecords(sb.records, req.socket.remoteAddress);
    pushTraffic('in', 'federate', sb.serverId.slice(0, 8), true, `merged ${merged} of ${(sb.records || []).length} · table ${TRACKER.size}`);
    logResponse(method, url.pathname, 200, `tracker sync ⇄ ${sb.serverId.slice(0, 8)}: merged ${merged}, table ${TRACKER.size}`);
    return json(res, 200, { ok: true, merged, records: trackerRecordsOut() });
  }

  // §MESH-03d — the pack index: which live servers say they hold which pack.
  if (parts[0] === 'tracker' && parts[1] === 'packs' && method === 'GET') {
    trackerSweep();
    logResponse(method, url.pathname, 200, `pack index: ${trackerPackIndex().length} pack(s)`);
    return json(res, 200, { ok: true, packs: trackerPackIndex() });
  }
  if (parts[0] === 'tracker' && parts[1] === 'peers' && method === 'GET') {
    trackerSweep();
    const wh = url.searchParams.get('wh'), uh = url.searchParams.get('uh'), ev = url.searchParams.get('ev'), pr = url.searchParams.get('p');
    const rows = [];
    for (const [id, r] of TRACKER)
      if ((!wh || r.worldHash === wh) && (!uh || r.universeHash === uh) && (!ev || r.engineVer === ev) && (!pr || String(r.proto) === pr))
        rows.push({ serverId: id, ...r, worldTag: worldTag(r.worldName, r.worldHash) });
    if ((url.searchParams.get('format') || '') === 'txt') {
      cors(res);
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      logResponse(method, url.pathname, 200, `peers txt: ${rows.length} row(s)`);
      return res.end([
        `# coc mesh bootstrap — generated by tracker ${getServerId().slice(0, 8)} at ${new Date().toISOString()}`,
        ...rows.map((r) => `${r.addr} ${r.engineVer} ${r.worldHash}`), '',
      ].join('\n'));
    }
    logResponse(method, url.pathname, 200, `peers: ${rows.length} row(s)`);
    return json(res, 200, { ok: true, count: rows.length, servers: rows });
  }

  // ── §MESH-01d3: world download — the single file IS the server ──
  // Serves this server's play.html verbatim with identity headers. The
  // RECEIVING side carries the safety story: the worldbuilder ⬇ button sits
  // behind a BIG WARNING modal (someone else's CODE, MIT, inspect first) and
  // scripts/world-diff.js shows the modification set. Never a write path.
  if (parts[0] === 'world' && parts[1] === 'download' && method === 'GET') {
    const m = getManifest();
    const src = WBAPI._rawSrc || '';
    cors(res);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Disposition': `attachment; filename="world-${getServerId().slice(0, 8)}-${m.worldHash}.html"`,
      'X-COC-ServerId': getServerId(), 'X-COC-WorldHash': m.worldHash, 'X-COC-EngineVer': m.engineVer,
      'X-R2H-ServerId': getServerId(), 'X-R2H-WorldHash': m.worldHash, 'X-R2H-EngineVer': m.engineVer,
    });
    pushTraffic('out', 'world', req.socket.remoteAddress, true, `download served (${src.length} B)`);
    logResponse(method, url.pathname, 200, `world download (${src.length} B)`);
    return res.end(src);
  }

  // ── §MESH-01 UI: one-call mesh status for the worldbuilder 🌐 Mesh tab ──
  if (parts[0] === 'mesh' && parts[1] === 'status' && method === 'GET') {
    trackerSweep();
    const m = getManifest();
    const now = Date.now();
    const peers = [...MESH.peers.entries()].map(([addr, r]) => ({
      addr, serverId: r.serverId ? r.serverId.slice(0, 8) : null,
      live: !!(r.lastSeen && now - r.lastSeen < 3 * MESH_GOSSIP_MS + 2000),
      lastSeenMs: r.lastSeen ? now - r.lastSeen : null, lastErr: r.lastErr || null,
    }));
    const remotePlayers = [];
    for (const [oid, rec] of MESH.remote) {
      if (now - rec.lastSeen > MESH_ORIGIN_TTL) continue;
      for (const [, p] of rec.sessions) remotePlayers.push({ name: p.name, r: p.r, c: p.c, server: oid.slice(0, 8) });
    }
    const groups = {};
    for (const [, r] of TRACKER) {
      const k = `${r.engineVer} · ${r.worldHash}`;
      groups[k] = groups[k] || { engineVer: r.engineVer, worldHash: r.worldHash, universeHash: r.universeHash || null,
        worldTag: worldTag(r.worldName, r.worldHash), servers: 0, players: 0 };
      groups[k].servers++; groups[k].players += r.playerCount || 0;
    }
    logResponse(method, url.pathname, 200, `mesh status: ${peers.length} peer(s) · ${remotePlayers.length} remote player(s) · ${MESH.traffic.length} pkt(s)`);
    return json(res, 200, {
      ok: true, trackerMode: TRACKER_MODE, serverId: getServerId().slice(0, 8), addr: meshAdvertise(),
      name: SERVER_NAME,
      reachability: { bind: BIND_ADDR, advertise: meshAdvertise(), warnings: meshReachabilityWarnings() },
      proto: m.proto, engineVer: m.engineVer, worldName: m.worldName, worldTag: m.worldTag,
      worldHash: m.worldHash, universeHash: m.universeHash, contentHash: m.contentHash, parts: m.parts,
      trackerUrls: [...new Set([...TRACKER_URLS, ...MESH_TRACKER_URLS])],
      // §MESH-01-FU 12: who this tracker federates with (flags + peers.txt + bootstrap)
      ...(TRACKER_MODE ? { federationPeers: [...new Set(TRACKER_PEER_URLS)] } : {}),
      acl: { mode: getAcl().mode || 'open', file: path.basename(ACL_FILE) },
      rate: { limit: MESH_RATE_LIMIT, burst: MESH_RATE_BURST },
      localPlayers: SESSIONS.size, peers, remotePlayers,
      trackerGroups: Object.values(groups),
      traffic: MESH.traffic.slice(-100).reverse(),
    });
  }

  // ── §MESH-02: ACL read/edit + opt-in blocklist sharing ──
  // Design: lab-reports/lab-report-mesh02-connections-ui.md §3.1. Blocklists are
  // share-OUT only (D2): this server never fetches or auto-imports a peer's list.
  if (parts[0] === 'mesh' && parts[1] === 'acl' && (method === 'GET' || method === 'PUT')) {
    const ACL_LIST_KEYS = ['blockServerIds', 'blockIps', 'blockWorldHashes', 'allowServerIds', 'allowIps', 'allowWorldHashes', 'allowAuthors'];
    const readAclFile = () => { try { return JSON.parse(fs.readFileSync(ACL_FILE, 'utf8')); } catch { return null; } };
    const publicAcl = raw => {
      const a = raw || {};
      const out = { mode: a.mode === 'allowlist' ? 'allowlist' : 'open', shareBlocklist: a.shareBlocklist === true };
      for (const k of ACL_LIST_KEYS) out[k] = Array.isArray(a[k]) ? a[k].filter(v => typeof v === 'string') : [];
      return out;
    };
    if (method === 'GET') {
      const raw = readAclFile();
      logResponse(method, url.pathname, 200, `mesh acl: mode=${publicAcl(raw).mode}${raw !== null ? '' : ' (no file — defaults)'}`);
      return json(res, 200, { ok: true, file: path.basename(ACL_FILE), exists: raw !== null, acl: publicAcl(raw) });
    }
    let ab;
    try { ab = await readBody(req); } catch { return json(res, 400, { ok: false, error: 'Invalid JSON' }); }
    const allowed = new Set(['mode', 'shareBlocklist', ...ACL_LIST_KEYS]);
    for (const k of Object.keys(ab || {})) {
      if (!allowed.has(k)) {
        logResponse(method, url.pathname, 400, `mesh acl: unknown field ${k}`);
        return json(res, 400, { ok: false, error: `unknown field: ${k}` });
      }
    }
    if ('mode' in ab && !['open', 'allowlist'].includes(ab.mode))
      return json(res, 400, { ok: false, error: "mode must be 'open' or 'allowlist'" });
    if ('shareBlocklist' in ab && typeof ab.shareBlocklist !== 'boolean')
      return json(res, 400, { ok: false, error: 'shareBlocklist must be boolean' });
    for (const k of ACL_LIST_KEYS)
      if (k in ab && !(Array.isArray(ab[k]) && ab[k].length <= 200 && ab[k].every(v => typeof v === 'string' && v.trim())))
        return json(res, 400, { ok: false, error: `${k} must be an array of ≤200 non-empty strings` });
    // Merge over the existing file so '//'-comment keys and unknown operator notes survive.
    const cur = readAclFile() || {};
    for (const k of Object.keys(ab)) cur[k] = Array.isArray(ab[k]) ? [...new Set(ab[k].map(v => v.trim()))] : ab[k];
    fs.writeFileSync(ACL_FILE, JSON.stringify(cur, null, 2) + '\n');   // mtime bump → mesh.js hot-reloads on next packet
    logResponse(method, url.pathname, 200, `mesh acl updated (${Object.keys(ab).join(', ')}) → mode=${publicAcl(cur).mode}`);
    return json(res, 200, { ok: true, file: path.basename(ACL_FILE), acl: publicAcl(cur) });
  }
  if (parts[0] === 'mesh' && parts[1] === 'blocklist' && method === 'GET') {
    const a = getAcl();
    if (a.shareBlocklist !== true) {
      logResponse(method, url.pathname, 403, 'mesh blocklist: not shared');
      return json(res, 403, { ok: false, reason: 'not-shared' });
    }
    const pick = k => (Array.isArray(a[k]) ? a[k] : []);
    const lists = { blockServerIds: pick('blockServerIds'), blockIps: pick('blockIps'), blockWorldHashes: pick('blockWorldHashes') };
    logResponse(method, url.pathname, 200, `mesh blocklist shared: ${lists.blockServerIds.length + lists.blockIps.length + lists.blockWorldHashes.length} entrie(s)`);
    return json(res, 200, { ok: true, serverId: getServerId(), engineVer: getManifest().engineVer, ...lists });
  }

  // ── §MESH-02(i): runtime connect — dial a peer or tracker without a restart ──
  // {addr:'host:port'} seeds a gossip peer (dialed by the round we trigger here);
  // {tracker:'http(s)://…'} adds an announce target. Same shapes the boot-time
  // flags feed (--peer / TRACKER_URL) — this is the worldbuilder Mesh tab's
  // Connect button. Outbound dials still pass the ACL like any gossip round.
  if (parts[0] === 'mesh' && parts[1] === 'connect' && method === 'POST') {
    let cb;
    try { cb = await readBody(req); } catch { return json(res, 400, { ok: false, error: 'Invalid JSON' }); }
    const addr = meshAddrNorm(cb.addr);
    const tracker = String(cb.tracker || '').trim().replace(/\/+$/, '');
    if (!addr && !tracker) {
      logResponse(method, url.pathname, 400, 'mesh connect: addr or tracker required');
      return json(res, 400, { ok: false, error: "body.addr ('host:port') or body.tracker ('http(s)://…') required" });
    }
    if (addr) {
      if (!MESH_ADDR.test(addr)) return json(res, 400, { ok: false, error: "addr must be 'host:port' or 'https://host:port'" });
      if (addr === meshAdvertise()) return json(res, 400, { ok: false, error: 'that is this server' });
      if (!MESH.peers.has(addr)) MESH.peers.set(addr, { serverId: null, lastSeen: 0, lastErr: null });
      pushTraffic('out', 'connect', addr, true, 'peer added via /api/mesh/connect');
    }
    if (tracker) {
      if (!/^https?:\/\/[\w.-]+(:\d+)?$/.test(tracker)) return json(res, 400, { ok: false, error: "tracker must be 'http(s)://host[:port]'" });
      addTrackerUrl(tracker);
      pushTraffic('out', 'connect', tracker, true, 'tracker added via /api/mesh/connect');
    }
    // Dial NOW instead of waiting out the interval — connect should feel instant.
    try { if (addr) await meshGossipRound(); } catch {}
    try { if (tracker) await (TRACKER_MODE ? trackerFederateRound() : trackerAnnounceRound()); } catch {}
    const peer = addr ? MESH.peers.get(addr) : null;
    logResponse(method, url.pathname, 200, `mesh connect: ${[addr && `peer ${addr}`, tracker && `tracker ${tracker}`].filter(Boolean).join(' + ')}`);
    return json(res, 200, { ok: true, ...(addr ? { addr, peer: { serverId: peer && peer.serverId, lastErr: peer && peer.lastErr, live: !!(peer && peer.lastSeen && Date.now() - peer.lastSeen < 3 * MESH_GOSSIP_MS + 2000) } } : {}),
      ...(tracker ? { tracker, trackerUrls: [...new Set([...TRACKER_URLS, ...MESH_TRACKER_URLS, ...TRACKER_PEER_URLS])] } : {}) });
  }

  // ── §MESH-01: gossip ingress — compat gate → ACL → single-writer merge ──
  if (parts[0] === 'mesh' && parts[1] === 'gossip' && method === 'POST') {
    if (!meshRateAllows(req.socket.remoteAddress)) {
      logResponse(method, url.pathname, 429, 'gossip: rate limited');
      return json(res, 429, { ok: false, reason: 'rate' });
    }
    let gbody;
    try { gbody = await readBody(req); } catch { return json(res, 400, { ok: false, error: 'Invalid JSON' }); }
    const out = meshIngest(gbody, req.socket.remoteAddress);
    logResponse(method, url.pathname, out.status,
      out.status === 200 ? `gossip ok ⇄ ${String(gbody && gbody.serverId).slice(0, 8)}` : `gossip refused: ${out.body.reason}`);
    return json(res, out.status, out.body);
  }

  // §MESH-03f-FU: a peer hands on a private message for a player hosted here. The
  // relaying server signs the hop (§MESH-03g envelope) and vouches for the sender's
  // key as the origin of their ledgerPid; the player's own signature is checked again.
  if (parts[0] === 'mesh' && parts[1] === 'dm' && method === 'POST') {
    if (!meshRateAllows(req.socket.remoteAddress)) {
      logResponse(method, url.pathname, 429, 'mesh/dm: rate limited');
      return json(res, 429, { ok: false, reason: 'rate' });
    }
    let d;
    try { d = await readBody(req); } catch { return json(res, 400, { ok: false, error: 'Invalid JSON' }); }
    const from = (d && d.addr) || req.socket.remoteAddress;
    const refuse = (status, reason, error) => {
      pushTraffic('in', 'dm', from, false, `refused: ${reason}`);
      logResponse(method, url.pathname, status, `mesh/dm refused: ${reason}`);
      return json(res, status, { ok: false, reason, ...(error ? { error } : {}) });
    };
    if (!d || !/^[0-9a-f]{32}$/.test(d.serverId || '') || d.serverId === getServerId()) return refuse(400, 'bad-serverId');
    const unproven = verifyEnvelope(d);
    if (unproven) return refuse(401, unproven);
    if (!aclAllows({ serverId: d.serverId, ip: req.socket.remoteAddress })) return refuse(403, 'acl');
    pinEnvelope(d);
    const env = d.env;
    if (!env || String(env.from).split(':')[0] !== d.serverId.slice(0, 8)) return refuse(403, 'origin', 'env.from does not belong to the relaying server');
    if (String(env.to).split(':')[0] !== getServerId().slice(0, 8)) return refuse(404, 'not-hosted', 'env.to is not hosted on this server');
    const bad = dmEnvelopeCheck(env, typeof d.fromPub === 'string' ? d.fromPub : null);
    if (bad) return refuse(bad.status, 'envelope', bad.error);
    const n = dmDeliver(env.to, { env, fromPub: d.fromPub, fromName: String(d.fromName || '').slice(0, 60), server: d.serverId.slice(0, 8) });
    if (!n) return refuse(404, 'offline', `${env.to} is not online; nothing is stored, so send again when they are.`);
    pushTraffic('in', 'dm', from, true, `dm ${env.from} → ${env.to}`);
    logRow('dm', `${env.from} → ${env.to} (relayed in from ${d.serverId.slice(0, 8)})  ·  ${env.ct.length} ch ciphertext`);
    logResponse(method, url.pathname, 200, `mesh/dm delivered → ${env.to}`);
    return json(res, 200, { ok: true, delivered: n });
  }

  // ── Mode (fast | debug | trace) ──
  if (parts[0] === 'mode') {
    if (method === 'GET') {
      logResponse(method, url.pathname, 200, `mode=${currentMode}`);
      return json(res, 200, { mode: currentMode, verbose: VERBOSE, trace: TRACE });
    }
    if (method === 'POST') {
      let body;
      try { body = await readBody(req); } catch(e) { return json(res, 400, { error:'Invalid JSON' }); }
      const { mode } = body || {};
      if (!mode) return json(res, 400, { error:'body.mode required  (fast | debug | trace)' });
      if (!_applyMode(mode, true))
        return json(res, 400, { error:`Unknown mode "${mode}". Valid: fast, debug, trace` });
      log('INFO', `Mode changed → ${currentMode}`, { verbose: VERBOSE, trace: TRACE });
      logResponse(method, url.pathname, 200, `mode → ${currentMode}`);
      return json(res, 200, { ok: true, mode: currentMode, verbose: VERBOSE, trace: TRACE });
    }
    return json(res, 405, { error:'GET or POST' });
  }

  // ── Source (raw HTML for worldbuilder "Load from Server") ──
  if (parts[0] === 'source' && method === 'GET') {
    try {
      const src = fs.readFileSync(GAME_FILE, 'utf8');
      const kb = (src.length / 1024).toFixed(1);
      logRow('file', path.basename(GAME_FILE));
      logRow('size', `${kb} KB  ·  ${src.split('\n').length} lines`);
      logResponse(method, url.pathname, 200, `${kb} KB`);
      cors(res);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(src);
    } catch(e) {
      logResponse(method, url.pathname, 500, `read failed: ${e.message}`);
      return json(res, 500, { ok:false, error:e.message });
    }
    return;
  }

  // ── Nonce (one-time delete token) ──
  if (parts[0] === 'nonce') {
    if (method === 'POST') {
      let body;
      try { body = await readBody(req); } catch(e) {
        return json(res, 400, { error:'Invalid JSON' });
      }
      const { type, id } = body || {};
      if (!type || !id) return json(res, 400, { error:'body.type and body.id required' });
      // §DX-02l — `snapshot` is the one type with no collection behind it: the
      // sweep destroys FILES, not entries, so there is no key to resolve.
      const validTypes = ['node','quest','monster','npc','snapshot'];
      if (!validTypes.includes(type)) return json(res, 400, { error:`type must be one of: ${validTypes.join(', ')}` });
      const col = { node:WBAPI.nodeMap, quest:WBAPI.questDb, monster:WBAPI.monsterPool, npc:WBAPI.birkaNpcs }[type];
      const resolvedKey = col ? (WBAPI._findKey(col, id) || id) : id;
      const token = nonceIssue(type, resolvedKey);
      const expiresAt = new Date(Date.now() + NONCE_TTL).toISOString();
      logRow('type › id', `${type} › ${resolvedKey}`);
      logRow('token', `${token}  (expires in 5 min)`);
      logResponse('POST', '/api/nonce', 200, 'nonce issued');
      return json(res, 200, { nonce: token, type, id: resolvedKey, expiresAt });
    }
    logResponse(method, '/api/nonce', 405, 'POST only');
    return json(res, 405, { error:'POST only' });
  }

  // ── Restart (exits with code 0; external process is responsible for relaunch) ──
  if (parts[0] === 'restart' && method === 'POST') {
    logRow('exit(0)', 'shutting down — external process responsible for relaunch');
    logResponse(method, url.pathname, 200, 'restarting');
    res.writeHead(200, { 'Content-Type':'application/json', 'Access-Control-Allow-Origin':'*' });
    res.end(JSON.stringify({ ok:true, note:'Server shutting down. External process will relaunch.' }));
    server.close(() => { process.exit(0); });
    setTimeout(() => process.exit(0), 500);
    return;
  }

  // ── Reload ──
  if (parts[0] === 'reload' && method === 'POST') {
    try {
      reload();
      const stats = `${Object.keys(WBAPI.nodeMap).length} nodes  ·  ${Object.keys(WBAPI.questDb).length} quests  ·  ${Object.keys(WBAPI.monsterPool).length} monsters`;
      logRow('file', path.basename(GAME_FILE));
      logRow('loaded', stats);
      logResponse(method, url.pathname, 200, 'reload ok');
      return json(res, 200, {
        ok: true,
        note: 'Auto-reload is already active — the server watches play.html and reloads automatically on any external edit. Manual POST /api/reload is redundant unless the watcher missed an event.',
      });
    } catch(e) {
      log('ERROR', `Reload failed: ${e.message}`);
      logResponse(method, url.pathname, 500, `reload failed: ${e.message}`);
      return json(res, 500, { ok:false, error:e.message });
    }
  }

  // ── Save ──
  if (parts[0] === 'save' && method === 'POST') {
    // 1. Write timestamped backup (§DX-02k — this is the ONE surface that stamps
    //    on purpose; it lands beside the game file and feeds archive-snapshots.sh)
    // 2. Overwrite the primary game file and hot-reload it, restoring the previous file if a
    //    collection that had entries reloads empty
    let r;
    try { r = saveStampedGuarded(); }
    catch (e) {
      logResponse(method, url.pathname, 500, `save failed: ${e.message}`);
      return json(res, 500, { ok:false, error: e.message });
    }
    if (!r.ok) {
      logResponse(method, url.pathname, 500, r.error);
      return json(res, 500, { ...r, ...(r.path ? { backup: r.path } : {}) });
    }
    const backupPath = r.path;
    logRow('backup', backupPath);
    logRow('size',   `${(fs.statSync(backupPath).size / 1024).toFixed(1)} KB`);
    logRow('wrote', GAME_FILE);
    logRow('reload', 'memory refreshed from disk');
    logResponse(method, url.pathname, 200, `saved → reloaded`);
    return json(res, 200, { ok:true, backup: backupPath, primary: GAME_FILE, bytes: fs.statSync(backupPath).size });
  }

  // ── Snapshots (§DX-02l) — the dated backups POST /api/save leaves behind ──
  if (parts[0] === 'snapshots' && method === 'GET') {
    const { dir, snapshots, totalBytes } = listSnapshots();
    logRow('dir', dir);
    logRow('snapshots', `${snapshots.length}  ·  ${(totalBytes / 1048576).toFixed(1)} MB  ·  ${snapshots.filter(s => s.archived).length} archived`);
    logResponse(method, url.pathname, 200, `${snapshots.length} snapshot(s)`);
    return json(res, 200, { ok:true, dir, count:snapshots.length, totalBytes,
      archived: snapshots.filter(s => s.archived).length, snapshots,
      note:'./archive-snapshots.sh patches each into build/milepoints/patches and removes it. DELETE /api/snapshots (./bin/api snapshots --sweep) deletes only ones already in that chain.' });
  }

  // DELETE /api/snapshots — sweep. Nonce-guarded like every other destructive
  // route, and it will not discard a snapshot the patch chain has never seen
  // unless you say `force` (that snapshot is the only copy of its state).
  if (parts[0] === 'snapshots' && method === 'DELETE') {
    const nonce = req.headers['x-nonce'] || url.searchParams.get('nonce');
    if (!nonce) {
      logResponse(method, url.pathname, 403, 'sweep requires X-Nonce');
      return json(res, 403, { ok:false,
        error:'DELETE /api/snapshots requires a nonce. POST /api/nonce with {type:"snapshot",id:"sweep"} first.',
        hint:'./bin/api snapshots --sweep does this for you.' });
    }
    const nc = nonceConsume(nonce, 'snapshot', 'sweep');
    if (!nc.ok) {
      logResponse(method, url.pathname, 403, `nonce rejected: ${nc.error}`);
      return json(res, 403, { ok:false, error: nc.error });
    }
    const force = /^(1|true|yes)$/i.test(url.searchParams.get('force') || '');
    const { dir, snapshots } = listSnapshots();
    const deleted = [], skipped = [];
    let freedBytes = 0;
    for (const s of snapshots) {
      if (!s.archived && !force) {
        skipped.push({ name:s.name, reason:'not in the build/milepoints/patches chain — run ./archive-snapshots.sh to keep its delta, or sweep with force to discard it' });
        continue;
      }
      try { fs.unlinkSync(path.join(dir, s.name)); deleted.push(s.name); freedBytes += s.bytes; }
      catch (e) { skipped.push({ name:s.name, reason:e.message }); }
    }
    logRow('deleted', `${deleted.length}  ·  ${(freedBytes / 1048576).toFixed(1)} MB freed`);
    if (skipped.length) logRow('kept', `${skipped.length} unarchived (force to discard)`);
    logResponse(method, url.pathname, 200, `swept ${deleted.length}`);
    return json(res, 200, { ok:true, dir, deleted, skipped, freedBytes, forced: force });
  }

  // ── Schema ──
  if (parts[0] === 'schema') {
    const type = parts[1];
    if (type && !SCHEMAS[type]) {
      logResponse(method, url.pathname, 404, `unknown schema type: ${type}`);
      return json(res, 404, { error: `Unknown schema type "${type}". Available: ${Object.keys(SCHEMAS).filter(k=>!k.startsWith('_')).join(', ')}` });
    }
    const result = type ? SCHEMAS[type] : SCHEMAS;
    const fields = type ? Object.keys(result.fields||{}).length : Object.keys(result).filter(k=>!k.startsWith('_')).length;
    logRow('type', type || '(all)');
    logRow('fields', fields);
    logResponse(method, url.pathname, 200, type ? `schema/${type}` : 'all schemas');
    return json(res, 200, result);
  }

  // ── Diff summary ──
  if (parts[0] === 'diff' && method === 'GET') {
    logResponse(method, url.pathname, 200, 'diff');
    return json(res, 200, { pending: 0, note: 'Every write route saves before it answers, so nothing is pending.' });
  }

  // ── Fish (FISH_DB) ────────────────────────────────────────────────────────
  if (parts[0] === 'fish') {
    const fishKey = parts[1];

    if (method === 'GET') {
      if (!fishKey) {
        const rankFilter  = url.searchParams.get('rank');
        const nightFilter = url.searchParams.get('night');
        let day   = WBAPI.fishPool.map(f => ({ ...f, isNight:false }));
        let night = WBAPI.nightFishPool.map(f => ({ ...f, isNight:true }));
        let all   = [...day, ...night];
        if (rankFilter !== null) all = all.filter(f => f.rank === Number(rankFilter));
        if (nightFilter === 'true') all = all.filter(f => f.isNight);
        if (nightFilter === 'false') all = all.filter(f => !f.isNight);
        all.sort((a, b) => a.rank - b.rank || (a.isNight ? 1 : -1));
        const dayN = all.filter(f=>!f.isNight).length, nightN = all.filter(f=>f.isNight).length;
        logRow('total', `${all.length} fish  ·  ${dayN} day  ·  ${nightN} night`);
        if (rankFilter||nightFilter) logRow('filter', [rankFilter&&`rank=${rankFilter}`, nightFilter&&`night=${nightFilter}`].filter(Boolean).join('  '));
        logRow('sample', sample(all.slice(0,4).map(f=>`${f.key}(r${f.rank})`), 4));
        logResponse(method, url.pathname, 200, `${all.length} fish`);
        return json(res, 200, { ok:true, count:all.length, fish: all });
      }
      const found = [...WBAPI.fishPool, ...WBAPI.nightFishPool].find(f => f.key === fishKey);
      if (!found) {
        logResponse(method, url.pathname, 404, `fish "${fishKey}" not found`);
        return json(res, 404, { error:`fish "${fishKey}" not found` });
      }
      const isNight = WBAPI.nightFishPool.some(f => f.key === fishKey);
      const drop    = WBAPI.monsterDrops[fishKey] || null;
      const monster = WBAPI.monsterPool[fishKey]  || null;
      logRow('fish', `${found.name}  ·  rank ${found.rank}  ·  ${isNight ? '🌙 night' : '☀ day'}`);
      if (drop) logRow('drop', drop.name);
      logResponse(method, url.pathname, 200, `fish/${fishKey}`);
      return json(res, 200, { ok:true, fish:{ ...found, isNight },
        connections:{ drop, monster }, _meta:{ canDelete: false } });
    }

    if (method === 'POST' && fishKey === 'simulate') {
      let body;
      try { body = await readBody(req); } catch(e) { return json(res, 400, { error:'Invalid JSON' }); }
      log('REQUEST', 'POST /api/fish/simulate', body);
      const dexMod   = Number(body.dexMod   || 0);
      const catchMod = Number(body.catchMod || 0);
      const typeMod  = Number(body.typeMod  || 0);
      const luckMod  = Number(body.luckMod  || 0);
      const rodBonus = Number(body.rodBonus || 0);
      const d20 = () => Math.ceil(Math.random() * 20);

      // Phase 1 — Cast (DEX)
      const castRoll  = d20();
      const castTotal = castRoll + dexMod;
      const castMod   = castTotal < 12 ? -2 : castTotal >= 17 ? 2 : 0;
      const castDesc  = castTotal < 12 ? 'clumsy(-2)' : castTotal >= 17 ? 'perfect(+2)' : 'clean(0)';

      // Phase 2 — Catch
      const catchRoll  = d20();
      const catchTotal = catchRoll + catchMod + castMod + rodBonus;
      const sizeKey    = catchTotal <= 5 ? null : catchTotal <= 10 ? 'small' : catchTotal <= 16 ? 'medium' : catchTotal <= 19 ? 'large' : catchTotal === 20 ? 'very_large' : 'legendary';
      const sizeLabel  = { small:'Small', medium:'Medium', large:'Large', very_large:'Very Large', legendary:'Legendary' };

      // Phase 3 — Type (only if something bites)
      let typeRoll = null, typeTotal = null, rarity = null, rarityLabel = null;
      let fishEntry = null, monsterEntry = null;
      if (sizeKey) {
        typeRoll  = d20();
        typeTotal = typeRoll + typeMod + luckMod;
        rarity    = typeTotal <= 5 ? 'common' : typeTotal <= 10 ? 'rare' : typeTotal <= 15 ? 'enchanted' : typeTotal <= 18 ? 'golden' : 'legendary';
        rarityLabel = { common:'Common', rare:'Rare', enchanted:'Enchanted', golden:'Golden', legendary:'Legendary' }[rarity];
        const TIER_RANKS = { small:[1,7], medium:[4,12], large:[8,16], very_large:[12,18], legendary:[16,20] };
        const [mn, mx] = TIER_RANKS[sizeKey];
        const eligible = [...WBAPI.fishPool, ...WBAPI.nightFishPool].filter(f => f.rank >= mn && f.rank <= mx);
        if (eligible.length) {
          fishEntry = eligible[Math.floor(Math.random() * eligible.length)];
          monsterEntry = WBAPI.monsterPool[fishEntry.key] || null;
        }
      }

      const result = {
        ok: true,
        phases: {
          cast:  { roll:castRoll,  mod:dexMod,   total:castTotal, castMod, desc:castDesc },
          catch: { roll:catchRoll, mod:catchMod, castMod, rodBonus, total:catchTotal, size:sizeKey, sizeLabel: sizeKey ? sizeLabel[sizeKey] : null },
          type:  sizeKey ? { roll:typeRoll, mod:typeMod, luckMod, total:typeTotal, rarity, rarityLabel } : null,
        },
        fish: fishEntry ? { ...fishEntry, monster:monsterEntry } : null,
        summary: sizeKey
          ? `${sizeLabel[sizeKey]} ${rarityLabel} — ${fishEntry?.name || 'unknown fish'}`
          : 'Nothing bites.',
      };
      logResponse(method, url.pathname, 200, `simulate: ${result.summary}`);
      return json(res, 200, result);
    }

    if (method === 'POST' && !fishKey) {
      let body;
      try { body = await readBody(req); } catch(e) { return json(res, 400, { error:'Invalid JSON' }); }
      log('REQUEST', 'POST /api/fish (create)', body);
      const { key, name, rank } = body;
      if (!key || !name || rank === undefined) {
        logResponse(method, url.pathname, 400, 'fish create: missing required fields');
        return json(res, 400, { error:'Required fields: key, name, rank' });
      }
      const allFish = [...WBAPI.fishPool, ...WBAPI.nightFishPool];
      if (allFish.find(f => f.key === key)) {
        logResponse(method, url.pathname, 409, `fish "${key}" already exists`);
        return json(res, 409, { error:`Fish "${key}" already exists` });
      }
      const isNight = !!body.isNight;
      const entry   = serializeFishEntry(body);
      const arrName = isNight ? 'NIGHT_FISH_POOL' : 'FISH_POOL';
      const ins = insertBeforeArrayClose('FISH_DB', entry);
      if (!ins.ok) { logResponse(method, url.pathname, 500, ins.error); return json(res, 500, ins); }
      const fishObj = { rank:Number(rank), key, name, ...(body.desc ? { desc:body.desc } : {}) };
      if (isNight) WBAPI.nightFishPool.push(fishObj); else WBAPI.fishPool.push(fishObj);
      WBAPI.fishPool.sort((a,b) => a.rank - b.rank);
      log('LOGIC', `Created fish "${key}" rank ${rank} (${isNight ? 'night' : 'day'} pool, inserted into ${arrName})`);
      logResponse(method, url.pathname, 201, `created fish "${key}"`);
      return saveAndRestart(res, 201, { ok:true, key, fish:fishObj });
    }
  }

  // ── Drops (MONSTER_DROPS) ────────────────────────────────────────────────
  if (parts[0] === 'drops' && method === 'GET') {
    const sellMin  = url.searchParams.get('sell');
    const nameQ    = (url.searchParams.get('q') || '').toLowerCase();
    let list = Object.entries(WBAPI.monsterDrops).map(([key, d]) => ({ key, ...d }));
    if (sellMin !== null) list = list.filter(d => (d.sell||0) >= Number(sellMin));
    if (nameQ) list = list.filter(d => (d.name||'').toLowerCase().includes(nameQ));
    list.sort((a, b) => (b.sell||0) - (a.sell||0));
    const totalValue = list.reduce((s, d) => s + (d.sell||0), 0);
    logRow('total', `${list.length} drops  ·  total sell value: ${totalValue}gp`);
    if (sellMin||nameQ) logRow('filter', [sellMin&&`sell≥${sellMin}`, nameQ&&`q=${nameQ}`].filter(Boolean).join('  '));
    logRow('sample', sample(list.slice(0,4).map(d=>`${d.key}(${d.sell}gp)`), 4));
    logResponse(method, url.pathname, 200, `${list.length} drops`);
    return json(res, 200, { ok:true, count:list.length, drops: list });
  }

  // ── Loot table (D100_TABLE) ──────────────────────────────────────────────
  if (parts[0] === 'loot') {
    const LOOT_TYPES = ['potion_minor','potion','potion_greater','potion_superior','scroll','flashbang','dagger','mainweapon','gold'];
    const idxPart = parts[1];

    if (method === 'GET') {
      const entries = WBAPI.d100Table || [];
      const totalWeight = entries.reduce((s, e) => s + e.weight, 0);
      const gap = 100 - totalWeight;
      const annotated = lootAnnotate(entries);
      const suggestions = lootSuggestions(gap);
      const typeBreakdown = {};
      entries.forEach(e => { typeBreakdown[e._type] = (typeBreakdown[e._type]||0) + e.weight; });
      logRow('entries', entries.length);
      logRow('totalWeight', `${totalWeight}/100  ·  gap: ${gap}`);
      logRow('types', Object.entries(typeBreakdown).map(([t,w])=>`${t}:${w}`).join('  ·  '));
      if (suggestions.length) logRow('suggestions', `${suggestions.length} gap-fill suggestion${suggestions.length>1?'s':''}`);
      logResponse(method, url.pathname, 200, `loot table  ${totalWeight}/100  ${gap>0?'⚠ gap '+gap:''}`);
      return json(res, 200, { ok:true, totalWeight, gap, coverage:`${totalWeight}%`, entries:annotated, typeBreakdown, suggestions });
    }

    if (method === 'PUT') {
      let body;
      try { body = await readBody(req); } catch(e) { return json(res, 400, { error:'Invalid JSON' }); }

      // PUT /api/loot/:index — update single entry
      if (idxPart !== undefined) {
        const idx = parseInt(idxPart, 10);
        const table = WBAPI.d100Table || [];
        if (isNaN(idx) || idx < 0 || idx >= table.length) {
          logResponse(method, url.pathname, 400, `invalid index "${idxPart}"`);
          return json(res, 400, { error:`Index must be 0–${table.length - 1}` });
        }
        if (body._type && !LOOT_TYPES.includes(body._type)) {
          logResponse(method, url.pathname, 400, `unknown _type "${body._type}"`);
          return json(res, 400, { error:`_type must be one of: ${LOOT_TYPES.join(', ')}` });
        }
        Object.assign(table[idx], body);
        if (body.weight !== undefined) table[idx].weight = Number(body.weight);
        if (body._magic !== undefined) table[idx]._magic = Number(body._magic);
        const total = table.reduce((s, e) => s + e.weight, 0);
        if (total > 100) {
          logResponse(method, url.pathname, 400, `totalWeight ${total} would exceed 100`);
          return json(res, 400, { error:`After update, total weight would be ${total} — exceeds 100` });
        }
        const r = replaceSection('D100_TABLE', serializeD100Table(table));
        if (!r.ok) { logResponse(method, url.pathname, 500, r.error); return json(res, 500, r); }
        logRow('updated', `loot[${idx}]  →  ${JSON.stringify(table[idx])}`);
        logRow('totalWeight', `${total}/100`);
        logResponse(method, url.pathname, 200, `loot[${idx}] updated  ·  ${total}/100`);
        return saveAndRestart(res, 200, { ok:true, index:idx, entry:table[idx], totalWeight:total });
      }

      // PUT /api/loot — full table replacement
      const entries = body.entries;
      if (!Array.isArray(entries)) {
        logResponse(method, url.pathname, 400, 'body.entries must be an array');
        return json(res, 400, { error:'body.entries required — array of { weight, _type, _magic? }' });
      }
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (!e._type || !LOOT_TYPES.includes(e._type))
          return json(res, 400, { error:`entries[${i}]._type invalid. Must be one of: ${LOOT_TYPES.join(', ')}` });
        if (typeof e.weight !== 'number' || e.weight <= 0)
          return json(res, 400, { error:`entries[${i}].weight must be a positive number` });
      }
      const totalWeight = entries.reduce((s, e) => s + e.weight, 0);
      if (totalWeight > 100) {
        logResponse(method, url.pathname, 400, `totalWeight ${totalWeight} exceeds 100`);
        return json(res, 400, { error:`Total weight ${totalWeight} exceeds 100. d100 tables must sum to ≤100.` });
      }
      const gap = 100 - totalWeight;
      WBAPI.d100Table = entries.map(e => ({ weight:Number(e.weight), _type:e._type, ...(e._magic !== undefined ? { _magic:Number(e._magic) } : {}) }));
      const r = replaceSection('D100_TABLE', serializeD100Table(WBAPI.d100Table));
      if (!r.ok) { logResponse(method, url.pathname, 500, r.error); return json(res, 500, r); }
      logRow('entries', entries.length);
      logRow('totalWeight', `${totalWeight}/100  ·  gap: ${gap}`);
      logResponse(method, url.pathname, 200, `loot table replaced  ·  ${entries.length} entries  ·  ${totalWeight}/100`);
      return saveAndRestart(res, 200, { ok:true, entries:lootAnnotate(WBAPI.d100Table), totalWeight, gap, suggestions:lootSuggestions(gap) });
    }
  }

  // ── Quest context — a node's or an arc's questline in one answer (§EDITOR-04) ──
  // GET /api/context/{NODE}  ·  GET /api/context?arc=<arc>
  if (parts[0] === 'context' && method === 'GET') {
    const arc = url.searchParams.get('arc');
    const r = questContext(WBAPI, parts[1] ? { node: decodeURIComponent(parts[1]) } : { arc });
    if (!r.ok) {
      logResponse(method, url.pathname, r.error.includes('required') ? 400 : 404, r.error);
      return json(res, r.error.includes('required') ? 400 : 404, { error: r.error, usage: 'GET /api/context/{NODE} or GET /api/context?arc=<arc>' });
    }
    logRow('scope', JSON.stringify(r.scope));
    logRow('traps', `unstandable:${r.traps.unstandable}  unwrittenFlags:${r.traps.unwrittenFlags}  fatalDeadlocks:${r.traps.fatalDeadlocks}`);
    logResponse(method, url.pathname, 200, `${r.quests.length} quests · ${r.npcs.length} npcs · ${Object.keys(r.flags.reads).length} flags read`);
    return json(res, 200, r);
  }

  // ── Textpack — quest wording out and back in one exchange (docs/api/textpack.md) ──
  // GET /api/textpack                       arc index
  // GET /api/textpack?arc=a,b|ids=x,y|all=1 the pack, text/plain
  // POST /api/textpack[?dryRun=1] {pack}    all-or-nothing apply, one autosave
  if (parts[0] === 'textpack' && method === 'GET') {
    const sp = url.searchParams, list = (k) => (sp.get(k) || '').split(',').map((s) => s.trim()).filter(Boolean);
    const arcs = list('arc'), ids = list('ids'), all = /^(1|true)$/.test(sp.get('all') || '');
    if (!arcs.length && !ids.length && !all) {
      const index = TP.arcIndex(WBAPI);
      logResponse(method, url.pathname, 200, `${index.length} arcs`);
      return json(res, 200, { ok:true, count:index.length, arcs:index, usage:'GET /api/textpack?arc=<arc>[,<arc>] | ?ids=<id>,<id> | ?all=1' });
    }
    let brief = '';
    try { brief = TP.extractBrief(fs.readFileSync(path.join(ROOT, 'docs', 'story', 'directive.md'), 'utf8')); } catch (e) { brief = ''; }
    const r = TP.emitPack(WBAPI, { arcs, ids, all }, { brief });
    if (!r.ok) { logResponse(method, url.pathname, 404, r.error); return json(res, 404, { ok:false, error:r.error }); }
    logResponse(method, url.pathname, 200, `${r.quests} quests · ${r.fields} fields`);
    cors(res);
    res.writeHead(200, { 'Content-Type':'text/plain; charset=utf-8' });
    return res.end(r.text);
  }
  if (parts[0] === 'textpack' && method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (e) { return json(res, e.status || 400, { ok:false, error:e.message || 'Invalid JSON' }); }
    if (typeof body.pack !== 'string') return json(res, 400, { ok:false, error:'body.pack (the pack text) required', usage:'POST /api/textpack[?dryRun=1] {"pack":"#coc-textpack v1\\n…"}' });
    const dryRun = body.dryRun === true || /^(1|true)$/.test(url.searchParams.get('dryRun') || '');
    const parsed = TP.parsePack(body.pack);
    if (!parsed.ok) { logResponse(method, url.pathname, 400, `${parsed.errors.length} format error(s)`); return json(res, 400, { ok:false, error:'pack does not parse', errors:parsed.errors }); }
    const plan = TP.planApply(WBAPI, parsed.blocks);
    const summary = { changes:plan.changes, unchanged:plan.unchanged.length, problems:plan.problems };
    if (!plan.ok) {
      logResponse(method, url.pathname, 409, `${plan.problems.length} problem(s), nothing written`);
      return json(res, 409, { ok:false, error:`${plan.problems.length} problem(s); nothing written`, ...summary });
    }
    if (dryRun || !plan.changes.length) {
      logResponse(method, url.pathname, 200, `${dryRun ? 'dry run' : 'no changes'} · ${plan.changes.length} change(s)`);
      return json(res, 200, { ok:true, dryRun, written:0, ...summary });
    }
    const failed = [];
    for (const c of plan.changes) {
      const w = WBAPI.editField('quest', c.id, c.field, c.after);
      if (!w.ok) failed.push({ id:c.id, field:c.field, error:w.error });
      else logRow(`${c.id}.${c.field}`, `${C.green}✓${C.reset} ${c.action}`);
    }
    if (failed.length) {
      reload();
      logResponse(method, url.pathname, 422, `${failed.length} write(s) failed, nothing saved`);
      return json(res, 422, { ok:false, error:`${failed.length} write(s) failed; nothing saved`, failed });
    }
    logResponse(method, url.pathname, 200, `${plan.changes.length} field(s) written`);
    return saveAndRestart(res, 200, { ok:true, dryRun:false, written:plan.changes.length, ...summary });
  }

  // POST /api/context/prove  {quests:[…]} — the wizard's Prove step: reads, never writes.
  if (parts[0] === 'context' && parts[1] === 'prove' && method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (e) { return json(res, 400, { error:'Invalid JSON' }); }
    const r = proveDraft(WBAPI, body && body.quests);
    if (!r.ok) { logResponse(method, url.pathname, 400, r.error); return json(res, 400, { error: r.error, usage: 'POST /api/context/prove {"quests":[…]}' }); }
    logResponse(method, url.pathname, 200, `${body.quests.length} draft quest(s) · ${r.count} trap(s)`);
    return json(res, 200, r);
  }

  // ── Loot-Drop unified query ───────────────────────────────────────────────
  if (parts[0] === 'loot-drop' && method === 'GET') {
    const terrainQ = url.searchParams.get('terrain');
    const monsterQ = url.searchParams.get('monster');
    const fishingQ = url.searchParams.get('fishing');   // 'true' = fishing only
    const bonusQ   = url.searchParams.get('bonus');     // numeric string, e.g. '-2' or '1'
    const nameQ    = (url.searchParams.get('name') || '').toLowerCase();
    const bonusN   = bonusQ !== null ? Number(bonusQ) : null;

    const WEAPON_DROP_RULE = 'Base weapon ≤ monster dmgDie, quality 1d6: 1→-4(Wrecked), 2→-3(Rusted), 3→-2(Chipped), 4→-1(Worn), 5-6→0(base)';
    const QUALITY_TABLE = [
      { roll:'1',   bonus:-4, prefix:'Wrecked', probability:'1-in-6 (16.7%)' },
      { roll:'2',   bonus:-3, prefix:'Rusted',  probability:'1-in-6 (16.7%)' },
      { roll:'3',   bonus:-2, prefix:'Chipped', probability:'1-in-6 (16.7%)' },
      { roll:'4',   bonus:-1, prefix:'Worn',    probability:'1-in-6 (16.7%)' },
      { roll:'5–6', bonus:0,  prefix:'(base)',  probability:'2-in-6 (33.3%)' },
    ];

    const showMonsters = fishingQ !== 'true';
    const showFishing  = fishingQ !== 'false';
    const results = [];

    // §DX-02ab — a pool fish is genuinely both: a MONSTER_POOL statline with a
    // MONSTER_DROPS trophy, and a FISH_POOL entry with a rank. The trophy loop below runs
    // only unfiltered, so only then can the same key reach both sections; there it is
    // emitted once, by the trophy loop, carrying the monster fields too. Membership, not
    // the key prefix — `night_owl` and `night_hag` are land monsters.
    const fishKeys = new Set([...WBAPI.fishPool, ...WBAPI.nightFishPool].map(f => f.key));
    const trophyLoopRuns = showFishing && !terrainQ && !monsterQ && bonusN === null;

    if (showMonsters) {
      let monsterKeys;
      if (terrainQ)       monsterKeys = WBAPI._terrainToMonsters[terrainQ] || [];
      else if (monsterQ)  monsterKeys = [monsterQ];
      else                monsterKeys = Object.keys(WBAPI.monsterDrops);

      for (const key of monsterKeys) {
        const monster = WBAPI.monsterPool[key];
        const rawDrop = WBAPI.monsterDrops[key];
        if (!rawDrop && !monster) continue;
        if (trophyLoopRuns && fishKeys.has(key)) continue;
        // bonus filter for monster entries: only applies to negative/zero
        if (bonusN !== null && bonusN > 0) continue;
        // name filter
        const monName   = monster ? monster.name : key;
        const dropNames = Array.isArray(rawDrop) ? rawDrop.map(d => d.name).join(' ') : (rawDrop ? rawDrop.name : '');
        if (nameQ && !monName.toLowerCase().includes(nameQ) && !dropNames.toLowerCase().includes(nameQ)) continue;
        results.push({
          source:      'monster',
          monsterKey:  key,
          monsterName: monName,
          terrains:    WBAPI._monsterToTerrains[key] || [],
          dmgDie:      monster ? (monster.dmgDie || 4) : null,
          trophy:      rawDrop || null,
          weaponDrop:  {
            rule:         WEAPON_DROP_RULE,
            qualityTable: bonusN !== null
              ? QUALITY_TABLE.filter(q => q.bonus === bonusN)
              : QUALITY_TABLE,
          },
        });
      }
    }

    if (showFishing) {
      // Lake magic items
      for (const [key, item] of Object.entries(WBAPI.lakeMagicDb)) {
        if (bonusN !== null && bonusN <= 0) continue; // positive bonus = fishing
        if (bonusN !== null && item.base !== bonusN) continue;
        if (nameQ && !(item.name || '').toLowerCase().includes(nameQ)) continue;
        results.push({
          source:     'fishing',
          subtype:    'lake_magic',
          key,
          name:       item.name,
          icon:       item.icon,
          effect:     item.effect,
          base:       item.base,
          levelScale: item.levelScale,
          luckScale:  item.luckScale,
          minRank:    item.minRank,
          minLevel:   item.minLevel,
          desc:       item.desc,
          bonusFormula: `${item.base}${item.levelScale ? ' + floor(level×'+item.levelScale+')' : ''}${item.luckScale ? ' + floor(luck×'+item.luckScale+')' : ''}`,
          fishing:    true,
        });
      }
      // Fish trophies (only when no terrain/monster filter)
      if (trophyLoopRuns) {
        const allFish = [...WBAPI.fishPool, ...WBAPI.nightFishPool];
        for (const fish of allFish) {
          const drop = WBAPI.monsterDrops[fish.key];
          const monster = WBAPI.monsterPool[fish.key];
          if (!drop && !monster) continue;
          const isNight = WBAPI.nightFishPool.some(f => f.key === fish.key);
          if (nameQ && !(fish.name||'').toLowerCase().includes(nameQ) && !((drop && drop.name)||'').toLowerCase().includes(nameQ)) continue;
          results.push({
            source:   'fishing',
            subtype:  'fish_trophy',
            key:      fish.key,
            name:     fish.name,
            fishRank: fish.rank,
            isNight,
            trophy:   drop || null,
            // the monster half, so this single entry carries both aspects of the fish
            monsterKey:  fish.key,
            monsterName: monster ? monster.name : fish.name,
            terrains:    WBAPI._monsterToTerrains[fish.key] || [],
            dmgDie:      monster ? (monster.dmgDie || 4) : null,
            weaponDrop:  { rule: WEAPON_DROP_RULE, qualityTable: QUALITY_TABLE },
            fishing:  true,
          });
        }
      }
    }

    const filterDesc = [
      terrainQ  && `terrain=${terrainQ}`,
      monsterQ  && `monster=${monsterQ}`,
      fishingQ  && `fishing=${fishingQ}`,
      bonusQ    && `bonus=${bonusQ}`,
      nameQ     && `name=${nameQ}`,
    ].filter(Boolean).join('  ');
    if (filterDesc) logRow('filters', filterDesc);
    logRow('results', results.length);
    logResponse(method, url.pathname, 200, `${results.length} loot-drop entries`);
    return json(res, 200, {
      ok: true, count: results.length, drops: results,
      _meta: {
        qualityTable:  QUALITY_TABLE,
        sources:       ['monster','fishing'],
        queryParams:   ['terrain','monster','fishing=true|false','bonus=<n>','name=<q>'],
        note:          'd100 consumable table at GET /api/loot  ·  magic weapons are fishing-only',
      },
    });
  }

  // ── Lake Magic Items (LAKE_MAGIC) ─────────────────────────────────────────
  if (parts[0] === 'lake-magic') {
    const magKey = parts[1];

    if (method === 'GET') {
      if (!magKey) {
        const effectFilter = url.searchParams.get('effect');
        const rankFilter   = url.searchParams.get('minRank');
        let list = Object.values(WBAPI.lakeMagicDb);
        if (effectFilter) list = list.filter(m => m.effect === effectFilter);
        if (rankFilter !== null) list = list.filter(m => (m.minRank || 0) <= Number(rankFilter));
        list.sort((a,b) => (a.minRank||0) - (b.minRank||0));
        const effects = [...new Set(list.map(m=>m.effect))].join(' · ');
        logRow('total', `${list.length} lake magic items`);
        logRow('effects', effects || '(none)');
        logRow('sample', sample(list.map(m=>m.key), 4));
        logResponse(method, url.pathname, 200, `${list.length} lake magic items`);
        return json(res, 200, { ok:true, count:list.length, items: list });
      }
      const item = WBAPI.lakeMagicDb[magKey];
      if (!item) {
        logResponse(method, url.pathname, 404, `lake-magic "${magKey}" not found`);
        return json(res, 404, { error:`lake-magic "${magKey}" not found` });
      }
      logRow('item', `${item.name}  ·  effect: ${item.effect}  ·  minRank: ${item.minRank||0}`);
      logResponse(method, url.pathname, 200, `lake-magic/${magKey}`);
      return json(res, 200, { ok:true, item, _meta:{ canDelete: true } });
    }

    if (method === 'POST' && !magKey) {
      let body;
      try { body = await readBody(req); } catch(e) { return json(res, 400, { error:'Invalid JSON' }); }
      log('REQUEST', 'POST /api/lake-magic (create)', body);
      const { key, name, effect } = body;
      if (!key || !name || !effect) {
        logResponse(method, url.pathname, 400, 'lake-magic create: missing required fields');
        return json(res, 400, { error:'Required fields: key, name, effect' });
      }
      if (WBAPI.lakeMagicDb[key]) {
        logResponse(method, url.pathname, 409, `lake-magic "${key}" already exists`);
        return json(res, 409, { error:`Lake magic "${key}" already exists` });
      }
      const entry = serializeLakeMagicEntry(key, { type:'lake_magic', sell:0, base:0, levelScale:0, luckScale:0, minRank:1, minLevel:1, ...body });
      const ins = insertBeforeSectionClose('LAKE_MAGIC', entry);
      if (!ins.ok) { logResponse(method, url.pathname, 500, ins.error); return json(res, 500, ins); }
      WBAPI.lakeMagicDb[key] = { key, type:'lake_magic', sell:0, base:0, levelScale:0, luckScale:0, minRank:1, minLevel:1, ...body };
      logResponse(method, url.pathname, 201, `created lake-magic "${key}"`);
      return saveAndRestart(res, 201, { ok:true, key, item: WBAPI.lakeMagicDb[key] });
    }
  }

  // ── POST /api/audit/map/fix — RETIRED (§DX-02ky-FU3) ─────────────────────────
  if (parts[0] === 'audit' && parts[1] === 'map' && parts[2] === 'fix' && method === 'POST') {
    const error = 'Retired: it stripped diagonal N/S/E/W exits, and movement is by cell (§CELL-01), so no node carries one. Move a node with PUT /api/coords/{code}; check its neighbour cells with GET /api/graph/validate/{code}.';
    logResponse(method, url.pathname, 410, 'audit/map/fix retired (§DX-02ky-FU3)');
    return json(res, 410, { ok:false, error });
  }

  // ── GET /api/audit/map — density, market proximity, missing coords ──────────
  if (parts[0] === 'audit' && parts[1] === 'map' && method === 'GET') {
    const DENSITY_THRESH = { road:3, market:8, _default:6 };
    const DENSITY_RADIUS = 3;      // grid cells (Euclidean)

    const coords    = WBAPI.nodeCoords; // {code:{r,c}}
    const nodeMap   = WBAPI.nodeMap;
    const worldDb   = WBAPI.worldDb;

    function dist(a, b) {
      const dr = a.r - b.r, dc = a.c - b.c;
      return Math.sqrt(dr*dr + dc*dc);
    }

    // Terrain category helper
    function terrainCat(code) {
      const terrKey = nodeMap[code]?.name || '';
      const t = worldDb[terrKey];
      if (!t) return '_default';
      const label = (t.label||terrKey).toLowerCase();
      if (label.includes('road') || label.includes('highway') || label.includes('path')) return 'road';
      if (label.includes('market') || label.includes('shop') || label.includes('vendor') || label.includes('bazaar')) return 'market';
      return '_default';
    }

    const errors   = [];
    const warnings = [];
    const suggestions = [];

    const nodeCodesWithCoords = Object.keys(coords).filter(c => nodeMap[c]);
    const allNodeCodes = Object.keys(nodeMap);

    // ── Density check (radius 3) ───────────────────────────────────────────
    // Uses a spatial grid (bucket size = DENSITY_RADIUS) for O(N) lookup
    // instead of O(N²) all-pairs comparison.
    {
      const bucketSize = DENSITY_RADIUS;
      const spatialGrid = new Map(); // "br,bc" → [code, ...]
      for (const code of nodeCodesWithCoords) {
        const { r, c } = coords[code];
        const br = Math.floor(r / bucketSize), bc = Math.floor(c / bucketSize);
        const key = `${br},${bc}`;
        if (!spatialGrid.has(key)) spatialGrid.set(key, []);
        spatialGrid.get(key).push(code);
      }
      for (const code of nodeCodesWithCoords) {
        const ca  = coords[code];
        const cat = terrainCat(code);
        const threshold = DENSITY_THRESH[cat] || DENSITY_THRESH._default;
        let count = 0;
        const neighbours = [];
        // Only check buckets within ±1 bucket of this node
        const br = Math.floor(ca.r / bucketSize), bc = Math.floor(ca.c / bucketSize);
        for (let dbr = -1; dbr <= 1; dbr++) {
          for (let dbc = -1; dbc <= 1; dbc++) {
            const bucket = spatialGrid.get(`${br+dbr},${bc+dbc}`);
            if (!bucket) continue;
            for (const other of bucket) {
              if (other === code) continue;
              if (dist(ca, coords[other]) <= DENSITY_RADIUS) { count++; neighbours.push(other); }
            }
          }
        }
        if (count > threshold)
          warnings.push({ check:'density', code, terrain: nodeMap[code]?.name||'—', category:cat,
            neighbours: count, threshold,
            msg:`${code} has ${count} neighbours within radius ${DENSITY_RADIUS} (${cat} threshold ${threshold}) — cluster too dense` });
      }
    }

    // ── Shop/vendor proximity (market terrain should be within 1 grid cell of another market) ──
    const marketNodes = nodeCodesWithCoords.filter(c => terrainCat(c) === 'market');
    for (const code of marketNodes) {
      const ca = coords[code];
      const nearby = marketNodes.filter(c => c !== code && dist(ca, coords[c]) <= 1);
      if (nearby.length === 0)
        suggestions.push({ check:'market_proximity', code,
          msg:`${code} is a market/shop node but has no other market node within 1 grid cell — vendors should cluster` });
    }

    // ── Nodes with no coords ─────────────────────────────────────────────────
    for (const code of allNodeCodes) {
      if (coords[code]) continue;
      suggestions.push({ check:'missing_coords', code,
        msg:`"${code}" has no entry in NODE_COORDS — won't appear on map canvas` });
    }

    const linkFields = linkFieldCount(nodeMap);
    const summary = { errors: errors.length, warnings: warnings.length, suggestions: suggestions.length,
      nodesChecked: nodeCodesWithCoords.length, totalNodes: allNodeCodes.length, linkFields };

    // ── verbose audit log ────────────────────────────────────────────────────
    logRow('nodes checked', `${nodeCodesWithCoords.length}/${allNodeCodes.length} have coords`);
    // tally by check type
    const errTally = {}, warnTally = {}, suggTally = {};
    for (const e of errors)   errTally[e.check]  = (errTally[e.check]  || 0) + 1;
    for (const w of warnings) warnTally[w.check] = (warnTally[w.check] || 0) + 1;
    for (const s of suggestions) suggTally[s.check] = (suggTally[s.check] || 0) + 1;
    logRow('errors',      errors.length   ? Object.entries(errTally).map(([k,v])=>`${k}:${v}`).join('  ') : 'none');
    logRow('warnings',    warnings.length ? Object.entries(warnTally).map(([k,v])=>`${k}:${v}`).join('  ') : 'none');
    logRow('suggestions', suggestions.length ? Object.entries(suggTally).map(([k,v])=>`${k}:${v}`).join('  ') : 'none');
    // per-item detail
    for (const e of errors)
      log('AUDIT✗', `${e.check.padEnd(16)} ${(e.code||'').padEnd(10)}`);
    for (const w of warnings)
      log('AUDIT⚠', `${w.check.padEnd(16)} ${(w.code||'').padEnd(10)}`);
    for (const s of suggestions)
      log('AUDIT·', `${s.check.padEnd(16)} ${(s.code||'').padEnd(10)}`);
    logResponse(method, url.pathname, 200, `map audit  ${errors.length} errors  ·  ${warnings.length} warnings  ·  ${suggestions.length} suggestions`);

    const fmt = url.searchParams.get('format') || 'json';
    if (fmt === 'text') {
      const ts2 = new Date().toISOString().slice(0,19).replace('T',' ');
      const HR = '─'.repeat(64);
      const lines = [
        '',
        `MAP CONFORMITY REPORT — ${path.basename(GAME_FILE)}`,
        `Generated ${ts2}  ·  ${nodeCodesWithCoords.length}/${allNodeCodes.length} nodes have coords`,
        '',
      ];
      const mapFixHint = ({ check, code }) => check === 'missing_coords'
        ? `   → Add coords in NODE_COORDS: ${code}: { r:<row>, c:<col> }` : '';

      if (errors.length) {
        lines.push(HR);
        lines.push(`  ✗ ERRORS (${errors.length})  — graph is broken`);
        lines.push(HR);
        for (const e of errors) {
          lines.push(`  [FIX]  ${e.check.toUpperCase().padEnd(20)}  ${e.code}`);
          lines.push(`         ${e.msg}`);
          const h = mapFixHint(e); if (h) lines.push(h);
          lines.push('');
        }
      }
      if (warnings.length) {
        lines.push(HR);
        lines.push(`  ⚠ WARNINGS (${warnings.length})  — WARNING TODO FIX`);
        lines.push(HR);
        for (const w of warnings) {
          lines.push(`  [WARN]  ${w.check.toUpperCase().padEnd(20)}  ${w.code}`);
          lines.push(`          ${w.msg}`);
          const h = mapFixHint(w); if (h) lines.push(h);
          lines.push('');
        }
      }
      if (suggestions.length) {
        lines.push(HR);
        lines.push(`  ℹ SUGGESTIONS (${suggestions.length})  — layout improvements`);
        lines.push(HR);
        for (const s of suggestions) {
          lines.push(`  [INFO]  ${s.check.toUpperCase().padEnd(20)}  ${s.code}`);
          lines.push(`          ${s.msg}`);
          const h = mapFixHint(s); if (h) lines.push(h);
          lines.push('');
        }
      }
      lines.push(HR);
      const clean = errors.length === 0 && warnings.length === 0;
      lines.push(`  SUMMARY  ${errors.length} errors  ·  ${warnings.length} warnings  ·  ${suggestions.length} suggestions  ·  ${nodeCodesWithCoords.length}/${allNodeCodes.length} nodes positioned`);
      if (clean) lines.push('  MAP OK — no errors or warnings.');
      lines.push(HR);
      lines.push('');
      cors(res);
      res.writeHead(200, { 'Content-Type':'text/plain; charset=utf-8' });
      return res.end(lines.join('\n'));
    }

    return json(res, 200, { ok:true, errors, warnings, suggestions, summary });
  }

  // ── Audit/Data/Clean — delete label-explosion J-nodes + orphan coords ───────
  // POST /api/audit/data/clean[?dryRun=true]
  // Removes all J-nodes whose label contains ↔ (explosion artifacts) and strips
  // orphaned NODE_COORDS.
  if (parts[0] === 'audit' && parts[1] === 'data' && parts[2] === 'clean' && method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch(_) {}
    const dryRun = body?.dryRun === true || url.searchParams.get('dryRun') === 'true';

    // 1. Collect explosion J-node codes.
    //    Criterion: J-prefixed code AND label contains ↔.
    //    Authored J-nodes (J10–J13 etc.) never have ↔ in their labels;
    //    ↔ is exclusively the highway-builder separator, so this is safe.
    const toDelete = new Set();
    for (const [code, node] of Object.entries(WBAPI.nodeMap)) {
      if (/^J\d+$/.test(code) && typeof node.label === 'string' && node.label.includes('↔'))
        toDelete.add(code);
    }

    // 2. Count orphaned NODE_COORDS (coord entry with no NODE_MAP match, or in toDelete)
    const survivingNodes = new Set(Object.keys(WBAPI.nodeMap).filter(c => !toDelete.has(c)));
    let orphanCoordCount = 0;
    for (const code of Object.keys(WBAPI.nodeCoords)) {
      if (toDelete.has(code) || !survivingNodes.has(code)) orphanCoordCount++;
    }

    if (dryRun) {
      logResponse(method, url.pathname, 200, `dry-run: ${toDelete.size} explosion nodes, ${orphanCoordCount} orphan coords`);
      return json(res, 200, { ok:true, dryRun:true,
        explosionNodes: toDelete.size, orphanCoords: orphanCoordCount,
        sampleCodes: [...toDelete].slice(0, 10) });
    }

    // 3. Patch NODE_MAP section in _rawSrc
    const NM_S = '// ◆◆◆ WORLDBUILDER:NODE_MAP:START ◆◆◆';
    const NM_E = '// ◆◆◆ WORLDBUILDER:NODE_MAP:END ◆◆◆';
    const nmStart = WBAPI._rawSrc.indexOf(NM_S) + NM_S.length;
    const nmEnd   = WBAPI._rawSrc.indexOf(NM_E);
    if (nmStart < NM_S.length || nmEnd === -1)
      return json(res, 500, { ok:false, error:'NODE_MAP section markers not found' });

    let nmBlock = WBAPI._rawSrc.slice(nmStart, nmEnd);

    // Remove single-line J-node entries whose label contains ↔
    const removedLines = { n: 0 };
    nmBlock = nmBlock.replace(/^[ \t]+J\d+\s*:\s*\{[^\n]*↔[^\n]*\n/gm, (m) => {
      removedLines.n++;
      return '';
    });

    // Null out all remaining references to deleted codes in one regex pass
    if (toDelete.size > 0) {
      const escaped = [...toDelete].map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const refRe = new RegExp('"(' + escaped.join('|') + ')"', 'g');
      nmBlock = nmBlock.replace(refRe, 'null');
    }

    WBAPI._rawSrc = WBAPI._rawSrc.slice(0, nmStart) + nmBlock + WBAPI._rawSrc.slice(nmEnd);

    // 4. Patch NODE_COORDS section — remove deleted + orphaned entries
    const NC_S = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆';
    const NC_E = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:END ◆◆◆';
    const ncStart = WBAPI._rawSrc.indexOf(NC_S) + NC_S.length;
    const ncEnd   = WBAPI._rawSrc.indexOf(NC_E);
    if (ncStart < NC_S.length || ncEnd === -1)
      return json(res, 500, { ok:false, error:'NODE_COORDS section markers not found' });

    let ncBlock = WBAPI._rawSrc.slice(ncStart, ncEnd);
    let coordsRemoved = 0;
    ncBlock = ncBlock.replace(/^[ \t]+(\w+)\s*:\s*\{r:[^\n]*\},?\n/gm, (match, code) => {
      if (toDelete.has(code) || !survivingNodes.has(code)) { coordsRemoved++; return ''; }
      return match;
    });

    WBAPI._rawSrc = WBAPI._rawSrc.slice(0, ncStart) + ncBlock + WBAPI._rawSrc.slice(ncEnd);

    // 5. Update in-memory objects to match
    for (const code of toDelete) {
      delete WBAPI.nodeMap[code];
      delete WBAPI.nodeCoords[code];
    }
    for (const code of Object.keys(WBAPI.nodeCoords)) {
      if (!WBAPI.nodeMap[code]) delete WBAPI.nodeCoords[code];
    }

    logResponse(method, url.pathname, 200,
      `clean: removed ${removedLines.n} explosion nodes, ${coordsRemoved} orphan coords`);
    return saveAndRestart(res, 200, {
      ok: true,
      explosionNodesRemoved: removedLines.n,
      orphanCoordsRemoved: coordsRemoved,
    });
  }

  // ── Audit/Data — deep structural integrity scan ───────────────────────────
  // GET /api/audit/data[?format=text&section=node|quest|monster|terrain|coords]
  // Validates every entity against its schema, detects bloat/explosion artifacts,
  // orphaned coords, duplicate nums, broken exits, and auto-generated junk text.
  if (parts[0] === 'audit' && parts[1] === 'data' && method === 'GET') {
    const sectionFilter = url.searchParams.get('section') || 'all';
    const fmt           = url.searchParams.get('format') || 'json';

    // ── Validators — each returns [{severity, check, key, field, msg}] ────────
    const DIRS = ['N','S','E','W'];
    const findings = [];
    const push = (severity, check, key, field, msg) =>
      findings.push({ severity, check, key, field, msg });

    // ─────────────── NODE_MAP ────────────────────────────────────────────────
    if (sectionFilter === 'all' || sectionFilter === 'node') {
      const nodeKeys    = new Set(Object.keys(WBAPI.nodeMap));
      const terrainKeys = new Set(Object.keys(WBAPI.worldDb));
      const numSeen     = new Map();   // num → first code seen

      for (const [code, node] of Object.entries(WBAPI.nodeMap)) {
        // Required fields
        if (node.num  == null) push('error',   'missing_field',   code, 'num',   'num is required');
        if (!node.name)        push('error',   'missing_field',   code, 'name',  'name (terrain key) is required');
        if (!node.label)       push('error',   'missing_field',   code, 'label', 'label is required');
        if (node.act  == null) push('error',   'missing_field',   code, 'act',   'act is required');

        // code field matches its key
        if (node.code && node.code !== code)
          push('error', 'code_mismatch', code, 'code', `node.code "${node.code}" does not match map key "${code}"`);

        // act in valid range
        if (node.act != null && (node.act < 1 || node.act > 8))
          push('warning', 'invalid_act', code, 'act', `act ${node.act} outside range 1–8`);

        // terrain key exists
        if (node.name && !terrainKeys.has(node.name))
          push('error', 'bad_terrain', code, 'name', `terrain "${node.name}" not in WORLD_DB`);

        // §CELL-01: N/S/E/W fields stripped — exits are derived from CELL_GRID adjacency

        // Duplicate num
        if (node.num != null) {
          if (numSeen.has(node.num)) {
            push('warning', 'duplicate_num', code, 'num', `num ${node.num} also used by "${numSeen.get(node.num)}"`);
          } else {
            numSeen.set(node.num, code);
          }
        }

        // Label explosion — J-node with ↔ in label = auto-generated highway artifact
        // (authored J-nodes like J10–J13 never use ↔ in their labels)
        if (/^J\d+$/.test(code) && node.label && node.label.includes('↔'))
          push('warning', 'label_explosion', code, 'label', `label contains ↔ — auto-generated explosion artifact (${node.label.length} chars)`);

        // Auto-generated signpost text
        if (typeof node.text === 'string' && node.text.startsWith('Signpost says:'))
          push('warning', 'autogen_text', code, 'text', `text is auto-generated signpost copy — no authored narrative`);

        // Bloated entry — estimate serialized size
        const entryLen = JSON.stringify(node).length;
        if (entryLen > 10000)
          push('warning', 'bloated_entry', code, '_size', `serialized size ${(entryLen/1024).toFixed(1)} KB — likely explosion artifact`);
        else if (entryLen > 2000)
          push('suggestion', 'large_entry', code, '_size', `serialized size ${(entryLen/1024).toFixed(1)} KB — unusually large node entry`);
      }
    }

    // ─────────────── NODE_COORDS ─────────────────────────────────────────────
    if (sectionFilter === 'all' || sectionFilter === 'coords') {
      const nodeKeys = new Set(Object.keys(WBAPI.nodeMap));
      for (const code of Object.keys(WBAPI.nodeCoords)) {
        if (!nodeKeys.has(code))
          push('warning', 'orphan_coords', code, 'r/c', `NODE_COORDS entry "${code}" has no NODE_MAP entry — phantom coordinate`);
      }
      const coordKeys = new Set(Object.keys(WBAPI.nodeCoords));
      for (const code of Object.keys(WBAPI.nodeMap)) {
        if (!coordKeys.has(code))
          push('suggestion', 'missing_coords', code, 'r/c', `node has no NODE_COORDS entry — won't appear on map`);
      }
    }

    // ─────────────── QUEST_DB ────────────────────────────────────────────────
    if (sectionFilter === 'all' || sectionFilter === 'quest') {
      const nodeKeys = new Set(Object.keys(WBAPI.nodeMap));
      const VALID_QUEST_TYPES = new Set(SCHEMAS.quest.fields.type.values);
      for (const [id, q] of Object.entries(WBAPI.questDb)) {
        if (!q.title)        push('warning', 'missing_field', id, 'title', 'missing title');
        if (!q.desc)         push('warning', 'missing_field', id, 'desc',  'missing desc');
        if (!q.npc)          push('error',   'missing_field', id, 'npc',   'missing npc — quests must be anchored to an NPC');
        if (!q.type)         push('warning', 'missing_field', id, 'type',  'missing type');
        if (!q.activateNode) push('warning', 'missing_field', id, 'activateNode', 'no activateNode — quest has no entry point');
        if (q.type && !VALID_QUEST_TYPES.has(q.type))
          push('warning', 'invalid_type', id, 'type', `unknown quest type "${q.type}"`);
        if (q.activateNode && !nodeKeys.has(q.activateNode))
          push('error', 'broken_ref', id, 'activateNode', `node "${q.activateNode}" not in NODE_MAP`);
        if (q.waypointNode && !nodeKeys.has(q.waypointNode))
          push('error', 'broken_ref', id, 'waypointNode', `node "${q.waypointNode}" not in NODE_MAP`);
      }
    }

    // ─────────────── MONSTER_POOL ────────────────────────────────────────────
    if (sectionFilter === 'all' || sectionFilter === 'monster') {
      const dropKeys = new Set(Object.keys(WBAPI.monsterDrops));
      for (const [key, m] of Object.entries(WBAPI.monsterPool)) {
        if (!m.name)      push('warning', 'missing_field', key, 'name',  'missing name');
        if (m.ac  == null) push('warning', 'missing_field', key, 'ac',   'missing ac');
        if (m.hp  == null) push('warning', 'missing_field', key, 'hp',   'missing hp');
        if (m.atk == null) push('warning', 'missing_field', key, 'atk',  'missing atk');
        if (m.xp  == null) push('warning', 'missing_field', key, 'xp',   'missing xp');
        if (!dropKeys.has(key))
          push('suggestion', 'no_drops', key, 'drops', 'no MONSTER_DROPS entry — creature drops nothing');
      }
      for (const dk of Object.keys(WBAPI.monsterDrops))
        if (!WBAPI.monsterPool[dk])
          push('error', 'orphan_drop', dk, 'key', 'MONSTER_DROPS entry has no matching MONSTER_POOL entry');
    }

    // ─────────────── WORLD_DB (terrain) ──────────────────────────────────────
    if (sectionFilter === 'all' || sectionFilter === 'terrain') {
      const monsterKeys = new Set(Object.keys(WBAPI.monsterPool));
      for (const [key, t] of Object.entries(WBAPI.worldDb)) {
        if (!t.label) push('warning', 'missing_field', key, 'label', 'terrain missing label');
        if (!t.monsters || !t.monsters.length)
          push('warning', 'empty_monsters', key, 'monsters', 'terrain has no monsters — encounters impossible here');
        for (const m of (t.monsters || [])) {
          const mk = typeof m === 'string' ? m : m?.key;
          if (mk && !monsterKeys.has(mk))
            push('error', 'bad_monster_ref', key, 'monsters', `references monster "${mk}" not in MONSTER_POOL`);
        }
      }
    }

    // ── Summary ───────────────────────────────────────────────────────────────
    const grouped = {};
    for (const f of findings) {
      grouped[f.check] = grouped[f.check] || { errors:0, warnings:0, suggestions:0, items:[] };
      grouped[f.check][f.severity + 's'] = (grouped[f.check][f.severity + 's'] || 0) + 1;
      grouped[f.check].items.push(f);
    }
    const errors      = findings.filter(f => f.severity === 'error');
    const warnings    = findings.filter(f => f.severity === 'warning');
    const suggestions = findings.filter(f => f.severity === 'suggestion');
    const summary = {
      errors: errors.length, warnings: warnings.length, suggestions: suggestions.length,
      total: findings.length,
      byCheck: Object.fromEntries(Object.entries(grouped).map(([k,v]) =>
        [k, { errors:v.errors||0, warnings:v.warnings||0, suggestions:v.suggestions||0 }])),
    };

    logResponse(method, url.pathname, 200,
      `data audit: ${errors.length} errors · ${warnings.length} warnings · ${suggestions.length} suggestions`);

    if (fmt === 'text') {
      const HR = '─'.repeat(64);
      const ts = new Date().toISOString().slice(0,19).replace('T',' ');
      const lines = ['', `DATA INTEGRITY REPORT — ${path.basename(GAME_FILE)}`, `Generated ${ts}`, ''];
      for (const [checkName, group] of Object.entries(grouped)) {
        const total = (group.errors||0) + (group.warnings||0) + (group.suggestions||0);
        const icon = group.errors ? '✗' : group.warnings ? '⚠' : '·';
        lines.push(HR);
        lines.push(`  ${icon} ${checkName.toUpperCase()} (${total})`);
        lines.push(HR);
        for (const f of group.items) {
          lines.push(`  [${f.severity.toUpperCase()}]  ${f.key}.${f.field}`);
          lines.push(`         ${f.msg}`);
          lines.push('');
        }
      }
      lines.push(HR);
      lines.push(`  TOTALS: ${errors.length} errors · ${warnings.length} warnings · ${suggestions.length} suggestions`);
      lines.push(HR, '');
      cors(res);
      res.writeHead(200, { 'Content-Type':'text/plain; charset=utf-8' });
      return res.end(lines.join('\n'));
    }

    return json(res, 200, { ok:true, summary, findings, grouped });
  }

  // ── Audit (data integrity scan) ───────────────────────────────────────────
  if (parts[0] === 'audit' && method === 'GET') {
    const errors = [], warnings = [], suggestions = [], parse = [];

    const monsterKeys  = new Set(Object.keys(WBAPI.monsterPool));
    const dropKeys     = new Set(Object.keys(WBAPI.monsterDrops));
    const nodeKeys     = new Set(Object.keys(WBAPI.nodeMap));
    const terrainKeys  = new Set(Object.keys(WBAPI.worldDb));
    const coordKeys    = new Set(Object.keys(WBAPI.nodeCoords));
    const allFish      = [...WBAPI.fishPool, ...WBAPI.nightFishPool];
    const questNodesReferenced = new Set();

    // Parse health
    [
      ['MONSTER_POOL',  Object.keys(WBAPI.monsterPool),   'monsters'],
      ['MONSTER_DROPS', Object.keys(WBAPI.monsterDrops),  'drops'],
      ['WORLD_DB',      Object.keys(WBAPI.worldDb),       'terrains'],
      ['NODE_MAP',      Object.keys(WBAPI.nodeMap),       'nodes'],
      ['NODE_COORDS',   Object.keys(WBAPI.nodeCoords),    'coords'],
      ['QUEST_DB',      Object.keys(WBAPI.questDb),       'quests'],
      ['BIRKA_NPC',     Object.keys(WBAPI.birkaNpcs),     'npcs'],
      ['FISH_DB',       allFish,                          'fish'],
      ['LAKE_MAGIC',    Object.keys(WBAPI.lakeMagicDb),   'lake magic'],
    ].forEach(([name, val, label]) => {
      const count = val.length;
      parse.push({ section:name, count, ok: count > 0,
        msg: count > 0 ? `${count} ${label} parsed` : `0 ${label} — section empty or failed` });
    });

    // ERRORS
    for (const [tk, terrain] of Object.entries(WBAPI.worldDb))
      for (const m of (terrain.monsters||[])) {
        const mk = typeof m==='string'?m:m?.key;
        if (mk && !monsterKeys.has(mk))
          errors.push({ section:'WORLD_DB', key:tk, field:'monsters', msg:`references monster "${mk}" not in MONSTER_POOL` });
      }
    for (const [code, node] of Object.entries(WBAPI.nodeMap))
      if (node.name && !terrainKeys.has(node.name))
        errors.push({ section:'NODE_MAP', key:code, field:'name', msg:`terrain "${node.name}" not found in WORLD_DB` });
    for (const [id, q] of Object.entries(WBAPI.questDb)) {
      if (q.activateNode) { questNodesReferenced.add(q.activateNode); if (!nodeKeys.has(q.activateNode)) errors.push({ section:'QUEST_DB', key:id, field:'activateNode', msg:`node "${q.activateNode}" not in NODE_MAP` }); }
      if (q.waypointNode) { questNodesReferenced.add(q.waypointNode); if (!nodeKeys.has(q.waypointNode)) errors.push({ section:'QUEST_DB', key:id, field:'waypointNode', msg:`node "${q.waypointNode}" not in NODE_MAP` }); }
    }
    for (const [key, npc] of Object.entries(WBAPI.birkaNpcs))
      if (npc.node && !nodeKeys.has(npc.node))
        errors.push({ section:'BIRKA_NPC', key, field:'node', msg:`node "${npc.node}" not in NODE_MAP` });
    // ERROR — quest missing npc anchor
    for (const [id, q] of Object.entries(WBAPI.questDb))
      if (!q.npc)
        errors.push({ section:'QUEST_DB', key:id, field:'npc', msg:`quest has no npc field — every quest must be anchored to an NPC` });
    for (const dk of dropKeys)
      if (!monsterKeys.has(dk))
        errors.push({ section:'MONSTER_DROPS', key:dk, field:'key', msg:`drop entry has no matching MONSTER_POOL entry` });
    for (const f of allFish)
      if (!monsterKeys.has(f.key))
        errors.push({ section:'FISH_DB', key:f.key, field:'key', msg:`fish "${f.name}" has no MONSTER_POOL entry — combat stats missing` });

    // WARNINGS
    for (const mk of monsterKeys)
      if (!dropKeys.has(mk))
        warnings.push({ section:'MONSTER_POOL', key:mk, field:'drops', msg:`no MONSTER_DROPS entry — creature drops nothing` });
    for (const f of allFish)
      if (!dropKeys.has(f.key))
        warnings.push({ section:'FISH_DB', key:f.key, field:'drops', msg:`fish "${f.name}" has no MONSTER_DROPS entry` });
    for (const [id, q] of Object.entries(WBAPI.questDb)) {
      if (!q.title) warnings.push({ section:'QUEST_DB', key:id, field:'title', msg:`missing title field` });
      if (!q.desc)  warnings.push({ section:'QUEST_DB', key:id, field:'desc',  msg:`missing desc field` });
    }
    for (const [tk, terrain] of Object.entries(WBAPI.worldDb))
      if (!terrain.monsters || !terrain.monsters.length)
        warnings.push({ section:'WORLD_DB', key:tk, field:'monsters', msg:`terrain has no monsters defined` });
    for (const [code, node] of Object.entries(WBAPI.nodeMap))
      if (node.battle && (!node.name || !terrainKeys.has(node.name)))
        warnings.push({ section:'NODE_MAP', key:code, field:'battle', msg:`battle:true but terrain "${node.name||'(none)'}" not in WORLD_DB` });
    for (const [key, item] of Object.entries(WBAPI.lakeMagicDb))
      if (item.minRank > 20)
        warnings.push({ section:'LAKE_MAGIC', key, field:'minRank', msg:`minRank ${item.minRank} exceeds max fish rank (20) — item unreachable` });

    // WARNINGS (continued) — NPCs missing NPC_DIALOGUES entry
    for (const [npcKey, npc] of Object.entries(WBAPI.birkaNpcs))
      if (!WBAPI.npcDialogues[npcKey])
        warnings.push({ section:'BIRKA_NPC', key:npcKey, field:'NPC_DIALOGUES', msg:`"${npc.name||npcKey}" has no NPC_DIALOGUES entry — dialogue card will not render in game` });
    // WARNINGS — NPC with no quests (has no gameplay function)
    // Birka Six NPCs (yael/brynn/quill/pachelbel/crov/auros) have quests in NPC_DIALOGUE, not QUEST_DB
    const _birkaSixExempt = new Set(Object.keys(WBAPI.npcDialogues));
    const _npcQuestKeys = new Set();
    for (const q of Object.values(WBAPI.questDb)) if (q.npc) _npcQuestKeys.add(q.npc);
    for (const [key, npc] of Object.entries(WBAPI.birkaNpcs))
      if (!_npcQuestKeys.has(key) && !_npcQuestKeys.has(npc.name) && !_birkaSixExempt.has(key))
        warnings.push({ section:'BIRKA_NPC', key, field:'quests', msg:`"${npc.name||key}" has no quests — NPC has no gameplay function` });

    // WARNINGS — loot table gap
    const lootTotal = (WBAPI.d100Table||[]).reduce((s,e)=>s+(e.weight||0), 0);
    if (lootTotal === 0)
      warnings.push({ section:'D100_TABLE', key:'_D100_TABLE', field:'weight', msg:`d100 loot table is empty — no loot will drop from encounters` });
    else if (lootTotal < 100)
      warnings.push({ section:'D100_TABLE', key:'_D100_TABLE', field:'weight', msg:`d100 loot table weights sum to ${lootTotal}/100 — ${100-lootTotal} unassigned slots will produce null drops` });

    // WARNINGS — §ARCH-02 Phase 5 quest-bits advisory (node/NPC/monster world-logic)
    {
      const VA = new Set(['str','dex','con','int','wis','cha']);
      const _nodeOk = code => !code || nodeKeys.has(code);
      const _npcOk  = key  => WBAPI.npcKeyOk(key);   // §AUDIT-03b — shared 4-registry vocabulary (wbapi-core)
      for (const [id, q] of Object.entries(WBAPI.questDb)) {
        for (const bit of (q.bits || [])) {
          const p = `${id} bit[${bit.kind}]`;
          if (['talk_at','kill_at','navigate','escort','investigate'].includes(bit.kind)) {
            if (bit.node     && !_nodeOk(bit.node))     warnings.push({ section:'QUEST_DB', key:id, field:`bits.${bit.kind}.node`,     msg:`${p}: node "${bit.node}" not in NODE_MAP` });
            if (bit.fromNode && !_nodeOk(bit.fromNode)) warnings.push({ section:'QUEST_DB', key:id, field:`bits.${bit.kind}.fromNode`, msg:`${p}: fromNode "${bit.fromNode}" not in NODE_MAP` });
            if (bit.toNode   && !_nodeOk(bit.toNode))   warnings.push({ section:'QUEST_DB', key:id, field:`bits.${bit.kind}.toNode`,   msg:`${p}: toNode "${bit.toNode}" not in NODE_MAP` });
          }
          if (bit.kind === 'kill_at' && bit.monsterKey && !monsterKeys.has(bit.monsterKey))
            warnings.push({ section:'QUEST_DB', key:id, field:'bits.kill_at.monsterKey', msg:`${p}: monsterKey "${bit.monsterKey}" not in MONSTER_POOL` });
          if (bit.kind === 'skill_check' && bit.ability && !VA.has(bit.ability))
            warnings.push({ section:'QUEST_DB', key:id, field:'bits.skill_check.ability', msg:`${p}: ability "${bit.ability}" not in [str,dex,con,int,wis,cha]` });
          if (['talk_at','escort','talk_party'].includes(bit.kind) && bit.npcKey && !_npcOk(bit.npcKey))
            warnings.push({ section:'QUEST_DB', key:id, field:`bits.${bit.kind}.npcKey`, msg:`${p}: npcKey "${bit.npcKey}" not in BIRKA_NPC or NODE_MAP` });
        }
        // legacy field check: quests with checkStat but no checkAbility
        if (q.type === 'skill_check' && q.checkStat && !q.checkAbility)
          warnings.push({ section:'QUEST_DB', key:id, field:'checkAbility', msg:`skill_check uses legacy checkStat field — render uses undefined ability label` });
      }
    }

    // SUGGESTIONS
    const usedMonsters = new Set();
    for (const t of Object.values(WBAPI.worldDb))
      for (const m of (t.monsters||[])) usedMonsters.add(typeof m==='string'?m:m?.key);
    for (const mk of monsterKeys)
      if (!usedMonsters.has(mk) && !allFish.some(f=>f.key===mk))
        suggestions.push({ section:'MONSTER_POOL', key:mk, field:'terrains', msg:`not used in any WORLD_DB terrain` });
    for (const code of nodeKeys)
      if (!questNodesReferenced.has(code))
        suggestions.push({ section:'NODE_MAP', key:code, field:'quests', msg:`no quests reference this node` });
    for (const code of nodeKeys)
      if (!coordKeys.has(code))
        suggestions.push({ section:'NODE_COORDS', key:code, field:'coords', msg:`node has no entry in NODE_COORDS — won't appear on map` });

    // SUGGESTIONS — nodes a player cannot walk to from the num=1 node, by the reachability flood (§DX-02ky-FU3)
    const allNodeCodes = Object.keys(WBAPI.nodeMap);
    if (allNodeCodes.length > 0) {
      const startCode = allNodeCodes.find(k => WBAPI.nodeMap[k].num === 1) || allNodeCodes[0];
      const from = WBAPI.nodeCoords[startCode];
      const reached = from ? landFloodCells(from.r, from.c) : new Set();
      for (const code of allNodeCodes) {
        const p = WBAPI.nodeCoords[code];
        if (p && !reached.has(`${p.r},${p.c}`))
          suggestions.push({ section:'NODE_COORDS', key:code, field:'connectivity', msg:`cell ${p.r},${p.c} cannot be walked to from "${startCode}" over land — re-anchor its lat/lon or carve a lane (§WALK-1.5)` });
      }
    }

    const summary = { errors: errors.length, warnings: warnings.length, suggestions: suggestions.length };
    const eCol = errors.length   ? C.red    : C.green;
    const wCol = warnings.length ? C.yellow : C.green;
    logRow(`${eCol}${errors.length} errors${C.reset}  ·  ${wCol}${warnings.length} warnings${C.reset}  ·  ${C.dim}${suggestions.length} suggestions${C.reset}`);
    if (errors.length) {
      const freq = {};
      errors.forEach(e => { const k = e.msg.replace(/"[^"]+"/g,'"…"'); freq[k] = (freq[k]||0)+1; });
      const top = Object.entries(freq).sort((a,b)=>b[1]-a[1]).slice(0,3)
        .map(([msg,n]) => n>1 ? `${msg} (×${n})` : msg);
      top.forEach((t,i) => logRow(i===0 ? 'top errors' : '', t));
    }
    if (warnings.length) {
      const wfreq = {};
      warnings.forEach(w => { const k = w.msg.replace(/"[^"]+"/g,'"…"'); wfreq[k] = (wfreq[k]||0)+1; });
      const wtop = Object.entries(wfreq).sort((a,b)=>b[1]-a[1]).slice(0,2)
        .map(([msg,n]) => n>1 ? `${msg} (×${n})` : msg);
      wtop.forEach((t,i) => logRow(i===0 ? 'top warnings' : '', t));
    }
    logResponse(method, url.pathname, 200, `${errors.length} errors  ·  ${warnings.length} warnings  ·  ${suggestions.length} suggestions`);

    // TEXT FORMAT — "WARNING TODO FIX" style report
    const fmt = url.searchParams.get('format') || 'json';
    if (fmt === 'text') {
      const b = `http://localhost:${PORT}`;
      const ts2 = new Date().toISOString().slice(0,19).replace('T',' ');
      const fixHint = (item) => {
        const { section, key, field } = item;
        if (section === 'QUEST_DB'   && (field === 'activateNode' || field === 'waypointNode'))
          return `   → curl -XPUT ${b}/api/quest/${key} -H 'Content-Type: application/json' -d '{"${field}":"<valid-node>"}'`;
        if (section === 'NODE_MAP'   && field === 'name')
          return `   → curl -XPUT ${b}/api/node/${key} -H 'Content-Type: application/json' -d '{"name":"<terrain-key>"}'`;
        if (section === 'BIRKA_NPC'  && field === 'node')
          return `   → curl -XPUT ${b}/api/npc/${key} -H 'Content-Type: application/json' -d '{"node":"<valid-node>"}'`;
        if (section === 'BIRKA_NPC'  && field === 'NPC_DIALOGUES')
          return `   → curl -XPOST ${b}/api/npc/${key}/dialogue -H 'Content-Type: application/json' -d '{"quote":"..."}'`;
        if (section === 'MONSTER_DROPS' && field === 'key')
          return `   → curl ${b}/api/monster/${key}  # create monster, or DELETE the orphan drop entry`;
        if (section === 'FISH_DB'    && field === 'key')
          return `   → curl -XPOST ${b}/api/monster -H 'Content-Type: application/json' -d '{"key":"${key}","name":"...","ac":10,"hp":10,"atk":2,"dmgDie":4,"dmgCount":1,"dmgFlat":0,"tier":"easy"}'`;
        if (section === 'MONSTER_POOL' && field === 'drops')
          return `   → curl -XPOST ${b}/api/monster/${key}/drop -H 'Content-Type: application/json' -d '{"name":"${key} remains","sell":0}'`;
        if (section === 'D100_TABLE')
          return `   → curl ${b}/api/loot  (see gap and suggestions)`;
        if (section === 'WORLD_DB'   && field === 'monsters')
          return `   → curl -XPUT ${b}/api/terrain/${key} -H 'Content-Type: application/json' -d '{"monsters":["<key>"]}'`;
        if (section === 'NODE_MAP'   && field === 'connectivity')
          return `   → curl ${b}/api/node/${key}  # check N/S/E/W exit links`;
        return '';
      };
      const HR = '─'.repeat(64);
      const lines = [
        '',
        `VALIDATION REPORT — ${path.basename(GAME_FILE)}`,
        `Generated ${ts2}`,
        '',
      ];
      if (errors.length) {
        lines.push(HR);
        lines.push(`  ✗ ERRORS (${errors.length})  — data is broken; these cause bugs`);
        lines.push(HR);
        for (const e of errors) {
          lines.push(`  [FIX]  ${e.section}  ${e.key}.${e.field}`);
          lines.push(`         ${e.msg}`);
          const h = fixHint(e); if (h) lines.push(h);
          lines.push('');
        }
      }
      if (warnings.length) {
        lines.push(HR);
        lines.push(`  ⚠ WARNINGS (${warnings.length})  — WARNING TODO FIX`);
        lines.push(HR);
        for (const w of warnings) {
          lines.push(`  [WARN]  ${w.section}  ${w.key}.${w.field}`);
          lines.push(`          ${w.msg}`);
          const h = fixHint(w); if (h) lines.push(h);
          lines.push('');
        }
      }
      if (suggestions.length) {
        lines.push(HR);
        lines.push(`  ℹ SUGGESTIONS (${suggestions.length})  — not urgent but worth addressing`);
        lines.push(HR);
        for (const s of suggestions) {
          lines.push(`  [INFO]  ${s.section}  ${s.key}.${s.field}`);
          lines.push(`          ${s.msg}`);
          const h = fixHint(s); if (h) lines.push(h);
          lines.push('');
        }
      }
      lines.push(HR);
      lines.push('  PARSE STATUS');
      lines.push(HR);
      for (const p of parse)
        lines.push(`  ${p.ok ? '✓' : '✗'}  ${p.section.padEnd(22)} ${p.count} entries`);
      lines.push('');
      lines.push(HR);
      const clean = errors.length === 0 && warnings.length === 0;
      lines.push(`  SUMMARY  ${errors.length} errors  ·  ${warnings.length} warnings  ·  ${suggestions.length} suggestions`);
      if (clean) lines.push('  ALL CLEAR — no errors or warnings detected.');
      lines.push(HR);
      lines.push('');
      cors(res);
      res.writeHead(200, { 'Content-Type':'text/plain; charset=utf-8' });
      return res.end(lines.join('\n'));
    }

    return json(res, 200, { ok:true, errors, warnings, suggestions, parse, summary });
  }

  // ── Next Error — single-item focus validator with full debug context ──────
  // GET /api/next-error[?severity=error|warning|suggestion|all][?skip=N][?format=text]
  if (parts[0] === 'next-error' && method === 'GET') {
    const sevFilter = url.searchParams.get('severity') || 'all';
    const skipN     = Math.max(0, parseInt(url.searchParams.get('skip') || '0', 10));
    const fmt       = url.searchParams.get('format') || 'json';
    const b         = `http://localhost:${PORT}`;

    // ── Collect all findings (same checks as /api/audit, plus passText/failText) ──
    const neFindings = [];
    const neAdd = (sev, section, key, field, msg) => neFindings.push({ severity:sev, section, key, field, msg });

    const neMKeys = new Set(Object.keys(WBAPI.monsterPool));
    const neDKeys = new Set(Object.keys(WBAPI.monsterDrops));
    const neNKeys = new Set(Object.keys(WBAPI.nodeMap));
    const neTKeys = new Set(Object.keys(WBAPI.worldDb));
    const neAllFish = [...WBAPI.fishPool, ...WBAPI.nightFishPool];

    // ERRORS
    for (const [tk, terrain] of Object.entries(WBAPI.worldDb))
      for (const m of (terrain.monsters||[])) {
        const mk = typeof m==='string'?m:m?.key;
        if (mk && !neMKeys.has(mk)) neAdd('error','WORLD_DB',tk,'monsters',`references monster "${mk}" not in MONSTER_POOL`);
      }
    for (const [code, node] of Object.entries(WBAPI.nodeMap))
      if (node.name && !neTKeys.has(node.name)) neAdd('error','NODE_MAP',code,'name',`terrain "${node.name}" not found in WORLD_DB`);
    for (const [id, q] of Object.entries(WBAPI.questDb)) {
      if (q.activateNode && PLACEHOLDER_NODES.has(q.activateNode.toUpperCase().trim())) {
        const bookCode = id.match(/^([a-z]{2,4})_/)?.[1]?.toUpperCase() || '';
        const mdHint = bookCode ? `Read 1367-sources/${bookCode}-*.md for the real city/location` : 'Read source book markdown for the real city/location';
        neAdd('error','QUEST_DB',id,'activateNode',`"${q.activateNode}" is a placeholder, not a valid node. ${mdHint}, then verify with GET /api/list/node`);
      } else {
        if (q.activateNode && !neNKeys.has(q.activateNode)) neAdd('error','QUEST_DB',id,'activateNode',`node "${q.activateNode}" not in NODE_MAP`);
      }
      if (q.waypointNode && !neNKeys.has(q.waypointNode)) neAdd('error','QUEST_DB',id,'waypointNode',`node "${q.waypointNode}" not in NODE_MAP`);
    }
    for (const [key, npc] of Object.entries(WBAPI.birkaNpcs))
      if (npc.node && !neNKeys.has(npc.node)) neAdd('error','BIRKA_NPC',key,'node',`node "${npc.node}" not in NODE_MAP`);
    // ERROR — quest missing npc anchor
    for (const [id, q] of Object.entries(WBAPI.questDb))
      if (!q.npc) neAdd('error','QUEST_DB',id,'npc',`quest has no npc field — every quest must be anchored to an NPC`);
    for (const dk of neDKeys)
      if (!neMKeys.has(dk)) neAdd('error','MONSTER_DROPS',dk,'key',`drop entry has no matching MONSTER_POOL entry`);
    for (const f of neAllFish)
      if (!neMKeys.has(f.key)) neAdd('error','FISH_DB',f.key,'key',`fish "${f.name}" has no MONSTER_POOL entry`);

    // WARNINGS
    const NE_VALID_TYPES = new Set(SCHEMAS.quest.fields.type.values);
    for (const mk of neMKeys)
      if (!neDKeys.has(mk)) neAdd('warning','MONSTER_POOL',mk,'drops',`no MONSTER_DROPS entry — creature drops nothing`);
    for (const f of neAllFish)
      if (!neDKeys.has(f.key)) neAdd('warning','FISH_DB',f.key,'drops',`fish "${f.name}" has no MONSTER_DROPS entry`);
    for (const [id, q] of Object.entries(WBAPI.questDb)) {
      if (!q.title)    neAdd('warning','QUEST_DB',id,'title',   'missing title field');
      if (!q.desc)     neAdd('warning','QUEST_DB',id,'desc',    'missing desc field — quest log renders blank');
      if (!q.passText) neAdd('warning','QUEST_DB',id,'passText','missing passText field — no success message');
      if (!q.failText) neAdd('warning','QUEST_DB',id,'failText','missing failText field — no failure message');
      if (!q.activateNode) neAdd('warning','QUEST_DB',id,'activateNode','missing activateNode — quest never appears on map');
      if (q.type && !NE_VALID_TYPES.has(q.type)) neAdd('warning','QUEST_DB',id,'type',`"${q.type}" is not a recognised quest type — valid: ${[...NE_VALID_TYPES].join(', ')}`);
    }
    for (const [tk, terrain] of Object.entries(WBAPI.worldDb))
      if (!terrain.monsters || !terrain.monsters.length) neAdd('warning','WORLD_DB',tk,'monsters',`terrain has no monsters defined`);
    for (const [npcKey, npc] of Object.entries(WBAPI.birkaNpcs))
      if (!WBAPI.npcDialogues[npcKey]) neAdd('warning','BIRKA_NPC',npcKey,'NPC_DIALOGUES',`"${npc.name||npcKey}" has no NPC_DIALOGUES entry — dialogue card blank in game`);
    // WARNING — NPC with no quests
    // Birka Six NPCs have quests defined in NPC_DIALOGUE (not QUEST_DB); exempt them from this check
    const _birkaSixKeys = new Set(Object.keys(WBAPI.npcDialogues)); // yael/brynn/quill/pachelbel/crov/auros
    const _neNpcQuestKeys = new Set();
    for (const q of Object.values(WBAPI.questDb)) if (q.npc) _neNpcQuestKeys.add(q.npc);
    for (const [key, npc] of Object.entries(WBAPI.birkaNpcs))
      if (!_neNpcQuestKeys.has(key) && !_neNpcQuestKeys.has(npc.name) && !_birkaSixKeys.has(key))
        neAdd('warning','BIRKA_NPC',key,'quests',`"${npc.name||key}" has no quests — NPC has no gameplay function`);

    // SUGGESTIONS
    const neUsed = new Set();
    for (const t of Object.values(WBAPI.worldDb))
      for (const m of (t.monsters||[])) neUsed.add(typeof m==='string'?m:m?.key);
    for (const mk of neMKeys)
      if (!neUsed.has(mk) && !neAllFish.some(f=>f.key===mk)) neAdd('suggestion','MONSTER_POOL',mk,'terrains',`not assigned to any terrain — never appears in combat`);
    for (const code of neNKeys)
      if (!WBAPI.nodeCoords[code]) neAdd('suggestion','NODE_COORDS',code,'coords',`no entry in NODE_COORDS — won't appear on map`);

    // ── Sort: errors first, then warnings, then suggestions ──────────────────
    const SEV_ORD = { error:0, warning:1, suggestion:2 };
    neFindings.sort((a, b_) => SEV_ORD[a.severity] - SEV_ORD[b_.severity]);
    const filtered = sevFilter === 'all' ? neFindings : neFindings.filter(f => f.severity === sevFilter);
    const neCounts = {
      errors:      neFindings.filter(f=>f.severity==='error').length,
      warnings:    neFindings.filter(f=>f.severity==='warning').length,
      suggestions: neFindings.filter(f=>f.severity==='suggestion').length,
      total:       neFindings.length,
    };

    if (filtered.length === 0 || skipN >= filtered.length) {
      logResponse(method, url.pathname, 200, `next-error: clean (severity=${sevFilter})`);
      return json(res, 200, {
        ok: true, found: false, counts: neCounts,
        position: { skip: skipN, ofFiltered: filtered.length },
        message: filtered.length === 0 ? `No findings for severity="${sevFilter}" — all clear!`
          : `skip=${skipN} is past end of ${filtered.length} findings`,
      });
    }

    const neItem = filtered[skipN];

    // ── Build FIX_THIS block ──────────────────────────────────────────────────
    function neBuildFix(item) {
      const { section, key, field, msg } = item;
      const base = `${b}/api`;

      if (section === 'QUEST_DB') {
        const entity = { ...WBAPI.questDb[key], id: key };
        const QUEST_FIELD_HINTS = {
          desc:     { why:'Player-facing description shown in quest log. Quest renders blank without it.', placeholder:'<what this quest is about, 1–2 sentences>' },
          passText: { why:'Text shown to player when quest succeeds / TOKEN received.', placeholder:'<narrative outcome on success>' },
          failText: { why:'Text shown on failure or retry gate. Player needs to know what to do next.', placeholder:'<why it failed and when to retry>' },
          title:    { why:'Display name shown in quest log and map tooltip.', placeholder:'<short quest title>' },
        };
        if (QUEST_FIELD_HINTS[field]) {
          const { why, placeholder } = QUEST_FIELD_HINTS[field];
          const bodyTpl = { [field]: placeholder };
          return { entity, field, why,
            howToFix: {
              method: 'PUT', url: `${base}/quest/${key}`,
              body: bodyTpl,
              curl: `curl -XPUT ${base}/quest/${key} -H 'Content-Type: application/json' -d '${JSON.stringify(bodyTpl)}'`,
            },
          };
        }
        if (field === 'activateNode' || field === 'waypointNode') {
          const bad = entity[field];
          return { entity, field, why: `Node "${bad}" does not exist in NODE_MAP. Quest cannot fire.`,
            howToFix: { options: [
              { label:`Fix: point to a valid node`, method:'PUT', url:`${base}/quest/${key}`,
                body:{ [field]:'<valid-node-code>' },
                curl:`curl -XPUT ${base}/quest/${key} -H 'Content-Type: application/json' -d '{"${field}":"<valid-node-code>"}'  # see GET ${base}/list/node` },
              { label:`Fix: create missing node "${bad}"`, method:'POST', url:`${base}/node`,
                body:{ code:bad, label:'<location name>', act:1, name:'<terrain-key>' },
                curl:`curl -XPOST ${base}/node -H 'Content-Type: application/json' -d '{"code":"${bad}","label":"...","act":1,"name":"..."}'` },
            ]}};
        }
      }

      if (section === 'NODE_MAP' && field === 'name') {
        const entity = { ...WBAPI.nodeMap[key], id: key };
        const bad = entity.name;
        return { entity, field, why:`Terrain "${bad}" not in WORLD_DB. Node has no monster pool.`,
          howToFix: { options: [
            { label:'Fix: point to a valid terrain key', method:'PUT', url:`${base}/node/${key}`,
              body:{ name:'<valid-terrain-key>' },
              curl:`curl -XPUT ${base}/node/${key} -H 'Content-Type: application/json' -d '{"name":"<terrain-key>"}' # see GET ${base}/list/terrain` },
            { label:`Create terrain "${bad}"`, method:'POST', url:`${base}/terrain`,
              body:{ key:bad, label:'<terrain label>', monsters:[] },
              curl:`curl -XPOST ${base}/terrain -H 'Content-Type: application/json' -d '{"key":"${bad}","label":"...","monsters":[]}'` },
          ]}};
      }

      if (section === 'BIRKA_NPC' && field === 'node') {
        const entity = { ...WBAPI.birkaNpcs[key], key };
        return { entity, field, why:`NPC node "${entity.node}" not in NODE_MAP. NPC won't appear.`,
          howToFix: { method:'PUT', url:`${base}/npc/${key}`, body:{ node:'<valid-node-code>' },
            curl:`curl -XPUT ${base}/npc/${key} -H 'Content-Type: application/json' -d '{"node":"<valid-node-code>"}'` }};
      }

      if (section === 'BIRKA_NPC' && field === 'NPC_DIALOGUES') {
        const entity = { ...WBAPI.birkaNpcs[key], key };
        return { entity, field, why:`No NPC_DIALOGUES entry for "${entity.name||key}". Dialogue card blank in game.`,
          howToFix: { method:'POST', url:`${base}/npc/${key}/dialogue`,
            body:{ quote:'<NPC catchphrase or one-liner>', impartial:['<greeting at neutral>'], friendly:['<greeting at friendly>'] },
            curl:`curl -XPOST ${base}/npc/${key}/dialogue -H 'Content-Type: application/json' -d '{"quote":"..."}'` }};
      }

      if (section === 'MONSTER_POOL' && field === 'drops') {
        const entity = { ...WBAPI.monsterPool[key], key };
        return { entity, field, why:`No drop in MONSTER_DROPS for "${key}". Defeating it yields nothing.`,
          howToFix: { method:'POST', url:`${base}/monster/${key}/drop`,
            body:{ name:`${entity.name||key} remains`, sell:0, icon:'💀' },
            curl:`curl -XPOST ${base}/monster/${key}/drop -H 'Content-Type: application/json' -d '{"name":"${entity.name||key} remains","sell":0,"icon":"💀"}'` }};
      }

      if (section === 'MONSTER_DROPS' && field === 'key') {
        const entity = { ...WBAPI.monsterDrops[key], key };
        return { entity, field, why:`Drop entry "${key}" has no matching MONSTER_POOL entry. Drop is orphaned.`,
          howToFix: { options: [
            { label:`Create monster "${key}" in MONSTER_POOL`, method:'POST', url:`${base}/monster`,
              body:{ key, name:key, ac:12, hp:10, atk:2, dmgDie:4, dmgCount:1, dmgFlat:1, tier:'easy' },
              curl:`curl -XPOST ${base}/monster -H 'Content-Type: application/json' -d '{"key":"${key}","name":"${key}","ac":12,"hp":10,"atk":2,"dmgDie":4,"dmgCount":1,"dmgFlat":1,"tier":"easy"}'` },
            { label:`Delete orphan drop (requires nonce)`,
              note:`NONCE=$(curl -s -XPOST ${base}/nonce -H 'Content-Type: application/json' -d '{"type":"monster","id":"${key}"}' | jq -r .nonce)  && curl -XDELETE ${base}/drops/${key} -H "X-Nonce: $NONCE"` },
          ]}};
      }

      if (section === 'WORLD_DB' && field === 'monsters') {
        const entity = { ...WBAPI.worldDb[key], key };
        const missing = msg.match(/"([^"]+)" not in MONSTER_POOL/)?.[1];
        const currentList = WBAPI._terrainToMonsters[key] || [];
        return { entity, field, why:msg,
          howToFix: missing ? { options:[
            { label:`Create missing monster "${missing}"`, method:'POST', url:`${base}/monster`,
              body:{ key:missing, name:missing, ac:12, hp:20, atk:3, dmgDie:6, dmgCount:1, dmgFlat:2, tier:'medium' },
              curl:`curl -XPOST ${base}/monster -H 'Content-Type: application/json' -d '{"key":"${missing}","name":"${missing}","ac":12,"hp":20,"atk":3,"dmgDie":6,"dmgCount":1,"dmgFlat":2,"tier":"medium"}'` },
            { label:`Remove "${missing}" from terrain`, method:'PUT', url:`${base}/terrain/${key}`,
              body:{ monsters: currentList.filter(m=>m!==missing) },
              curl:`curl -XPUT ${base}/terrain/${key} -H 'Content-Type: application/json' -d '{"monsters":${JSON.stringify(currentList.filter(m=>m!==missing))}}'` },
          ]} : { note:`Inspect terrain "${key}" monster list and remove or create missing entries` }};
      }

      if (section === 'NODE_COORDS' && field === 'coords') {
        const entity = { ...WBAPI.nodeMap[key], id: key };
        return { entity, field, why:`Node "${key}" has no coordinates. Won't appear on world map.`,
          howToFix: {
            method:'PUT', url:`${base}/coords/${key}`,
            body:{ r:'<row>', c:'<col>' },
            curl:`curl -XPUT ${base}/coords/${key} -H 'Content-Type: application/json' -d '{"r":<row>,"c":<col>}'`,
            hint:`Run GET ${base}/coords/near/${key}?radius=8 to find available slots near connected nodes`,
          }};
      }

      if (section === 'MONSTER_POOL' && field === 'terrains') {
        const entity = { ...WBAPI.monsterPool[key], key };
        return { entity, field, why:`Monster "${key}" not in any terrain. It never appears in combat.`,
          howToFix: {
            note:`Choose a terrain, then:`,
            method:'PUT', url:`${base}/terrain/<terrain-key>`,
            body:{ monsters:['...existing...', key] },
            curl:`curl ${base}/list/terrain  # find the right terrain, then PUT its monster list`,
          }};
      }

      // Fallback
      const entity = WBAPI.questDb[key]||WBAPI.nodeMap[key]||WBAPI.monsterPool[key]||WBAPI.birkaNpcs[key]||WBAPI.worldDb[key]||{ key };
      return { entity, field, why:msg, howToFix:{ note:'No automated fix template. Review entity manually.' }};
    }

    // ── Build CONTEXT block ────────────────────────────────────────────────────
    function neBuildContext(item) {
      const { section, key } = item;
      const base = `${b}/api`;
      const ctx = { _label:'Reference only — for context and lookup, not the item being fixed', lookups:[] };

      if (section === 'QUEST_DB') {
        const q = WBAPI.questDb[key]; if (!q) return ctx;
        ctx.lookups.push(`GET ${base}/quest/${key}`);
        if (q.activateNode) {
          const n = WBAPI.nodeMap[q.activateNode];
          ctx.activateNode = n
            ? { code:q.activateNode, label:n.label, terrain:n.name, lookup:`GET ${base}/node/${q.activateNode}` }
            : { code:q.activateNode, status:'NOT IN NODE_MAP' };
          ctx.lookups.push(`GET ${base}/location/${q.activateNode}`);
        }
        if (q.waypointNode) {
          const n = WBAPI.nodeMap[q.waypointNode];
          ctx.waypointNode = n
            ? { code:q.waypointNode, label:n.label, lookup:`GET ${base}/node/${q.waypointNode}` }
            : { code:q.waypointNode, status:'NOT IN NODE_MAP' };
        }
        if (q.npc) {
          const npc = WBAPI.birkaNpcs[q.npc];
          ctx.npc = npc
            ? { key:q.npc, name:npc.name, node:npc.node, lookup:`GET ${base}/npc/${q.npc}` }
            : { key:q.npc, status:'NOT IN BIRKA_NPC' };
        }
        const chain = WBAPI.quests.chain(key);
        if (chain.upstream.length || chain.downstream.length) {
          ctx.chain = {
            upstream:   chain.upstream.map(id => ({ id, title:WBAPI.questDb[id]?.title })),
            downstream: chain.downstream.map(id => ({ id, title:WBAPI.questDb[id]?.title })),
            lookup:`GET ${base}/quest/${key}/chain`,
          };
          ctx.lookups.push(`GET ${base}/quest/${key}/chain`);
        }
        if (q.activateNode) {
          const sameNode = (WBAPI._questsByNode[q.activateNode]||[]).filter(id=>id!==key);
          if (sameNode.length) {
            ctx.otherQuestsAtNode = sameNode.slice(0,5).map(id=>({ id, title:WBAPI.questDb[id]?.title }));
            if (sameNode.length>5) ctx.otherQuestsAtNode.push({ _note:`+${sameNode.length-5} more` });
            ctx.lookups.push(`GET ${base}/list/quest?node=${q.activateNode}`);
          }
        }
      }

      if (section === 'NODE_MAP' || section === 'NODE_COORDS') {
        const n = WBAPI.nodeMap[key]; if (!n) return ctx;
        ctx.lookups.push(`GET ${base}/node/${key}`, `GET ${base}/location/${key}`);
        if (n.name) {
          const t = WBAPI.worldDb[n.name];
          ctx.terrain = t
            ? { key:n.name, label:t.label, monsters:WBAPI._terrainToMonsters[n.name]||[], lookup:`GET ${base}/terrain/${n.name}` }
            : { key:n.name, status:'NOT IN WORLD_DB' };
        }
        const npcs = WBAPI.npcs.byNode(key);
        if (npcs.length) ctx.npcs = npcs.map(np=>({ key:np.key, name:np.name }));
        const qList = WBAPI.quests.byNode(key);
        if (qList.length) {
          ctx.quests = qList.slice(0,5).map(q=>({ id:q.id, title:q.title }));
          if (qList.length>5) ctx.quests.push({ _note:`+${qList.length-5} more` });
          ctx.lookups.push(`GET ${base}/list/quest?node=${key}`);
        }
        if (section === 'NODE_COORDS') {
          const nb = Object.entries(cellNeighbours(key)).filter(([, c]) => c);
          if (nb.length) ctx.neighbourCells = nb.map(([dir, c]) => ({ dir, code:c, label:WBAPI.nodeMap[c]?.label }));
          ctx.lookups.push(`GET ${base}/graph/validate/${key}`, `GET ${base}/coords/near/${key}?radius=8`);
        }
      }

      if (section === 'BIRKA_NPC') {
        const npc = WBAPI.birkaNpcs[key]; if (!npc) return ctx;
        ctx.lookups.push(`GET ${base}/npc/${key}`);
        if (npc.node) {
          const n = WBAPI.nodeMap[npc.node];
          ctx.node = n
            ? { code:npc.node, label:n.label, terrain:n.name, lookup:`GET ${base}/node/${npc.node}` }
            : { code:npc.node, status:'NOT IN NODE_MAP' };
          ctx.lookups.push(`GET ${base}/location/${npc.node}`);
        }
        const qRefs = WBAPI.quests.all().filter(q=>q.npc===key||(npc.name&&q.npc===npc.name));
        if (qRefs.length) ctx.quests = qRefs.slice(0,5).map(q=>({ id:q.id, title:q.title }));
      }

      if (section === 'MONSTER_POOL' || section === 'MONSTER_DROPS') {
        ctx.lookups.push(`GET ${base}/monster/${key}`);
        const terrains = WBAPI._monsterToTerrains[key]||[];
        if (terrains.length) ctx.terrains = terrains.map(tk=>({ key:tk, label:WBAPI.worldDb[tk]?.label, lookup:`GET ${base}/terrain/${tk}` }));
        else ctx.terrains = [];
      }

      if (section === 'WORLD_DB') {
        ctx.lookups.push(`GET ${base}/terrain/${key}`, `GET ${base}/list/monster`);
        const usingNodes = Object.entries(WBAPI.nodeMap).filter(([,n])=>n.name===key).map(([code,n])=>({ code, label:n.label }));
        if (usingNodes.length) ctx.nodesUsingTerrain = usingNodes;
      }

      return ctx;
    }

    const fixBlock = neBuildFix(neItem);
    const ctxBlock = neBuildContext(neItem);

    logRow('finding', `[${neItem.severity.toUpperCase()}]  ${neItem.section}  ${neItem.key}.${neItem.field}`);
    logRow('position', `skip=${skipN}  of ${filtered.length} filtered (${neCounts.errors}E ${neCounts.warnings}W ${neCounts.suggestions}S)`);
    logRow('remaining', filtered.length - skipN - 1);
    logResponse(method, url.pathname, 200, `next-error[${skipN}]: ${neItem.severity} — ${neItem.section} ${neItem.key}.${neItem.field}`);

    const nePayload = {
      ok: true,
      found: true,
      counts: neCounts,
      position: {
        skip: skipN,
        ofFiltered: filtered.length,
        remaining: filtered.length - skipN - 1,
        nextUrl: skipN + 1 < filtered.length ? `${b}/api/next-error?skip=${skipN+1}${sevFilter!=='all'?`&severity=${sevFilter}`:''}` : null,
      },
      finding: neItem,
      FIX_THIS: { _label:'★ THIS IS THE ITEM TO FIX', ...fixBlock },
      CONTEXT:  { ...ctxBlock },
    };

    if (fmt === 'text') {
      const HR  = '═'.repeat(66);
      const HR2 = '─'.repeat(66);
      const sev = neItem.severity.toUpperCase();
      const lines = [
        '',
        HR,
        ` NEXT ERROR REPORT — ${path.basename(GAME_FILE)}`,
        ` ${neCounts.errors} error${neCounts.errors!==1?'s':''}  ·  ${neCounts.warnings} warning${neCounts.warnings!==1?'s':''}  ·  ${neCounts.suggestions} suggestion${neCounts.suggestions!==1?'s':''}`,
        HR,
        '',
        ` Item ${skipN + 1} of ${filtered.length}${sevFilter!=='all'?` (severity=${sevFilter})`:''}`,
        '',
        HR2,
        ` ★  FIX THIS`,
        HR2,
        ` [${sev}]  ${neItem.section} › ${neItem.key}.${neItem.field}`,
        ` PROBLEM: ${neItem.msg}`,
        '',
        ` WHY: ${fixBlock.why || neItem.msg}`,
        '',
      ];
      const hf = fixBlock.howToFix;
      if (hf) {
        if (hf.curl) {
          lines.push(` HOW TO FIX:`);
          lines.push(`   ${hf.curl}`);
        } else if (hf.options) {
          lines.push(` HOW TO FIX (choose one):`);
          for (const opt of hf.options) {
            lines.push(`   Option: ${opt.label}`);
            if (opt.curl)  lines.push(`     ${opt.curl}`);
            if (opt.note)  lines.push(`     ${opt.note}`);
          }
        } else if (hf.note) {
          lines.push(` HOW TO FIX: ${hf.note}`);
        }
        if (hf.hint) lines.push(``, ` HINT: ${hf.hint}`);
      }
      lines.push('', HR2, ' ◈  CONTEXT  (reference only — not the item to fix)', HR2);
      const lookup_list = ctxBlock.lookups || [];
      if (ctxBlock.activateNode) lines.push(` activateNode: ${ctxBlock.activateNode.code} — ${ctxBlock.activateNode.label||''}${ctxBlock.activateNode.status?' ['+ctxBlock.activateNode.status+']':''}`);
      if (ctxBlock.waypointNode) lines.push(` waypointNode: ${ctxBlock.waypointNode.code} — ${ctxBlock.waypointNode.label||''}${ctxBlock.waypointNode.status?' ['+ctxBlock.waypointNode.status+']':''}`);
      if (ctxBlock.npc)          lines.push(` npc: ${ctxBlock.npc.name||ctxBlock.npc.key} @ ${ctxBlock.npc.node||''}${ctxBlock.npc.status?' ['+ctxBlock.npc.status+']':''}`);
      if (ctxBlock.node)         lines.push(` node: ${ctxBlock.node.code} — ${ctxBlock.node.label||''}${ctxBlock.node.status?' ['+ctxBlock.node.status+']':''}`);
      if (ctxBlock.terrain)      lines.push(` terrain: ${ctxBlock.terrain.key} — ${ctxBlock.terrain.label||''}`);
      if (ctxBlock.chain) {
        if (ctxBlock.chain.upstream.length)   lines.push(` chain upstream:   ${ctxBlock.chain.upstream.map(q=>`${q.id} "${q.title||''}"`).join(', ')}`);
        if (ctxBlock.chain.downstream.length) lines.push(` chain downstream: ${ctxBlock.chain.downstream.map(q=>`${q.id} "${q.title||''}"`).join(', ')}`);
      }
      if (ctxBlock.connectedNodesWithCoords?.length) lines.push(` connected nodes: ${ctxBlock.connectedNodesWithCoords.map(n=>`${n.code}(r${n.r},c${n.c})`).join(' ')}`);
      if (lookup_list.length) {
        lines.push('', ' LOOKUPS:');
        for (const l of lookup_list) lines.push(`   ${l}`);
      }
      lines.push('', HR);
      if (nePayload.position.nextUrl) {
        lines.push(` NEXT:    curl '${nePayload.position.nextUrl}'`);
        lines.push(` CURRENT: curl '${b}/api/next-error?skip=${skipN}${sevFilter!=='all'?`&severity=${sevFilter}`:''}' `);
      } else {
        lines.push(` END OF LIST — no more findings with severity="${sevFilter}"`);
      }
      lines.push(HR, '');
      cors(res);
      res.writeHead(200, { 'Content-Type':'text/plain; charset=utf-8' });
      return res.end(lines.join('\n'));
    }

    return json(res, 200, nePayload);
  }

  // ── Mission Bits catalog ──────────────────────────────────────────────────
  if (parts[0] === 'pack' && parts[1] === 'create' && method === 'POST') {
    let body; try { body = await readBody(req); } catch (e) { return json(res, 400, { ok: false, error: e.message }); }
    const r = packCreate(body.quests);
    logResponse(method, url.pathname, r.status, r.body.ok ? `pack ${r.body.id.slice(0, 12)} · ${r.body.quests.length} quest(s)` : r.body.error);
    return json(res, r.status, r.body);
  }
  if (parts[0] === 'pack' && ['publish', 'fetch', 'accept'].includes(parts[1]) && method === 'POST') {
    let body; try { body = await readBody(req); } catch (e) { return json(res, 400, { ok: false, error: e.message }); }
    const r = parts[1] === 'publish' ? await packPublish(body.id)
      : parts[1] === 'fetch' ? await packFetch(body.id, body.from) : packAccept(body.id);
    logResponse(method, url.pathname, r.status, r.body.ok ? `pack ${parts[1]} ${String(body.id).slice(0, 12)}` : r.body.error);
    return json(res, r.status, r.body);
  }
  if (parts[0] === 'pack' && parts[1] === 'index' && method === 'GET') {
    const trackers = await packIndexFromTrackers();
    return json(res, 200, { ok: true, trackers });
  }
  if (parts[0] === 'pack' && parts[2] === 'review' && method === 'GET') {
    const r = packReview(parts[1]);
    logResponse(method, url.pathname, r.status, r.body.ok ? `pack review ${parts[1].slice(0, 12)}: ${r.body.acceptable ? 'acceptable' : 'refuse'}` : r.body.error);
    return json(res, r.status, r.body);
  }
  if (parts[0] === 'pack' && method === 'GET') {
    if (!parts[1]) {
      let files = []; try { files = fs.readdirSync(PACKS_DIR).filter((f) => /^[0-9a-f]{64}\.json$/.test(f)); } catch {}
      const published = new Set(packsPublishedIds()), pub = getServerKey().pub;
      const packs = files.map((f) => {
        const id = f.slice(0, 64), p = packRead(id) || {};
        return { ...packSummary(id, p), mine: p.author === pub, published: published.has(id) };
      });
      return json(res, 200, { ok: true, count: packs.length, packs, accepted: packsAccepted() });
    }
    const pack = packRead(parts[1]);
    if (!pack) return json(res, 404, { ok: false, error: `no pack ${String(parts[1]).slice(0, 64)} here` });
    return json(res, 200, { ok: true, id: parts[1], pack });
  }

  if (parts[0] === 'shareable' && method === 'GET') {
    const type = parts[1] || 'quest';
    if (parts[2]) {
      const r = WBAPI.shareable(type, decodeURIComponent(parts[2]));
      return json(res, r.ok ? 200 : (r.error === 'not found' ? 404 : 400), r);
    }
    if (type !== 'quest') return json(res, 400, { ok:false, error:'shareable is defined for quests only' });
    const c = WBAPI.shareableCensus();
    logResponse(method, url.pathname, 200, `${c.shareable}/${c.total} shareable`);
    return json(res, 200, c);
  }

  if (parts[0] === 'missionbits' && method === 'GET') {
    const bits = [];
    const flagRe = /checkPassFlag\s*:\s*'([^']+)'/g;
    const bitLabelRe = /bitLabel\s*:\s*'([^']+)'/;
    const failFlagRe = /checkFailFlag\s*:\s*'([^']+)'/;
    for (const { id: qId, src: qSrc } of WBAPI._splitQuestBlocks(WBAPI._rawQuestSrc)) {
      const passMatch  = flagRe.exec(qSrc); flagRe.lastIndex = 0;
      const failMatch  = failFlagRe.exec(qSrc);
      const labelMatch = bitLabelRe.exec(qSrc);
      if (!passMatch && !failMatch) continue;
      const q = WBAPI.questDb[qId] || {};
      const nodeCode = q.activateNode || q.waypointNode || null;
      const nodeLabel = nodeCode ? (WBAPI.nodeMap[nodeCode]?.label || null) : null;
      const flagName = passMatch ? passMatch[1] : failMatch[1];
      const tokenName = (labelMatch ? labelMatch[1] : flagName
        .replace(/([A-Z])/g, ' $1').trim()) + ' Token';
      bits.push({
        flagRef: flagName,
        tokenName,
        event: passMatch ? 'pass' : 'fail',
        questId: qId,
        questTitle: q.title || null,
        questType: q.type || null,
        nodeCode,
        nodeLabel,
        retryable: q.retryable || false,
      });
    }
    logResponse(method, url.pathname, 200, `${bits.length} mission bits`);
    return json(res, 200, { ok:true, count: bits.length, bits });
  }

  // ── Graph analysis ────────────────────────────────────────────────────────
  // GET /api/graph/reachability            — reachable counts + degree buckets
  // GET /api/graph/connect[?hub=LHR&minHops=8&skip=N&limit=M]
  //                                        — per-cluster connection plan with quests
  if (parts[0] === 'graph') {
    let nm = WBAPI.nodeMap;
    const OPP = { N:'S', S:'N', E:'W', W:'E' };

    // §CELL-06: cell-grid adjacency replaces N/S/E/W field walks (stripped in §CELL-01)
    const coords   = WBAPI.nodeCoords;
    const cellGrid = buildCellGrid(nm, coords);

    const undirAdj = new Map();
    for (const code of Object.keys(nm)) {
      const coord = coords[code];
      undirAdj.set(code, new Set());
      if (!coord) continue;
      for (const [dr,dc] of MOVES4) {
        const nb = cellGrid[`${coord.r+dr},${coord.c+dc}`];
        if (nb && nm[nb]) undirAdj.get(code).add(nb);
      }
    }

    function degree(code) {
      const coord = coords[code]; if (!coord) return 0;
      return MOVES4.filter(([dr,dc]) => cellGrid[`${coord.r+dr},${coord.c+dc}`]).length;
    }
    function freeDirs(code) {
      const coord = coords[code]; if (!coord) return [];
      return DIR_NAMES.filter((_,i) => !cellGrid[`${coord.r+MOVES4[i][0]},${coord.c+MOVES4[i][1]}`]);
    }

    // BFS reachability using undirected adjacency
    function bfsReach(start) {
      if (!undirAdj.has(start)) return new Set([start]);
      const visited = new Set([start]);
      const queue   = [start];
      while (queue.length) {
        const cur = queue.shift();
        for (const nb of (undirAdj.get(cur) || [])) {
          if (!visited.has(nb)) { visited.add(nb); queue.push(nb); }
        }
      }
      return visited;
    }

    // BFS distance map from a start node (undirected)
    function bfsDist(start) {
      const dist = new Map([[start, 0]]);
      const queue = [start];
      while (queue.length) {
        const cur = queue.shift();
        for (const nb of (undirAdj.get(cur) || [])) {
          if (!dist.has(nb)) { dist.set(nb, dist.get(cur) + 1); queue.push(nb); }
        }
      }
      return dist;
    }

    // Connected components within a subset of node codes (undirected)
    function components(codes) {
      const codeSet = new Set(codes);
      const visited = new Set();
      const clusters = [];
      for (const code of codes) {
        if (visited.has(code)) continue;
        const comp = new Set([code]);
        const q = [code];
        while (q.length) {
          const cur = q.shift();
          for (const nb of (undirAdj.get(cur) || [])) {
            if (codeSet.has(nb) && !comp.has(nb)) { comp.add(nb); q.push(nb); }
          }
        }
        comp.forEach(c => visited.add(c));
        clusters.push([...comp]);
      }
      return clusters;
    }

    // Build quest→node index: node → list of full quest context objects
    function questsByNode() {
      const idx = new Map();
      // Build NPC key→name lookup for quest NPC cross-ref
      const npcNames = Object.fromEntries(
        Object.entries(WBAPI.birkaNpcs || {}).map(([k, n]) => [k, n.name])
      );
      for (const [id, q] of Object.entries(WBAPI.questDb || {})) {
        for (const nodeCode of [q.activateNode, q.waypointNode].filter(Boolean)) {
          if (!idx.has(nodeCode)) idx.set(nodeCode, []);
          // Infer arc/chain from quest id prefix (e.g. "bgw_c1a1" → "bgw")
          const arcMatch = id.match(/^([a-z]+)/);
          const arc = arcMatch ? arcMatch[1] : null;
          idx.get(nodeCode).push({
            id,
            title:        q.title || id,
            type:         q.type  || 'side',
            arc,
            desc:         q.desc  || null,
            hint:         q.hint  || null,
            activateNode: q.activateNode || null,
            activateNodeLabel: q.activateNode ? (nm[q.activateNode]?.label || null) : null,
            waypointNode: q.waypointNode  || null,
            waypointNodeLabel: q.waypointNode  ? (nm[q.waypointNode]?.label  || null) : null,
            reward:       q.reward        || null,
            npcKey:       q.npc           || null,
            npcName:      q.npc ? (npcNames[q.npc] || q.npc) : null,
            role:         nodeCode === q.activateNode ? 'activateNode' : 'waypointNode',
          });
        }
      }
      return idx;
    }

    // NPC → node index
    function npcsByNode() {
      const idx = new Map();
      for (const [key, n] of Object.entries(WBAPI.birkaNpcs || {})) {
        if (!n.node) continue;
        if (!idx.has(n.node)) idx.set(n.node, []);
        idx.get(n.node).push({ key, name: n.name, occupation: n.occupation });
      }
      return idx;
    }

    const hub         = url.searchParams.get('hub') || 'LHR';
    const reachable   = bfsReach(hub);
    const allCodes    = Object.keys(nm);
    const unreachable = allCodes.filter(c => !reachable.has(c));
    const hubDistMap  = bfsDist(hub);

    // ── GET /api/graph/reachability ───────────────────────────────────────
    // §WALK-3: reachability is a terrain-field LAND FLOOD — the same passability
    // the mover (mover.js) walks — NOT node-to-node adjacency. A named node is
    // reachable iff its cell connects to the hub's cell by a 4-connected walk over
    // passable land (sea = IMPASSABLE; longitude wraps; latitude clamps). Lanes
    // are passable (not in IMPASSABLE), so land-bridge crossings count for free.
    // Diagnosis only: if anything is unreachable, the fix is a content decision
    // (re-anchor a node's lat/lon, or carve a lane) — never an auto-junction.
    if (parts[1] === 'reachability' && method === 'GET') {
      const passable = landPassable, floodCells = landFloodCells;

      const hubCoord = coords[hub];
      if (!hubCoord) return json(res, 404, { ok: false, error: `hub '${hub}' has no coordinates` });

      const hubCells       = floodCells(hubCoord.r, hubCoord.c);
      const inHub          = (code) => { const co = coords[code]; return co && hubCells.has(`${co.r},${co.c}`); };
      const reachableNodes = allCodes.filter(inHub);
      const reachableSet   = new Set(reachableNodes);
      const unreachableNodes = allCodes.filter(c => !reachableSet.has(c));

      // components = distinct passable-land regions that contain ≥1 named node
      // (I3: a fully-connected map has unreachableCount 0 and components 1).
      const seenRegion = new Set();
      let componentCount = 0;
      for (const code of allCodes) {
        const co = coords[code]; if (!co || !passable(co.r, co.c)) continue;
        if (seenRegion.has(`${co.r},${co.c}`)) continue;
        componentCount++;
        for (const k of floodCells(co.r, co.c)) seenRegion.add(k);
      }

      const qByNode  = questsByNode();
      const nByNode  = npcsByNode();
      const clusters = components(unreachableNodes);   // node-adjacency grouping for the fix suggestions

      return json(res, 200, {
        ok: true,
        hub,
        counts: {
          total: allCodes.length,
          reachable: reachableNodes.length,
          unreachable: unreachableNodes.length,
          components: componentCount,
          clusters: clusters.length,
        },
        components: componentCount,
        reachableByDegree: {
          deg1: reachableNodes.filter(c => degree(c) === 1),
          deg2: reachableNodes.filter(c => degree(c) === 2),
          deg3: reachableNodes.filter(c => degree(c) === 3),
          deg4: reachableNodes.filter(c => degree(c) === 4),
        },
        unreachable: unreachableNodes.map(code => ({
          code, r: coords[code]?.r ?? null, c: coords[code]?.c ?? null,
          terrain: nm[code]?.name || null, label: nm[code]?.label || null,
        })),
        unreachableClusters: clusters.map(cluster => ({
          size: cluster.length,
          nodes: cluster,
          missions: cluster.flatMap(c => (qByNode.get(c) || []).map(q => ({ node: c, ...q }))),
          npcs:     cluster.flatMap(c => (nByNode.get(c) || []).map(n => ({ node: c, ...n }))),
        })),
      });
    }

    // ── GET /api/graph/connect ─────────────────────────────────────────────
    // Per-cluster connection plan with tiered anchor suggestions and alignment validation.
    //
    // ANCHOR TIERS:
    //   Tier 1 (deg ≤ 2, 2+ free): connect_direct
    //   Tier 2 (deg = 3, 1 free):  spawn_junction first (POST /api/graph/junction)
    //   Tier 3 (deg = 4):          excluded — too crowded
    //
    // CORRIDOR RENDERING RULES (validate block fields):
    //   alignmentOk      — true if anchor+cluster share same row (E/W) or same col (N/S)
    //   axisDistance     — cells apart on shared axis; must be ≤ 4 for corridor rendering
    //   alignmentIssue   — describes off-axis or axis_distance violation with fix hint
    //   coordFixSuggestion — how to fix: adjust coord, move anchor, or add junction chain
    //
    // FIXING COORDS (when alignmentOk=false or axisDistance>4):
    //   Option A — Adjust cluster coord to share anchor's row/col:
    //     PUT /api/coords/{clusterEntry}  body: {"r":..., "c":...}
    //   Option B — Adjust anchor coord to share cluster's row/col (check impact on other links)
    //   Option C — Route via junction at the row/col intersection:
    //     POST /api/graph/junction with anchor and intermediate junction
    //     Then wire junction to cluster on the aligned axis
    if (parts[1] === 'connect' && method === 'GET') {
      const minHops    = parseInt(url.searchParams.get('minHops') || '8', 10);
      const skip       = parseInt(url.searchParams.get('skip')    || '0', 10);
      const limit      = parseInt(url.searchParams.get('limit')   || '20', 10);
      const spatialR   = parseInt(url.searchParams.get('spatialRadius') || '40', 10);
      const qByNode    = questsByNode();
      const nByNode    = npcsByNode();
      const clusters   = components(unreachable);
      const coords     = WBAPI.nodeCoords; // {code:{r,c}}
      const DIR_DELTA  = { N:[-1,0], S:[1,0], E:[0,1], W:[0,-1] };

      function spatialDist(ca, cb) {
        if (!ca || !cb) return null;
        const dr = ca.r - cb.r, dc = ca.c - cb.c;
        return Math.round(Math.sqrt(dr*dr + dc*dc));
      }

      // Given anchor coords and cluster coords, which cardinal dir from anchor points toward cluster?
      function suggestedDirection(ca, cc) {
        if (!ca || !cc) return null;
        const dr = cc.r - ca.r, dc = cc.c - ca.c;
        if (Math.abs(dr) >= Math.abs(dc)) return dr > 0 ? 'S' : 'N';
        return dc > 0 ? 'E' : 'W';
      }

      // Does the chosen direction agree with the coordinate relationship?
      function dirConsistent(anchorCoords, clusterCoords, dir) {
        if (!anchorCoords || !clusterCoords || !dir) return null;
        const [dr, dc] = DIR_DELTA[dir];
        const actualDr = clusterCoords.r - anchorCoords.r;
        const actualDc = clusterCoords.c - anchorCoords.c;
        if (dr !== 0) return (dr > 0) === (actualDr > 0);
        if (dc !== 0) return (dc > 0) === (actualDc > 0);
        return null;
      }

      // Next J-code (advisory — actual POST /api/graph/junction uses live state)
      function nextJCode() {
        const nums = Object.keys(nm).filter(c => /^J\d+$/.test(c)).map(c => parseInt(c.slice(1), 10));
        return `J${(nums.length ? Math.max(...nums) : 0) + 1}`;
      }

      // Build tiered anchor pools — enriched with coords
      const directPool   = []; // Tier 1: deg ≤ 2 (2+ free dirs)
      const junctionPool = []; // Tier 2: deg = 3 (1 free dir)
      for (const c of allCodes) {
        if (!reachable.has(c)) continue;
        const d  = degree(c);
        const fd = freeDirs(c);
        if (d >= 4 || fd.length === 0) continue;
        const entry = {
          code: c, degree: d, freeDirs: fd,
          distFromHub: hubDistMap.get(c) ?? 0,
          label: nm[c]?.label,
          isJunction: !!(nm[c]?.junction),
          terrain: nm[c]?.name || null,
          coords: coords[c] || null,
        };
        if (d <= 2) directPool.push(entry);
        else        junctionPool.push(entry);
      }
      directPool.sort((a, b) => a.degree !== b.degree ? a.degree - b.degree : b.distFromHub - a.distFromHub);
      junctionPool.sort((a, b) => b.distFromHub - a.distFromHub);

      const minAnchorDist = Math.max(0, minHops - 1);
      function pickBest(pool) {
        const meets = pool.filter(a => a.distFromHub >= minAnchorDist);
        return meets.length ? meets : pool;
      }

      const suggestions = clusters.map((cluster, i) => {
        const missions = cluster.flatMap(c => (qByNode.get(c) || []).map(q => ({ node: c, nodeLabel: nm[c]?.label, ...q })));
        const npcs     = cluster.flatMap(c => (nByNode.get(c) || []).map(n => ({ node: c, nodeLabel: nm[c]?.label, ...n })));
        const clusterEntry       = (missions[0]?.node) || (npcs[0]?.node) || cluster[0];
        const clusterEntryLabel  = nm[clusterEntry]?.label;
        const clusterEntryCoords = coords[clusterEntry] || null;

        // Bounding box of cluster nodes that have coords
        const clusterWithCoords = cluster.filter(c => coords[c]);
        const clusterBounds = clusterWithCoords.length ? {
          minR: Math.min(...clusterWithCoords.map(c => coords[c].r)),
          maxR: Math.max(...clusterWithCoords.map(c => coords[c].r)),
          minC: Math.min(...clusterWithCoords.map(c => coords[c].c)),
          maxC: Math.max(...clusterWithCoords.map(c => coords[c].c)),
          nodesWithCoords:    clusterWithCoords.length,
          nodesWithoutCoords: cluster.length - clusterWithCoords.length,
        } : null;

        // Spatially-ranked anchors: reachable nodes with coords near cluster entry
        const spatialAnchors = clusterEntryCoords
          ? allCodes
              .filter(c => reachable.has(c) && coords[c] && freeDirs(c).length > 0 && degree(c) < 4)
              .map(c => {
                const sd      = spatialDist(coords[c], clusterEntryCoords);
                const fd      = freeDirs(c);
                const sugDir  = suggestedDirection(coords[c], clusterEntryCoords);
                const bestDir = fd.includes(sugDir) ? sugDir : fd[0];
                const isDir   = degree(c) <= 2 ? 'connect_direct' : 'spawn_junction';
                return {
                  code: c, label: nm[c]?.label, degree: degree(c),
                  freeDirs: fd, coords: coords[c], spatialDist: sd,
                  distFromHub: hubDistMap.get(c) ?? 0,
                  isJunction: !!(nm[c]?.junction), terrain: nm[c]?.name || null,
                  suggestedDir: sugDir, bestDir, dirAvailable: fd.includes(sugDir),
                  action: isDir,
                  curl: isDir === 'connect_direct'
                    ? `curl -XPUT http://localhost:1367/api/node/${c} -H 'Content-Type: application/json' -d '{"${bestDir}":"${clusterEntry}"}' && curl -XPUT http://localhost:1367/api/node/${clusterEntry} -H 'Content-Type: application/json' -d '{"${OPP[bestDir]}":"${c}"}'`
                    : `curl -XPOST http://localhost:1367/api/graph/junction -H 'Content-Type: application/json' -d '{"anchor":"${c}","anchorDir":"${bestDir}","clusterEntry":"${clusterEntry}","clusterDir":"${bestDir}"}'`,
                };
              })
              .filter(a => a.spatialDist !== null && a.spatialDist <= spatialR)
              .sort((a, b) => a.spatialDist - b.spatialDist)
              .slice(0, 6)
          : [];

        const bestDirect   = pickBest(directPool);
        const bestJunction = pickBest(junctionPool);

        const directAnchors = bestDirect.slice(0, 3).map(a => {
          const sugDir  = suggestedDirection(a.coords, clusterEntryCoords);
          const bestDir = a.freeDirs.includes(sugDir) ? sugDir : a.freeDirs[0];
          const sd      = spatialDist(a.coords, clusterEntryCoords);
          return {
            code: a.code, label: a.label, degree: a.degree,
            freeDirs: a.freeDirs, distFromHub: a.distFromHub,
            isJunction: a.isJunction, terrain: a.terrain,
            coords: a.coords, spatialDist: sd,
            suggestedDir: sugDir, dirAvailable: a.freeDirs.includes(sugDir),
            action: 'connect_direct',
            hopsToCluster: a.distFromHub + 1,
            meetsMinHops: a.distFromHub + 1 >= minHops,
            curl: `curl -XPUT http://localhost:1367/api/node/${a.code} -H 'Content-Type: application/json' -d '{"${bestDir}":"${clusterEntry}"}' && curl -XPUT http://localhost:1367/api/node/${clusterEntry} -H 'Content-Type: application/json' -d '{"${OPP[bestDir]}":"${a.code}"}'`,
          };
        });

        const jCode = nextJCode();
        const junctionAnchors = bestJunction.slice(0, 2).map(a => {
          const sugDir  = suggestedDirection(a.coords, clusterEntryCoords);
          const bestDir = a.freeDirs.includes(sugDir) ? sugDir : a.freeDirs[0];
          const sd      = spatialDist(a.coords, clusterEntryCoords);
          return {
            code: a.code, label: a.label, degree: a.degree,
            freeDirs: a.freeDirs, distFromHub: a.distFromHub,
            isJunction: a.isJunction, terrain: a.terrain,
            coords: a.coords, spatialDist: sd,
            suggestedDir: sugDir, dirAvailable: a.freeDirs.includes(sugDir),
            action: 'spawn_junction',
            hopsToCluster: a.distFromHub + 2,
            meetsMinHops: a.distFromHub + 2 >= minHops,
            junctionCode: jCode, junctionTerrain: a.terrain,
            curl: `curl -XPOST http://localhost:1367/api/graph/junction -H 'Content-Type: application/json' -d '{"anchor":"${a.code}","anchorDir":"${bestDir}","clusterEntry":"${clusterEntry}","clusterDir":"${bestDir}"}'`,
          };
        });

        // Prefer spatial anchor when it is much closer than graph-theoretic best
        const topSpatial  = spatialAnchors[0] || null;
        const topGraph    = directAnchors[0] || junctionAnchors[0] || null;
        const graphSD     = topGraph ? spatialDist(topGraph.coords, clusterEntryCoords) : null;
        const spatialSD   = topSpatial ? topSpatial.spatialDist : null;
        const useSpatial  = topSpatial && (graphSD === null || spatialSD < (graphSD || Infinity) / 2);
        const bestAnchor  = useSpatial ? topSpatial : topGraph;

        // Full validate block with spatial + graph context
        let validate = null;
        if (bestAnchor) {
          const anchorCoords  = bestAnchor.coords || null;
          const sd            = spatialDist(anchorCoords, clusterEntryCoords);
          const sugDir        = bestAnchor.suggestedDir || bestAnchor.freeDirs?.[0] || null;
          const chosenDir     = bestAnchor.bestDir || bestAnchor.freeDirs?.[0] || sugDir;
          const consistent    = dirConsistent(anchorCoords, clusterEntryCoords, chosenDir);
          const coordWarn     = (!anchorCoords || !clusterEntryCoords)
            ? `Missing coords: ${[!anchorCoords && bestAnchor.code, !clusterEntryCoords && clusterEntry].filter(Boolean).join(', ')} — spatial check skipped`
            : sd > 30
            ? `Spatial gap ${sd} cells between anchor and cluster — consider a closer anchor from spatialAnchors`
            : consistent === false
            ? `Direction ${chosenDir} disagrees with coords (anchor ${anchorCoords.r},${anchorCoords.c} → cluster ${clusterEntryCoords.r},${clusterEntryCoords.c}; expected ${sugDir})`
            : null;

          // ── Alignment analysis (corridor-rendering rules) ───────────────
          // Rule 1: connected nodes must share a row (E/W) or column (N/S)
          // Rule 2: axis distance must be ≤ 4 cells; longer spans need junction chains
          // Rule 3: fix by adjusting one node's coord OR inserting junction nodes on the shared axis
          let alignmentOk = null, axisDistance = null, alignmentIssue = null, coordFixSuggestion = null;
          if (anchorCoords && clusterEntryCoords && chosenDir) {
            const isNS = chosenDir === 'N' || chosenDir === 'S';
            const isEW = chosenDir === 'E' || chosenDir === 'W';
            const sameRow = anchorCoords.r === clusterEntryCoords.r;
            const sameCol = anchorCoords.c === clusterEntryCoords.c;
            alignmentOk = isNS ? sameCol : isEW ? sameRow : null;
            if (alignmentOk) {
              axisDistance = isNS ? Math.abs(clusterEntryCoords.r - anchorCoords.r) : Math.abs(clusterEntryCoords.c - anchorCoords.c);
              if (axisDistance > 4) {
                const jCount = Math.ceil(axisDistance / 4) - 1;
                alignmentIssue = `axis_distance:${axisDistance} — exceeds 4-cell limit; insert ${jCount} junction node(s) spaced 4 cells apart on ${isNS ? 'column' : 'row'} ${isNS ? anchorCoords.c : anchorCoords.r}`;
                const step = 4, jPositions = [];
                const aVal = isNS ? anchorCoords.r : anchorCoords.c;
                const cVal = isNS ? clusterEntryCoords.r : clusterEntryCoords.c;
                const dir1 = cVal > aVal ? step : -step;
                for (let p = aVal + dir1, iter = 0; iter < 20 && Math.abs(p - cVal) > 0; p += dir1, iter++) {
                  if (p === cVal) break;
                  jPositions.push(isNS ? `r:${p},c:${anchorCoords.c}` : `r:${anchorCoords.r},c:${p}`);
                }
                coordFixSuggestion = `Add junction nodes at: ${jPositions.join(' → ')} (POST /api/graph/junction for each)`;
              }
            } else {
              const anchorAxis = isNS ? `col ${anchorCoords.c}` : `row ${anchorCoords.r}`;
              const clusterAxis = isNS ? `col ${clusterEntryCoords.c}` : `row ${clusterEntryCoords.r}`;
              alignmentIssue = `alignment:off_axis — ${isNS ? 'N/S' : 'E/W'} link requires shared ${isNS ? 'column' : 'row'} (anchor ${anchorAxis} ≠ cluster ${clusterAxis})`;
              const targetAxis = isNS ? anchorCoords.c : anchorCoords.r;
              const clusterAxisVal = isNS ? clusterEntryCoords.c : clusterEntryCoords.r;
              coordFixSuggestion = `Fix coords: move ${clusterEntry} ${isNS ? 'column' : 'row'} from ${clusterAxisVal} to ${targetAxis} (PUT /api/coords/${clusterEntry}), OR move ${bestAnchor.code} ${isNS ? 'column' : 'row'} from ${targetAxis} to ${clusterAxisVal}, OR route via junction at (${isNS ? `r:${anchorCoords.r},c:${clusterEntryCoords.c}` : `r:${clusterEntryCoords.r},c:${anchorCoords.c}`}) with two aligned legs`;
            }
          }

          const isJunctionAction = bestAnchor.action === 'spawn_junction' || (bestAnchor.degree != null && bestAnchor.degree >= 3);
          validate = {
            action: isJunctionAction ? 'spawn_junction' : 'connect_direct',
            description: isJunctionAction
              ? `Spawn junction ${bestAnchor.junctionCode || jCode} on ${bestAnchor.code} (${bestAnchor.label}), wire to ${clusterEntry} (${clusterEntryLabel})`
              : `Wire ${bestAnchor.code} (${bestAnchor.label}) → ${clusterEntry} (${clusterEntryLabel}) directly`,
            // Anchor
            anchor: bestAnchor.code, anchorLabel: bestAnchor.label,
            anchorCoords, anchorDeg: bestAnchor.degree,
            anchorFreeDirs: bestAnchor.freeDirs, anchorTerrain: bestAnchor.terrain,
            // Cluster
            clusterEntry, clusterEntryLabel, clusterEntryCoords, clusterBounds,
            // Spatial analysis
            spatialDist: sd, suggestedDir: sugDir, chosenDir,
            dirConsistent: consistent, coordWarning: coordWarn, spatialOk: coordWarn === null,
            // Alignment analysis — corridor rendering rules
            // Rule 1: connected nodes must share row (E/W) or column (N/S) — alignmentOk
            // Rule 2: axis distance must be ≤ 4 cells — axisDistance
            // Rule 3: if off-axis or too far, coordFixSuggestion explains how to fix
            alignmentOk, axisDistance, alignmentIssue, coordFixSuggestion,
            // Nearby reachable anchors ranked by spatial proximity (the list I was searching manually)
            spatialAnchors,
            // Graph analysis
            hops: bestAnchor.hopsToCluster || (bestAnchor.distFromHub + 1),
            meetsMinHops: bestAnchor.meetsMinHops,
            // Execution
            steps: isJunctionAction
              ? [`POST /api/graph/junction  body: {"anchor":"${bestAnchor.code}","anchorDir":"${chosenDir}","clusterEntry":"${clusterEntry}","clusterDir":"${chosenDir}"}`]
              : [
                  `PUT /api/node/${bestAnchor.code}   body: {"${chosenDir}":"${clusterEntry}"}`,
                  `PUT /api/node/${clusterEntry}  body: {"${OPP[chosenDir]}":"${bestAnchor.code}"}`,
                ],
            curl: bestAnchor.curl,
            pickedBy: useSpatial ? 'spatial_proximity' : 'graph_distance',
          };
        }

        return {
          clusterIndex: i, size: cluster.length, nodes: cluster,
          clusterEntry, clusterEntryLabel, clusterEntryCoords, clusterBounds,
          missions, npcs,
          directAnchors, junctionAnchors, spatialAnchors,
          validate,
          note: !bestAnchor
            ? 'No reachable anchors (all deg-4 or full)'
            : (bestAnchor.degree <= 2 || bestAnchor.action === 'connect_direct')
            ? `deg-${bestAnchor.degree} direct anchor — connect with one PUT pair`
            : `deg-${bestAnchor.degree} anchor full — spawn junction first`,
        };
      });

      const page = suggestions.slice(skip, skip + limit);
      return json(res, 200, { ok:true, hub, minHops, spatialRadius: spatialR, total:suggestions.length, skip, limit, results:page, reminder:'Use API only: PUT /api/node/{code}, PUT /api/coords/{code} — never edit play.html directly.' });
    }

    // ── POST /api/graph/junction ─────────────────────────────────────────
    // §DX-02ky-FU2: retired. It minted a junction node and wired it with N/E/S/W links;
    // §CELL-05 deleted the junction class and §CELL-01 the links.
    if (parts[1] === 'junction' && method === 'POST') {
      logResponse('POST', url.pathname, 410, 'junction retired (§DX-02ky-FU2)');
      return json(res, 410, { ok:false,
        error:'junction is retired: junction nodes (§CELL-05) and N/E/S/W links (§CELL-01) are gone. Two places connect when their cells are neighbours, so place a node on a free cell beside the one it should reach.',
        see:['POST /api/node with r,c', 'PUT /api/coords/{code}', 'GET /api/graph/validate/{code}'] });
    }

    // ── GET /api/graph/validate/{code} ───────────────────────────────────────
    // §DX-02ky-FU: one node's place in the cell grid — its cell, whether it is the cell's primary
    // (the only node a player can arrive at), and which of its four neighbour cells are occupied.
    // It checked the node's own N/E/S/W pointers, which §CELL-01 stripped from every node.
    if (parts[1] === 'validate' && method === 'GET') {
      const code = parts[2];
      if (!code || !nm[code]) return json(res, 404, { error:`Node "${code}" not found` });
      const cell = cellOf(WBAPI, code);
      const neighbours = cellNeighbours(code);
      const heat = Object.values(neighbours).filter(Boolean).length;
      const retiredParams = ['maxGap'].filter(p => url.searchParams.has(p));
      logResponse('GET', url.pathname, 200, `validate/${code}  heat ${heat}${cell && !cell.isPrimary ? '  (not primary)' : ''}`);
      return json(res, 200, { ok:true, code, label: nm[code].label || null, cell, neighbours, heat,
        isolated: !!cell && heat === 0, arrivable: !!cell && cell.isPrimary,
        ...(retiredParams.length ? { retiredParams, note: 'maxGap measured N/S/E/W links §CELL-01 stripped; it is ignored.' } : {}) });
    }

    // ── GET /api/graph/broken ─────────────────────────────────────────────────
    // §DX-02ky: a node whose grid cell touches no occupied cell — the census `./bin/api broken`
    // prints, read from the same cells GET /api/grid/heatmap serves, so the two cannot disagree.
    if (parts[1] === 'broken' && method === 'GET') {
      const cells = gridHeatCells(nm, cellGrid).filter(c => c.heat === 0);
      const retiredParams = ['maxGap', 'root', 'fast'].filter(p => url.searchParams.has(p));
      logResponse('GET', url.pathname, 200, `graph/broken  ${cells.length} isolated cell(s)`);
      return json(res, 200, { ok:true, broken: cells.length, cells,
        ...(retiredParams.length ? { retiredParams, note: 'These parameters read the N/S/E/W fields §CELL-01 stripped; they are ignored.' } : {}) });
    }

    // ── POST /api/graph/fill-gap — DEPRECATED (§WALK-3 Inc 2) ─────────────────
    // fill-gap inserted J#### junction stubs to bridge a long axis-aligned gap.
    // §WALK-1 abolished all 316 junction stubs and §WALK-1.5 made empty land cells
    // freely walkable (terrain-field flood), so there is nothing to "fill" — a gap
    // between two land cells is already traversable. Use the reachability flood to
    // confirm connectivity instead of creating stubs.
    if (parts[1] === 'fill-gap' && method === 'POST') {
      logResponse('POST', url.pathname, 410, 'fill-gap deprecated (§WALK-3)');
      return json(res, 410, { ok:false,
        error:'fill-gap is deprecated (§WALK-1/§WALK-1.5): junction stubs were removed and empty land cells are freely walkable. There is no gap to fill.',
        see:'GET /api/graph/reachability' });
    }

    // ── POST /api/coords/{code}/nudge ─────────────────────────────────────────
    // Handled below in the coords block

    // ── POST /api/coords/swap ─────────────────────────────────────────────────
    // Handled below in the coords block

    // ── POST /api/graph/spawn-junction ─────────────────────────────────────────
    // §DX-02ky-FU2: retired. It placed a junction between two nodes and rewired their N/E/S/W links;
    // both the class and the links are gone.
    if (parts[1] === 'spawn-junction' && method === 'POST') {
      logResponse('POST', url.pathname, 410, 'spawn-junction retired (§DX-02ky-FU2)');
      return json(res, 410, { ok:false,
        error:'spawn-junction is retired: junction nodes (§CELL-05) and N/E/S/W links (§CELL-01) are gone. Place a node on a free cell beside the one it should reach.',
        see:['POST /api/node with r,c', 'PUT /api/coords/{code}', 'GET /api/graph/validate/{code}'] });
    }

    // ── POST /api/graph/move ──────────────────────────────────────────────────
    // Move a node to new coordinates, with collision check and optional swap.
    // Body: { code, r, c, swap? }
    //   swap: true → swap coords with whatever is at the destination (if occupied)
    if (parts[1] === 'move' && method === 'POST') {
      let body; try { body = await readBody(req); } catch(e) { return json(res,400,{error:'Invalid JSON'}); }
      const { code, r, c, swap=false, locale } = body||{};
      if (!code||r==null||c==null) return json(res,400,{error:'Required: code, r, c'});
      if (!nm[code]) return json(res,404,{error:`Node not found: ${code}`});
      const occupier = Object.entries(WBAPI.nodeCoords).find(([k,p])=>k!==code&&p.r===r&&p.c===c)?.[0];
      const place = swap ? { ok:true, locale:null } : coordPlacement(code, r, c, locale);
      if (!place.ok) return json(res,409,{ ok:false, error:place.error, occupiedBy:place.occupiedBy, tip:'Add "swap":true to swap coordinates with the first of them' });
      const srcCoord = WBAPI.nodeCoords[code] || null;
      if (occupier && swap && srcCoord) WBAPI.nodeCoords[occupier] = { r:srcCoord.r, c:srcCoord.c };
      WBAPI.nodeCoords[code] = { r, c };
      // Rewrite NODE_COORDS section
      const entries = Object.entries(WBAPI.nodeCoords).sort(([,a],[,b])=>(a.r-b.r)||(a.c-b.c));
      const CS='// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆', CE='// ◆◆◆ WORLDBUILDER:NODE_COORDS:END ◆◆◆';
      const si=WBAPI._rawSrc.indexOf(CS)+CS.length, ei=WBAPI._rawSrc.indexOf(CE);
      let newSec=`\nconst NODE_COORDS = { // → doc: maps.md §NODE_COORDS\n`;
      let prevBand=-999;
      for (const [ec,ep] of entries) { const band=Math.floor(ep.r/8)*8; if(band!==prevBand&&prevBand!==-999)newSec+='\n'; newSec+=`  ${ec}:{r:${ep.r},c:${ep.c}},\n`; prevBand=band; }
      newSec+=`};\n`;
      WBAPI._rawSrc=WBAPI._rawSrc.slice(0,si)+newSec+WBAPI._rawSrc.slice(ei);
      logResponse('POST', url.pathname, 200, `move: ${code} → (${r},${c})${occupier&&swap?' swapped with '+occupier:''}`);
      return saveAndRestart(res,200,{ok:true,code,from:srcCoord,to:{r,c},...(occupier&&swap?{swapped:{code:occupier,movedTo:srcCoord}}:{}),...(place.locale?{locale:place.locale}:{})});
    }

    // ── GET /api/graph/find-open-location/{code} ─────────────────────────────
    // §DX-02ky-FU: retired. It ranked nodes by how many N/E/S/W links they had, to find one
    // that could take another; nodes have had no links since §CELL-01, so every answer was
    // "attach to the node you asked about".
    if (parts[1] === 'find-open-location' && method === 'GET') {
      logResponse('GET', url.pathname, 410, 'find-open-location retired (§DX-02ky-FU)');
      return json(res, 410, { ok:false,
        error:'find-open-location is retired: it counted N/E/S/W links, which §CELL-01 stripped. A node is placed on a cell, and a cell is walkable from its occupied neighbours.',
        see:['GET /api/graph/validate/{code}', 'GET /api/grid/heatmap', 'GET /api/graph/reachability'] });
    }

    // ── POST /api/graph/smart-connect ─────────────────────────────────────────
    // §DX-02ky-FU: retired. It planned N/E/S/W wiring and junctions between two cities' meshes;
    // links were stripped by §CELL-01 and junctions deleted by §CELL-05.
    if (parts[1] === 'smart-connect' && method === 'POST') {
      logResponse('POST', url.pathname, 410, 'smart-connect retired (§DX-02ky-FU)');
      return json(res, 410, { ok:false,
        error:'smart-connect is retired: it planned N/E/S/W links and junctions, which §CELL-01 and §CELL-05 removed. Connectivity is cell adjacency now.',
        see:['GET /api/graph/reachability', 'GET /api/graph/broken'] });
    }

    // ── POST /api/graph/promote-junction ─────────────────────────────────────────
    // §DX-02ky-FU2: retired. It turned a junction:true node into named content, keeping its links;
    // no node has carried junction:true since §CELL-05.
    if (parts[1] === 'promote-junction' && method === 'POST') {
      logResponse('POST', url.pathname, 410, 'promote-junction retired (§DX-02ky-FU2)');
      return json(res, 410, { ok:false,
        error:'promote-junction is retired: no node is a junction since §CELL-05. Give a node content with PUT /api/node/{code}.',
        see:['PUT /api/node/{code}'] });
    }

    // ── POST /api/graph/rip-and-connect — DEPRECATED (§WALK-3 Inc 2) ──────────
    // rip-and-connect relocated "stray" nodes (unreachable via node-to-node
    // cell-BFS) to a free cell adjacent to the reachable frontier. After §WALK-1.5
    // reachability is a terrain-field LAND FLOOD — empty land cells are walkable,
    // so a node is "reachable" whenever it sits on a land cell connected to the hub
    // (409/409 today). There are no node-adjacency strays to rip and re-place; use
    // the reachability flood to find any genuinely sea-locked nodes instead.
    if (parts[1] === 'rip-and-connect' && method === 'POST') {
      logResponse('POST', url.pathname, 410, 'rip-and-connect deprecated (§WALK-3)');
      return json(res, 410, { ok:false,
        error:'rip-and-connect is deprecated (§WALK-1.5): reachability is now a terrain-field land flood, so there are no node-adjacency strays to relocate.',
        see:'GET /api/graph/reachability' });
    }

    // ── POST /api/graph/nuke-junctions — P_NUKE: bulk-delete all J#### junctions ──
    // Streaming text/plain, no timeout.
    // Body: { execute? }   default: dry-run (execute=false)
    //
    // Three-phase operation:
    //   Phase 1  Straight-stitch: A-J-B chains → A-B direct, then delete J
    //   Phase 2  L-shaped deferred: collect (neighborA, neighborB) pairs, delete J
    //            (dangling refs cleaned in Phase 3; A* reconnects them later)
    //   Phase 3  Dead-end delete: degree≤1 junctions → outright removal
    //   Phase 4  Dangling cleanup: scan remaining nodes, clear any dir pointing at deleted codes
    //   Phase 5  Bulk source delete: ONE pass over NODE_MAP + NODE_COORDS removing all collected codes
    //   Phase 6  Save, reload, report
    //
    // See: lab-report-junction-reweave-overhaul.md §5
    if (parts[1] === 'nuke-junctions' && method === 'POST') {
      let body; try { body = await readBody(req); } catch(e) { body = {}; }
      const { execute = false } = body || {};

      res.writeHead(200, { 'Content-Type':'text/plain; charset=utf-8', 'Transfer-Encoding':'chunked', 'X-Accel-Buffering':'no' });
      const emit = (msg) => { try { res.write(msg + '\n'); } catch(_) {} logRow('nuke-junctions', msg); };
      const yieldN = () => new Promise(r => setImmediate(r));

      emit(`[nuke-junctions] execute=${execute}  ts=${new Date().toISOString()}`);
      emit(`[nuke-junctions] nodes=${Object.keys(nm).length}`);

      const DIRS4n = ['N','S','E','W'];
      const OPP4n  = {N:'S',S:'N',E:'W',W:'E'};
      const jCodeRe = /^J\d+$/;

      // ── Build protection sets ───────────────────────────────────────────────
      const questRefNodes = new Set();
      for (const q of Object.values(WBAPI.questDb || {}))
        for (const f of ['activateNode','waypointNode']) if (q[f]) questRefNodes.add(q[f]);
      const npcRefNodes = new Set(
        Object.values(WBAPI.birkaNpcs || {}).map(n => n.node).filter(Boolean)
      );
      emit(`[nuke] questRefNodes=${questRefNodes.size}  npcRefNodes=${npcRefNodes.size}`);
      const jQuestBlocked = [...questRefNodes].filter(c => jCodeRe.test(c));
      const jNpcBlocked   = [...npcRefNodes].filter(c => jCodeRe.test(c));
      if (jQuestBlocked.length || jNpcBlocked.length) {
        emit(`[nuke] ⚠ BLOCKED: ${jQuestBlocked.length} J#### have quest refs, ${jNpcBlocked.length} have NPC refs`);
        emit(`[nuke] questBlocked: ${jQuestBlocked.join(', ')}`);
        emit(`[nuke] npcBlocked: ${jNpcBlocked.join(', ')}`);
        emit(`[nuke] Aborting — resolve blocked codes first.`);
        res.end(); return;
      }
      emit(`[nuke] safety check PASSED — 0 J#### have quest/NPC refs`);

      // ── Classify all J#### junctions ───────────────────────────────────────
      const toDelete     = new Set();   // all safe J#### to remove from source
      const stitchOps    = [];          // {jCode, nodeA, dirA, nodeB, dirB}
      const deferredPairs= [];          // {jCode, neighbors:[{code,dir},...]}
      let   deadEndCount = 0;

      for (const [code, node] of Object.entries(nm)) {
        if (!jCodeRe.test(code)) continue;
        if (questRefNodes.has(code) || npcRefNodes.has(code)) {
          logTrace('nuke-skip', `${code} blocked — questRef=${questRefNodes.has(code)} npcRef=${npcRefNodes.has(code)}`);
          continue;
        }
        toDelete.add(code);

        const liveDirs = DIRS4n.filter(d => node[d] && nm[node[d]]);
        const coord = WBAPI.nodeCoords[code];
        const coordStr = coord ? `(${coord.r},${coord.c})` : '(no-coord)';
        const trunc = (s, n=32) => s && s.length > n ? s.slice(0, n) + '…' : (s || '');

        if (liveDirs.length <= 1) {
          deadEndCount++;
          logTrace('nuke-dead-end', `${code} ${coordStr} deg=${liveDirs.length} neighbors=[${liveDirs.map(d=>node[d]).join(',')}] → outright delete`);
        } else if (liveDirs.length === 2 && OPP4n[liveDirs[0]] === liveDirs[1]) {
          const nodeA = node[liveDirs[0]], nodeB = node[liveDirs[1]];
          const labA = trunc(nm[nodeA]?.label || nodeA);
          const labB = trunc(nm[nodeB]?.label || nodeB);
          const isAJct = jCodeRe.test(nodeA), isBJct = jCodeRe.test(nodeB);
          stitchOps.push({ jCode:code, nodeA, dirA:liveDirs[0], nodeB, dirB:liveDirs[1] });
          logTrace('nuke-straight', `${code} ${coordStr} ${liveDirs[0]}↔${liveDirs[1]} → "${labA}"(${nodeA}${isAJct?'/J':''}) ↔ "${labB}"(${nodeB}${isBJct?'/J':''})`);
        } else {
          const nbDesc = liveDirs.map(d => {
            const nb = node[d];
            const lab = trunc(nm[nb]?.label || nb);
            const nbCoord = WBAPI.nodeCoords[nb];
            const nbCoordStr = nbCoord ? `(${nbCoord.r},${nbCoord.c})` : '';
            const isJct = jCodeRe.test(nb);
            return `${d}→"${lab}"(${nb}${isJct?'/J':''})${nbCoordStr}`;
          }).join('  ');
          deferredPairs.push({ jCode:code, neighbors: liveDirs.map(d => ({ code:node[d], dir:d })) });
          logTrace('nuke-lshaped', `${code} ${coordStr} deg=${liveDirs.length} ${nbDesc} → deferred for A*`);
        }
      }

      emit(`[nuke] classified: safe=${toDelete.size}  straight=${stitchOps.length}  L-shaped=${deferredPairs.length}  dead-end=${deadEndCount}`);

      if (!execute) {
        emit(`[nuke] DRY-RUN — no changes written. Re-run with execute:true to apply.`);
        emit(JSON.stringify({ dryRun:true, safeToDelete:toDelete.size, straightStitch:stitchOps.length, lShapedDeferred:deferredPairs.length, deadEndDelete:deadEndCount }));
        res.end(); return;
      }

      // ── Phase 1: straight stitches (in-memory + source via editField) ───────
      emit(`\n[phase-1] applying ${stitchOps.length} straight stitches…`);
      let stitchOk = 0, stitchFail = 0;
      for (let i = 0; i < stitchOps.length; i++) {
        if (i % 500 === 0) { emit(`  [stitch] ${i}/${stitchOps.length}`); await yieldN(); }
        const { jCode, nodeA, dirA, nodeB, dirB } = stitchOps[i];
        if (!nm[nodeA] || !nm[nodeB]) {
          logTrace('nuke-stitch-fail', `${jCode} missing neighbor: nodeA=${nodeA}(${!!nm[nodeA]}) nodeB=${nodeB}(${!!nm[nodeB]})`);
          stitchFail++; continue;
        }
        const r1 = WBAPI.editField('node', nodeA, OPP4n[dirA], nodeB);
        if (!r1?.ok) {
          logTrace('nuke-stitch-fail', `${jCode} editField failed: ${nodeA}.${OPP4n[dirA]}=${nodeB} err=${r1?.error}`);
          stitchFail++; continue;
        }
        const r2 = WBAPI.editField('node', nodeB, OPP4n[dirB], nodeA);
        if (!r2?.ok) {
          logTrace('nuke-stitch-fail', `${jCode} editField rollback: ${nodeB}.${OPP4n[dirB]}=${nodeA} err=${r2?.error}`);
          WBAPI.editField('node', nodeA, OPP4n[dirA], jCode); stitchFail++; continue;
        }
        const labA2 = (nm[nodeA]?.label||nodeA).slice(0,32), labB2 = (nm[nodeB]?.label||nodeB).slice(0,32);
        logTrace('nuke-stitch-ok', `${jCode} → "${labA2}"(${nodeA}) ${OPP4n[dirA]}↔${OPP4n[dirB]} "${labB2}"(${nodeB})`);
        stitchOk++;
      }
      emit(`[phase-1] done: stitched=${stitchOk}  failed=${stitchFail}`);

      // Save stitch results to disk so file monitor sees progress before bulk delete
      if (stitchOk > 0) {
        const svS = saveStampedGuarded();   // §DX-02k — beside the source, not the CWD
        if (!svS.ok) { emit(`[ERROR] save refused: ${svS.error}`); res.end(); return; }
        nm = WBAPI.nodeMap;
        emit(`[save] phase-1-stitches  nodes=${Object.keys(nm).length}`);
        logTrace('nuke-save', `phase-1 stitches written to ${GAME_FILE}`);
      }

      // ── Phase 5 (bulk): remove all J#### from NODE_MAP source in one pass ───
      emit(`\n[phase-5] bulk source delete of ${toDelete.size} junctions from NODE_MAP…`);
      await yieldN();
      {
        const S = '// ◆◆◆ WORLDBUILDER:NODE_MAP:START ◆◆◆';
        const E = '// ◆◆◆ WORLDBUILDER:NODE_MAP:END ◆◆◆';
        const srcStart = WBAPI._rawSrc.indexOf(S) + S.length;
        const srcEnd   = WBAPI._rawSrc.indexOf(E);
        if (srcStart >= S.length && srcEnd > srcStart) {
          let sec = WBAPI._rawSrc.slice(srcStart, srcEnd);
          const keyRe = /^([ \t]*)(J\d+)\s*:\s*\{/gm;
          const spans = [];
          let m;
          while ((m = keyRe.exec(sec)) !== null) {
            const code = m[2];
            if (!toDelete.has(code)) continue;
            const lineStart = m.index;
            const openEnd   = m.index + m[0].length;
            let depth = 1, i = openEnd, inStr = null;
            while (i < sec.length && depth > 0) {
              const ch = sec[i];
              if (inStr) {
                if (ch === '\\' && inStr !== '`') { i += 2; continue; }
                if (ch === inStr) inStr = null;
              } else if (ch === '/' && sec[i+1] === '/') {
                while (i < sec.length && sec[i] !== '\n') i++;
                continue;
              } else {
                if (ch === '"' || ch === "'" || ch === '`') inStr = ch;
                else if (ch === '{') depth++;
                else if (ch === '}') { depth--; if (depth === 0) break; }
              }
              i++;
            }
            if (depth !== 0) continue;
            let end = i + 1;
            while (end < sec.length && sec[end] !== '\n') end++;
            if (end < sec.length) end++;
            spans.push({ start: lineStart, end });
          }
          emit(`  [source] found ${spans.length} entries to excise`);
          // remove in reverse to preserve offsets
          spans.sort((a, b) => b.start - a.start);
          for (const { start, end } of spans) sec = sec.slice(0, start) + sec.slice(end);
          WBAPI._rawSrc = WBAPI._rawSrc.slice(0, srcStart) + sec + WBAPI._rawSrc.slice(srcEnd);
          emit(`  [source] NODE_MAP section rebuilt (${spans.length} removed)`);
        } else {
          emit(`  [source] ⚠ NODE_MAP section not found — source integrity check failed`);
        }
      }
      await yieldN();

      // ── Phase 5b: remove J#### from NODE_COORDS in one pass ─────────────────
      emit(`[phase-5b] purging J#### from NODE_COORDS…`);
      {
        const S = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆';
        const E = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:END ◆◆◆';
        const srcStart = WBAPI._rawSrc.indexOf(S) + S.length;
        const srcEnd   = WBAPI._rawSrc.indexOf(E);
        if (srcStart >= S.length && srcEnd > srcStart) {
          const sec = WBAPI._rawSrc.slice(srcStart, srcEnd);
          // NODE_COORDS entries are single-line: "  J12345:{r:-13,c:18},\n"
          const cleaned = sec.replace(/^[ \t]*(J\d+)\s*:\{[^\n]*\},?\n/gm, (match, code) =>
            toDelete.has(code) ? '' : match
          );
          const removed = (sec.match(/^[ \t]*(J\d+)/gm) || []).filter(l => {
            const c = l.trim(); return toDelete.has(c);
          }).length;
          WBAPI._rawSrc = WBAPI._rawSrc.slice(0, srcStart) + cleaned + WBAPI._rawSrc.slice(srcEnd);
          emit(`  [source] NODE_COORDS purged (~${removed} entries)`);
        }
      }
      await yieldN();

      // ── Reload in-memory nodeMap and nodeCoords from updated source ──────────
      emit(`[phase-5c] rebuilding in-memory nodeMap from updated source…`);
      {
        let sv; try { sv = saveStampedGuarded(); } catch(e) { sv = { ok:false, error:e.message }; }   // §DX-02k — beside the source
        if (!sv.ok) { emit(`[ERROR] save failed: ${sv.error}`); res.end(); return; }
        nm = WBAPI.nodeMap;
        emit(`[save] post-nuke-bulk  nodes=${Object.keys(nm).length}`);
      }
      await yieldN();

      // ── Phase 4: dangling direction cleanup ──────────────────────────────────
      emit(`\n[phase-4] cleaning dangling direction refs in ${Object.keys(nm).length} remaining nodes…`);
      let danglingFixed = 0;
      for (const [code, node] of Object.entries(nm)) {
        for (const d of DIRS4n) {
          const tgt = node[d];
          if (tgt && !nm[tgt]) {
            // target was deleted — clear this direction field
            WBAPI.editField('node', code, d, null);
            danglingFixed++;
          }
        }
      }
      emit(`[phase-4] cleared ${danglingFixed} dangling direction fields`);
      if (danglingFixed > 0) {
        const sv = saveStampedGuarded();   // §DX-02k — beside the source, not the CWD
        if (!sv.ok) { emit(`[ERROR] save refused: ${sv.error}`); res.end(); return; }
        nm = WBAPI.nodeMap;
        emit(`[save] post-dangling-cleanup  nodes=${Object.keys(nm).length}`);
      }
      await yieldN();

      // ── Final report ─────────────────────────────────────────────────────────
      const remaining    = Object.keys(nm).length;
      const remJunctions = Object.keys(nm).filter(c => jCodeRe.test(c)).length;
      const remNamed     = remaining - remJunctions;
      const deferredList = deferredPairs.map(p => ({
        deleted: p.jCode,
        neighbors: p.neighbors.map(n => n.code),
      }));

      emit(`\n[nuke-junctions] COMPLETE`);
      emit(`  nodes before : ${toDelete.size + remaining}`);
      emit(`  nodes after  : ${remaining}`);
      emit(`  junctions del: ${toDelete.size}`);
      emit(`  remaining J##: ${remJunctions}`);
      emit(`  named nodes  : ${remNamed}`);
      emit(`  deferred pairs: ${deferredPairs.length}  (need A* reconnect)`);
      emit(`  dangling fixed: ${danglingFixed}`);
      emit(JSON.stringify({
        ok:true, execute,
        before: toDelete.size + remaining,
        after:  remaining,
        deletedJunctions: toDelete.size,
        remainingJunctions: remJunctions,
        namedNodes: remNamed,
        stitched: stitchOk,
        deferredPairs: deferredList.length,
        danglingFixed,
        deferredSample: deferredList.slice(0, 20),
      }));
      res.end(); return;
    }

    // ── POST /api/graph/reweave-all — DEPRECATED (§CELL-06, body deleted §WALK-3 Inc 3) ──
    // The MegaReWeave streaming loop relied on the junction system, which was
    // removed in §CELL-01/§CELL-05; reachability is now a terrain-field land flood
    // (GET /api/graph/reachability). The ~3,200-line dead body was deleted in
    // §WALK-3 Inc 3. Use GET /api/graph/connect for cluster-bridging suggestions.
    if (parts[1] === 'reweave-all' && method === 'POST') {
      logResponse('POST', url.pathname, 410, 'reweave-all deprecated (§CELL-06)');
      return json(res, 410, { ok:false, error:'reweave-all is deprecated: junction nodes were removed. Use GET /api/graph/connect for cluster-bridging suggestions.' });
    }

    // ── POST /api/graph/cluster-bridge ──────────────────────────────────────
    // Connects remaining isolated clusters to the main network without running
    // a full reweave.  Safe to run after reweave when a few clusters are left.
    // Body: { execute? }
    if (parts[1] === 'cluster-bridge' && method === 'POST') {
      let cbBody; try { cbBody = await readBody(req); } catch(e) { cbBody = {}; }
      const cbExec = !!(cbBody||{}).execute;

      res.writeHead(200, {'Content-Type':'text/plain; charset=utf-8','Transfer-Encoding':'chunked','X-Accel-Buffering':'no'});
      const emit = s => res.write(s + '\n');

      const nm   = WBAPI.nodeMap;
      const DIRS4= ['N','S','E','W'];

      // undirected adjacency — matches the canonical bfsReach in the graph handler
      const cbAdj = new Map();
      for (const c of Object.keys(nm)) cbAdj.set(c, new Set());
      for (const [c, node] of Object.entries(nm)) {
        for (const d of DIRS4) {
          const nb = node[d]; if (!nb || !nm[nb]) continue;
          cbAdj.get(c).add(nb);
          cbAdj.get(nb).add(c);
        }
      }
      const bfsReach = start => {
        if (!cbAdj.has(start)) return new Set([start]);
        const visited = new Set([start]); const q = [start];
        while (q.length) {
          const c = q.shift();
          for (const nb of cbAdj.get(c)) { if (!visited.has(nb)) { visited.add(nb); q.push(nb); } }
        }
        return visited;
      };

      // find hub — prefer LHR, else largest component
      const getHub = () => {
        if (nm['LHR']) return 'LHR';
        let best='',bestSz=0;
        for (const c of Object.keys(nm)) { const sz=bfsReach(c).size; if(sz>bestSz){bestSz=sz;best=c;} }
        return best;
      };

      const hub    = getHub();
      const reachF = bfsReach(hub);
      const unreachF = Object.keys(nm).filter(c => !reachF.has(c));
      emit(`[cluster-bridge] hub=${hub}  reachable=${reachF.size}/${Object.keys(nm).length}  unreachable=${unreachF.length}`);

      if (!unreachF.length) {
        emit('[cluster-bridge] all nodes reachable ✓');
        res.end(); return;
      }

      // build connected components of unreachable nodes
      const unvisSet = new Set(unreachF);
      const clusters = [];
      for (const start of unreachF) {
        if (!unvisSet.has(start)) continue;
        const comp = []; const bq = [start];
        while (bq.length) {
          const c = bq.shift(); if (!unvisSet.has(c)) continue;
          unvisSet.delete(c); comp.push(c);
          for (const d of DIRS4) { const t = nm[c]?.[d]; if (t && nm[t] && unvisSet.has(t)) bq.push(t); }
        }
        clusters.push(comp);
      }

      emit(`[cluster-bridge] ${clusters.length} isolated cluster${clusters.length!==1?'s':''}`);
      for (const [i,cl] of clusters.entries()) {
        const named = cl.filter(c => !nm[c]?.junction);
        emit(`  cluster ${i+1}: ${cl.length} nodes  named=[${named.slice(0,6).join(' ')}${named.length>6?` +${named.length-6}`:''}]`);
      }

      if (!cbExec) {
        emit(`[cluster-bridge] dry-run: ${clusters.length} clusters — add --execute to bridge`);
        res.end(); return;
      }

      // ── inline cluster bridge ─────────────────────────────────────────────
      // (Historically this reused buildHighway from the reweave-all block; that
      //  block was deprecated in §CELL-06 and its body deleted in §WALK-3 Inc 3,
      //  so cluster-bridge has always relied on the self-contained bridge below.)
      // for each cluster find nearest (reach,cluster) pair and
      // connect via smart-connect endpoint which builds the corridor
      const mdist = (a,b) => Math.abs(a.r-b.r)+Math.abs(a.c-b.c);
      let bridged=0, failed=0;
      let reachArr = [...reachF];

      for (let ci=0; ci<clusters.length; ci++) {
        const cluster = clusters[ci];
        let bestDist=Infinity, bestR=null, bestC=null;
        for (const clNode of cluster) {
          const cc = WBAPI.nodeCoords[clNode]; if(!cc||!nm[clNode]) continue;
          for (const rNode of reachArr) {
            const rc = WBAPI.nodeCoords[rNode]; if(!rc||!nm[rNode]) continue;
            const d = mdist(cc,rc);
            if (d<bestDist) { bestDist=d; bestR=rNode; bestC=clNode; }
          }
        }
        if (!bestR||!bestC) { emit(`  cluster ${ci+1}: SKIP — no coords`); failed++; continue; }
        emit(`  cluster ${ci+1}: ${bestR}→${bestC}  dist=${bestDist}`);

        // Get plan from smart-connect (direction + anchor nodes), then PUT to wire them
        const OPP4cb = {N:'S',S:'N',E:'W',W:'E'};
        const httpReq = (path, method, body) => new Promise(resolve => {
          const s = JSON.stringify(body);
          const opts = {hostname:'localhost',port:PORT,path,method,
                        headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(s)}};
          const r = require('http').request(opts, res2 => {
            let d=''; res2.on('data',c=>d+=c); res2.on('end',()=>{ try{resolve(JSON.parse(d));}catch{resolve({ok:false,raw:d.slice(0,200)});} });
          });
          r.on('error',e=>resolve({ok:false,error:e.message})); r.write(s); r.end();
        });

        const plan = await httpReq('/api/graph/smart-connect','POST',{from:bestR,to:bestC,dryRun:true});
        if (!plan.ok||!plan.plan?.direction) {
          emit(`  ✗ plan failed: ${plan.error||'no direction'}`); failed++; continue;
        }
        const { direction: dir, insertA, insertB } = plan.plan;
        const aCode = insertA.code, bCode = insertB.code;

        // Wire A→dir→B and B→OPP(dir)→A via separate PUTs (bidirectional)
        const putA = await httpReq(`/api/node/${aCode}`,'PUT',{[dir]:bCode});
        const putB = await httpReq(`/api/node/${bCode}`,'PUT',{[OPP4cb[dir]]:aCode});

        if (putA.ok && putB.ok) {
          emit(`  ✓ wired ${aCode}.${dir}↔${bCode}  (${dir}/${OPP4cb[dir]})`);
          bridged++;
          const nr = bfsReach(hub);
          for (const c of nr) reachF.add(c);
          reachArr = [...reachF];
        } else {
          emit(`  ✗ put failed: A=${putA.ok?'ok':putA.error||'fail'}  B=${putB.ok?'ok':putB.error||'fail'}`);
          failed++;
        }
      }

      const postR = bfsReach(hub);
      emit(`[cluster-bridge] done: ${bridged} connected  ${failed} failed  → reachable=${postR.size}/${Object.keys(nm).length}`);
      res.end(); return;
    }

    // ── GET /api/graph/junction-audit ────────────────────────────────────────
    // Reports junction vs. named node breakdown, quest-ref safety check,
    // coordinate coverage, degree distribution, and a P_NUKE dry-run preview.
    // See: lab-report-junction-reweave-overhaul.md §2, §5
    if (parts[1] === 'junction-audit' && method === 'GET') {
      const coords   = WBAPI.nodeCoords || {};

      // ── Quest and NPC ref sets ────────────────────────────────────────────
      const questRefNodes = new Set();
      for (const q of Object.values(WBAPI.questDb || {}))
        for (const f of ['activateNode','waypointNode']) if (q[f]) questRefNodes.add(q[f]);
      const npcRefNodes = new Set(
        Object.values(WBAPI.birkaNpcs || {}).map(n => n.node).filter(Boolean)
      );

      // ── Classify every node ───────────────────────────────────────────────
      const jCodeRe = /^J\d+$/;
      let jTotal = 0, namedTotal = 0;
      let jWithCoords = 0, namedWithCoords = 0;
      let jReachable = 0, namedReachable = 0;
      const jQuestRefs = [];   // J#### nodes that quests point at (should be 0)
      const jNpcRefs   = [];   // J#### nodes that NPCs are stationed at
      const degDist    = {0:0, 1:0, 2:0, 3:0, 4:0};  // junction degree distribution

      // P_NUKE preview accumulators
      let nukeSafe = 0, nukeQuestBlocked = 0, nukeNpcBlocked = 0;

      for (const code of Object.keys(nm)) {
        const isJ = jCodeRe.test(code);
        const hasCoord = !!coords[code];
        const isReach  = reachable.has(code);

        if (isJ) {
          jTotal++;
          if (hasCoord)  jWithCoords++;
          if (isReach)   jReachable++;
          if (questRefNodes.has(code)) jQuestRefs.push(code);
          if (npcRefNodes.has(code))   jNpcRefs.push(code);

          const deg = degree(code);
          degDist[Math.min(deg, 4)]++;

          // P_NUKE preview classification
          const safe = !questRefNodes.has(code) && !npcRefNodes.has(code);
          if (!safe) {
            if (questRefNodes.has(code)) nukeQuestBlocked++;
            if (npcRefNodes.has(code))   nukeNpcBlocked++;
            continue;
          }
          nukeSafe++;
        } else {
          namedTotal++;
          if (hasCoord)  namedWithCoords++;
          if (isReach)   namedReachable++;
        }
      }

      // ── Quest nodes that have no r,c (unplaced named) ─────────────────────
      const unplacedQuestNodes = [...questRefNodes].filter(c => nm[c] && !coords[c] && !jCodeRe.test(c));

      return json(res, 200, {
        ok: true,
        summary: {
          total:        jTotal + namedTotal,
          junctionCount: jTotal,
          namedCount:   namedTotal,
          junctionPct:  jTotal ? ((jTotal / (jTotal + namedTotal)) * 100).toFixed(1) + '%' : '0%',
        },
        coordsCoverage: {
          jWithCoords,        jWithoutCoords:    jTotal - jWithCoords,
          namedWithCoords,    namedWithoutCoords: namedTotal - namedWithCoords,
        },
        reachability: {
          jReachable,         jUnreachable:     jTotal - jReachable,
          namedReachable,     namedUnreachable: namedTotal - namedReachable,
        },
        questRefs: {
          totalQuestRefNodes:    questRefNodes.size,
          uniqueNamedQuestNodes: questRefNodes.size - jQuestRefs.length,
          junctionQuestRefs:     jQuestRefs.length,
          junctionQuestRefCodes: jQuestRefs,
          safeToNukeAllJunctions: jQuestRefs.length === 0 && jNpcRefs.length === 0,
        },
        npcRefs: {
          junctionNpcRefs:     jNpcRefs.length,
          junctionNpcRefCodes: jNpcRefs,
        },
        junctionDegreeDist: degDist,
        unplacedQuestNodes: {
          count: unplacedQuestNodes.length,
          codes: unplacedQuestNodes,
        },
        nukePreview: {
          safeToDelete:     nukeSafe,
          blockedByQuest:   nukeQuestBlocked,
          blockedByNpc:     nukeNpcBlocked,
        },
      });
    }

    return json(res, 404, { error:'Unknown graph sub-route. Available: GET /api/graph/reachability  GET /api/graph/connect  GET /api/graph/validate/{code}  GET /api/graph/broken  POST /api/graph/move  POST /api/graph/cluster-bridge  GET /api/graph/junction-audit  (retired→410: junction, spawn-junction, promote-junction, find-open-location, smart-connect, fill-gap, rip-and-connect, reweave-all)' });
  }

  // ── Coords (NODE_COORDS) ─────────────────────────────────────────────────
  // ── §NAV-01g/h: /api/roads — worldbuilder road-net overlay, pins, reweave ──
  if (parts[0] === 'roads') {
    // GET /api/roads — §NAV-01h: the full road net for the worldbuilder overlay:
    // ROAD_RUNS parsed from the game (RLE runs + cell/junction census) merged
    // with the pins file (pins, links, locked) so the client needs one fetch.
    if (method === 'GET' && !parts[1]) {
      let runs = {};
      const m = (WBAPI._rawSrc || '').match(/const\s+ROAD_RUNS\s*=\s*(\{[\s\S]*?\});/);
      if (m) { try { runs = (new Function('return ' + m[1]))(); } catch { runs = {}; } }  // trusted local source
      const p = readRoadsPins();
      const cells = getRoadCells().size, junctions = roadJunctionCount();
      logResponse(method, url.pathname, 200, `${cells} road cells · ${junctions} junctions · ${p.pins.length} pins · ${p.links.length} links`);
      return json(res, 200, { ok: true, cells, junctions, runs, ...p });
    }
    // GET /api/roads/pins — current pins file (empty defaults if absent)
    if (method === 'GET' && parts[1] === 'pins') {
      const p = readRoadsPins();
      logResponse(method, url.pathname, 200, `${p.links.length} links · ${p.locked.length} locked`);
      return json(res, 200, { ok: true, file: ROADS_PINS_FILE, ...p });
    }
    // PUT /api/roads/lock — body {code, locked:boolean} → toggle a city's 🔒.
    // Locked codes are skipped by POST /api/layout/geo-seed (regeneration never
    // moves them); an explicit PUT /api/coords stays allowed — lock guards the
    // bulk re-placement, not deliberate single-node edits.
    if (method === 'PUT' && parts[1] === 'lock') {
      let body; try { body = await readBody(req); } catch(e) { return json(res, 400, { error: 'Invalid JSON' }); }
      const code = String(body.code || '').trim();
      if (!code || !WBAPI.nodeMap[code]) {
        logResponse(method, url.pathname, 404, `lock: node "${code}" not in NODE_MAP`);
        return json(res, 404, { ok: false, error: `Node "${code}" not found in NODE_MAP` });
      }
      if (typeof body.locked !== 'boolean') {
        return json(res, 400, { ok: false, error: 'body must contain {code, locked:boolean}' });
      }
      const p = readRoadsPins();
      const set = new Set(p.locked);
      body.locked ? set.add(code) : set.delete(code);
      p.locked = [...set].sort();
      try { fs.writeFileSync(ROADS_PINS_FILE, JSON.stringify(p, null, 2) + '\n'); }
      catch (e) { return json(res, 500, { ok: false, error: `pins write failed: ${e.message}` }); }
      logResponse(method, url.pathname, 200, `${code} ${body.locked ? 'locked 🔒' : 'unlocked'} (${p.locked.length} total)`);
      return json(res, 200, { ok: true, code, nowLocked: body.locked, locked: p.locked });
    }
    // PUT /api/roads/pins — §NAV-01h: replace the authored net (pins + links).
    // `locked` is preserved (it belongs to the 🔒 toggle, not the net editor).
    // Pins are road vertices {r,c}; links force corridors between "r,c" endpoints
    // (each endpoint must be a pin cell or a settlement cell). Saving does NOT
    // touch the game file — PUT /api/roads (Reweave Net) carves them in.
    if (method === 'PUT' && parts[1] === 'pins') {
      let body; try { body = await readBody(req); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
      if (!Array.isArray(body.pins) || !Array.isArray(body.links))
        return json(res, 400, { ok: false, error: 'body must contain {pins:[{r,c},…], links:[["r,c","r,c"],…]}' });
      if (body.pins.length > 500 || body.links.length > 1000)
        return json(res, 400, { ok: false, error: 'sanity cap: ≤500 pins, ≤1000 links' });
      const sea = getImpassable(), lanes = getSeaLanes(), grid = getCellGrid();
      const pins = [];
      for (const raw of body.pins) {
        const r = Number(raw && raw.r), c = Number(raw && raw.c);
        if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= 90 || c < 0 || c >= 360)
          return json(res, 400, { ok: false, error: `pin ${JSON.stringify(raw)} is not an in-band integer {r,c} (rows 0–89, cols 0–359)` });
        const k = `${r},${c}`;
        if (sea.has(k) && !lanes.has(k))
          return json(res, 400, { ok: false, error: `pin (${k}) is impassable sea — roads cannot pass there` });
        if (grid[k] !== undefined)
          return json(res, 400, { ok: false, error: `pin (${k}) is ${grid[k]}'s cell — settlements are anchors already, not pins` });
        pins.push({ r, c });
      }
      const pinSet = new Set(pins.map(p => `${p.r},${p.c}`));
      const links = [];
      for (const raw of body.links) {
        if (!Array.isArray(raw) || raw.length !== 2)
          return json(res, 400, { ok: false, error: `link ${JSON.stringify(raw)} is not a ["r,c","r,c"] pair` });
        const [a, b] = raw.map(String);
        for (const e of [a, b]) {
          if (!/^\d+,\d+$/.test(e))
            return json(res, 400, { ok: false, error: `link endpoint "${e}" is not an "r,c" cell key` });
          if (!pinSet.has(e) && grid[e] === undefined)
            return json(res, 400, { ok: false, error: `link endpoint (${e}) is neither a pin nor a settlement cell` });
        }
        if (a === b) return json(res, 400, { ok: false, error: `link (${a}) connects a cell to itself` });
        links.push([a, b]);
      }
      const out = { pins, links, locked: readRoadsPins().locked };
      try { fs.writeFileSync(ROADS_PINS_FILE, JSON.stringify(out, null, 2) + '\n'); }
      catch (e) { return json(res, 500, { ok: false, error: `pins write failed: ${e.message}` }); }
      logResponse(method, url.pathname, 200, `net saved: ${pins.length} pins · ${links.length} links (locked preserved: ${out.locked.length})`);
      return json(res, 200, { ok: true, ...out, note: 'saved — PUT /api/roads (Reweave Net) regenerates ROAD_RUNS with these pins' });
    }
    // PUT /api/roads — §NAV-01h "Reweave Net": regenerate ROAD_RUNS in-place.
    // Runs scripts/build-roads.js --apply (patches between the ◆ §NAV-01b markers),
    // then scripts/check-roads.js (R1–R4). A red check rolls the game file back —
    // the on-disk game always passes check:roads. Memory is hot-reloaded after.
    if (method === 'PUT' && !parts[1]) {
      if (REWEAVE.busy) return json(res, 409, { ok: false, error: 'a reweave is already running — retry when it finishes' });
      REWEAVE.busy = true;
      try {
        const { execFile } = require('child_process');
        const run = (script) => new Promise((resolve) => {
          execFile(process.execPath, [path.join(ROOT, 'src', 'scripts', script), ...(script === 'build-roads.js' ? ['--apply'] : [])],
            { cwd: ROOT, timeout: 120000 },
            (err, stdout, stderr) => resolve({ err, out: String(stdout || '') + String(stderr || '') }));
        });
        const snapshot = fs.readFileSync(GAME_FILE, 'utf8');
        const gen = await run('build-roads.js');
        if (gen.err) {   // generator writes only at the very end — a throw leaves the file untouched
          logResponse(method, url.pathname, 500, 'build-roads.js failed (game file untouched)');
          return json(res, 500, { ok: false, error: 'build-roads.js failed — game file untouched', detail: gen.out.trim().split('\n').slice(-8) });
        }
        const chk = await run('check-roads.js');
        if (chk.err) {
          fs.writeFileSync(GAME_FILE, snapshot);
          reload();
          logResponse(method, url.pathname, 500, 'check:roads FAILED — ROAD_RUNS rolled back');
          return json(res, 500, { ok: false, error: 'check:roads failed — new net rolled back, fix the pins and reweave again', detail: chk.out.trim().split('\n').slice(-12) });
        }
        reload();
        const p = readRoadsPins();
        const cells = getRoadCells().size, junctions = roadJunctionCount();
        logResponse(method, url.pathname, 200, `net rewoven: ${cells} road cells · ${junctions} junctions · check:roads green`);
        return json(res, 200, {
          ok: true, applied: true, cells, junctions,
          pins: p.pins.length, links: p.links.length,
          check: 'R1–R4 green',
          generator: gen.out.trim().split('\n').slice(-4),
        });
      } finally { REWEAVE.busy = false; }
    }
    return json(res, 404, { error: 'Unknown roads sub-route. Available: GET /api/roads  GET /api/roads/pins  PUT /api/roads/pins  PUT /api/roads/lock  PUT /api/roads (reweave)' });
  }

  if (parts[0] === 'coords') {
    const coordAction = parts[1]; // undefined | 'near' | <nodeCode>

    // GET /api/coords — full coordinate map
    if (method === 'GET' && !coordAction) {
      const coords = WBAPI.nodeCoords;
      const count = Object.keys(coords).length;
      const maxR = Math.max(...Object.values(coords).map(p=>p.r));
      const maxC = Math.max(...Object.values(coords).map(p=>p.c));
      logRow('entries', count);
      logRow('bounds', `maxR:${maxR}  maxC:${maxC}`);
      logResponse(method, url.pathname, 200, `${count} coord entries`);
      return json(res, 200, { ok:true, count, maxR, maxC, coords });
    }

    // GET /api/coords/near/{code}?radius=N — find occupied and available slots near a node
    if (method === 'GET' && coordAction === 'near') {
      const targetCode = parts[2];
      if (!targetCode) {
        logResponse(method, url.pathname, 400, 'missing node code — GET /api/coords/near/{code}');
        return json(res, 400, { error:'Usage: GET /api/coords/near/{code}' });
      }
      const origin = WBAPI.nodeCoords[targetCode];
      if (!origin) {
        logResponse(method, url.pathname, 404, `no coordinates for node "${targetCode}"`);
        return json(res, 404, { error:`Node "${targetCode}" has no coords in NODE_COORDS` });
      }
      const radius = Math.max(1, Math.min(32, parseInt(url.searchParams.get('radius') || '8', 10)));
      const occupied = new Map(); // 'r,c' → code
      for (const [code, p] of Object.entries(WBAPI.nodeCoords)) {
        occupied.set(`${p.r},${p.c}`, code);
      }
      const nearby = [];
      for (const [code, p] of Object.entries(WBAPI.nodeCoords)) {
        const dr = Math.abs(p.r - origin.r), dc = Math.abs(p.c - origin.c);
        if (dr <= radius && dc <= radius && code !== targetCode) {
          nearby.push({ code, r: p.r, c: p.c, dr, dc,
            label: WBAPI.nodeMap[code]?.label || null,
            terrain: WBAPI.nodeMap[code]?.name || null });
        }
      }
      nearby.sort((a, b) => (a.dr + a.dc) - (b.dr + b.dc));
      // Suggest available slots adjacent to the origin (step=1 cells)
      const available = [];
      for (let dr = -radius; dr <= radius; dr++) {
        for (let dc = -radius; dc <= radius; dc++) {
          if (dr === 0 && dc === 0) continue;
          const r = origin.r + dr, c = origin.c + dc;
          if (r < 1 || c < 1) continue;
          if (!occupied.has(`${r},${c}`)) available.push({ r, c, dr, dc });
        }
      }
      available.sort((a, b) => (Math.abs(a.dr)+Math.abs(a.dc)) - (Math.abs(b.dr)+Math.abs(b.dc)));
      logRow('origin', `${targetCode}  r:${origin.r}  c:${origin.c}`);
      logRow('radius', radius);
      logRow('nearby nodes', nearby.length);
      logRow('available slots', available.length);
      logResponse(method, url.pathname, 200, `near ${targetCode} — ${nearby.length} nodes, ${available.length} slots`);
      return json(res, 200, {
        ok: true, code: targetCode, origin,
        radius, nearby, available: available.slice(0, 40),
      });
    }

    // PUT /api/coords/{code} — set coordinates for a node
    if (method === 'PUT' && coordAction && coordAction !== 'near') {
      const targetCode = coordAction;
      if (!WBAPI.nodeMap[targetCode]) {
        logResponse(method, url.pathname, 404, `node "${targetCode}" not in NODE_MAP`);
        return json(res, 404, { error:`Node "${targetCode}" not found in NODE_MAP` });
      }
      let body;
      try { body = await readBody(req); } catch(e) {
        return json(res, 400, { error:'Invalid JSON' });
      }
      const r = body.r, c = body.c;
      if (r === undefined || c === undefined || typeof r !== 'number' || typeof c !== 'number') {
        logResponse(method, url.pathname, 400, 'body must have numeric r and c');
        return json(res, 400, { error:'body must contain numeric fields: r (row) and c (column)' });
      }
      const place = coordPlacement(targetCode, r, c, body.locale);
      if (!place.ok) {
        logResponse(method, url.pathname, 409, `${r},${c} already occupied by ${place.occupiedBy.join(',')}`);
        return json(res, 409, { ok:false, error:place.error, occupiedBy:place.occupiedBy });
      }
      const prev = WBAPI.nodeCoords[targetCode] || null;
      WBAPI.nodeCoords[targetCode] = { r, c };
      // Patch NODE_COORDS section in _rawSrc
      const START = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆';
      const END   = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:END ◆◆◆';
      const sIdx = WBAPI._rawSrc.indexOf(START) + START.length;
      const eIdx = WBAPI._rawSrc.indexOf(END);
      let section = WBAPI._rawSrc.slice(sIdx, eIdx);
      const existingRe = new RegExp(`(\\b${targetCode}:\\s*\\{)[^}]*(\\})`);
      if (existingRe.test(section)) {
        // Update existing entry
        section = section.replace(existingRe, `$1r:${r},c:${c}$2`);
      } else {
        // Append new entry before closing };
        const closeIdx = section.lastIndexOf('\n};');
        section = section.slice(0, closeIdx + 1) + `  ${targetCode}:{r:${r},c:${c}},\n` + section.slice(closeIdx + 1);
      }
      WBAPI._rawSrc = WBAPI._rawSrc.slice(0, sIdx) + section + WBAPI._rawSrc.slice(eIdx);
      logRow('coords', `${targetCode}  ${prev?`r:${prev.r},c:${prev.c} → `:'(new) '}r:${r},c:${c}`);
      logResponse(method, url.pathname, 200, `coords/${targetCode} → r:${r} c:${c}`);
      return saveAndRestart(res, 200, { ok:true, code: targetCode, prev, coords: { r, c }, ...(place.locale ? { locale: place.locale } : {}), reminder: 'Use API only: PUT /api/node/{code}, PUT /api/coords/{code} — never edit play.html directly.' });
    }

    // ── POST /api/coords/{code}/nudge — move relatively ──────────────────────
    if (method === 'POST' && parts[2] === 'nudge') {
      const code = parts[1];
      if (!code) return json(res, 400, { error:'Usage: POST /api/coords/{code}/nudge  body: {dr, dc}' });
      let body; try { body = await readBody(req); } catch(e) { return json(res,400,{error:'Invalid JSON'}); }
      const { dr, dc, locale } = body||{};
      if (dr===undefined && dc===undefined) return json(res,400,{error:'body must have dr and/or dc (relative offsets)'});
      const prev = WBAPI.nodeCoords[code];
      if (!prev) return json(res,404,{error:`Node "${code}" has no coordinates. Use PUT /api/coords/${code} to set initial position.`});
      const nr = prev.r + (Number(dr)||0), nc = prev.c + (Number(dc)||0);
      const place = coordPlacement(code, nr, nc, locale);
      if (!place.ok) return json(res,409,{ ok:false, error:place.error, occupiedBy:place.occupiedBy });
      WBAPI.nodeCoords[code] = { r:nr, c:nc };
      const START='// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆', END='// ◆◆◆ WORLDBUILDER:NODE_COORDS:END ◆◆◆';
      const sI=WBAPI._rawSrc.indexOf(START)+START.length, eI=WBAPI._rawSrc.indexOf(END);
      let sec=WBAPI._rawSrc.slice(sI,eI);
      const existRe=new RegExp(`(\\b${code}:\\s*\\{)[^}]*(\\})`);
      if (existRe.test(sec)) sec=sec.replace(existRe,`$1r:${nr},c:${nc}$2`);
      else { const cIdx=sec.lastIndexOf('\n};'); sec=sec.slice(0,cIdx+1)+`  ${code}:{r:${nr},c:${nc}},\n`+sec.slice(cIdx+1); }
      WBAPI._rawSrc=WBAPI._rawSrc.slice(0,sI)+sec+WBAPI._rawSrc.slice(eI);
      logResponse('POST', url.pathname, 200, `nudge ${code}: (${prev.r},${prev.c})→(${nr},${nc})`);
      return saveAndRestart(res, 200, { ok:true, code, before:prev, after:{r:nr,c:nc}, dr:Number(dr)||0, dc:Number(dc)||0, ...(place.locale ? { locale: place.locale } : {}) });
    }

    // ── POST /api/coords/swap — atomically exchange two node positions ─────────
    if (method === 'POST' && parts[1] === 'swap') {
      let body; try { body = await readBody(req); } catch(e) { return json(res,400,{error:'Invalid JSON'}); }
      const { a, b } = body||{};
      if (!a||!b) return json(res,400,{error:'body must have: a (code), b (code)'});
      const ac = WBAPI.nodeCoords[a], bc = WBAPI.nodeCoords[b];
      if (!ac) return json(res,404,{error:`"${a}" has no coordinates`});
      if (!bc) return json(res,404,{error:`"${b}" has no coordinates`});
      const writeCoord = (code, r, c) => {
        WBAPI.nodeCoords[code] = { r, c };
        const START='// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆', END='// ◆◆◆ WORLDBUILDER:NODE_COORDS:END ◆◆◆';
        const sI=WBAPI._rawSrc.indexOf(START)+START.length, eI=WBAPI._rawSrc.indexOf(END);
        let sec=WBAPI._rawSrc.slice(sI,eI);
        const existRe=new RegExp(`(\\b${code}:\\s*\\{)[^}]*(\\})`);
        if (existRe.test(sec)) sec=sec.replace(existRe,`$1r:${r},c:${c}$2`);
        else { const cIdx=sec.lastIndexOf('\n};'); sec=sec.slice(0,cIdx+1)+`  ${code}:{r:${r},c:${c}},\n`+sec.slice(cIdx+1); }
        WBAPI._rawSrc=WBAPI._rawSrc.slice(0,sI)+sec+WBAPI._rawSrc.slice(eI);
      };
      writeCoord(a, bc.r, bc.c);
      writeCoord(b, ac.r, ac.c);
      logResponse('POST', url.pathname, 200, `swap ${a}↔${b}`);
      return saveAndRestart(res, 200, { ok:true, swapped:[
        { code:a, before:ac, after:{r:bc.r,c:bc.c} },
        { code:b, before:bc, after:{r:ac.r,c:ac.c} }
      ], verify:[`GET /api/graph/validate/${a}`,`GET /api/graph/validate/${b}`] });
    }
  }

  // ── Layout solver ─────────────────────────────────────────────────────────
  if (parts[0] === 'layout') {
    const layoutAction = parts[1]; // 'solve' | 'apply'

    // GET /api/layout/solve — RETIRED (§DX-02ky-FU3)
    if (method === 'GET' && layoutAction === 'solve') {
      const error = 'Retired: it laid nodes out by walking N/S/E/W links, and movement is by cell (§CELL-01), so it placed one node and lined up the rest as orphans. Positions come from lat/lon (§WALK-1.5); move one node with PUT /api/coords/{code}.';
      logResponse(method, url.pathname, 410, 'layout/solve retired (§DX-02ky-FU3)');
      return json(res, 410, { ok:false, error });
    }

    // POST /api/layout/apply — mass-update NODE_COORDS
    if (method === 'POST' && layoutAction === 'apply') {
      let body;
      try { body = await readBody(req); } catch(e) {
        return json(res, 400, { error:'Invalid JSON' });
      }
      const coordsIn = body.coords;
      if (!coordsIn || typeof coordsIn !== 'object') {
        logResponse(method, url.pathname, 400, 'body.coords must be {code:{r,c}} map');
        return json(res, 400, { error:'body.coords must be a {code:{r,c}} map' });
      }
      const bad = Object.entries(coordsIn).filter(([,p]) => typeof p?.r !== 'number' || typeof p?.c !== 'number').map(([k]) => k);
      if (bad.length) {
        logResponse(method, url.pathname, 400, `invalid coords for ${bad.length} nodes`);
        return json(res, 400, { error:`Invalid coords (must have numeric r,c) for: ${bad.join(', ')}` });
      }

      let updated = 0;
      for (const [code, p] of Object.entries(coordsIn)) {
        WBAPI.nodeCoords[code] = { r: p.r, c: p.c };
        updated++;
      }

      // Rewrite the entire NODE_COORDS section in _rawSrc
      const START_MARK = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆';
      const END_MARK   = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:END ◆◆◆';
      const sIdx = WBAPI._rawSrc.indexOf(START_MARK) + START_MARK.length;
      const eIdx = WBAPI._rawSrc.indexOf(END_MARK);

      // Sort entries by (r, c) for a clean file
      const entries = Object.entries(WBAPI.nodeCoords).sort(([,a],[,b]) => (a.r - b.r) || (a.c - b.c));
      let newSection = `\nconst NODE_COORDS = { // → doc: maps.md §NODE_COORDS\n`;
      let prevBand = -999;
      for (const [code, p] of entries) {
        const band = Math.floor(p.r / 8) * 8;
        if (band !== prevBand && prevBand !== -999) newSection += '\n';
        newSection += `  ${code}:{r:${p.r},c:${p.c}},\n`;
        prevBand = band;
      }
      newSection += `};\n`;

      WBAPI._rawSrc = WBAPI._rawSrc.slice(0, sIdx) + newSection + WBAPI._rawSrc.slice(eIdx);

      logRow('layout apply', `${updated} coords written`);
      logResponse(method, url.pathname, 200, `layout applied: ${updated} coords`);
      return saveAndRestart(res, 200, { ok:true, updated });
    }

    // ── GET /api/layout/worldmap ──────────────────────────────────────────────
    // Return geographic reference data for all major cities.
    // Each entry has lat, lon, region, and current game grid (r,c) if placed.
    if (method === 'GET' && layoutAction === 'worldmap') {
      const nm = WBAPI.nodeMap;
      // §AUDIT-03bc — `label` here is an Earth gazetteer name, not the game's name for the node:
      //   • It names the real-world place, for author orientation (TRD → 'Trondheim'). It is NOT
      //     NODE_MAP[code].label (TRD → 'The Three-Clan Warrens'); 5 of these 155 happen to agree. For the
      //     name a player sees, read NODE_MAP.
      //   • Every code in this table is a live NODE_MAP node (155 of 155, no orphans, 2026-09-13), so
      //     "an anchor with no node behind it" is not a state this table can be in. MAD is a node.
      //   • Two labels are shared by two codes each: 'Jerusalem' (JAR, JRS, 11 km apart) and 'Palermo'
      //     (PAR, PMO, 28 km). Neighbouring anchors are expected: at 1° a cell holds several.
      //   src/tools/worldmap.js carries a copy with the same 155 codes. The labels have drifted: NUE
      //   is "Scholar's Quarter — Weimar" here and "Scholar's Quarter" there.
      const GEO = {
        HHL:{lat:65.0,lon:-22.0,label:'Herdholt',region:'Iceland'},
        ISL:{lat:64.1,lon:-21.9,label:'Althing Ground',region:'Iceland'},
        NID:{lat:63.4,lon:10.4,label:'Nidaros',region:'Norway'},
        LYG:{lat:62.0,lon:9.0,label:'Lyngvi Hall',region:'Norway'},
        ODD:{lat:60.0,lon:11.0,label:"Oddrun's Estate",region:'Norway'},
        VS:{lat:57.6,lon:18.3,label:'Visby Underground',region:'Sweden'},
        SIG:{lat:59.5,lon:11.5,label:"Siggeir's Hall",region:'Scandinavia'},
        LHR:{lat:59.3,lon:17.6,label:'Birka',region:'Sweden'},
        HEO:{lat:55.6,lon:11.9,label:'Lejre',region:'Denmark'},
        GLA:{lat:55.9,lon:-4.3,label:'Glasgow',region:'Scotland'},
        EDI:{lat:55.9,lon:-3.2,label:'Edinburgh',region:'Scotland'},
        YRK:{lat:53.9,lon:-1.1,label:'York',region:'England'},
        GWN:{lat:53.2,lon:-4.0,label:'Gwynedd',region:'Wales'},
        MGL:{lat:53.1,lon:-3.8,label:'Deganwy',region:'Wales'},
        TWY:{lat:51.6,lon:-3.5,label:'Tidal River',region:'Wales'},
        SHF:{lat:52.9,lon:-1.2,label:'Nottingham',region:'England'},
        HVY:{lat:52.0,lon:-3.0,label:"Heveydd's Court",region:'Wales'},
        HFD:{lat:52.1,lon:-2.7,label:'Hereford',region:'England'},
        LDN:{lat:51.5,lon:-0.1,label:'London (White Hill)',region:'England'},
        LON:{lat:51.5,lon:-0.3,label:'London (Chancellor)',region:'England'},
        BRK:{lat:51.5,lon:-0.2,label:'British Royal Court',region:'England'},
        MSE:{lat:51.3,lon:1.1,label:'Canterbury',region:'England'},
        ACT:{lat:50.6,lon:-4.7,label:"Arthur's Court",region:'England'},
        CVP:{lat:38.7,lon:-9.1,label:'Lisbon',region:'Portugal'},
        BDX:{lat:44.8,lon:-0.6,label:'Bordeaux',region:'France'},
        SRL:{lat:44.7,lon:1.1,label:'Beaulieu-en-Périgord',region:'France'},
        FRK:{lat:48.9,lon:2.3,label:'Paris',region:'France'},
        MTP:{lat:43.6,lon:3.9,label:'Montpellier',region:'France'},
        AVG:{lat:43.9,lon:4.8,label:'Avignon',region:'France'},
        MAR:{lat:43.3,lon:5.4,label:'Marseille',region:'France'},
        KOL:{lat:50.9,lon:6.9,label:'Cologne',region:'Germany'},
        WOR:{lat:49.6,lon:8.4,label:'Worms',region:'Germany'},
        REG:{lat:49.0,lon:12.1,label:'Regensburg',region:'Germany'},
        SAL:{lat:44.6,lon:7.5,label:'Saluzzo',region:'N Italy'},
        BDA:{lat:47.5,lon:19.0,label:'Buda',region:'Hungary'},
        ETZ:{lat:47.3,lon:19.2,label:"Etzel's Court",region:'Hungary'},
        KRK:{lat:50.1,lon:19.9,label:'Kraków',region:'Poland'},
        VEN:{lat:45.4,lon:12.3,label:'Venice',region:'Italy'},
        FRR:{lat:44.8,lon:11.6,label:'Ferrara',region:'Italy'},
        BOL:{lat:44.5,lon:11.3,label:'Bologna',region:'Italy'},
        PRA:{lat:43.9,lon:11.1,label:'Prato',region:'Italy'},
        PIS:{lat:43.8,lon:10.9,label:'Pistoia',region:'Italy'},
        PSA:{lat:43.7,lon:10.4,label:'Florence/Pisa Gate',region:'Italy'},
        AOI:{lat:43.6,lon:13.5,label:'Ancona',region:'Italy'},
        ROM:{lat:41.9,lon:12.5,label:'Rome',region:'Italy'},
        SAU:{lat:41.8,lon:12.6,label:'Appian Way',region:'Italy'},
        BAR:{lat:41.1,lon:16.9,label:'Bari',region:'Italy'},
        PAR:{lat:38.1,lon:13.4,label:'Palermo',region:'Sicily'},
        BIS:{lat:47.1,lon:24.5,label:'Bistritz',region:'Romania'},
        KLZ:{lat:46.8,lon:23.6,label:'Klausenburg',region:'Romania'},
        SIB:{lat:45.8,lon:24.2,label:'Sibiu',region:'Romania'},
        VAR:{lat:43.2,lon:27.9,label:'Varna',region:'Bulgaria'},
        THA:{lat:40.6,lon:22.9,label:'Thessaloniki Harbor',region:'Greece'},
        LMO:{lat:40.5,lon:23.0,label:'Thessaloniki Mon.',region:'Greece'},
        PHC:{lat:39.6,lon:19.9,label:'Phaeacia',region:'Greece'},
        ITH:{lat:38.4,lon:20.7,label:'Ithaca',region:'Greece'},
        ORC:{lat:38.5,lon:22.9,label:'Orchomenos',region:'Greece'},
        MYS:{lat:37.1,lon:22.4,label:'Mystras',region:'Greece'},
        MSN:{lat:36.9,lon:21.7,label:'Messenia',region:'Greece'},
        CON:{lat:41.0,lon:28.9,label:'Constantinople',region:'Turkey'},
        VRG:{lat:41.1,lon:28.8,label:'Varangian Barracks',region:'Turkey'},
        BTR:{lat:41.0,lon:29.1,label:'Bosphorus',region:'Turkey'},
        BUR:{lat:40.2,lon:29.1,label:'Bursa',region:'Turkey'},
        SIN:{lat:42.0,lon:35.2,label:'Sinope',region:'Turkey'},
        TRB:{lat:41.0,lon:39.7,label:'Trebizond',region:'Turkey'},
        ANT:{lat:36.2,lon:36.2,label:'Antioch',region:'Turkey/Syria'},
        ALP:{lat:36.2,lon:37.2,label:'Aleppo',region:'Syria'},
        ALB:{lat:36.4,lon:37.0,label:'Aleppo Hills',region:'Syria'},
        JAR:{lat:31.8,lon:35.2,label:'Jerusalem',region:'Palestine'},
        OLN:{lat:31.7,lon:35.3,label:'Jerusalem Inner',region:'Palestine'},
        BGD:{lat:33.3,lon:44.4,label:'Baghdad',region:'Iraq'},
        TUN:{lat:36.8,lon:10.2,label:'Tunis',region:'Tunisia'},
        MLN:{lat:-3.2,lon:40.1,label:'Malindi',region:'Kenya'},
        GNJ:{lat:40.7,lon:46.3,label:'Ganja',region:'Azerbaijan'},
        TBZ:{lat:38.1,lon:46.3,label:'Tabriz',region:'Iran'},
        MRG:{lat:37.4,lon:46.5,label:'Maragha',region:'Iran'},
        NIS:{lat:36.2,lon:58.8,label:'Nishapur',region:'Iran'},
        MRV:{lat:37.7,lon:62.2,label:'Merv',region:'Turkmenistan'},
        SAM:{lat:39.6,lon:66.9,label:'Samarkand',region:'Uzbekistan'},
        // ── Extended city set (added 2026-06-16) ─────────────────────────────────
        BEL:{lat:54.6,lon:-5.9,label:'Belfast',region:'Ireland'},
        GCI:{lat:49.4,lon:-2.6,label:'Guernsey',region:'Channel Islands'},
        GIB:{lat:36.2,lon:-5.4,label:'Gibraltar',region:'Gibraltar'},
        INV:{lat:57.5,lon:-4.1,label:'Inverness',region:'Scotland'},
        KIR:{lat:52.2,lon:-9.5,label:"Kerry",region:'Ireland'},
        LCY:{lat:51.5,lon:0.1,label:'Tilbury Harbor',region:'England'},
        LGW:{lat:51.2,lon:-0.2,label:'London Gatwick',region:'England'},
        MAN:{lat:53.4,lon:-2.3,label:'Manchester',region:'England'},
        MME:{lat:54.5,lon:-1.4,label:'Durham',region:'England'},
        NWI:{lat:52.7,lon:1.3,label:'Norwich',region:'England'},
        SEN:{lat:51.6,lon:0.7,label:'Southend',region:'England'},
        STN:{lat:51.9,lon:0.2,label:'The Map Shop',region:'England'},
        BMA:{lat:59.4,lon:18.0,label:'Stockholm Bromma',region:'Sweden'},
        BOO:{lat:67.3,lon:14.4,label:'Bodø',region:'Norway'},
        FRO:{lat:61.6,lon:5.0,label:'Florø',region:'Norway'},
        GOT:{lat:57.7,lon:12.3,label:'Gothenburg',region:'Sweden'},
        KRN:{lat:67.8,lon:20.3,label:'Kiruna',region:'Sweden'},
        KSU:{lat:63.1,lon:7.8,label:'Kristiansund',region:'Norway'},
        LLA:{lat:65.5,lon:22.1,label:'Luleå',region:'Sweden'},
        MHQ:{lat:60.1,lon:19.9,label:'Mariehamn',region:'Åland'},
        MJF:{lat:65.8,lon:13.2,label:'Mosjøen',region:'Norway'},
        MOL:{lat:62.7,lon:7.3,label:'Molde',region:'Norway'},
        RKV:{lat:64.1,lon:-22.0,label:'Reykjavik',region:'Iceland'},
        SFT:{lat:64.6,lon:21.1,label:'Skellefteå',region:'Sweden'},
        SSJ:{lat:66.0,lon:12.5,label:'Sandnessjøen',region:'Norway'},
        TRD:{lat:63.5,lon:10.9,label:'Trondheim',region:'Norway'},
        TRF:{lat:59.2,lon:10.3,label:'Sandefjord',region:'Norway'},
        VBY:{lat:57.7,lon:18.4,label:'Visby',region:'Sweden'},
        AMS:{lat:52.4,lon:4.9,label:"Fishmonger's Row",region:'Netherlands'},
        CDG:{lat:49.0,lon:2.5,label:'The Cat Quarter',region:'France'},
        DUS:{lat:51.3,lon:6.8,label:'Düsseldorf',region:'Germany'},
        ERF:{lat:51.0,lon:11.0,label:'Erfurt',region:'Germany'},
        FCO:{lat:41.8,lon:12.2,label:'Rome Fiumicino',region:'Italy'},
        FLR:{lat:43.8,lon:11.2,label:'Florence',region:'Italy'},
        GVA:{lat:46.2,lon:6.1,label:'Mountain Pass',region:'Switzerland'},
        HAJ:{lat:52.5,lon:9.7,label:'Hannover',region:'Germany'},
        INN:{lat:47.3,lon:11.3,label:'Innsbruck',region:'Austria'},
        MAD:{lat:40.5,lon:-3.6,label:'Madrid',region:'Spain'},
        MUC:{lat:48.4,lon:11.8,label:'Munich',region:'Germany'},
        NUE:{lat:49.5,lon:11.1,label:"Scholar's Quarter — Weimar",region:'Germany'},
        PMO:{lat:38.2,lon:13.1,label:'Palermo',region:'Sicily'},
        SDR:{lat:43.4,lon:-3.8,label:'Santander',region:'Spain'},
        SZG:{lat:47.8,lon:13.0,label:'Salzburg',region:'Austria'},
        TLS:{lat:43.6,lon:1.4,label:'Toulouse',region:'France'},
        VIE:{lat:48.1,lon:16.6,label:'Vienna',region:'Austria'},
        WRO:{lat:51.1,lon:17.0,label:'Wrocław',region:'Poland'},
        ZRH:{lat:47.5,lon:8.6,label:'Zurich',region:'Switzerland'},
        ATH:{lat:37.9,lon:23.7,label:'Athens',region:'Greece'},
        BEG:{lat:44.8,lon:20.5,label:'Belgrade',region:'Serbia'},
        BNX:{lat:44.9,lon:17.3,label:'Banja Luka',region:'Bosnia'},
        CLJ:{lat:46.8,lon:23.7,label:'Cluj-Napoca',region:'Romania'},
        KUN:{lat:55.0,lon:24.1,label:'Kaunas',region:'Lithuania'},
        KVA:{lat:40.9,lon:24.6,label:'Kavala',region:'Greece'},
        MLA:{lat:35.9,lon:14.5,label:'Malta',region:'Malta'},
        OTP:{lat:44.6,lon:26.1,label:'Bucharest',region:'Romania'},
        PRN:{lat:42.6,lon:21.0,label:'Pristina',region:'Kosovo'},
        SOF:{lat:42.7,lon:23.4,label:'Sofia',region:'Bulgaria'},
        TLL:{lat:59.4,lon:24.8,label:'Tallinn',region:'Estonia'},
        WAW:{lat:52.2,lon:21.0,label:'Warsaw',region:'Poland'},
        ZTH:{lat:37.8,lon:20.9,label:'Zakynthos',region:'Greece'},
        LCA:{lat:34.9,lon:33.6,label:'Larnaca',region:'Cyprus'},
        SVO:{lat:56.0,lon:37.4,label:'Moscow',region:'Russia'},
        TBS:{lat:41.7,lon:44.9,label:'Tbilisi',region:'Georgia'},
        ADA:{lat:37.0,lon:35.3,label:'Adana',region:'Turkey'},
        CAI:{lat:30.1,lon:31.4,label:'Cairo',region:'Egypt'},
        DAM:{lat:33.4,lon:36.5,label:'Damascus',region:'Syria'},
        DOH:{lat:25.3,lon:51.6,label:'Doha',region:'Qatar'},
        FEZ:{lat:34.0,lon:-5.0,label:'Fez',region:'Morocco'},
        JRS:{lat:31.9,lon:35.2,label:'Jerusalem',region:'Palestine'},
        KYA:{lat:38.0,lon:32.6,label:'Konya',region:'Turkey'},
        MCT:{lat:23.6,lon:58.3,label:'Muscat',region:'Oman'},
        RUH:{lat:25.0,lon:46.7,label:'Riyadh',region:'Arabia'},
        ACE:{lat:29.0,lon:-13.6,label:'Isle of the Wyrm Crown',region:'Canaries'},
        PDL:{lat:37.7,lon:-25.7,label:'Ponta Delgada',region:'Azores'},
        RAI:{lat:14.9,lon:-23.5,label:'Praia',region:'Cape Verde'},
        SID:{lat:16.7,lon:-23.0,label:'Sal',region:'Cape Verde'},
      };
      const result = {};
      for (const [code, geo] of Object.entries(GEO)) {
        if (!nm[code]) continue;
        result[code] = { ...geo, gameCoords: WBAPI.nodeCoords[code] || null, inNodeMap: true };
      }
      logResponse(method, url.pathname, 200, `worldmap: ${Object.keys(result).length} geo-referenced cities`);
      return json(res, 200, { ok:true, count: Object.keys(result).length, cities: result });
    }

    // ── POST /api/layout/geo-seed ─────────────────────────────────────────────
    // Assign geographic lat/lon-derived game coordinates to known major cities.
    // Body: { dryRun?, minLat?, maxLat?, minLon?, maxLon?, gridMin?, gridMax? }
    if (method === 'POST' && layoutAction === 'geo-seed') {
      const nm = WBAPI.nodeMap;
      let body; try { body = await readBody(req); } catch(e) { body = {}; }
      // §WALK-1.5: equirectangular (Plate Carrée) 1° projection — equal degrees per cell.
      //   row(lat) = clamp(floor(LAT_N - lat), 0, ROWS-1)   (N→S, clamped, no wrap)
      //   col(lon) = mod(floor(lon + 180), COLS)            (wraps E↔W)
      // Replaces the old linear 8–500 box-fit (which was NOT equal-degree: 6.47 cells/° lat vs 5.07/° lon).
      const { dryRun=true, latN=70, latS=-20, rows=90, cols=360 } = body||{};

      // Reuse the GEO table from the worldmap handler inline (abbreviated for brevity)
      const geoSeed = await (async () => {
        const res2 = { statusCode:200 }; // fake response for inner handler
        // Instead: return the geo table directly
        return null;
      })();

      // Inline geo table (same as worldmap)
      const GEO2 = {
        HHL:{lat:65.0,lon:-22.0},ISL:{lat:64.1,lon:-21.9},NID:{lat:63.4,lon:10.4},LYG:{lat:62.0,lon:9.0},ODD:{lat:60.0,lon:11.0},
        VS:{lat:57.6,lon:18.3},SIG:{lat:59.5,lon:11.5},LHR:{lat:59.3,lon:17.6},HEO:{lat:55.6,lon:11.9},GLA:{lat:55.9,lon:-4.3},
        EDI:{lat:55.9,lon:-3.2},YRK:{lat:53.9,lon:-1.1},GWN:{lat:53.2,lon:-4.0},MGL:{lat:53.1,lon:-3.8},TWY:{lat:51.6,lon:-3.5},
        SHF:{lat:52.9,lon:-1.2},HVY:{lat:52.0,lon:-3.0},HFD:{lat:52.1,lon:-2.7},LDN:{lat:51.5,lon:-0.1},
        LON:{lat:51.5,lon:-0.3},BRK:{lat:51.5,lon:-0.2},MSE:{lat:51.3,lon:1.1},ACT:{lat:50.6,lon:-4.7},
        CVP:{lat:38.7,lon:-9.1},BDX:{lat:44.8,lon:-0.6},SRL:{lat:44.7,lon:1.1},FRK:{lat:48.9,lon:2.3},
        MTP:{lat:43.6,lon:3.9},AVG:{lat:43.9,lon:4.8},MAR:{lat:43.3,lon:5.4},KOL:{lat:50.9,lon:6.9},
        WOR:{lat:49.6,lon:8.4},REG:{lat:49.0,lon:12.1},SAL:{lat:44.6,lon:7.5},BDA:{lat:47.5,lon:19.0},
        ETZ:{lat:47.3,lon:19.2},KRK:{lat:50.1,lon:19.9},VEN:{lat:45.4,lon:12.3},FRR:{lat:44.8,lon:11.6},
        BOL:{lat:44.5,lon:11.3},PRA:{lat:43.9,lon:11.1},PIS:{lat:43.8,lon:10.9},PSA:{lat:43.7,lon:10.4},
        AOI:{lat:43.6,lon:13.5},ROM:{lat:41.9,lon:12.5},SAU:{lat:41.8,lon:12.6},BAR:{lat:41.1,lon:16.9},
        PAR:{lat:38.1,lon:13.4},BIS:{lat:47.1,lon:24.5},KLZ:{lat:46.8,lon:23.6},SIB:{lat:45.8,lon:24.2},
        VAR:{lat:43.2,lon:27.9},THA:{lat:40.6,lon:22.9},LMO:{lat:40.5,lon:23.0},PHC:{lat:39.6,lon:19.9},
        ITH:{lat:38.4,lon:20.7},ORC:{lat:38.5,lon:22.9},MYS:{lat:37.1,lon:22.4},MSN:{lat:36.9,lon:21.7},
        CON:{lat:41.0,lon:28.9},VRG:{lat:41.1,lon:28.8},BTR:{lat:41.0,lon:29.1},BUR:{lat:40.2,lon:29.1},
        SIN:{lat:42.0,lon:35.2},TRB:{lat:41.0,lon:39.7},ANT:{lat:36.2,lon:36.2},ALP:{lat:36.2,lon:37.2},
        ALB:{lat:36.4,lon:37.0},JAR:{lat:31.8,lon:35.2},OLN:{lat:31.7,lon:35.3},BGD:{lat:33.3,lon:44.4},
        TUN:{lat:36.8,lon:10.2},MLN:{lat:-3.2,lon:40.1},GNJ:{lat:40.7,lon:46.3},TBZ:{lat:38.1,lon:46.3},
        MRG:{lat:37.4,lon:46.5},NIS:{lat:36.2,lon:58.8},MRV:{lat:37.7,lon:62.2},SAM:{lat:39.6,lon:66.9},
        // ── Extended city set (added 2026-06-16) ─────────────────────────────────
        // British Isles
        BEL:{lat:54.6,lon:-5.9},GCI:{lat:49.4,lon:-2.6},GIB:{lat:36.2,lon:-5.4},
        INV:{lat:57.5,lon:-4.1},KIR:{lat:52.2,lon:-9.5},LCY:{lat:51.5,lon:0.1},
        LGW:{lat:51.2,lon:-0.2},MAN:{lat:53.4,lon:-2.3},MME:{lat:54.5,lon:-1.4},
        NWI:{lat:52.7,lon:1.3},SEN:{lat:51.6,lon:0.7},STN:{lat:51.9,lon:0.2},
        // Scandinavia / Nordic
        BMA:{lat:59.4,lon:18.0},BOO:{lat:67.3,lon:14.4},FRO:{lat:61.6,lon:5.0},
        GOT:{lat:57.7,lon:12.3},KRN:{lat:67.8,lon:20.3},KSU:{lat:63.1,lon:7.8},
        LLA:{lat:65.5,lon:22.1},MHQ:{lat:60.1,lon:19.9},MJF:{lat:65.8,lon:13.2},
        MOL:{lat:62.7,lon:7.3},RKV:{lat:64.1,lon:-22.0},SFT:{lat:64.6,lon:21.1},
        SSJ:{lat:66.0,lon:12.5},TRD:{lat:63.5,lon:10.9},TRF:{lat:59.2,lon:10.3},
        VBY:{lat:57.7,lon:18.4},
        // Western & Central Europe
        AMS:{lat:52.4,lon:4.9},CDG:{lat:49.0,lon:2.5},DUS:{lat:51.3,lon:6.8},
        ERF:{lat:51.0,lon:11.0},FCO:{lat:41.8,lon:12.2},FLR:{lat:43.8,lon:11.2},
        GVA:{lat:46.2,lon:6.1},HAJ:{lat:52.5,lon:9.7},INN:{lat:47.3,lon:11.3},
        MAD:{lat:40.5,lon:-3.6},MUC:{lat:48.4,lon:11.8},NUE:{lat:49.5,lon:11.1},
        PMO:{lat:38.2,lon:13.1},SDR:{lat:43.4,lon:-3.8},SZG:{lat:47.8,lon:13.0},
        TLS:{lat:43.6,lon:1.4},VIE:{lat:48.1,lon:16.6},WRO:{lat:51.1,lon:17.0},
        ZRH:{lat:47.5,lon:8.6},
        // Eastern Europe & Balkans
        ATH:{lat:37.9,lon:23.7},BEG:{lat:44.8,lon:20.5},BNX:{lat:44.9,lon:17.3},
        CLJ:{lat:46.8,lon:23.7},KUN:{lat:55.0,lon:24.1},KVA:{lat:40.9,lon:24.6},
        MLA:{lat:35.9,lon:14.5},OTP:{lat:44.6,lon:26.1},PRN:{lat:42.6,lon:21.0},
        SOF:{lat:42.7,lon:23.4},TLL:{lat:59.4,lon:24.8},WAW:{lat:52.2,lon:21.0},
        ZTH:{lat:37.8,lon:20.9},
        // Caucasus & Russia
        LCA:{lat:34.9,lon:33.6},SVO:{lat:56.0,lon:37.4},TBS:{lat:41.7,lon:44.9},
        // Middle East & North Africa
        ADA:{lat:37.0,lon:35.3},CAI:{lat:30.1,lon:31.4},DAM:{lat:33.4,lon:36.5},
        DOH:{lat:25.3,lon:51.6},FEZ:{lat:34.0,lon:-5.0},JRS:{lat:31.9,lon:35.2},
        KYA:{lat:38.0,lon:32.6},MCT:{lat:23.6,lon:58.3},RUH:{lat:25.0,lon:46.7},
        // Atlantic islands
        ACE:{lat:29.0,lon:-13.6},PDL:{lat:37.7,lon:-25.7},RAI:{lat:14.9,lon:-23.5},
        SID:{lat:16.7,lon:-23.0},
      };

      // §WALK-1.5 inc 3: project EVERY node. lat/lon source priority —
      //   GEO2 (155 true) → gazetteer.realPlaces (true) → gazetteer.anchors (approx);
      //   satellites + offEarth resolve to their parent/anchor's lat/lon (chained, cycle-safe).
      let GAZ = { realPlaces:{}, satellites:{}, anchors:{}, offEarth:{} };
      try { GAZ = JSON.parse(fs.readFileSync(path.join(CFG, 'walk-geo-gazetteer.json'), 'utf8')); }
      catch (e) { logRow('geo-seed', `WARN: gazetteer not loaded (${e.message}) — GEO2-only`); }
      const latlon = {};
      for (const [k, v] of Object.entries(GEO2))                    latlon[k] = { lat:v.lat, lon:v.lon, src:'geo2' };
      for (const [k, v] of Object.entries(GAZ.realPlaces || {}))    latlon[k] = { lat:v.lat, lon:v.lon, src:'real' };
      for (const [k, v] of Object.entries(GAZ.anchors || {})) if (v.lat != null) latlon[k] = { lat:v.lat, lon:v.lon, src:'anchor' };
      const resolveLL = (code, seen = new Set()) => {
        if (latlon[code]) return latlon[code];
        if (seen.has(code)) return null; seen.add(code);
        const parent = (GAZ.satellites || {})[code]
          || ((GAZ.offEarth || {})[code] || {}).anchor
          || ((GAZ.anchors || {})[code] || {}).anchor;
        return parent ? resolveLL(parent, seen) : null;
      };
      for (const code of [...Object.keys(GAZ.satellites || {}), ...Object.keys(GAZ.offEarth || {})]) {
        const ll = resolveLL(code); if (ll) latlon[code] = { lat:ll.lat, lon:ll.lon, src:'anchored' };
      }

      const coords = {}, seeded = [], skipped = [];
      const occ = new Map();          // "r,c" → first code placed there (for collision reporting)
      const collisions = [];          // §WALK-1.5: collisions are EXPECTED at 1° → locale lists, NOT nudged
      const bySrc = { geo2:0, real:0, anchor:0, anchored:0 };
      // §NAV-01g: locked cities (roads-pins.json, worldbuilder 🔒) keep their
      // current coords — regeneration never moves them. Only meaningful for
      // nodes that HAVE coords; a locked code without coords still seeds.
      const lockedSet = new Set(readRoadsPins().locked);
      const lockedKept = [];
      for (const code of Object.keys(nm)) {
        if (lockedSet.has(code) && WBAPI.nodeCoords[code]) { lockedKept.push(code); continue; }
        const ll = latlon[code];
        if (!ll) { skipped.push(code); continue; }
        const r = Math.max(0, Math.min(rows - 1, Math.floor(latN - ll.lat)));
        const c = (((Math.floor(ll.lon + 180)) % cols) + cols) % cols;
        const key = `${r},${c}`;
        if (occ.has(key)) collisions.push({ code, cell:key, sharesWith: occ.get(key) });
        else occ.set(key, code);
        coords[code] = { r, c };       // every node keeps its TRUE projected cell; co-location is fine
        bySrc[ll.src] = (bySrc[ll.src] || 0) + 1;
        seeded.push(code);
      }

      // §DX-02cb: a node the gazetteer cannot place is a gap in the projection's source table.
      // Name the codes in the log, and refuse to apply a regeneration that would leave them out.
      const skippedNote = skipped.length ? ` [${skipped.join(', ')}]` : '';
      if (dryRun) {
        logResponse(method, url.pathname, 200, `geo-seed dry-run: ${seeded.length} placed (${JSON.stringify(bySrc)}), ${collisions.length} collisions, ${skipped.length} skipped${skippedNote}, ${lockedKept.length} locked kept`);
        return json(res, 200, { ok:true, dryRun:true, projection:'equirectangular-1deg', latN, latS, rows, cols,
          seeded:seeded.length, bySrc, distinctCells:occ.size, skipped, lockedKept, collisions, coords });
      }

      // Apply
      if (skipped.length) {
        logResponse(method, url.pathname, 409, `geo-seed refused: ${skipped.length} node(s) have no lat/lon source${skippedNote}`);
        return json(res, 409, { ok:false, error:`${skipped.length} node(s) have no lat/lon in GEO2 or walk-geo-gazetteer.json — add them before regenerating`, skipped });
      }
      for (const [code, p] of Object.entries(coords)) WBAPI.nodeCoords[code] = p;
      const START_M='// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆', END_M='// ◆◆◆ WORLDBUILDER:NODE_COORDS:END ◆◆◆';
      const sI=WBAPI._rawSrc.indexOf(START_M)+START_M.length, eI=WBAPI._rawSrc.indexOf(END_M);
      const allEntries=Object.entries(WBAPI.nodeCoords).sort(([,a],[,b])=>(a.r-b.r)||(a.c-b.c));
      let newSec=`\nconst NODE_COORDS = { // → doc: maps.md §NODE_COORDS\n`;
      let prevBand=-999;
      for (const [ec,ep] of allEntries){const band=Math.floor(ep.r/8)*8;if(band!==prevBand&&prevBand!==-999)newSec+='\n';newSec+=`  ${ec}:{r:${ep.r},c:${ep.c}},\n`;prevBand=band;}
      newSec+=`};\n`;
      WBAPI._rawSrc=WBAPI._rawSrc.slice(0,sI)+newSec+WBAPI._rawSrc.slice(eI);
      logResponse(method, url.pathname, 200, `geo-seed applied: ${seeded.length} cities (${lockedKept.length} locked kept)`);
      return saveAndRestart(res, 200, { ok:true, dryRun:false, seeded:seeded.length, skipped, lockedKept, coords });
    }

    return json(res, 404, { error:'Unknown layout route. Available: POST /api/layout/apply  GET /api/layout/worldmap  POST /api/layout/geo-seed' });
  }

  // ── Flags (_S_DEFAULTS) ───────────────────────────────────────────────────
  if (parts[0] === 'flags') {
    if (method === 'GET') {
      log('LOGIC', 'Parsing _S_DEFAULTS flags from source');
      const parsed = parseSDefaultsBody();
      if (!parsed.ok) {
        logResponse(method, url.pathname, 404, parsed.error);
        return json(res, 404, { error: parsed.error });
      }
      const flags = {};
      const lineRe = /(?:^|,)\s*([a-z_]\w*)\s*:\s*([^,\n/{}[\]]+)/gm;
      let m;
      while ((m = lineRe.exec(parsed.body)) !== null) {
        const [, k, rawVal] = m;
        const t = rawVal.trim();
        if (t === 'true')  flags[k] = true;
        else if (t === 'false') flags[k] = false;
        else if (t === 'null')  flags[k] = null;
        else if (t !== '' && !isNaN(t)) flags[k] = Number(t);
        else flags[k] = t.replace(/^['"]|['"]$/g, '');
      }
      logResponse(method, url.pathname, 200, `${Object.keys(flags).length} flags`);
      return json(res, 200, { ok:true, count:Object.keys(flags).length, flags });
    }

    if (method === 'POST') {
      let body;
      try { body = await readBody(req); } catch(e) {
        return json(res, 400, { error:'Invalid JSON' });
      }
      log('REQUEST', 'POST flags (add flag)', body);
      const { name, defaultValue, comment } = body;
      if (!name || !/^\w+$/.test(name)) {
        logResponse(method, url.pathname, 400, 'name must be a valid JS identifier');
        return json(res, 400, { error:'body.name must be a valid JS identifier' });
      }
      if (defaultValue === undefined) {
        logResponse(method, url.pathname, 400, 'body.defaultValue required');
        return json(res, 400, { error:'body.defaultValue required' });
      }
      const parsed = parseSDefaultsBody();
      if (!parsed.ok) return json(res, 404, { error: parsed.error });
      if (new RegExp(`\\b${name}\\s*:`).test(parsed.body)) {
        logResponse(method, url.pathname, 409, `flag "${name}" already exists`);
        return json(res, 409, { error:`Flag "${name}" already exists in _S_DEFAULTS` });
      }
      const valStr = typeof defaultValue === 'string' ? JSON.stringify(defaultValue) : String(defaultValue);
      const suffix = comment ? ` // ${comment}` : '';
      const newLine = `    ${name}: ${valStr},${suffix}\n`;
      const lineStart = WBAPI._rawSrc.lastIndexOf('\n', parsed.closeIdx - 1);
      WBAPI._rawSrc = WBAPI._rawSrc.slice(0, lineStart + 1) + newLine + WBAPI._rawSrc.slice(lineStart + 1);
      log('LOGIC', `Added flag "${name}" = ${valStr} to _S_DEFAULTS`);
      logResponse('POST', '/api/flags', 201, `flag "${name}" added`);
      return saveAndRestart(res, 201, { ok:true, name, defaultValue });
    }
  }

  // ── List ──────────────────────────────────────────────────────────────────
  if (parts[0] === 'list') {
    const type    = parts[1];
    // All filters
    const nodeQ   = url.searchParams.get('node');
    const terrain = url.searchParams.get('terrain');
    const arc     = url.searchParams.get('arc');
    const qtype   = url.searchParams.get('type');
    const actQ    = url.searchParams.get('act');
    const q       = url.searchParams.get('q');       // label/name text search
    const idsOnly = url.searchParams.get('ids') === 'true'; // return just an array of IDs/keys
    const noCoords= url.searchParams.get('no_coords') === 'true';
    const hasQuests = url.searchParams.get('has_quests');
    const isJunction = url.searchParams.get('junction');
    const tier    = url.searchParams.get('tier');
    const occupation = url.searchParams.get('occupation');

    const filters = [
      nodeQ&&`node=${nodeQ}`, terrain&&`terrain=${terrain}`, arc&&`arc=${arc}`,
      qtype&&`type=${qtype}`, actQ&&`act=${actQ}`, q&&`q=${q}`,
      noCoords&&`no_coords=true`, hasQuests&&`has_quests=${hasQuests}`,
      isJunction&&`junction=${isJunction}`, tier&&`tier=${tier}`, occupation&&`occupation=${occupation}`
    ].filter(Boolean);

    // Helper: build filter hint object shown at top of every list
    const filterHint = (typeName, filterDocs) => ({
      _hint: `Showing ${typeName} — add ?param=value to filter. No filters active. Available filters:`,
      _filters: filterDocs,
      _examples: filterDocs.map(f => `?${f.param}=${f.example}`).slice(0,4),
    });

    // ── /api/list  (no type) — list all available list types ─────────────────
    if (!type) {
      const allTerrains = Object.keys(WBAPI.worldDb);
      const allActs = [...new Set(Object.values(WBAPI.nodeMap).map(n=>n.act).filter(Boolean))].sort((a,b)=>a-b);
      const allQtypes = [...new Set(WBAPI.quests.all().map(q=>q.type).filter(Boolean))];
      return json(res, 200, {
        _hint: 'List index — all available list routes. Add the type to the URL.',
        available: [
          { path:'/api/list/node',    count:WBAPI.nodes.all().length,     filters:'act, terrain, node, q, ids, no_coords, has_quests, junction', acts: allActs },
          { path:'/api/list/quest',   count:WBAPI.quests.all().length,    filters:'node, type, arc, q, ids',    types: allQtypes },
          { path:'/api/list/monster', count:WBAPI.monsters.all().length,  filters:'terrain, tier, q, ids',      tiers:['trivial','easy','medium','hard','boss'] },
          { path:'/api/list/npc',     count:WBAPI.npcs.all().filter(n=>!n._inline).length, filters:'node, occupation, q, ids' },
          { path:'/api/list/terrain', count:Object.keys(WBAPI.worldDb).length, filters:'q, ids', keys: allTerrains },
          { path:'/api/list/ids/node',    note:'Array of node code strings only' },
          { path:'/api/list/ids/quest',   note:'Array of quest id strings only' },
          { path:'/api/list/ids/monster', note:'Array of monster key strings only' },
          { path:'/api/list/ids/npc',     note:'Array of npc key strings only' },
          { path:'/api/list/ids/terrain', note:'Array of terrain key strings only' },
          { path:'/api/graph/broken?maxGap=4',    note:'All edges with gap>4 or off-axis' },
          { path:'/api/graph/validate/{code}',    note:'Single node walkability check' },
          { path:'/api/coords',                   note:'All node coordinates {code:{r,c}}' },
          { path:'/api/coords/near/{code}?radius=8', note:'Nodes near a position' },
        ]
      });
    }

    // ── /api/list/ids/{type} — IDs only ──────────────────────────────────────
    if (type === 'ids') {
      const subtype = parts[2];
      if (!subtype) return json(res,400,{error:'Usage: /api/list/ids/{node|quest|monster|npc|terrain|npcdialogue}',available:['node','quest','monster','npc','terrain','npcdialogue']});
      if (subtype==='node')    return json(res,200,{ type:'node',    count:WBAPI.nodes.all().length,    ids: WBAPI.nodes.all().map(n=>n.id) });
      if (subtype==='quest')   return json(res,200,{ type:'quest',   count:WBAPI.quests.all().length,   ids: WBAPI.quests.all().map(q=>q.id) });
      if (subtype==='monster') return json(res,200,{ type:'monster', count:WBAPI.monsters.all().length, ids: WBAPI.monsters.all().map(m=>m.key) });
      if (subtype==='npc')     return json(res,200,{ type:'npc',     count:WBAPI.npcs.all().filter(n=>!n._inline).length, ids: WBAPI.npcs.all().filter(n=>!n._inline).map(n=>n.key) });
      if (subtype==='terrain') return json(res,200,{ type:'terrain', count:Object.keys(WBAPI.worldDb).length, ids: Object.keys(WBAPI.worldDb) });
      if (subtype==='npcdialogue') return json(res,200,{ type:'npcdialogue', count:Object.keys(WBAPI.npcDialogue).length, ids: Object.keys(WBAPI.npcDialogue) });
      return json(res,404,{error:`Unknown type: ${subtype}`,available:['node','quest','monster','npc','terrain','npcdialogue']});
    }

    if (type === 'node') {
      const total = WBAPI.nodes.all().length;
      let list = WBAPI.nodes.all();
      if (nodeQ)      list = list.filter(n => n.id === nodeQ);
      if (actQ)       list = list.filter(n => String(n.act) === String(actQ));
      if (terrain)    list = list.filter(n => n.name === terrain);
      if (q)          list = list.filter(n => (n.label||'').toLowerCase().includes(q.toLowerCase()) || n.id.toLowerCase().includes(q.toLowerCase()));
      if (noCoords)   list = list.filter(n => !WBAPI.nodeCoords[n.id]);
      if (isJunction==='true')  list = list.filter(n => n.junction || n.id.match(/^J\d+$/));
      if (isJunction==='false') list = list.filter(n => !n.junction && !n.id.match(/^J\d+$/));
      if (hasQuests==='true')   list = list.filter(n => (WBAPI._questsByNode[n.id]||[]).length > 0);
      if (hasQuests==='false')  list = list.filter(n => (WBAPI._questsByNode[n.id]||[]).length === 0);

      const acts = {}; list.forEach(n => { acts[n.act] = (acts[n.act]||0)+1; });
      const terrainCounts = {}; list.forEach(n => { terrainCounts[n.name] = (terrainCounts[n.name]||0)+1; });

      if (idsOnly) return json(res,200,{ count:list.length, ids: list.map(n=>n.id) });

      const out = list.map(n => ({
        id: n.id, label: n.label, terrain: n.name, act: n.act,
        coords: WBAPI.nodeCoords[n.id] || null,
        _meta: { quests: (WBAPI._questsByNode[n.id]||[]).length,
                 npcs:   WBAPI.npcs.byNode(n.id).length,
                 hasCoords: !!WBAPI.nodeCoords[n.id],
                 isJunction: !!(n.junction || n.id.match(/^J\d+$/)),
                 canDelete: !WBAPI._questsByNode[n.id]?.length && !WBAPI.npcs.byNode(n.id).length }
      }));

      const allActs = [...new Set(WBAPI.nodes.all().map(n=>n.act).filter(Boolean))].sort((a,b)=>a-b);
      const allTerrains = [...new Set(WBAPI.nodes.all().map(n=>n.name).filter(Boolean))].sort();

      const hintBlock = filters.length ? null : {
        _hint: `Returning all ${total} nodes. Add filters to narrow results:`,
        _filters: [
          {param:'act',        example: allActs[0]||'1',        desc:'Filter by act number'},
          {param:'terrain',    example: allTerrains[0]||'city', desc:'Filter by terrain key'},
          {param:'q',          example:'birka',                 desc:'Search label/id text (case-insensitive)'},
          {param:'no_coords',  example:'true',                  desc:'Only nodes without coordinates set'},
          {param:'has_quests', example:'true',                  desc:'Only nodes that have quests'},
          {param:'junction',   example:'true',                  desc:'Only junction nodes (J* or junction:true)'},
          {param:'ids',        example:'true',                  desc:'Return only array of ID strings'},
          {param:'node',       example:list[0]?.id||'BK',       desc:'Single node by exact ID'},
        ],
        _actCounts: acts,
        _terrainCounts: terrainCounts,
        _examples: [`?act=1`, `?terrain=${allTerrains[0]||'city'}`, `?q=birka`, `?no_coords=true`, `?ids=true`],
      };

      logRow('total', filters.length ? `${total} total → ${out.length} matched (${filters.join(', ')})` : `${out.length} nodes`);
      logRow('by act', Object.entries(acts).sort((a,b)=>+a[0]-+b[0]).map(([a,n])=>`Act${a}×${n}`).join('  '));
      logResponse(method, url.pathname, 200, `${out.length} nodes`);
      return json(res, 200, hintBlock ? [hintBlock, ...out] : out);
    }

    if (type === 'quest') {
      const total = WBAPI.quests.all().length;
      let list = WBAPI.quests.all();
      if (nodeQ)  list = list.filter(q => q.activateNode===nodeQ || q.waypointNode===nodeQ);
      if (qtype)  list = list.filter(q => q.type === qtype);
      if (arc)    list = list.filter(q => q.id.startsWith(arc));
      if (q)      list = list.filter(qu => (qu.title||'').toLowerCase().includes(q.toLowerCase()) || qu.id.toLowerCase().includes(q.toLowerCase()));
      if (actQ)   list = list.filter(qu => { const n=WBAPI.nodeMap[qu.activateNode]; return n && String(n.act)===String(actQ); });
      const npcQ  = url.searchParams.get('npc');
      const hasNpcQ = url.searchParams.get('has_npc');
      if (npcQ)          list = list.filter(qu => qu.npc === npcQ);
      if (hasNpcQ==='true')  list = list.filter(qu => !!qu.npc);
      if (hasNpcQ==='false') list = list.filter(qu => !qu.npc);
      // §EDITOR-03 W8b: 'complete' filters on the UQF completion gate (the old
      // questComplete flag matched nothing — zero quests carry it post-W7d).
      const completeQ = url.searchParams.get('complete');
      if (completeQ==='true')  list = list.filter(qu => !!qu.completion);
      if (completeQ==='false') list = list.filter(qu => !qu.completion);
      const monsterQ = url.searchParams.get('monster');
      if (monsterQ) list = list.filter(qu => qu.monster === monsterQ);

      if (idsOnly) return json(res,200,{ count:list.length, ids: list.map(q=>q.id) });

      const out = list.map(q => ({
        id: q.id, title: q.title, type: q.type,
        activateNode: q.activateNode, waypointNode: q.waypointNode, npc: q.npc,
        _meta: { downstream: WBAPI.quests.chain(q.id).downstream.length,
                 canDelete:  WBAPI.quests.chain(q.id).downstream.length === 0 }
      }));
      const types = {}; out.forEach(q => { types[q.type] = (types[q.type]||0)+1; });
      const allQtypes = [...new Set(WBAPI.quests.all().map(q=>q.type).filter(Boolean))];

      const hintBlock = filters.length ? null : {
        _hint: `Returning all ${total} quests. Add filters to narrow results:`,
        _filters: [
          {param:'node',     example:'BK',                  desc:'Quests at this node (activateNode or waypointNode)'},
          {param:'type',     example:allQtypes[0]||'skill_check', desc:`Quest type. All: ${allQtypes.join(', ')}`},
          {param:'arc',      example:'shk',                 desc:'Quest ID prefix e.g. "shk" → shk6_act1, shk6_act2…'},
          {param:'q',        example:'ring',                desc:'Search title/id text (case-insensitive)'},
          {param:'act',      example:'1',                   desc:'Quests whose activateNode is in this act'},
          {param:'npc',      example:'yael',                desc:'Quests assigned to a specific NPC key'},
          {param:'has_npc',  example:'true',                desc:'true = has NPC, false = no NPC'},
          {param:'complete', example:'true',                desc:'true = has a UQF completion gate'},
          {param:'monster',  example:'wolf',                desc:'Quests referencing a specific monster key'},
          {param:'ids',      example:'true',                desc:'Return only array of ID strings'},
        ],
        _typeCounts: types,
        _examples: [`?node=BK`, `?type=skill_check`, `?arc=shk`, `?has_npc=true`, `?complete=true`, `?ids=true`],
      };

      logRow('total', filters.length ? `${total} total → ${out.length} matched (${filters.join(', ')})` : `${out.length} quests`);
      logRow('by type', Object.entries(types).map(([t,n])=>`${t}×${n}`).join('  '));
      logResponse(method, url.pathname, 200, `${out.length} quests`);
      return json(res, 200, hintBlock ? [hintBlock, ...out] : out);
    }

    if (type === 'monster') {
      const total = WBAPI.monsters.all().length;
      let list = WBAPI.monsters.all();
      if (terrain) list = list.filter(m => m.terrains.includes(terrain));
      if (tier)    list = list.filter(m => m.tier === tier);
      if (q)       list = list.filter(m => (m.name||'').toLowerCase().includes(q.toLowerCase()) || m.key.toLowerCase().includes(q.toLowerCase()));
      const hasDropQ = url.searchParams.get('has_drop');
      if (hasDropQ==='true')  list = list.filter(m => !!WBAPI.monsterDrops?.[m.key]);
      if (hasDropQ==='false') list = list.filter(m => !WBAPI.monsterDrops?.[m.key]);
      const noTerrainQ = url.searchParams.get('no_terrain');
      if (noTerrainQ==='true') list = list.filter(m => m.terrains.length === 0);

      if (idsOnly) return json(res,200,{ count:list.length, ids: list.map(m=>m.key) });

      const out = list.map(m => ({
        key: m.key, name: m.name, tier: m.tier, terrainCount: m.terrains.length,
        terrains: m.terrains,
        _meta: { hasDrops: !!WBAPI.monsterDrops[m.key], canDelete: m.terrains.length === 0 }
      }));
      const tierCounts = {}; out.forEach(m => { tierCounts[m.tier] = (tierCounts[m.tier]||0)+1; });
      const allTerrains = [...new Set(WBAPI.nodes.all().map(n=>n.name).filter(Boolean))].sort();

      const hintBlock = filters.length ? null : {
        _hint: `Returning all ${total} monsters. Add filters to narrow results:`,
        _filters: [
          {param:'terrain',    example:allTerrains[0]||'forest', desc:'Monsters that appear in this terrain'},
          {param:'tier',       example:'easy',                   desc:'trivial | easy | medium | hard | boss'},
          {param:'q',          example:'wolf',                   desc:'Search name/key text'},
          {param:'has_drop',   example:'true',                   desc:'Only monsters with loot drops'},
          {param:'no_terrain', example:'true',                   desc:'Only monsters not assigned to any terrain'},
          {param:'ids',        example:'true',                   desc:'Return only array of key strings'},
        ],
        _tierCounts: tierCounts,
        _examples: [`?terrain=forest`, `?tier=easy`, `?q=wolf`, `?has_drop=true`, `?ids=true`],
      };

      logRow('total', filters.length ? `${total} total → ${out.length} matched (${filters.join(', ')})` : `${out.length} monsters`);
      logResponse(method, url.pathname, 200, `${out.length} monsters`);
      return json(res, 200, hintBlock ? [hintBlock, ...out] : out);
    }

    if (type === 'npc') {
      let list = WBAPI.npcs.all().filter(n => !n._inline);
      if (nodeQ)      list = list.filter(n => n.node === nodeQ);
      if (q)          list = list.filter(n => (n.name||'').toLowerCase().includes(q.toLowerCase()) || (n.key||'').toLowerCase().includes(q.toLowerCase()));
      if (occupation) list = list.filter(n => (n.occupation||'').toLowerCase().includes(occupation.toLowerCase()));
      if (actQ)       list = list.filter(n => { const nd=WBAPI.nodeMap[n.node]; return nd && String(nd.act)===String(actQ); });

      if (idsOnly) return json(res,200,{ count:list.length, ids: list.map(n=>n.key) });

      const out = list.map(n => ({
        key: n.key, name: n.name, node: n.node, occupation: n.occupation,
        nodeLabel: WBAPI.nodeMap[n.node]?.label || null,
        _meta: { questCount: WBAPI._deps.npc(n.key)?.quests?.length||0, canDelete: !WBAPI._deps.npc(n.key)?.quests?.length }
      }));

      const allOccupations = [...new Set(WBAPI.npcs.all().filter(n=>!n._inline&&n.occupation).map(n=>n.occupation))].sort();
      const allNodeIds = [...new Set(out.map(n=>n.node))].sort();

      const hintBlock = filters.length ? null : {
        _hint: `Returning all ${out.length} NPCs. Add filters to narrow results:`,
        _filters: [
          {param:'node',       example:allNodeIds[0]||'LHR', desc:'NPCs at a specific node'},
          {param:'occupation', example:allOccupations[0]||'merchant', desc:'Filter by occupation (substring match)'},
          {param:'q',          example:'guard',               desc:'Search name/key text'},
          {param:'act',        example:'1',                   desc:'NPCs whose node is in this act'},
          {param:'ids',        example:'true',                desc:'Return only array of key strings'},
        ],
        _occupationSample: allOccupations.slice(0,10),
        _examples: [`?node=${allNodeIds[0]||'LHR'}`, `?occupation=${allOccupations[0]||'merchant'}`, `?q=guard`, `?ids=true`],
      };

      logRow('total', `${out.length} NPCs`);
      logResponse(method, url.pathname, 200, `${out.length} npcs`);
      return json(res, 200, hintBlock ? [hintBlock, ...out] : out);
    }

    if (type === 'terrain') {
      let out = Object.entries(WBAPI.worldDb).map(([k,v]) => ({
        key: k, label: v.label || k, icon: v.icon || '',
        monsterCount: (WBAPI._terrainToMonsters[k]||[]).length,
        nodeCount: Object.values(WBAPI.nodeMap).filter(n=>n.name===k).length,
        monsters: (WBAPI._terrainToMonsters[k]||[]).slice(0,5),
      }));
      if (q) out = out.filter(t => t.key.toLowerCase().includes(q.toLowerCase()) || t.label.toLowerCase().includes(q.toLowerCase()));

      if (idsOnly) return json(res,200,{ count:out.length, ids: out.map(t=>t.key) });

      const noMonsters = out.filter(t=>t.monsterCount===0).length;
      const noNodes    = out.filter(t=>t.nodeCount===0).length;

      const hintBlock = filters.length ? null : {
        _hint: `Returning all ${out.length} terrain types. Add filters to narrow results:`,
        _filters: [
          {param:'q',    example:'forest', desc:'Search key/label text'},
          {param:'ids',  example:'true',   desc:'Return only array of key strings'},
        ],
        _allKeys: out.map(t=>t.key),
        _examples: [`?q=forest`, `?ids=true`],
        _stats: { withMonsters: out.length-noMonsters, withoutMonsters: noMonsters, usedByNodes: out.length-noNodes, unusedByNodes: noNodes },
      };

      logRow('total', `${out.length} terrains`);
      logResponse(method, url.pathname, 200, `${out.length} terrains`);
      return json(res, 200, hintBlock ? [hintBlock, ...out] : out);
    }

    // Unknown type — helpful verbose error showing what IS available
    const availableTypes = ['node','quest','monster','npc','terrain','ids'];
    logResponse(method, url.pathname, 404, `unknown list type: ${type}`);
    return json(res, 404, {
      error: `Unknown list type: "${type}". Available types:`,
      available: availableTypes,
      routes: availableTypes.map(t => `/api/list/${t}`),
      hint: `For just IDs: /api/list/ids/{type}`,
      allNodeIds: WBAPI.nodes.all().map(n=>n.id),
      allTerrainKeys: Object.keys(WBAPI.worldDb),
      allQuestTypes: [...new Set(WBAPI.quests.all().map(q=>q.type).filter(Boolean))],
    });
  }

  // ── Admin bulk operations ────────────────────────────────────────────────
  // ── §CELL-14 migration endpoints ─────────────────────────────────────────
  if (parts[0] === 'migrate') {
    // POST /api/migrate/strip-exit-fields — strip dead N/S/E/W/portal/spire from NODE_MAP source.
    //   body: { dryRun?:true, fields?:string[] }   (defaults: dryRun=true, fields=all six)
    // Returns { ok, dryRun, nodesTouched, totalRemoved, perField, sampleNode }.
    if (parts[1] === 'strip-exit-fields' && method === 'POST') {
      let body; try { body = await readBody(req); } catch(_) { body = {}; }
      const dryRun = body?.dryRun !== false;   // dry-run by default — caller must opt in to writes
      const fields = Array.isArray(body?.fields) && body.fields.length
        ? body.fields
        : ['N','S','E','W','SW','portal','spire'];
      const r = WBAPI.stripExitFields(fields, { dryRun });
      if (!r.ok) return json(res, 400, r);
      const summary = `${dryRun ? 'dry-run' : 'strip'}: ${r.totalRemoved} fields across ${r.nodesTouched} nodes`;
      logRow('migrate/strip-exit-fields', summary);
      logResponse(method, url.pathname, 200, summary);
      if (dryRun) return json(res, 200, { ok:true, ...r, fields, hint:'POST with {"dryRun":false} to write' });
      return saveAndRestart(res, 200, { ok:true, ...r, fields });
    }
    return json(res, 404, { error:'unknown migrate operation', available:['strip-exit-fields'] });
  }

  if (parts[0] === 'admin') {
    // POST /api/admin/strip-edges — §CELL-01/§CELL-14: remove N/S/E/W/SW/portal/spire from NODE_MAP source.
    // Now backed by WBAPI.stripExitFields() so the change actually reaches _rawSrc (the in-memory-only
    // version shipped before §CELL-14 was a silent no-op — save() writes _rawSrc, not nodeMap).
    if (parts[1] === 'strip-edges' && method === 'POST') {
      const STRIP = ['N','S','E','W','SW','portal','spire'];
      const r = WBAPI.stripExitFields(STRIP);
      if (!r.ok) return json(res, 500, r);
      logRow('strip-edges', `stripped ${r.totalRemoved} fields from ${r.nodesTouched} nodes`);
      logResponse(method, url.pathname, 200, `stripped ${r.totalRemoved} fields`);
      return saveAndRestart(res, 200, { ok:true, ...r, fields: STRIP });
    }
    // POST /api/admin/delete-junctions — §CELL-05: bulk-delete boilerplate J-nodes
    if (parts[1] === 'delete-junctions' && method === 'POST') {
      let body; try { body = await readBody(req); } catch(e) { body = {}; }
      const dryRun = body?.dryRun !== false;
      const BOILERPLATE_PREFIXES = [
        'Cross-path junction',
        'Diagonal-repair elbow',
        'Geographic crossover junction',
        'Gap-repair junction',
        'A crossroads on the road between',
        'A crossroads between',
        'Signpost says: The road between',
        'Signpost says:',   // §WALK-1: all junction signposts are routing waypoints (e.g. "Signpost says: The X–Y Road.")
        'Highway junction',
        'The road branches here',
        'Road junction',
      ];
      const isBoilerplate = t => !t || t.length < 10 || BOILERPLATE_PREFIXES.some(p => t.startsWith(p));

      const nm = WBAPI.nodeMap;
      const toDelete = [];
      const skipped = [];
      for (const [code, node] of Object.entries(nm)) {
        if (!node.junction) continue;
        if (!isBoilerplate(node.text)) { skipped.push({ code, reason:'real text' }); continue; }
        const deps = WBAPI._deps.node(code);
        if (deps.quests.length || deps.npcs.length) { skipped.push({ code, reason:'has deps' }); continue; }
        toDelete.push(code);
      }

      if (dryRun) {
        logResponse(method, url.pathname, 200, `dry-run: ${toDelete.length} to delete, ${skipped.length} skipped`);
        return json(res, 200, { dryRun:true, toDelete:toDelete.length, skipped:skipped.length, skippedDetails:skipped, hint:'POST with {"dryRun":false} to execute' });
      }

      // Batch-delete from NODE_MAP section in one pass (O(S), not O(N×S))
      const deleteSet = new Set(toDelete);
      const NMS = '// ◆◆◆ WORLDBUILDER:NODE_MAP:START ◆◆◆';
      const NME = '// ◆◆◆ WORLDBUILDER:NODE_MAP:END ◆◆◆';
      const nmStart = WBAPI._rawSrc.indexOf(NMS) + NMS.length;
      const nmEnd   = WBAPI._rawSrc.indexOf(NME);
      if (nmStart < NMS.length || nmEnd < 0) {
        return json(res, 500, { ok:false, error:'NODE_MAP section markers not found' });
      }
      const nmSec = WBAPI._rawSrc.slice(nmStart, nmEnd);

      // Single forward scan — accumulate kept segments between deleted entries
      const entryRe = /^([ \t]*)([A-Z][A-Z0-9]{0,6})\s*:\s*\{/gm;
      const kept = [];
      let last = 0;
      let match;
      while ((match = entryRe.exec(nmSec)) !== null) {
        const code = match[2];
        if (!deleteSet.has(code)) continue;
        const openEnd = match.index + match[0].length;
        let depth = 1, j = openEnd, inStr = null;
        while (j < nmSec.length) {
          const ch = nmSec[j];
          if (inStr) {
            if (ch === '\\' && inStr !== '`') { j += 2; continue; }
            if (ch === inStr) inStr = null;
          } else if (ch === '/' && nmSec[j+1] === '/') {
            while (j < nmSec.length && nmSec[j] !== '\n') j++;
            continue;
          } else {
            if (ch === '"' || ch === "'" || ch === '`') inStr = ch;
            else if (ch === '{') depth++;
            else if (ch === '}') { depth--; if (depth === 0) break; }
          }
          j++;
        }
        let end = j + 1;
        while (end < nmSec.length && nmSec[end] !== '\n') end++;
        if (end < nmSec.length) end++;
        kept.push(nmSec.slice(last, match.index));
        last = end;
      }
      kept.push(nmSec.slice(last));
      const newNmSec = kept.join('');
      WBAPI._rawSrc = WBAPI._rawSrc.slice(0, nmStart) + newNmSec + WBAPI._rawSrc.slice(nmEnd);

      // Batch-delete from NODE_COORDS section (single-line entries)
      const NCS = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆';
      const NCE = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:END ◆◆◆';
      const ncStart = WBAPI._rawSrc.indexOf(NCS) + NCS.length;
      const ncEnd   = WBAPI._rawSrc.indexOf(NCE);
      if (ncStart >= NCS.length && ncEnd >= 0) {
        const ncSec = WBAPI._rawSrc.slice(ncStart, ncEnd);
        const coordRe = new RegExp(`^[ \\t]*(${[...deleteSet].map(c => c.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')})\\s*:\\s*\\{[^\\n]*\\}[,;]?[ \\t]*\\n`, 'gm');
        const newNcSec = ncSec.replace(coordRe, '');
        WBAPI._rawSrc = WBAPI._rawSrc.slice(0, ncStart) + newNcSec + WBAPI._rawSrc.slice(ncEnd);
      }

      // Remove from in-memory maps
      for (const code of toDelete) {
        delete nm[code];
        delete WBAPI.nodeCoords?.[code];
      }

      logRow('delete-junctions', `deleted ${toDelete.length} boilerplate junctions`);
      logResponse(method, url.pathname, 200, `deleted ${toDelete.length} nodes`);
      return saveAndRestart(res, 200, { ok:true, deleted:toDelete.length, skipped:skipped.length, skippedDetails:skipped });
    }

    // POST /api/admin/delete-junction-terrain — §CELL-05b: purge zombie J-stubs (name:junction, junction:false)
    if (parts[1] === 'delete-junction-terrain' && method === 'POST') {
      let body; try { body = await readBody(req); } catch(e) { body = {}; }
      const dryRun = body?.dryRun !== false;
      const nm = WBAPI.nodeMap;
      const toDelete = [];
      for (const [code, node] of Object.entries(nm)) {
        if (node.name === 'junction') toDelete.push(code);
      }
      if (dryRun) {
        return json(res, 200, { dryRun:true, count:toDelete.length, sample:toDelete.slice(0,10) });
      }

      // Batch-delete from NODE_MAP section in _rawSrc (same pattern as delete-junctions)
      const deleteSet = new Set(toDelete);
      const NMS = '// ◆◆◆ WORLDBUILDER:NODE_MAP:START ◆◆◆';
      const NME = '// ◆◆◆ WORLDBUILDER:NODE_MAP:END ◆◆◆';
      const nmStart = WBAPI._rawSrc.indexOf(NMS) + NMS.length;
      const nmEnd   = WBAPI._rawSrc.indexOf(NME);
      if (nmStart < NMS.length || nmEnd < 0)
        return json(res, 500, { ok:false, error:'NODE_MAP section markers not found' });

      const nmSec = WBAPI._rawSrc.slice(nmStart, nmEnd);
      const entryRe = /^([ \t]*)([A-Z][A-Z0-9]{0,6})\s*:\s*\{/gm;
      const kept = [];
      let last = 0, match;
      while ((match = entryRe.exec(nmSec)) !== null) {
        const code = match[2];
        if (!deleteSet.has(code)) continue;
        const openEnd = match.index + match[0].length;
        let depth = 1, j = openEnd, inStr = null;
        while (j < nmSec.length) {
          const ch = nmSec[j];
          if (inStr) {
            if (ch === '\\' && inStr !== '`') { j += 2; continue; }
            if (ch === inStr) inStr = null;
          } else if (ch === '/' && nmSec[j+1] === '/') {
            while (j < nmSec.length && nmSec[j] !== '\n') j++;
            continue;
          } else {
            if (ch === '"' || ch === "'" || ch === '`') inStr = ch;
            else if (ch === '{') depth++;
            else if (ch === '}') { depth--; if (depth === 0) break; }
          }
          j++;
        }
        let end = j + 1;
        while (end < nmSec.length && nmSec[end] !== '\n') end++;
        if (end < nmSec.length) end++;
        kept.push(nmSec.slice(last, match.index));
        last = end;
      }
      kept.push(nmSec.slice(last));
      WBAPI._rawSrc = WBAPI._rawSrc.slice(0, nmStart) + kept.join('') + WBAPI._rawSrc.slice(nmEnd);

      // Batch-delete from NODE_COORDS section
      const NCS = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆';
      const NCE = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:END ◆◆◆';
      const ncStart = WBAPI._rawSrc.indexOf(NCS) + NCS.length;
      const ncEnd   = WBAPI._rawSrc.indexOf(NCE);
      if (ncStart >= NCS.length && ncEnd >= 0) {
        const ncSec = WBAPI._rawSrc.slice(ncStart, ncEnd);
        const coordRe = new RegExp(`^[ \\t]*(${[...deleteSet].map(c => c.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')})\\s*:\\s*\\{[^\\n]*\\}[,;]?[ \\t]*\\n`, 'gm');
        WBAPI._rawSrc = WBAPI._rawSrc.slice(0, ncStart) + ncSec.replace(coordRe, '') + WBAPI._rawSrc.slice(ncEnd);
      }

      // Remove from in-memory maps
      for (const code of toDelete) { delete nm[code]; delete WBAPI.nodeCoords?.[code]; }

      logRow('delete-junction-terrain', `deleted ${toDelete.length} zombie J-stubs`);
      return saveAndRestart(res, 200, { deleted: toDelete.length });
    }

    logResponse(method, url.pathname, 404, `Unknown admin route "${parts[1]}"`);
    return json(res, 404, { error:`Unknown admin route "${parts[1]}". Available: strip-edges, delete-junctions, delete-junction-terrain` });
  }

  // ── §CELL-08: Cell + Grid endpoints ──────────────────────────────────────
  if (parts[0] === 'cell' || parts[0] === 'grid') {
    if (method !== 'GET') {
      logResponse(method, url.pathname, 405, 'cell/grid endpoints are read-only');
      return json(res, 405, { error: 'Cell and grid endpoints are read-only (GET only)' });
    }
    const nm     = WBAPI.nodeMap;
    const coords = WBAPI.nodeCoords;
    const cg     = buildCellGrid(nm, coords);

    if (parts[0] === 'cell') {
      const r = parseInt(parts[1], 10);
      const c = parseInt(parts[2], 10);
      if (isNaN(r) || isNaN(c)) {
        logResponse(method, url.pathname, 400, 'r and c must be integers');
        return json(res, 400, { error: 'Path: /api/cell/:r/:c  —  r and c must be integers' });
      }
      const code = cg[`${r},${c}`];
      if (!code) {
        logResponse(method, url.pathname, 404, `no node at (${r},${c})`);
        return json(res, 404, { ok: false, error: `No node at (${r},${c})` });
      }
      const node = nm[code];
      const exits = {};
      for (let i = 0; i < DIR_NAMES.length; i++) {
        exits[DIR_NAMES[i]] = cg[`${r+MOVES4[i][0]},${c+MOVES4[i][1]}`] || null;
      }

      if (parts[3] === 'neighbors') {
        const neighbors = {};
        for (let i = 0; i < DIR_NAMES.length; i++) {
          const nr = r + MOVES4[i][0];
          const nc = c + MOVES4[i][1];
          const nbCode = cg[`${nr},${nc}`];
          neighbors[DIR_NAMES[i]] = nbCode
            ? { code: nbCode, r: nr, c: nc, terrain: nm[nbCode]?.name || null, label: nm[nbCode]?.label || null, passable: true }
            : null;
        }
        logResponse(method, url.pathname, 200, `cell (${r},${c})=${code} neighbors`);
        return json(res, 200, { r, c, code, neighbors });
      }

      logResponse(method, url.pathname, 200, `cell (${r},${c}) = ${code}`);
      return json(res, 200, {
        r, c, code,
        terrain: node?.name || null,
        label:   node?.label || null,
        act:     node?.act   || null,
        exits,
      });
    }

    // parts[0] === 'grid'
    const sub = parts[1];

    if (sub === 'region') {
      const r1 = parseInt(url.searchParams.get('r1'), 10);
      const c1 = parseInt(url.searchParams.get('c1'), 10);
      const r2 = parseInt(url.searchParams.get('r2'), 10);
      const c2 = parseInt(url.searchParams.get('c2'), 10);
      if ([r1, c1, r2, c2].some(isNaN)) {
        logResponse(method, url.pathname, 400, 'r1,c1,r2,c2 required');
        return json(res, 400, { error: 'Query params required: r1, c1, r2, c2 (integers)', example: '/api/grid/region?r1=0&c1=0&r2=10&c2=10' });
      }
      const minR = Math.min(r1, r2), maxR = Math.max(r1, r2);
      const minC = Math.min(c1, c2), maxC = Math.max(c1, c2);
      if ((maxR - minR + 1) * (maxC - minC + 1) > 10000) {
        logResponse(method, url.pathname, 400, 'region too large (max 10000 cells)');
        return json(res, 400, { error: 'Region too large — max 10 000 cells. Reduce range.' });
      }
      const cells2d = [];
      let nodeCount = 0;
      for (let r = minR; r <= maxR; r++) {
        const row = [];
        for (let c = minC; c <= maxC; c++) {
          const code2 = cg[`${r},${c}`];
          if (code2) {
            const exits2 = {};
            for (let i = 0; i < DIR_NAMES.length; i++)
              exits2[DIR_NAMES[i]] = cg[`${r+MOVES4[i][0]},${c+MOVES4[i][1]}`] || null;
            row.push({ r, c, code: code2, terrain: nm[code2]?.name || null, label: nm[code2]?.label || null, exits: exits2 });
            nodeCount++;
          } else {
            row.push(null);
          }
        }
        cells2d.push(row);
      }
      logResponse(method, url.pathname, 200, `grid/region (${minR},${minC})→(${maxR},${maxC})  ${nodeCount} nodes`);
      return json(res, 200, { r1: minR, c1: minC, r2: maxR, c2: maxC, rows: maxR - minR + 1, cols: maxC - minC + 1, nodeCount, cells: cells2d });
    }

    if (sub === 'heatmap') {
      const cells = gridHeatCells(nm, cg);
      logResponse(method, url.pathname, 200, `grid/heatmap  ${cells.length} cells`);
      return json(res, 200, { count: cells.length, cells });
    }

    if (sub === 'reachability') {
      const hub = url.searchParams.get('hub') || 'LHR';
      if (!nm[hub]) {
        logResponse(method, url.pathname, 400, `hub "${hub}" not in NODE_MAP`);
        return json(res, 400, { error: `hub "${hub}" not in NODE_MAP` });
      }
      const hubCoord = coords[hub];
      if (!hubCoord) {
        logResponse(method, url.pathname, 400, `hub "${hub}" has no coordinates`);
        return json(res, 400, { error: `hub "${hub}" has no coordinates — assign r,c via PUT /api/coords/${hub}` });
      }
      const visited = new Set([hub]);
      const queue   = [hub];
      while (queue.length) {
        const cur     = queue.shift();
        const coord2  = coords[cur]; if (!coord2) continue;
        for (const [dr, dc] of MOVES4) {
          const nb = cg[`${coord2.r+dr},${coord2.c+dc}`];
          if (nb && !visited.has(nb)) { visited.add(nb); queue.push(nb); }
        }
      }
      const all         = Object.keys(nm);
      const reachable   = all.filter(c2 => visited.has(c2));
      const unreachable = all.filter(c2 => !visited.has(c2));
      const pct         = all.length ? Math.round(100 * reachable.length / all.length) : 100;
      logResponse(method, url.pathname, 200, `grid/reachability hub=${hub} ${reachable.length}/${all.length} (${pct}%)`);
      return json(res, 200, {
        hub,
        total:       all.length,
        pct,
        reachable:   { count: reachable.length,   codes: reachable },
        unreachable: { count: unreachable.length,  codes: unreachable },
      });
    }

    logResponse(method, url.pathname, 404, `unknown grid sub-route "${sub}"`);
    return json(res, 404, { error: `Unknown grid sub-route "${sub}"`, available: ['region', 'heatmap', 'reachability'] });
  }

  // ── §CELL-07: Session / MUD endpoints ────────────────────────────────────
  if (parts[0] === 'session') {
    sessionPrune();
    const sub = parts[1]; // start | move | look | who | say | end | events

    // ── Shared look helper ─────────────────────────────────────────────────
    function buildLook(s) {
      const nm     = WBAPI.nodeMap;
      const cg     = getCellGrid();
      const code   = cg[`${s.r},${s.c}`] || null;
      const node   = code ? nm[code] : null;
      const exits  = {};
      for (let i = 0; i < DIR_NAMES.length; i++)
        exits[DIR_NAMES[i]] = cg[`${s.r+MOVES4[i][0]},${s.c+MOVES4[i][1]}`] || null;
      const desc = node
        ? (node.text ? String(node.text).slice(0, 400) : `You are at ${node.label}. Terrain: ${node.name}.`)
        : `You stand at an unmarked crossroads (${s.r},${s.c}).`;
      const players = [];
      for (const [id2, s2] of SESSIONS)
        if (id2 !== s.id && s2.r === s.r && s2.c === s.c)
          // ledgerPid — §MESH-01i slice 2b: the co-present list is the trade
          // target picker, and trades key on the LEDGER pid (durable when the
          // player presented a playerKey), not the presence pid. Remote
          // entries carry theirs too (p8 rides the presence snapshot), so the
          // ⇄ button works across origins — the propose then relays.
          players.push({ id: id2, pid: pidOf(id2), ledgerPid: ledgerPidOf(id2), name: s2.playerName, kind: s2.kind || 'player' });
      players.push(...remotePlayersAt(s.r, s.c));   // §MESH-01c: replicated same-world peers
      // §NAV-01f — the L4 room object (icon/title/sub/prose/exits/signposts/
      // landmarks) from the shared kernel. buildLook is the one look surface,
      // so start/move/look/pos all carry it (audit A5: no per-route drift).
      const room = Rooms.describeCell(getRoomWorld(), { r: s.r, c: s.c });
      return {
        r: s.r, c: s.c,
        node: code ? { code, label: node.label, terrain: node.name, act: node.act } : null,
        desc, exits, players, room,
        chat: chatBacklogAt(s.r, s.c),   // §MESH-01-FU 13: last few chat lines here (join context)
        footprints: footprintsAt(s.r, s.c),   // §MESH-02(j): who passed through here recently
      };
    }

    // ── GET /api/session/who ───────────────────────────────────────────────
    if (sub === 'who' && method === 'GET') {
      const all = [];
      for (const [id2, s] of SESSIONS)
        all.push({ id: id2, pid: pidOf(id2), name: s.playerName, r: s.r, c: s.c, nodeCode: s.nodeCode, state: s.state, kind: s.kind || 'player', seed: s.seed, encounter: s.encounter || null, lastSeen: s.lastSeen });
      // §MESH-01c: read-only replicas of same-world peers' sessions
      const remotes = [];
      const _now = Date.now();
      for (const [oid, rec] of MESH.remote) {
        if (_now - rec.lastSeen > MESH_ORIGIN_TTL) continue;
        for (const [sid, p] of rec.sessions) remotes.push({ id: `${oid.slice(0, 8)}:${sid.slice(0, 8)}`, pid: `${oid.slice(0, 8)}:${sid.slice(0, 8)}`, name: p.name, r: p.r, c: p.c, server: oid.slice(0, 8) });
      }
      logResponse(method, url.pathname, 200, `${all.length} sessions active · ${remotes.length} remote`);
      return json(res, 200, { count: all.length, sessions: all, remotes });
    }

    // ── GET /api/session/chat[?limit=&r=&c=] — §MESH-02(h) chat history ────
    // The whole CHAT_LOG ring (global multi-user history), oldest → newest;
    // optional cell filter. Display-only, like all presence — no session needed.
    if (sub === 'chat' && method === 'GET') {
      const limit = Math.max(1, Math.min(200, parseInt(url.searchParams.get('limit') || '100', 10) || 100));
      const rq = url.searchParams.get('r'), cq = url.searchParams.get('c');
      let lines = CHAT_LOG;
      if (rq !== null && cq !== null) lines = lines.filter(e => e.r === +rq && e.c === +cq);
      lines = lines.slice(-limit);
      logResponse(method, url.pathname, 200, `chat history: ${lines.length} line(s)${rq !== null ? ` @(${rq},${cq})` : ''}`);
      return json(res, 200, { ok: true, count: lines.length, chat: lines });
    }

    // ── GET /api/session/look?sessionId= ──────────────────────────────────
    if (sub === 'look' && method === 'GET') {
      const sessionId = url.searchParams.get('sessionId');
      if (!sessionId || !SESSIONS.has(sessionId)) {
        logResponse(method, url.pathname, 404, 'session not found');
        return json(res, 404, { ok: false, error: 'Session not found. Start one with POST /api/session/start' });
      }
      const s = SESSIONS.get(sessionId);
      s.lastSeen = Date.now();
      const look = buildLook(s);
      logResponse(method, url.pathname, 200, `session look: (${s.r},${s.c}) ${look.node?.code || 'empty'}`);
      return json(res, 200, look);
    }

    // ── GET /api/session/dmkey?pid= — §MESH-03f-FU: a player's message key ─
    if (sub === 'dmkey' && method === 'GET') {
      const pid = url.searchParams.get('pid') || '';
      const k = DM_PID_RE.test(pid) ? dmKeyOf(pid) : null;
      if (!k) {
        logResponse(method, url.pathname, 404, `dmkey: none for ${pid}`);
        return json(res, 404, { ok: false, error: `No message key for ${pid}: the player is not online here or on a gossip peer, or started without one.` });
      }
      logResponse(method, url.pathname, 200, `dmkey: ${pid}`);
      return json(res, 200, { ok: true, ...k });
    }

    // ── GET /api/session/events?sessionId= — SSE stream ───────────────────
    if (sub === 'events' && method === 'GET') {
      const sessionId = url.searchParams.get('sessionId');
      if (!sessionId || !SESSIONS.has(sessionId)) {
        logResponse(method, url.pathname, 404, 'session not found for SSE');
        return json(res, 404, { ok: false, error: 'Session not found. Start one with POST /api/session/start' });
      }
      const s = SESSIONS.get(sessionId);
      // Close any existing SSE connection for this session
      const prev = SSE_CLIENTS.get(sessionId);
      if (prev) { try { prev.end(); } catch {} }

      cors(res);
      res.writeHead(200, {
        'Content-Type':  'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Connection':    'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      SSE_CLIENTS.set(sessionId, res);
      // Initial connected event
      sseSend(res, 'connected', { sessionId, name: s.playerName, r: s.r, c: s.c });
      // Keepalive comment every 15s
      const keepalive = setInterval(() => {
        try { res.write(': keepalive\n\n'); } catch { clearInterval(keepalive); }
      }, 15000);
      req.on('close', () => {
        clearInterval(keepalive);
        SSE_CLIENTS.delete(sessionId);
        log('INFO', `SSE closed for session ${sessionId}`);
      });
      logResponse(method, url.pathname, 200, `SSE stream open for ${s.playerName}`);
      return; // leave response open
    }

    // ── POST endpoints — require body ──────────────────────────────────────
    if (method !== 'POST') {
      logResponse(method, url.pathname, 405, `session/${sub} requires POST`);
      return json(res, 405, { error: `POST required for /api/session/${sub}` });
    }
    let body;
    try { body = await readBody(req); } catch(e) {
      return json(res, 400, { error: 'Invalid JSON' });
    }

    // ── POST /api/session/nonce — §MESH-03a: the challenge a signed start answers
    if (sub === 'nonce') {
      return json(res, 200, { ok: true, nonce: sessionNonceIssue(), serverId: getServerId(), ttlMs: SESSION_NONCE_TTL });
    }

    // ── POST /api/session/start ────────────────────────────────────────────
    if (sub === 'start') {
      const playerName = (body.name || '').trim();
      if (!playerName) {
        logResponse(method, url.pathname, 400, 'session/start: name required');
        return json(res, 400, { ok: false, error: 'body.name required' });
      }
      // §MESH-01i slice 2 (lab report §6.4): an optional persistent playerKey
      // gives this session a DURABLE ledger pid that survives session death —
      // without it, ledger chains key on the session and strand at the TTL.
      let player8 = null, playerPub = null, playerXpub = null, playerXsig = null;
      if (body.pub != null) {
        const proof = playerKeyProve(body);
        if (proof.error) {
          logResponse(method, url.pathname, proof.status, 'session/start: key proof refused');
          return json(res, proof.status, { ok: false, error: proof.error });
        }
        player8 = proof.player8;
        playerPub = proof.pubId;
        if (body.xpub != null) {
          playerXpub = playerXpubId(body.xpub);
          if (!playerXpub || !playerSigVerify(playerPub, `codex-xpub-v1\n${playerXpub}`, body.xsig)) {
            logResponse(method, url.pathname, 400, 'session/start: xpub refused');
            return json(res, 400, { ok: false, error: 'body.xpub must be an X25519 or P-256 public JWK, and body.xsig the player key\'s signature over "codex-xpub-v1\\n<xpubId>".' });
          }
          playerXsig = String(body.xsig);
        }
      } else if (body.playerKey != null && body.playerKey !== '') {
        if (REQUIRE_PLAYER_SIG) {
          logResponse(method, url.pathname, 401, 'session/start: bare playerKey refused');
          return json(res, 401, { ok: false, error: 'this server requires a signed session start (MESH_REQUIRE_PLAYER_SIG): send pub, nonce and sig.' });
        }
        const pk = String(body.playerKey).trim().toLowerCase();
        if (!/^[0-9a-f]{32}$/.test(pk)) {
          logResponse(method, url.pathname, 400, 'session/start: malformed playerKey');
          return json(res, 400, { ok: false, error: 'body.playerKey must be 32 lowercase hex chars (client-generated once, kept in the save file).' });
        }
        const reg = playerKeyRegister(pk);
        if (reg.error) {
          log('WARN', `session/start: ${reg.error}`);
          logResponse(method, url.pathname, reg.status || 409, 'session/start: playerKey refused');
          return json(res, reg.status || 409, { ok: false, error: reg.error });
        }
        player8 = reg.player8;
      }
      const hub      = 'LHR';
      const hubCoord = WBAPI.nodeCoords[hub] || { r: 64, c: 224 };
      const sessionId = crypto.randomBytes(16).toString('hex');
      const hubNode   = WBAPI.nodeMap[hub];
      // §WALK-5 Inc 2: per-session RNG seed. Harness clients may pass body.seed for a
      // reproducible encounter trace; otherwise derive a 32-bit seed from sessionId.
      const seed = (body.seed != null && Number.isFinite(+body.seed))
        ? (+body.seed | 0)
        : (parseInt(sessionId.slice(0, 8), 16) | 0);
      const s = {
        id:         sessionId,
        playerName,
        r:          hubCoord.r,
        c:          hubCoord.c,
        nodeCode:   hub,
        state:      'active',
        lastSeen:   Date.now(),
        seed,                    // §WALK-5 Inc 2
        rngState:   seed,        // mutable RNG stream, advanced per encounter roll
        encounter:  null,        // pending instanced encounter (null = none); hub is a named cell
        player8,                 // §MESH-01i slice 2: durable identity half of the ledger pid (null = keyless)
        playerPub,               // §MESH-03a: the key this session proved; its ledger actions must be signed with it
        playerXpub, playerXsig,  // §MESH-03f-FU: the key private messages to this player are encrypted to
        pvpOff:     body.pvp === 'off' || body.pvpOff === true,   // §MESH-01j: global duel opt-out — unchallengeable
      };
      SESSIONS.set(sessionId, s);
      // §MESH-01a: announce the newcomer to players already at the spawn cell
      // (browser clients immediately re-beacon to their real cell, which then
      // emits the matching player_left from here — the sequence stays consistent).
      const evt = presenceEvt(sessionId, playerName, null, { r: s.r, c: s.c });
      broadcastCell(s.r, s.c, 'player_arrived', { ...evt, node: hub }, sessionId);
      emitMeshEvent('player_arrived', { ...evt, node: hub }, s.r, s.c);
      const look = buildLook(s);
      logRow('session', `${playerName}  ·  id:${sessionId.slice(0,8)}…  ·  spawn:(${s.r},${s.c})=${hub}`);
      logResponse(method, url.pathname, 201, `session started for "${playerName}"`);
      return json(res, 201, { ok: true, sessionId, pid: pidOf(sessionId), ledgerPid: ledgerPidOf(sessionId), name: playerName, ...look,
        _hint: 'Subscribe to GET /api/session/events?sessionId=... for real-time events.' });
    }

    // All remaining POST routes require a valid sessionId
    const sessionId = body.sessionId;
    if (!sessionId || !SESSIONS.has(sessionId)) {
      logResponse(method, url.pathname, 404, 'session not found');
      return json(res, 404, { ok: false, error: 'Session not found or expired. Start one with POST /api/session/start' });
    }
    const s = SESSIONS.get(sessionId);
    s.lastSeen = Date.now();

    // ── POST /api/session/move ─────────────────────────────────────────────
    if (sub === 'move') {
      const dir = (body.dir || '').toUpperCase();
      if (!DIR_NAMES.includes(dir)) {
        logResponse(method, url.pathname, 400, `invalid dir "${dir}"`);
        return json(res, 400, { ok: false, error: `dir must be one of: ${DIR_NAMES.join(', ')}` });
      }
      // §WALK-2: the shared kernel (mover.js) decides bounds/wrap/sea; the server
      // applies the session side effects. This adds the geo-clamp + IMPASSABLE
      // rules the server previously lacked (latent sea-walk bug, lab report §8)
      // and unifies empty-cell movement with the SP client (was 409 before).
      const mres = Mover.move(getMoverWorld(), { r: s.r, c: s.c }, dir);
      if (!mres.ok) {
        const msg = mres.reason === 'sea'
          ? `Sea blocks the way ${dir} from (${s.r},${s.c})`
          : `No path ${dir} from (${s.r},${s.c}) — the world ends here`;
        logResponse(method, url.pathname, 409, msg);
        return json(res, 409, { ok: false, error: msg, reason: mres.reason });
      }
      const prevR = s.r, prevC = s.c;
      const newR  = mres.to.r, newC = mres.to.c;
      const newCode = mres.destCodes[0] || null;   // null = empty (unmarked) cell
      s.r = newR; s.c = newC; s.nodeCode = newCode;
      // §WALK-5 Inc 2: instanced encounter roll (lab report §4.4). Reads/writes ONLY
      // s.* — its own RNG stream — so the encounter is instanced by construction.
      // Empty cell: roll against the kernel's baseRate; named cell: clear any stale
      // pending encounter (you've reached a town). encounter persists across a blocked
      // 409 above (no move happened) since that path returns before reaching here.
      if (mres.encounter.eligible) {
        s.encounter = (seededNext(s) < mres.encounter.baseRate) ? pickMonster(mres.terrain, s) : null;
      } else {
        s.encounter = null;
      }
      // §MESH-01h: a sentry bot stationed on the destination cell suppresses the
      // encounter (its whole point). The RNG stream still advanced above, so the
      // instanced trace stays deterministic — the sentry only voids the result.
      let sentryGuard = null;
      if (s.encounter && (sentryGuard = sentryAt(newR, newC))) s.encounter = null;
      // Broadcast to players now in the same cell (not the mover themselves).
      // NOTE: deliberately no local player_left to the old cell (harness [B]
      // asserts silence there); the mesh still carries it for remote replicas.
      const evt = presenceEvt(sessionId, s.playerName, { r: prevR, c: prevC }, { r: newR, c: newC });
      broadcastCell(newR, newC, 'player_arrived', { ...evt, node: newCode }, sessionId);
      broadcastAll('player_moved', evt, sessionId);
      emitMeshEvent('player_left', evt, prevR, prevC);
      emitMeshEvent('player_arrived', { ...evt, node: newCode }, newR, newC);
      emitMeshEvent('player_moved', evt, newR, newC);
      recordFootprint(pidOf(sessionId), s.playerName, newR, newC);   // §MESH-02(j)
      // §MESH-01j: leaving a duel cell mid-handshake forfeits — checked AFTER
      // the step succeeded, and the step itself is never refused (Free-Movement).
      duelForfeitCheck(sessionId, newR, newC);
      const look = buildLook(s);
      logRow('move', `${s.playerName}  ·  ${dir}  →  (${newR},${newC}) ${newCode || 'empty'}${s.encounter ? '  ⚔ ' + s.encounter.name : ''}`);
      logResponse(method, url.pathname, 200, `session move: ${dir} → ${newCode || 'empty'}${s.encounter ? ' (encounter: ' + s.encounter.name + ')' : ''}`);
      return json(res, 200, { ok: true, dir, ...look, encounter: s.encounter, sentryGuard: sentryGuard ? sentryGuard.playerName : null });
    }

    // ── POST /api/session/pos ──────────────────────────────────────────────
    // §MESH-01a — display-only position beacon for BROWSER clients. The SP game
    // is authoritative for its own movement and rolls its own encounters
    // client-side (_enterEmptyCell); mirroring through session/move would
    // double-roll against the §WALK-5 instanced server roll. pos validates the
    // cell with the same mover world (no ghosts in the ocean), moves the
    // session, broadcasts player_left / player_arrived, and rolls NOTHING —
    // s.encounter is untouched. Response = the standard look (players[] = the
    // co-present list) plus `nearby` (players within the local-map viewport,
    // Δr≤5 / Δc≤8, for minimap dots).
    if (sub === 'pos') {
      if (!Number.isFinite(+body.r) || !Number.isFinite(+body.c)) {
        logResponse(method, url.pathname, 400, 'session/pos: numeric r,c required');
        return json(res, 400, { ok: false, error: 'body.r and body.c (numbers) required' });
      }
      const world = getMoverWorld();
      const ROWS = world.proj.ROWS, COLS = world.proj.COLS;
      const r = +body.r | 0;
      const c = (((+body.c | 0) % COLS) + COLS) % COLS;   // E↔W wrap, same as the kernel
      if (r < 0 || r >= ROWS) {
        logResponse(method, url.pathname, 409, `session/pos: (${body.r},${body.c}) off the band`);
        return json(res, 409, { ok: false, error: `(${body.r},${body.c}) is off the grid`, reason: 'oob' });
      }
      if (world.impassable.has(`${r},${c}`)) {
        logResponse(method, url.pathname, 409, `session/pos: (${r},${c}) is open sea`);
        return json(res, 409, { ok: false, error: `(${r},${c}) is open sea`, reason: 'sea' });
      }
      const prevR = s.r, prevC = s.c;
      const moved = prevR !== r || prevC !== c;
      s.r = r; s.c = c;
      s.nodeCode = (world.cellCodes(r, c) || [])[0] || null;
      if (moved) {
        const evt = presenceEvt(sessionId, s.playerName, { r: prevR, c: prevC }, { r, c });
        broadcastCell(prevR, prevC, 'player_left', evt, sessionId);
        broadcastCell(r, c, 'player_arrived', { ...evt, node: s.nodeCode }, sessionId);
        broadcastAll('player_moved', evt, sessionId);
        emitMeshEvent('player_left', evt, prevR, prevC);
        emitMeshEvent('player_arrived', { ...evt, node: s.nodeCode }, r, c);
        emitMeshEvent('player_moved', evt, r, c);
        recordFootprint(pidOf(sessionId), s.playerName, r, c);   // §MESH-02(j)
        duelForfeitCheck(sessionId, r, c);   // §MESH-01j: walk-off forfeit — after the step, never blocking
      }
      const inView = (pr, pc) => {
        const dcRaw = Math.abs(pc - c);
        return Math.abs(pr - r) <= 5 && Math.min(dcRaw, COLS - dcRaw) <= 8;   // E↔W wrap distance
      };
      // §MESH-01-FU 4: `world` = EVERY other player with coords (local + remote
      // replicas) — seeds the client's worldwide track (world/globe panel dots);
      // `nearby` stays the viewport subset the minimap reads.
      const worldPlayers = [];
      for (const [id2, s2] of SESSIONS)
        if (id2 !== s.id) worldPlayers.push({ pid: pidOf(id2), name: s2.playerName, r: s2.r, c: s2.c, ...(s2.player8 ? { ledgerPid: ledgerPidOf(id2) } : {}) });
      const _mnow = Date.now();   // §MESH-01c: same-world peers' replicated players
      for (const [oid, rec] of MESH.remote) {
        if (_mnow - rec.lastSeen > MESH_ORIGIN_TTL) continue;
        for (const [sid, p] of rec.sessions)
          worldPlayers.push({ pid: `${oid.slice(0, 8)}:${sid.slice(0, 8)}`, name: p.name, r: p.r, c: p.c, server: oid.slice(0, 8),
            ...(p.p8 ? { ledgerPid: `${oid.slice(0, 8)}:${p.p8}` } : {}) });
      }
      const nearby = worldPlayers.filter((p) => inView(p.r, p.c));
      const look = buildLook(s);
      logResponse(method, url.pathname, 200, `session pos: (${r},${c}) ${s.nodeCode || 'empty'}${moved ? '' : ' (unchanged)'}`);
      // §MESH-01-FU 5: pid/name identify the session's OWN player so a client
      // resuming a stored sessionId after reload can restore its identity from
      // the same beacon that validates the id (no separate resume endpoint).
      // ledgerPid — §MESH-01i slice 2b: the resume path restores the trade
      // identity the same way (durable when the session carries a player8).
      return json(res, 200, { ok: true, pid: pidOf(sessionId), ledgerPid: ledgerPidOf(sessionId), name: s.playerName, moved, nearby, world: worldPlayers, ...look });
    }

    // ── POST /api/session/say ──────────────────────────────────────────────
    if (sub === 'say') {
      const msg = (body.msg || body.message || '').trim();
      if (!msg) {
        logResponse(method, url.pathname, 400, 'session/say: msg required');
        return json(res, 400, { ok: false, error: 'body.msg required' });
      }
      if (msg.length > 500) {
        logResponse(method, url.pathname, 400, 'session/say: msg too long (max 500)');
        return json(res, 400, { ok: false, error: 'msg too long — max 500 characters' });
      }
      // §MP-CHAT-GLOBAL: scope selects the delivery channel. 'local' (default) is
      // the original proximity say (co-located cell only). 'world' reaches EVERY
      // connected session live — here (broadcastAll) and across the mesh
      // (chat_world event) — like the display-layer's worldwide player_moved.
      const scope = (body.scope === 'world') ? 'world' : 'local';
      const chatData = { pid: pidOf(sessionId), name: s.playerName, sessionId, msg, r: s.r, c: s.c, scope };
      if (scope === 'world') {
        // Display-only, like all presence. World lines carry NULL coords so they
        // render in the World view (never a cell's proximity backlog) and are
        // tagged scope:'world' for the client's 🌍 badge. excludeId=null → the
        // sender hears their own line back exactly once (client dedupe folds the
        // mesh echo; our own origin's events are never re-ingested locally).
        broadcastAll('chat', { ...chatData, r: null, c: null }, null);
        emitMeshEvent('chat_world', { name: s.playerName, msg, pid: chatData.pid }, s.r, s.c);
        pushChat({ ts: Date.now(), pid: chatData.pid, name: s.playerName, msg, r: null, c: null, scope: 'world' });
      } else {
        // excludeId=null → delivered to EVERY session at this cell, including the
        // sender (their own session is at s.r,s.c). §WALK-5 Inc 3 fix: dropped a
        // redundant second sseSend to the sender that double-delivered the sender's
        // own chat (the harness asserts each co-present session receives it once).
        broadcastCell(s.r, s.c, 'chat', chatData, null);
        emitMeshEvent('chat', { name: s.playerName, msg, r: s.r, c: s.c }, s.r, s.c);
        pushChat({ ts: Date.now(), pid: chatData.pid, name: s.playerName, msg, r: s.r, c: s.c });   // §MESH-01-FU 13
      }
      logRow('say', `${scope === 'world' ? '🌍 ' : ''}${s.playerName}  ·  "${msg.slice(0,60)}"`);
      logResponse(method, url.pathname, 200, `session say (${scope}): "${msg.slice(0,40)}"`);
      const recipientCount = scope === 'world'
        ? SESSIONS.size
        : [...SESSIONS.values()].filter(s2 => s2.r === s.r && s2.c === s.c).length;
      return json(res, 200, { ok: true, scope, broadcast: chatData, recipientCount });
    }

    // ── POST /api/session/dm — §MESH-03f-FU: an end-to-end private message ─
    if (sub === 'dm') {
      if (!s.playerPub) {
        logResponse(method, url.pathname, 401, 'session/dm: keyless session');
        return json(res, 401, { ok: false, error: 'private messages need a session started with a player key (pub, nonce, sig).' });
      }
      const env = body.env;
      if (env && env.from !== ledgerPidOf(sessionId)) {
        logResponse(method, url.pathname, 403, 'session/dm: from is not this session');
        return json(res, 403, { ok: false, error: `env.from must be this session's ledgerPid (${ledgerPidOf(sessionId)})` });
      }
      const bad = dmEnvelopeCheck(env, s.playerPub);
      if (bad) { logResponse(method, url.pathname, bad.status, `session/dm: ${bad.error}`); return json(res, bad.status, { ok: false, error: bad.error }); }
      const data = { env, fromPub: s.playerPub, fromName: s.playerName, server: getServerId().slice(0, 8) };
      const o8 = env.to.split(':')[0];
      if (o8 === getServerId().slice(0, 8)) {
        const n = dmDeliver(env.to, data);
        if (!n) { logResponse(method, url.pathname, 404, 'session/dm: recipient offline'); return json(res, 404, { ok: false, error: `${env.to} is not online; nothing is stored, so send again when they are.` }); }
        logRow('dm', `${env.from} → ${env.to}  ·  ${env.ct.length} ch ciphertext`);
        logResponse(method, url.pathname, 200, `session/dm delivered locally → ${env.to}`);
        return json(res, 200, { ok: true, delivered: n, remote: false });
      }
      const peer = meshAddrForOrigin8(o8);
      if (!peer) {
        logResponse(method, url.pathname, 404, `session/dm: origin ${o8} is not a gossip peer`);
        return json(res, 404, { ok: false, error: `${env.to}'s server (${o8}) is not a gossip peer of this one.` });
      }
      let relayed;
      try {
        const resp = await fetch(`${meshUrl(peer.addr)}/api/mesh/dm`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(signEnvelope({ serverId: getServerId(), addr: meshAdvertise(), env, fromPub: s.playerPub, fromName: s.playerName })),
          signal: AbortSignal.timeout(5000),
        });
        relayed = { status: resp.status, ...(await resp.json().catch(() => ({}))) };
      } catch (e) { relayed = { status: 502, ok: false, error: (e && e.name === 'TimeoutError') ? 'timeout' : (e && e.code) || 'unreachable' }; }
      pushTraffic('out', 'dm', peer.addr, relayed.ok === true, relayed.ok ? `dm → ${env.to}` : `dm refused: ${relayed.error || relayed.reason || relayed.status}`);
      if (relayed.ok !== true) {
        logResponse(method, url.pathname, relayed.status, `session/dm relay refused: ${relayed.error || relayed.reason}`);
        return json(res, relayed.status >= 400 ? relayed.status : 502, { ok: false, error: `The recipient's server refused the message: ${relayed.error || relayed.reason || 'unreachable'}` });
      }
      DM_SEEN.set(env.sig, Date.now() + 2 * DM_TS_WINDOW_MS);
      logRow('dm', `${env.from} → ${env.to} (via ${peer.addr})  ·  ${env.ct.length} ch ciphertext`);
      logResponse(method, url.pathname, 200, `session/dm relayed → ${env.to}`);
      return json(res, 200, { ok: true, delivered: relayed.delivered, remote: true });
    }

    // ── POST /api/session/end ──────────────────────────────────────────────
    if (sub === 'end') {
      SESSIONS.delete(sessionId);
      // §MESH-01c (Inc-a residue): departing players now announce player_left,
      // locally and to the mesh.
      const evt = presenceEvt(sessionId, s.playerName, { r: s.r, c: s.c }, null);
      broadcastCell(s.r, s.c, 'player_left', evt, sessionId);
      broadcastAll('player_moved', evt, sessionId);
      emitMeshEvent('player_left', evt, s.r, s.c);
      emitMeshEvent('player_moved', evt, s.r, s.c);
      const sse = SSE_CLIENTS.get(sessionId);
      if (sse) { try { sse.end(); } catch {} SSE_CLIENTS.delete(sessionId); }
      logRow('ended', `session ${sessionId.slice(0,8)}…  ·  player: ${s.playerName}`);
      logResponse(method, url.pathname, 200, `session ended for "${s.playerName}"`);
      return json(res, 200, { ok: true, ended: sessionId });
    }

    logResponse(method, url.pathname, 404, `unknown session sub-route "${sub}"`);
    return json(res, 404, { error: `Unknown session sub-route "${sub}"`, available: ['start', 'move', 'pos', 'look', 'who', 'say', 'dm', 'dmkey', 'end', 'events'] });
  }

  // ── §MESH-01h: Sentry bot endpoints ───────────────────────────────────────
  // Server-owned bots stationed at a junction. deploy/recall are the single-writer
  // mutations of THIS origin's sentries; list is read-only. A sentry is a SESSION
  // (bot:true) so presence, who, and player_arrived/left carry it for free.
  if (parts[0] === 'sentry') {
    sessionPrune();
    const sub = parts[1]; // deploy | recall | list

    // ── GET /api/sentry/list ───────────────────────────────────────────────
    if (sub === 'list' && method === 'GET') {
      const sentries = [];
      for (const [id, s] of SESSIONS)
        if (s.bot) sentries.push({ sentryId: id, pid: pidOf(id), name: s.playerName, node: s.nodeCode, r: s.r, c: s.c, dailyFee: s.dailyFee, deployedTs: s.deployedTs });
      logResponse(method, url.pathname, 200, `${sentries.length} sentries deployed`);
      return json(res, 200, { count: sentries.length, sentries });
    }

    if (method !== 'POST') {
      logResponse(method, url.pathname, 405, `sentry/${sub} requires POST`);
      return json(res, 405, { error: `POST required for /api/sentry/${sub}` });
    }
    let body;
    try { body = await readBody(req); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }

    // ── POST /api/sentry/deploy  body: {node} | {r,c} ─────────────────────
    // Station a sentry at a junction — either a named node code (`node`) or raw
    // coords (`r,c`) for an unnamed road junction. Rejects an unknown node, an
    // off-grid/sea cell (mover-validated), or a cell already garrisoned.
    if (sub === 'deploy') {
      const world = getMoverWorld();
      const ROWS = world.proj.ROWS, COLS = world.proj.COLS;
      let r, c, node = null;
      if (body.node != null && String(body.node).trim()) {
        node = String(body.node).trim().toUpperCase();
        const coord = WBAPI.nodeCoords[node];
        if (!coord || !WBAPI.nodeMap[node]) {
          logResponse(method, url.pathname, 400, `sentry/deploy: unknown node "${node}"`);
          return json(res, 400, { ok: false, error: `Unknown node "${node}" — deploy at a named junction (its code, e.g. LHR) or pass {r,c}.` });
        }
        r = coord.r; c = coord.c;
      } else if (Number.isFinite(+body.r) && Number.isFinite(+body.c)) {
        r = +body.r | 0;
        c = (((+body.c | 0) % COLS) + COLS) % COLS;   // E↔W wrap, same as the kernel
        if (r < 0 || r >= ROWS) {
          logResponse(method, url.pathname, 409, `sentry/deploy: (${body.r},${body.c}) off the band`);
          return json(res, 409, { ok: false, error: `(${body.r},${body.c}) is off the grid`, reason: 'oob' });
        }
        node = (world.cellCodes(r, c) || [])[0] || null;
      } else {
        logResponse(method, url.pathname, 400, 'sentry/deploy: node or r,c required');
        return json(res, 400, { ok: false, error: 'body.node (code) or body.{r,c} (coords) required' });
      }
      if (world.impassable.has(`${r},${c}`)) {
        logResponse(method, url.pathname, 409, `sentry/deploy: (${r},${c}) is open sea`);
        return json(res, 409, { ok: false, error: `(${r},${c}) is open sea — cannot garrison.`, reason: 'sea' });
      }
      if (sentryAt(r, c)) {
        logResponse(method, url.pathname, 409, `sentry/deploy: (${r},${c}) already garrisoned`);
        return json(res, 409, { ok: false, error: `A sentry already guards ${node || `(${r},${c})`}.`, reason: 'occupied' });
      }
      const sentryId = crypto.randomBytes(16).toString('hex');
      const name = (String(body.name || '').trim() || `Sentry@${node || `${r},${c}`}`).slice(0, 60);
      const dailyFee = Number.isFinite(+body.dailyFee) ? Math.max(0, +body.dailyFee | 0) : SENTRY_DEFAULTS.dailyFee;
      const s = {
        id: sentryId, playerName: name, kind: 'sentry', bot: true,
        r, c, nodeCode: node, state: 'active',
        lastSeen: Date.now(), deployedTs: Date.now(), dailyFee,
        seed: 0, rngState: 0, encounter: null,
      };
      SESSIONS.set(sentryId, s);
      // Ride the mesh: announce the newcomer to players already at the cell.
      const evt = presenceEvt(sentryId, name, null, { r, c });
      broadcastCell(r, c, 'player_arrived', { ...evt, node, kind: 'sentry' }, sentryId);
      broadcastAll('player_moved', { ...evt, kind: 'sentry' }, sentryId);
      emitMeshEvent('player_arrived', { ...evt, node, kind: 'sentry' }, r, c);
      logRow('sentry', `deploy ${name}  ·  id:${sentryId.slice(0,8)}…  ·  ${node || `(${r},${c})`}  ·  ${dailyFee}g/day`);
      logResponse(method, url.pathname, 201, `sentry deployed at ${node || `(${r},${c})`}`);
      return json(res, 201, { ok: true, sentryId, pid: pidOf(sentryId), name, node, r, c, dailyFee });
    }

    // ── POST /api/sentry/recall  body: {sentryId} ──────────────────────────
    if (sub === 'recall') {
      const sentryId = body.sentryId;
      const s = sentryId && SESSIONS.get(sentryId);
      if (!s || !s.bot) {
        logResponse(method, url.pathname, 404, 'sentry/recall: not found');
        return json(res, 404, { ok: false, error: 'Sentry not found (already recalled or bad id).' });
      }
      SESSIONS.delete(sentryId);
      const evt = presenceEvt(sentryId, s.playerName, { r: s.r, c: s.c }, null);
      broadcastCell(s.r, s.c, 'player_left', { ...evt, kind: 'sentry' }, sentryId);
      broadcastAll('player_moved', { ...evt, kind: 'sentry' }, sentryId);
      emitMeshEvent('player_left', { ...evt, kind: 'sentry' }, s.r, s.c);
      logRow('sentry', `recall ${s.playerName}  ·  id:${sentryId.slice(0,8)}…  ·  ${s.nodeCode}`);
      logResponse(method, url.pathname, 200, `sentry recalled from ${s.nodeCode}`);
      return json(res, 200, { ok: true, recalled: sentryId, node: s.nodeCode });
    }

    logResponse(method, url.pathname, 404, `unknown sentry sub-route "${sub}"`);
    return json(res, 404, { error: `Unknown sentry sub-route "${sub}"`, available: ['deploy', 'recall', 'list'] });
  }

  // ── §MESH-01i: No-dupe economy ledger (single-server mint+trade slice) ────
  // Design: mesh lab report §6.1–6.2. Mint stamps `mintId = [serverId, seq]`
  // onto an item at acquisition-while-connected — only minted items are
  // tradeable (bytes without lineage are worthless in trade, the Diablo-dupe
  // fix). Ownership + double-spend fork-choice are pure functions of the
  // merged chains (ledgerResolve). Single-player/offline items simply carry no
  // mintId and stay local-only.
  if (parts[0] === 'ledger') {
    sessionPrune();
    const sub = parts[1]; // status | chain | owner | mint | ingest

    // ── GET /api/ledger/status ─────────────────────────────────────────────
    if (sub === 'held' && method === 'GET') {
      const held = ledgerHeldList();
      logResponse(method, url.pathname, 200, `ledger: ${held.length} held`);
      return json(res, 200, { ok: true, held });
    }
    if (sub === 'status' && method === 'GET') {
      ledgerLoad();
      const players = new Set();
      for (const e of LEDGER.events) for (const pid of Object.keys(e.chain || {})) players.add(pid);
      const { voided } = ledgerResolve();
      logResponse(method, url.pathname, 200, `ledger: ${LEDGER.events.length} events · seq ${LEDGER.seq}`);
      return json(res, 200, {
        ok: true, serverId: getServerId(), seq: LEDGER.seq, events: LEDGER.events.length,
        players: players.size, keyedPlayers: (playerKeysLoad(), PLAYER_KEYS.map.size),
        origins: Object.fromEntries(LEDGER.vv), voided: voided.size, held: (ledgerHeldLoad(), LEDGER_HELD.byHash.size),
        dir: LEDGER_DIR, pendingTrades: (tradePrune(), TRADES.size),
      });
    }

    // ── GET /api/ledger/chain?pid= — one player's hash chain (or the full log) ─
    if (sub === 'chain' && method === 'GET') {
      ledgerLoad();
      const pid = url.searchParams.get('pid');
      const events = pid ? LEDGER.events.filter((e) => e.chain && e.chain[pid]) : LEDGER.events;
      logResponse(method, url.pathname, 200, `ledger chain: ${events.length} events${pid ? ` for ${pid}` : ''}`);
      return json(res, 200, { ok: true, pid: pid || null, count: events.length, events });
    }

    // ── GET /api/ledger/owner?mintId=<origin>:<seq> — ownership resolution ─
    if (sub === 'owner' && method === 'GET') {
      const key = mintKeyOf(url.searchParams.get('mintId'));
      const { owners, voided } = ledgerResolve();
      const rec = owners.get(key) || null;
      logResponse(method, url.pathname, 200, `owner(${key}) = ${rec ? rec.owner : 'unminted'}`);
      return json(res, 200, {
        ok: true, mintId: key, minted: !!rec,
        owner: rec ? rec.owner : null, hops: rec ? rec.hops : 0,
        tipHash: rec ? rec.tipHash : null, item: rec ? rec.item : null,
        voided: [...voided],
      });
    }

    // ── GET /api/ledger/owned?pid= — every item a pid currently owns ───────
    // §MESH-01i slice 2b: the trade UI's read surface — lists a counterparty's
    // tradeable items (and resolves item names for received transfers) without
    // the client re-implementing ledgerResolve. Same pure verdict as /owner.
    if (sub === 'owned' && method === 'GET') {
      const pid = url.searchParams.get('pid');
      if (!pid) {
        logResponse(method, url.pathname, 400, 'ledger/owned: pid required');
        return json(res, 400, { ok: false, error: '?pid=<origin8:player8> required' });
      }
      const { owners } = ledgerResolve();
      const items = [];
      for (const [key, rec] of owners)
        if (rec.owner === pid)
          items.push({ mintId: key.split(':').map((v, i) => i ? +v : v), mintKey: key, item: rec.item, tipHash: rec.tipHash });
      logResponse(method, url.pathname, 200, `ledger owned(${pid}) = ${items.length} item(s)`);
      return json(res, 200, { ok: true, pid, count: items.length, items });
    }

    if (method !== 'POST') {
      logResponse(method, url.pathname, 405, `ledger/${sub} requires POST`);
      return json(res, 405, { error: `POST required for /api/ledger/${sub}` });
    }
    // sync + ingest are the server↔server (unauthenticated) subs — token-bucket
    // them before the parse; mint stays client-facing (session-bound already).
    if ((sub === 'sync' || sub === 'ingest') && !meshRateAllows(req.socket.remoteAddress)) {
      logResponse(method, url.pathname, 429, `ledger/${sub}: rate limited`);
      return json(res, 429, { ok: false, reason: 'rate' });
    }
    let body;
    try { body = await readBody(req); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
    const actErr = playerActionCheck(`${parts[0]}/${sub}`, body);
    if (actErr) { logResponse(method, url.pathname, actErr.status, `${parts[0]}/${sub}: ${actErr.error}`); return json(res, actErr.status, { ok: false, error: actErr.error, reason: 'action-sig' }); }

    // ── POST /api/ledger/mint  body: {sessionId, item:{key,name,qty}} ──────
    // Server-side minting for a live session's acquisition. The response event
    // carries the mintId the client stamps onto its S_story item.
    if (sub === 'mint') {
      const s = body.sessionId && SESSIONS.get(body.sessionId);
      if (!s || s.bot) {
        logResponse(method, url.pathname, 404, 'ledger/mint: session not found');
        return json(res, 404, { ok: false, error: 'Live player session required to mint (POST /api/session/start).' });
      }
      const it = body.item || {};
      const item = { key: String(it.key || '').trim(), name: String(it.name || '').trim(), qty: Math.max(1, +it.qty | 0 || 1) };
      if (!item.key || !item.name) {
        logResponse(method, url.pathname, 400, 'ledger/mint: item.key + item.name required');
        return json(res, 400, { ok: false, error: 'body.item {key, name[, qty]} required' });
      }
      s.lastSeen = Date.now();
      const pid = ledgerPidOf(body.sessionId);   // durable when the session presented a playerKey (§6.4)
      const deps = ledgerDepsOf('mint', { item });
      const mintBody = { player: pid, item, ...(deps.length && body.quest ? { cite: { quest: String(body.quest) } } : {}) };
      const unearned = ledgerMintCiteError({ kind: 'mint', id: [getServerId(), 0], hash: null, body: { ...mintBody, deps } });
      if (unearned) {
        logResponse(method, url.pathname, 409, `ledger/mint: ${item.key} ${unearned}`);
        return json(res, 409, { ok: false, reason: unearned, deps,
          error: `${item.key} is granted only by a quest in pack ${deps.join(', ')}: mint it with body.quest naming that quest, at most what its reward grants per player (${unearned}).` });
      }
      const evt = ledgerEvent('mint', [pid], mintBody);
      logRow('ledger', `mint ${item.name} ×${item.qty}  ·  ${mintKeyOf(evt.body.mintId).slice(0, 12)}…  ·  → ${pid}`);
      logResponse(method, url.pathname, 201, `minted ${item.key} → ${pid}`);
      return json(res, 201, { ok: true, mintId: evt.body.mintId, mintKey: mintKeyOf(evt.body.mintId), event: evt });
    }

    // Both halves of ledger anti-entropy take the same gate as presence gossip: a server
    // that may not pull from this ledger may not push into it either (§DX-02mp).
    if (sub === 'sync' || sub === 'ingest') {
      const m = getManifest();
      const ip = req.socket.remoteAddress;
      const from = (body && body.addr) || ip;
      if (!meshCompatible(body, m)) {
        pushTraffic('in', 'ledger', from, false, `${sub} refused: incompatible (${body && body.engineVer}/${String(body && (body.universeHash || body.worldHash)).slice(0, 8)})`);
        logResponse(method, url.pathname, 409, `ledger/${sub}: incompatible`);
        return json(res, 409, { ok: false, reason: 'incompatible', want: { proto: m.proto, engineVer: m.engineVer, universeHash: m.universeHash } });
      }
      if (!body.serverId || body.serverId === getServerId()) {
        logResponse(method, url.pathname, 400, `ledger/${sub}: bad serverId`);
        return json(res, 400, { ok: false, reason: 'bad-serverId' });
      }
      if (!aclAllows({ serverId: body.serverId, ip, worldHash: body.worldHash, universeHash: body.universeHash })) {
        pushTraffic('in', 'ledger', from, false, `${sub} refused: ACL (${String(body.serverId).slice(0, 8)})`);
        logResponse(method, url.pathname, 403, `ledger/${sub}: ACL`);
        return json(res, 403, { ok: false, reason: 'acl' });
      }
    }

    // ── POST /api/ledger/ingest  body: {serverId, proto, engineVer, worldHash, universeHash, addr?, events:[…]} — the gossip receive path ─
    // Validated foreign events (shape, hash recompute, per-origin HMAC self-
    // consistency), deduped by hash + version vector, persisted per origin.
    // The parallel gossip CHANNEL (push/anti-entropy) is the cross-mesh rung;
    // this endpoint is its ingest half, and lets the harness exercise the
    // dupe-void fork-choice with a doctored origin today.
    if (sub === 'ingest') {
      const { accepted, dup, held, rejected } = ledgerIngestEvents(body.events);
      const from = body.addr || req.socket.remoteAddress;
      pushTraffic('in', 'ledger', from, true, `ingested ${accepted} ev · ${dup} dup · ${held} held · ${rejected.length} rejected · ${String(body.serverId).slice(0, 8)}`);
      logResponse(method, url.pathname, 200, `ledger ingest: ${accepted} accepted · ${dup} dup · ${held} held · ${rejected.length} rejected`);
      return json(res, 200, { ok: true, accepted, dup, held, rejected });
    }

    // ── POST /api/ledger/sync  body: {serverId, proto, engineVer, worldHash, addr?, vv} ─
    // The anti-entropy PULL half of the parallel durable gossip channel: the
    // caller sends its ledger version vector and receives every event it lacks
    // (per-origin seq order, capped per response — the next round continues).
    // Gated above with ingest; no TTL, no age cap.
    if (sub === 'sync') {
      const ip = req.socket.remoteAddress;
      const from = (body && body.addr) || ip;
      const { events, truncated } = ledgerEventsSince(body.vv);
      if (events.length) pushTraffic('in', 'ledger', from, true, `sync: served ${events.length} ev${truncated ? ' (more queued)' : ''} · ${String(body.serverId).slice(0, 8)}`);
      logResponse(method, url.pathname, 200, `ledger sync: served ${events.length} event(s)${truncated ? ' (truncated)' : ''}`);
      return json(res, 200, { ok: true, serverId: getServerId(), vv: ledgerVVObj(), events, truncated });
    }

    logResponse(method, url.pathname, 404, `unknown ledger sub-route "${sub}"`);
    return json(res, 404, { error: `Unknown ledger sub-route "${sub}"`, available: ['status', 'chain', 'owner', 'mint', 'ingest', 'sync'] });
  }

  // ── §MESH-01i: Trade handshake — two-phase, ONE co-signed event on accept ─
  // propose/cancel are ephemeral (no event); accept validates ownership of
  // every transfer, then appends a single dual-chain trade event (both
  // players' {height,prevHash} linkage) and gossips it. Same-origin parties:
  // one origin sig covers the event. CROSS-ORIGIN parties (the last rung):
  // the proposer's origin relays the offer to the counterparty's origin
  // (/api/trade/relay op:propose — that server hosts their session + SSE),
  // the accept relays back (op:accept), and the PROPOSER'S ORIGIN authors the
  // one event co-signed by both origins. Every relay leg carries the caller's
  // ledger vv and both sides pull-before-validate, so a propose right after a
  // fresh mint never races replication.
  if (parts[0] === 'trade') {
    sessionPrune();
    tradePrune();
    const sub = parts[1]; // propose | accept | cancel | list

    // ── GET /api/trade/list?pid= — pending proposals (debug / client poll) ──
    if (sub === 'list' && method === 'GET') {
      const pid = url.searchParams.get('pid');
      const trades = [...TRADES.entries()]
        .filter(([, t]) => !pid || t.from === pid || t.to === pid)
        .map(([tradeId, t]) => ({ tradeId, ...t }));
      logResponse(method, url.pathname, 200, `${trades.length} pending trades`);
      return json(res, 200, { ok: true, count: trades.length, trades });
    }

    if (method !== 'POST') {
      logResponse(method, url.pathname, 405, `trade/${sub} requires POST`);
      return json(res, 405, { error: `POST required for /api/trade/${sub}` });
    }
    // relay is the server↔server (unauthenticated) sub — token-bucket it before
    // the parse; propose/accept/cancel stay client-facing (session-bound already).
    if (sub === 'relay' && !meshRateAllows(req.socket.remoteAddress)) {
      logResponse(method, url.pathname, 429, 'trade/relay: rate limited');
      return json(res, 429, { ok: false, reason: 'rate' });
    }
    let body;
    try { body = await readBody(req); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
    const actErr = playerActionCheck(`${parts[0]}/${sub}`, body);
    if (actErr) { logResponse(method, url.pathname, actErr.status, `${parts[0]}/${sub}: ${actErr.error}`); return json(res, actErr.status, { ok: false, error: actErr.error, reason: 'action-sig' }); }

    // Shared ownership check: every given/wanted mintId must be minted, and
    // currently resolve to the expected owner. Returns an error string or null.
    function checkOwnership(mintIds, expectedOwner, owners) {
      for (const raw of mintIds) {
        const key = mintKeyOf(raw);
        const rec = owners.get(key);
        if (!rec) return `item ${key} has no mint lineage (unminted items are untradeable)`;
        if (rec.owner !== expectedOwner) return `item ${key} is not owned by ${expectedOwner} (owner: ${rec.owner})`;
      }
      return null;
    }

    // ── POST /api/trade/propose  body: {sessionId, to, give:[mintId…], want:[mintId…]} ─
    if (sub === 'propose') {
      const s = body.sessionId && SESSIONS.get(body.sessionId);
      if (!s || s.bot) {
        logResponse(method, url.pathname, 404, 'trade/propose: session not found');
        return json(res, 404, { ok: false, error: 'Live player session required to propose (body.sessionId).' });
      }
      s.lastSeen = Date.now();
      const from = ledgerPidOf(body.sessionId);   // durable when the session presented a playerKey (§6.4)
      const to = String(body.to || '').trim();
      const give = Array.isArray(body.give) ? body.give.map(mintKeyOf) : [];
      const want = Array.isArray(body.want) ? body.want.map(mintKeyOf) : [];
      if (!to || to === from) {
        logResponse(method, url.pathname, 400, 'trade/propose: bad counterparty');
        return json(res, 400, { ok: false, error: 'body.to (counterparty pid) required, and you cannot trade with yourself.' });
      }
      if (!give.length && !want.length) {
        logResponse(method, url.pathname, 400, 'trade/propose: empty trade');
        return json(res, 400, { ok: false, error: 'body.give and/or body.want (mintId lists) required.' });
      }
      // §MESH-01i cross-origin: the counterparty lives on another origin.
      // Resolve their server FIRST and pull its ledger frontier, so a mint
      // made there seconds ago is visible to the ownership verdict below;
      // then relay the offer to THEIR server (it hosts their session + SSE)
      // and remember the peer so accept/cancel route back. Their side
      // re-validates ownership on its own replica before listing the offer.
      const toO8 = to.split(':')[0];
      const crossOrigin = to.includes(':') && toO8 !== getServerId().slice(0, 8);
      let peer = null;
      if (crossOrigin) {
        peer = meshAddrForOrigin8(toO8);
        if (!peer) {
          logResponse(method, url.pathname, 502, `trade/propose: origin ${toO8} not dialable`);
          return json(res, 502, { ok: false, error: `The counterparty's server (origin ${toO8}) is not a known dialable mesh peer — trades need both servers reachable.`, reason: 'peer-unreachable' });
        }
        await ledgerPullFrom(peer.addr).catch(() => {});
      }
      const { owners } = ledgerResolve();
      const bad = checkOwnership(give, from, owners) || checkOwnership(want, to, owners);
      if (bad) {
        logResponse(method, url.pathname, 409, `trade/propose refused: ${bad}`);
        return json(res, 409, { ok: false, error: bad, reason: 'provenance' });
      }
      const tradeId = crypto.randomBytes(16).toString('hex');
      if (crossOrigin) {
        const m = getManifest();
        let relayed = null;
        try {
          const resp = await fetch(`${meshUrl(peer.addr)}/api/trade/relay`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ op: 'propose', serverId: getServerId(), proto: m.proto, engineVer: m.engineVer,
              worldHash: m.worldHash, universeHash: m.universeHash, addr: meshAdvertise(), vv: ledgerVVObj(),
              tradeId, from, to, give, want, ttlMs: TRADE_TTL }),
            signal: AbortSignal.timeout(5000),
          });
          relayed = await resp.json().catch(() => ({}));
        } catch (e) { relayed = { ok: false, error: (e && e.name === 'TimeoutError') ? 'timeout' : (e && e.code) || 'unreachable' }; }
        if (!relayed || relayed.ok !== true) {
          pushTraffic('out', 'trade', peer.addr, false, `propose relay refused: ${relayed && (relayed.error || relayed.reason) || '?'}`);
          logResponse(method, url.pathname, 502, `trade/propose relay refused: ${relayed && (relayed.error || relayed.reason)}`);
          return json(res, 502, { ok: false, error: `The counterparty's server refused the proposal: ${relayed && (relayed.error || relayed.reason) || 'unreachable'}`, reason: relayed && relayed.reason || 'relay-failed' });
        }
        TRADES.set(tradeId, { from, to, give, want, expires: Date.now() + TRADE_TTL,
          remote: { originId: peer.serverId, addr: peer.addr, role: 'proposer' } });
        pushTraffic('out', 'trade', peer.addr, true, `propose ${tradeId.slice(0, 8)}… relayed → ${to}`);
        logRow('trade', `propose ${tradeId.slice(0, 8)}…  ·  ${from} → ${to} (cross-origin via ${peer.addr})  ·  give ${give.length} / want ${want.length}`);
        logResponse(method, url.pathname, 201, `cross-origin trade proposed ${from} → ${to}`);
        return json(res, 201, { ok: true, tradeId, from, to, give, want, ttlMs: TRADE_TTL, remote: true });
      }
      TRADES.set(tradeId, { from, to, give, want, expires: Date.now() + TRADE_TTL });
      ledgerNotifyPid(to, 'trade_proposed', { tradeId, from, to, give, want, ttlMs: TRADE_TTL });
      logRow('trade', `propose ${tradeId.slice(0, 8)}…  ·  ${from} → ${to}  ·  give ${give.length} / want ${want.length}`);
      logResponse(method, url.pathname, 201, `trade proposed ${from} → ${to}`);
      return json(res, 201, { ok: true, tradeId, from, to, give, want, ttlMs: TRADE_TTL });
    }

    // ── POST /api/trade/accept  body: {tradeId, sessionId} — by the counterparty ─
    if (sub === 'accept') {
      const t = body.tradeId && TRADES.get(body.tradeId);
      if (!t) {
        logResponse(method, url.pathname, 404, 'trade/accept: not found');
        return json(res, 404, { ok: false, error: 'Trade not found (expired, cancelled, or bad tradeId).' });
      }
      const s = body.sessionId && SESSIONS.get(body.sessionId);
      if (!s || s.bot || ledgerPidOf(body.sessionId) !== t.to) {
        logResponse(method, url.pathname, 403, 'trade/accept: not the counterparty');
        return json(res, 403, { ok: false, error: 'Only the proposed counterparty session may accept this trade.' });
      }
      s.lastSeen = Date.now();
      // §MESH-01i cross-origin: we host the COUNTERPARTY of an offer relayed
      // in from the proposer's origin. That origin authors the one co-signed
      // event — relay the accept back (with our ledger frontier, so it can
      // pull anything we hold that it hasn't replicated yet), then ingest the
      // returned event. The ingest hook fires trade_completed to our party;
      // if the reply is lost after the event was authored, durable gossip
      // back-fills it and the same hook still fires exactly once.
      if (t.remote && t.remote.role === 'acceptor') {
        const m = getManifest();
        let data = null;
        try {
          const resp = await fetch(`${meshUrl(t.remote.addr)}/api/trade/relay`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ op: 'accept', serverId: getServerId(), proto: m.proto, engineVer: m.engineVer,
              worldHash: m.worldHash, universeHash: m.universeHash, addr: meshAdvertise(), vv: ledgerVVObj(),
              tradeId: body.tradeId, by: t.to,
              assent: { pub: getServerKey().pub, sig: signCanonical(tradeTerms(body.tradeId, t.from, t.to, t.give, t.want)) } }),
            signal: AbortSignal.timeout(8000),
          });
          data = await resp.json().catch(() => ({}));
        } catch (e) { data = { ok: false, error: (e && e.name === 'TimeoutError') ? 'timeout' : (e && e.code) || 'unreachable' }; }
        if (!data || data.ok !== true || !data.event) {
          // Provenance rejections are final (the proposer origin dropped the
          // trade); transport failures keep the offer pending until TTL.
          if (data && data.reason === 'provenance') TRADES.delete(body.tradeId);
          pushTraffic('out', 'trade', t.remote.addr, false, `accept relay failed: ${data && (data.error || data.reason) || '?'}`);
          logResponse(method, url.pathname, 502, `trade/accept relay failed: ${data && (data.error || data.reason)}`);
          return json(res, 502, { ok: false, error: `The proposer's server did not confirm the trade: ${data && (data.error || data.reason) || 'unreachable'}`, reason: data && data.reason || 'relay-failed' });
        }
        const ing = ledgerIngestEvents([data.event]);   // fires trade_completed to our local party
        if (ing.accepted !== 1 && !ing.dup && !ing.held) {
          pushTraffic('out', 'trade', t.remote.addr, false, `co-signed event failed validation: ${JSON.stringify(ing.rejected)}`);
          logResponse(method, url.pathname, 502, 'trade/accept: returned event failed validation');
          return json(res, 502, { ok: false, error: 'The proposer\'s server returned an event that failed validation — trade not applied here.', reason: 'bad-event' });
        }
        TRADES.delete(body.tradeId);
        pushTraffic('out', 'trade', t.remote.addr, true, `accept ${body.tradeId.slice(0, 8)}… ⇄ co-signed evt ${String(data.event.hash).slice(0, 12)}…`);
        logRow('trade', `accept ${body.tradeId.slice(0, 8)}… (cross-origin)  ·  evt ${String(data.event.hash).slice(0, 12)}…`);
        logResponse(method, url.pathname, 201, 'cross-origin trade accepted');
        return json(res, 201, { ok: true, tradeId: body.tradeId, event: data.event, ...(ing.held ? { held: ledgerMissingDeps(data.event) } : {}) });
      }
      // Re-validate ownership AT ACCEPT (it may have moved since propose),
      // and capture each item's current owning-event hash as priorEventHash.
      const { owners } = ledgerResolve();
      const bad = checkOwnership(t.give, t.from, owners) || checkOwnership(t.want, t.to, owners);
      if (bad) {
        TRADES.delete(body.tradeId);
        logResponse(method, url.pathname, 409, `trade/accept refused: ${bad}`);
        return json(res, 409, { ok: false, error: bad, reason: 'provenance' });
      }
      const transfers = [
        ...t.give.map((key) => ({ mintId: key.split(':').map((v, i) => i ? +v : v), from: t.from, to: t.to, priorEventHash: owners.get(key).tipHash })),
        ...t.want.map((key) => ({ mintId: key.split(':').map((v, i) => i ? +v : v), from: t.to, to: t.from, priorEventHash: owners.get(key).tipHash })),
      ];
      const evt = ledgerEvent('trade', [t.from, t.to], { tradeId: body.tradeId, parties: [t.from, t.to], transfers });
      TRADES.delete(body.tradeId);
      ledgerNotifyPid(t.from, 'trade_completed', { tradeId: body.tradeId, event: evt });
      ledgerNotifyPid(t.to, 'trade_completed', { tradeId: body.tradeId, event: evt });
      logRow('trade', `accept ${body.tradeId.slice(0, 8)}…  ·  ${transfers.length} transfer(s)  ·  evt ${evt.hash.slice(0, 12)}…`);
      logResponse(method, url.pathname, 201, `trade accepted: ${transfers.length} transfer(s)`);
      return json(res, 201, { ok: true, tradeId: body.tradeId, event: evt });
    }

    // ── POST /api/trade/cancel  body: {tradeId} — drop the proposal, no event ─
    if (sub === 'cancel') {
      const t = body.tradeId && TRADES.get(body.tradeId);
      if (!t) {
        logResponse(method, url.pathname, 404, 'trade/cancel: not found');
        return json(res, 404, { ok: false, error: 'Trade not found (expired, already cancelled, or bad tradeId).' });
      }
      TRADES.delete(body.tradeId);
      // §MESH-01i cross-origin: tell the other origin so ITS pending copy and
      // party notification go too (best-effort — TTL expiry is the backstop).
      if (t.remote && t.remote.addr) {
        const m = getManifest();
        fetch(`${meshUrl(t.remote.addr)}/api/trade/relay`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ op: 'cancel', serverId: getServerId(), proto: m.proto, engineVer: m.engineVer,
            worldHash: m.worldHash, universeHash: m.universeHash, addr: meshAdvertise(), tradeId: body.tradeId }),
          signal: AbortSignal.timeout(3000),
        }).catch(() => {});
      }
      ledgerNotifyPid(t.from, 'trade_cancelled', { tradeId: body.tradeId });
      ledgerNotifyPid(t.to, 'trade_cancelled', { tradeId: body.tradeId });
      logResponse(method, url.pathname, 200, `trade cancelled`);
      return json(res, 200, { ok: true, cancelled: body.tradeId });
    }

    // ── POST /api/trade/relay — server↔server leg of a CROSS-ORIGIN trade ──
    // Never called by a browser client. Same compat + ACL gate as presence
    // gossip / ledger sync; the caller's ledger frontier (body.vv) is pulled
    // BEFORE any ownership verdict so fresh mints on the other side are
    // visible here. Ops: propose (offer relayed in — we host the counterparty),
    // accept (relayed back — WE proposed, so we author + co-sign the event),
    // cancel (drop our pending copy).
    if (sub === 'relay') {
      const m = getManifest();
      const ip = req.socket.remoteAddress;
      const rFrom = (body && body.addr) || ip;
      if (!meshCompatible(body, m)) {
        pushTraffic('in', 'trade', rFrom, false, `relay refused: incompatible (${body && body.engineVer}/${String(body && (body.universeHash || body.worldHash)).slice(0, 8)})`);
        logResponse(method, url.pathname, 409, 'trade/relay: incompatible');
        return json(res, 409, { ok: false, reason: 'incompatible', want: { proto: m.proto, engineVer: m.engineVer, universeHash: m.universeHash } });
      }
      if (!/^[0-9a-f]{32}$/.test(body.serverId || '') || body.serverId === getServerId()) {
        logResponse(method, url.pathname, 400, 'trade/relay: bad serverId');
        return json(res, 400, { ok: false, reason: 'bad-serverId' });
      }
      if (!aclAllows({ serverId: body.serverId, ip, worldHash: body.worldHash, universeHash: body.universeHash })) {
        pushTraffic('in', 'trade', rFrom, false, `relay refused: ACL (${body.serverId.slice(0, 8)})`);
        logResponse(method, url.pathname, 403, 'trade/relay: ACL');
        return json(res, 403, { ok: false, reason: 'acl' });
      }
      if (body.vv && body.addr) await ledgerSyncCover(body.addr, body.vv).catch(() => {});

      if (body.op === 'propose') {
        const tradeId = String(body.tradeId || '');
        const pFrom = String(body.from || ''), pTo = String(body.to || '');
        const give = Array.isArray(body.give) ? body.give.map(mintKeyOf) : [];
        const want = Array.isArray(body.want) ? body.want.map(mintKeyOf) : [];
        if (!/^[0-9a-f]{32}$/.test(tradeId) || !pFrom || !pTo) {
          logResponse(method, url.pathname, 400, 'trade/relay propose: tradeId/from/to required');
          return json(res, 400, { ok: false, error: 'tradeId (32 hex), from and to required' });
        }
        if (pFrom.split(':')[0] !== body.serverId.slice(0, 8)) {
          logResponse(method, url.pathname, 403, 'trade/relay propose: pid/origin mismatch');
          return json(res, 403, { ok: false, error: 'proposer pid does not belong to the relaying origin' });
        }
        if (pTo.split(':')[0] !== getServerId().slice(0, 8)) {
          logResponse(method, url.pathname, 404, 'trade/relay propose: counterparty not hosted here');
          return json(res, 404, { ok: false, error: 'counterparty pid is not hosted on this origin' });
        }
        const { owners } = ledgerResolve();
        const bad = checkOwnership(give, pFrom, owners) || checkOwnership(want, pTo, owners);
        if (bad) {
          logResponse(method, url.pathname, 409, `trade/relay propose refused: ${bad}`);
          return json(res, 409, { ok: false, error: bad, reason: 'provenance' });
        }
        const ttl = Math.min(Math.max(+body.ttlMs || TRADE_TTL, 1000), TRADE_TTL);
        TRADES.set(tradeId, { from: pFrom, to: pTo, give, want, expires: Date.now() + ttl,
          remote: { originId: body.serverId, addr: body.addr || null, role: 'acceptor' } });
        ledgerNotifyPid(pTo, 'trade_proposed', { tradeId, from: pFrom, to: pTo, give, want, ttlMs: ttl });
        pushTraffic('in', 'trade', rFrom, true, `propose ${tradeId.slice(0, 8)}… relayed in · ${pFrom} → ${pTo}`);
        logRow('trade', `propose ${tradeId.slice(0, 8)}…  ·  ${pFrom} → ${pTo} (relayed in from ${body.serverId.slice(0, 8)})`);
        logResponse(method, url.pathname, 201, `cross-origin proposal relayed in`);
        return json(res, 201, { ok: true, tradeId });
      }

      if (body.op === 'accept') {
        const t = body.tradeId && TRADES.get(body.tradeId);
        if (!t || !t.remote || t.remote.role !== 'proposer') {
          logResponse(method, url.pathname, 404, 'trade/relay accept: not found');
          return json(res, 404, { ok: false, error: 'Trade not found here (expired, cancelled, or not proposed from this origin).' });
        }
        if (t.remote.originId !== body.serverId || body.by !== t.to) {
          logResponse(method, url.pathname, 403, 'trade/relay accept: not the counterparty origin');
          return json(res, 403, { ok: false, error: 'Only the counterparty\'s origin may relay the accept, for its own hosted pid.' });
        }
        const a = body.assent || {};
        if (!verifyCanonical(tradeTerms(body.tradeId, t.from, t.to, t.give, t.want), a.pub, a.sig) || !keyBinding(body.serverId, a.pub)) {
          logResponse(method, url.pathname, 403, 'trade/relay accept: assent signature invalid');
          return json(res, 403, { ok: false, error: 'The accept carries no valid signed assent from the counterparty origin.', reason: 'bad-assent' });
        }
        const { owners } = ledgerResolve();
        const bad = checkOwnership(t.give, t.from, owners) || checkOwnership(t.want, t.to, owners);
        if (bad) {
          TRADES.delete(body.tradeId);
          logResponse(method, url.pathname, 409, `trade/relay accept refused: ${bad}`);
          return json(res, 409, { ok: false, error: bad, reason: 'provenance' });
        }
        const transfers = [
          ...t.give.map((key) => ({ mintId: key.split(':').map((v, i) => i ? +v : v), from: t.from, to: t.to, priorEventHash: owners.get(key).tipHash })),
          ...t.want.map((key) => ({ mintId: key.split(':').map((v, i) => i ? +v : v), from: t.to, to: t.from, priorEventHash: owners.get(key).tipHash })),
        ];
        keyPin(body.serverId, a.pub);
        const evt = ledgerEvent('trade', [t.from, t.to], { tradeId: body.tradeId, parties: [t.from, t.to], transfers,
          assent: { [body.serverId]: { pub: a.pub, sig: a.sig } } });
        TRADES.delete(body.tradeId);
        ledgerNotifyPid(t.from, 'trade_completed', { tradeId: body.tradeId, event: evt });
        pushTraffic('in', 'trade', rFrom, true, `accept ${String(body.tradeId).slice(0, 8)}… ⇄ authored co-signed evt ${evt.hash.slice(0, 12)}…`);
        logRow('trade', `accept ${String(body.tradeId).slice(0, 8)}… (relayed in)  ·  ${transfers.length} transfer(s)  ·  evt ${evt.hash.slice(0, 12)}… co-signed by ${body.serverId.slice(0, 8)}`);
        logResponse(method, url.pathname, 201, `cross-origin trade accepted: ${transfers.length} transfer(s)`);
        return json(res, 201, { ok: true, tradeId: body.tradeId, event: evt });
      }

      if (body.op === 'cancel') {
        const t = body.tradeId && TRADES.get(body.tradeId);
        if (!t || !t.remote || t.remote.originId !== body.serverId) {
          logResponse(method, url.pathname, 404, 'trade/relay cancel: not found');
          return json(res, 404, { ok: false, error: 'Trade not found here.' });
        }
        TRADES.delete(body.tradeId);
        ledgerNotifyPid(t.from, 'trade_cancelled', { tradeId: body.tradeId });
        ledgerNotifyPid(t.to, 'trade_cancelled', { tradeId: body.tradeId });
        pushTraffic('in', 'trade', rFrom, true, `cancel ${String(body.tradeId).slice(0, 8)}… relayed in`);
        logResponse(method, url.pathname, 200, 'cross-origin trade cancelled');
        return json(res, 200, { ok: true, cancelled: body.tradeId });
      }

      logResponse(method, url.pathname, 400, `trade/relay: unknown op "${body.op}"`);
      return json(res, 400, { ok: false, error: 'body.op must be propose | accept | cancel' });
    }

    logResponse(method, url.pathname, 404, `unknown trade sub-route "${sub}"`);
    return json(res, 404, { error: `Unknown trade sub-route "${sub}"`, available: ['propose', 'accept', 'cancel', 'list', 'relay'] });
  }

  // ── §MESH-01j: Consensual PvP duels — challenge / accept(commit) / reveal ─
  // Design: mesh lab report §6.3. Commit-reveal: each party COMMITS
  // sha256(nonce‖statHash) before either REVEALS, so neither can steer the
  // seed or tailor stats to the opponent's. On the second reveal the server
  // derives duelSeed = sha256(nonceA‖nonceB‖duelId), runs the pure DUEL:CORE
  // resolver, and appends ONE dual-chain outcome event — the transcript is
  // NOT stored: anyone replays DUEL.run(statA, statB, duelSeed) and must get
  // the same winner. v1 = same-origin parties + auto-resolve playback.
  if (parts[0] === 'duel') {
    sessionPrune();
    duelPrune();
    const sub = parts[1]; // challenge | accept | reveal | list

    // ── GET /api/duel/list?pid= — pending duels (debug / client poll) ──────
    if (sub === 'list' && method === 'GET') {
      const pid = url.searchParams.get('pid');
      const duels = [...DUELS.entries()]
        .filter(([, d]) => !pid || d.from === pid || d.to === pid)
        .map(([duelId, d]) => ({ duelId, from: d.from, to: d.to, phase: d.phase, cell: d.cell,
          committed: Object.keys(d.commits), revealed: Object.keys(d.reveals), expires: d.expires }));
      logResponse(method, url.pathname, 200, `${duels.length} pending duels`);
      return json(res, 200, { ok: true, count: duels.length, duels });
    }

    if (method !== 'POST') {
      logResponse(method, url.pathname, 405, `duel/${sub} requires POST`);
      return json(res, 405, { error: `POST required for /api/duel/${sub}` });
    }
    let body;
    try { body = await readBody(req); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
    const actErr = playerActionCheck(`${parts[0]}/${sub}`, body);
    if (actErr) { logResponse(method, url.pathname, actErr.status, `${parts[0]}/${sub}: ${actErr.error}`); return json(res, actErr.status, { ok: false, error: actErr.error, reason: 'action-sig' }); }

    // ── POST /api/duel/challenge  body: {sessionId, to:<ledgerPid>} ────────
    if (sub === 'challenge') {
      const s = body.sessionId && SESSIONS.get(body.sessionId);
      if (!s || s.bot) {
        logResponse(method, url.pathname, 404, 'duel/challenge: session not found');
        return json(res, 404, { ok: false, error: 'Live player session required to challenge (body.sessionId).' });
      }
      s.lastSeen = Date.now();
      const from = ledgerPidOf(body.sessionId);
      const to = String(body.to || '').trim();
      if (!to || to === from) {
        logResponse(method, url.pathname, 400, 'duel/challenge: bad counterparty');
        return json(res, 400, { ok: false, error: 'body.to (counterparty ledger pid) required, and you cannot duel yourself.' });
      }
      if (to.split(':')[0] !== getServerId().slice(0, 8)) {
        logResponse(method, url.pathname, 400, 'duel/challenge: cross-origin');
        return json(res, 400, { ok: false, error: 'Cross-origin duels are not supported yet — both players must be connected to the same server (v1).', reason: 'cross-origin' });
      }
      let ts = null;
      for (const [id2, s2] of SESSIONS) if (!s2.bot && ledgerPidOf(id2) === to) { ts = s2; break; }
      if (!ts) {
        logResponse(method, url.pathname, 404, 'duel/challenge: counterparty offline');
        return json(res, 404, { ok: false, error: 'That player has no live session on this server.' });
      }
      if (s.pvpOff || ts.pvpOff) {
        logResponse(method, url.pathname, 403, 'duel/challenge: pvp off');
        return json(res, 403, { ok: false, error: s.pvpOff ? 'You have PvP switched off.' : 'That player has PvP switched off.', reason: 'pvp-off' });
      }
      if (ts.r !== s.r || ts.c !== s.c) {
        logResponse(method, url.pathname, 409, 'duel/challenge: not co-present');
        return json(res, 409, { ok: false, error: 'You must share a cell to duel — walk to them first.', reason: 'not-co-present' });
      }
      const duelId = crypto.randomBytes(16).toString('hex');
      DUELS.set(duelId, { from, to, cell: { r: s.r, c: s.c }, phase: 'challenged', commits: {}, reveals: {}, expires: Date.now() + DUEL_TTL });
      ledgerNotifyPid(to, 'duel_challenged', { duelId, from, to, fromName: s.playerName, ttlMs: DUEL_TTL });
      logRow('duel', `challenge ${duelId.slice(0, 8)}…  ·  ${from} ⚔ ${to}  ·  cell (${s.r},${s.c})`);
      logResponse(method, url.pathname, 201, `duel challenged ${from} ⚔ ${to}`);
      return json(res, 201, { ok: true, duelId, from, to, ttlMs: DUEL_TTL });
    }

    // ── POST /api/duel/accept  body: {duelId, sessionId, commit} ───────────
    // Consent + COMMIT in one call: the CHALLENGED player commits first (their
    // accept), then the challenger commits (their follow-up on duel_accepted).
    // Hash only — nobody reveals anything until both are locked in.
    if (sub === 'accept') {
      const d = body.duelId && DUELS.get(body.duelId);
      if (!d) {
        logResponse(method, url.pathname, 404, 'duel/accept: not found');
        return json(res, 404, { ok: false, error: 'Duel not found (expired, cancelled, or bad duelId).' });
      }
      const s = body.sessionId && SESSIONS.get(body.sessionId);
      const pid = s && !s.bot ? ledgerPidOf(body.sessionId) : null;
      if (!pid || (pid !== d.from && pid !== d.to)) {
        logResponse(method, url.pathname, 403, 'duel/accept: not a party');
        return json(res, 403, { ok: false, error: 'Only the two duel parties may commit.' });
      }
      s.lastSeen = Date.now();
      const commit = String(body.commit || '').toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(commit)) {
        logResponse(method, url.pathname, 400, 'duel/accept: bad commit');
        return json(res, 400, { ok: false, error: 'body.commit must be 64 hex chars: sha256(nonce‖sha256(canonical(statBlock))).' });
      }
      if (pid === d.from && !d.commits[d.to]) {
        logResponse(method, url.pathname, 409, 'duel/accept: challenger before acceptor');
        return json(res, 409, { ok: false, error: 'The challenged player has not accepted yet — they commit first.' });
      }
      if (d.commits[pid]) {
        logResponse(method, url.pathname, 409, 'duel/accept: already committed');
        return json(res, 409, { ok: false, error: 'You have already committed to this duel.' });
      }
      d.commits[pid] = commit;
      d.expires = Date.now() + DUEL_TTL;
      if (pid === d.to) {
        d.phase = 'committing';
        ledgerNotifyPid(d.from, 'duel_accepted', { duelId: body.duelId, by: pid });
      }
      if (d.commits[d.from] && d.commits[d.to]) {
        d.phase = 'revealing';
        ledgerNotifyPid(d.from, 'duel_commit_ready', { duelId: body.duelId });
        ledgerNotifyPid(d.to, 'duel_commit_ready', { duelId: body.duelId });
      }
      logRow('duel', `commit ${body.duelId.slice(0, 8)}…  ·  by ${pid}  ·  phase ${d.phase}`);
      logResponse(method, url.pathname, 200, `duel commit by ${pid} (${d.phase})`);
      return json(res, 200, { ok: true, duelId: body.duelId, phase: d.phase });
    }

    // ── POST /api/duel/reveal  body: {duelId, sessionId, nonce, statBlock} ─
    if (sub === 'reveal') {
      const d = body.duelId && DUELS.get(body.duelId);
      if (!d) {
        logResponse(method, url.pathname, 404, 'duel/reveal: not found');
        return json(res, 404, { ok: false, error: 'Duel not found (expired, cancelled, or bad duelId).' });
      }
      if (d.phase !== 'revealing') {
        logResponse(method, url.pathname, 409, 'duel/reveal: not in reveal phase');
        return json(res, 409, { ok: false, error: 'Both parties must commit before anyone reveals.' });
      }
      const s = body.sessionId && SESSIONS.get(body.sessionId);
      const pid = s && !s.bot ? ledgerPidOf(body.sessionId) : null;
      if (!pid || (pid !== d.from && pid !== d.to)) {
        logResponse(method, url.pathname, 403, 'duel/reveal: not a party');
        return json(res, 403, { ok: false, error: 'Only the two duel parties may reveal.' });
      }
      s.lastSeen = Date.now();
      const nonce = String(body.nonce || '').toLowerCase();
      const sb = body.statBlock;
      // Commit-reveal integrity: a reveal that doesn't hash to its commit is a
      // tamper attempt (or a broken client) — the duel dies loudly, no event.
      if (!/^[0-9a-f]{16,64}$/.test(nonce) || Duel.commitOf(nonce, sb) !== d.commits[pid]) {
        DUELS.delete(body.duelId);
        ledgerNotifyPid(d.from, 'duel_cancelled', { duelId: body.duelId, reason: 'reveal-mismatch' });
        ledgerNotifyPid(d.to, 'duel_cancelled', { duelId: body.duelId, reason: 'reveal-mismatch' });
        logResponse(method, url.pathname, 409, 'duel/reveal: reveal does not match commit');
        return json(res, 409, { ok: false, error: 'Reveal does not match your commit — duel cancelled.', reason: 'reveal-mismatch' });
      }
      // §IX.B: impossible stats are the tractable half of anti-cheat — bounds
      // are derivable from the shared world data (worldHash equality holds).
      const bad = Duel.checkBounds(sb);
      if (bad) {
        DUELS.delete(body.duelId);
        ledgerNotifyPid(d.from, 'duel_cancelled', { duelId: body.duelId, reason: 'bounds' });
        ledgerNotifyPid(d.to, 'duel_cancelled', { duelId: body.duelId, reason: 'bounds' });
        logResponse(method, url.pathname, 409, `duel/reveal: statBlock out of bounds (${bad})`);
        return json(res, 409, { ok: false, error: `statBlock rejected: ${bad}`, reason: 'bounds' });
      }
      d.reveals[pid] = { nonce, statBlock: sb };
      d.expires = Date.now() + DUEL_TTL;
      if (!d.reveals[d.from] || !d.reveals[d.to]) {
        logResponse(method, url.pathname, 200, `duel reveal by ${pid} (waiting for the other)`);
        return json(res, 200, { ok: true, duelId: body.duelId, waiting: true });
      }
      // Both revealed: derive the seed neither party alone chose, resolve pure.
      const duelSeed = Duel.seedOf(d.reveals[d.from].nonce, d.reveals[d.to].nonce, body.duelId);
      const statA = { ...d.reveals[d.from].statBlock, pid: d.from };
      const statB = { ...d.reveals[d.to].statBlock, pid: d.to };
      const out = Duel.run(statA, statB, duelSeed);
      const evt = duelComplete(body.duelId, d, {
        statA, statB, duelSeed, winner: out.winner, loser: out.loser, rounds: out.rounds, first: out.first,
      });
      logResponse(method, url.pathname, 201, `duel resolved: ${out.winner} wins in ${out.rounds}`);
      return json(res, 201, { ok: true, duelId: body.duelId, event: evt });
    }

    logResponse(method, url.pathname, 404, `unknown duel sub-route "${sub}"`);
    return json(res, 404, { error: `Unknown duel sub-route "${sub}"`, available: ['challenge', 'accept', 'reveal', 'list'] });
  }

  // ── Single entity ─────────────────────────────────────────────────────────
  const [type, rawId, action] = parts;

  // ── GET /api/export/:collection ───────────────────────────────────────────
  if (type === 'export' && rawId && method === 'GET') {
    const fmt = url.searchParams.get('format') || 'json';
    const col = rawId;
    const exportMap = {
      node_map:        () => WBAPI.nodeMap,
      quest_db:        () => WBAPI.questDb,
      monster_pool:    () => WBAPI.monsterPool,
      world_db:        () => WBAPI.worldDb,
      fish_pool:       () => ({ day: WBAPI.fishPool, night: WBAPI.nightFishPool }),
      lake_magic:      () => WBAPI.lakeMagicDb,
      monster_drops:   () => WBAPI.monsterDrops || {},
      condition_items: () => WBAPI.conditionItems || [],
      node_coords:     () => WBAPI.nodeCoords || {},
      npc_profiles:    () => WBAPI.birkaNpcs || {},
      npc_dialogues:   () => WBAPI.npcDialogues || {},
      npc_dialogue:    () => WBAPI.npcDialogue || {},
      eb_npc_dialogue: () => WBAPI.ebNpcDialogue || {},
      d100_table:      () => WBAPI.d100Table || [],
      all:             () => ({
        NODE_MAP: WBAPI.nodeMap, NODE_COORDS: WBAPI.nodeCoords,
        QUEST_DB: WBAPI.questDb,
        MONSTER_POOL: WBAPI.monsterPool, MONSTER_DROPS: WBAPI.monsterDrops || {},
        WORLD_DB: WBAPI.worldDb,
        BIRKA_NPC_PROFILES: WBAPI.birkaNpcs, NPC_DIALOGUES: WBAPI.npcDialogues,
        NPC_DIALOGUE: WBAPI.npcDialogue || {},
        EB_NPC_DIALOGUE: WBAPI.ebNpcDialogue,
        FISH_POOL: WBAPI.fishPool, NIGHT_FISH_POOL: WBAPI.nightFishPool,
        LAKE_MAGIC_DB: WBAPI.lakeMagicDb,
        CONDITION_ITEMS: WBAPI.conditionItems || [],
        D100_TABLE: WBAPI.d100Table || [],
      }),
    };
    const getter = exportMap[col];
    if (!getter) {
      const valid = Object.keys(exportMap).join(', ');
      logResponse(method, url.pathname, 404, `unknown collection "${col}"`);
      return json(res, 404, { error:`Unknown collection "${col}". Valid: ${valid}` });
    }
    const data = getter();
    const count = Array.isArray(data) ? data.length : typeof data==='object' ? Object.keys(data).length : 1;
    const rawBytes = JSON.stringify(data).length;
    const kb = (rawBytes / 1024).toFixed(1);
    logRow('collection', `${col}  ·  format: ${fmt}`);
    logRow('size', `${count} records  ·  ~${kb} KB`);
    if (fmt === 'json') {
      logResponse(method, url.pathname, 200, `${col}  ${count} records  ${kb} KB`);
      return json(res, 200, { collection: col, format: 'json', data });
    }
    if (fmt === 'js' || fmt === 'module') {
      const constName = col.replace(/_([a-z])/g, (_,c)=>c.toUpperCase()).replace(/^./, c=>c.toUpperCase());
      const body = JSON.stringify(data, null, 2);
      const src = fmt === 'module'
        ? `// Auto-exported from wbapi-server — ${new Date().toISOString()}\nmodule.exports = ${body};\n`
        : `const ${constName} = ${body};\n`;
      res.writeHead(200, { 'Content-Type':'application/javascript', 'Access-Control-Allow-Origin':'*' });
      res.end(src);
      logResponse(method, url.pathname, 200, `${col}  ${count} records  ${kb} KB  (${fmt})`);
      return;
    }
    logResponse(method, url.pathname, 400, `unknown format "${fmt}"`);
    return json(res, 400, { error:`Unknown format "${fmt}". Valid: json, js, module` });
  }

  // ── POST /api/import/book — bulk import nodes + quest cycles ─────────────
  // Accepts: { book, nodes:[{code,name,label,act,r?,c?,desc?,...}],
  //            cycles:[{num,title,acts:[{id,title,activateNode,desc,passText,failText,
  //                                      checkStat?,checkDC?,checkPassFlag?,activateCond?,
  //                                      questComplete?,monster?,monsterHP?,monsterAC?}]}] }
  // No per-entity nonces required — the import request is its own authorization.
  // Idempotent: existing nodes/quests are silently skipped.
  // One save at the end.
  if (type === 'import' && rawId === 'book' && method === 'POST') {
    let body;
    try { body = await readBody(req); } catch(e) {
      return json(res, 400, { error:'Invalid JSON' });
    }
    const { book, nodes = [], cycles = [], npcs = [] } = body;
    if (!book) return json(res, 400, { error:'Missing required field: book' });

    const results = {
      book,
      nodesCreated: [], nodesSkipped: [],
      questsCreated: [], questsSkipped: [],
      npcsCreated: [], npcsSkipped: [],
      errors: [],
    };

    // 1. Nodes
    for (const nodeBody of nodes) {
      const code = nodeBody.code;
      if (!code) { results.errors.push({ type:'node', error:'missing code' }); continue; }
      if (WBAPI.nodeMap[code]) { results.nodesSkipped.push(code); continue; }
      const missing = ['name','label'].filter(f => !nodeBody[f]);
      if (nodeBody.act === undefined) missing.push('act');
      if (missing.length) { results.errors.push({ type:'node', code, error:`missing: ${missing.join(', ')}` }); continue; }
      const entry = serializeNodeLiteral(code, nodeBody);
      const ins   = insertBeforeSectionClose('NODE_MAP', entry);
      if (!ins.ok) { results.errors.push({ type:'node', code, error: ins.error }); continue; }
      const maxNum = Object.values(WBAPI.nodeMap).reduce((m, n) => Math.max(m, n.num || 0), 0);
      const { code:_c, r:_r, c:_col, ...nodeFields } = nodeBody;
      WBAPI.nodeMap[code] = { ...nodeFields, num: maxNum + 1 };
      if (nodeBody.r !== undefined && nodeBody.c !== undefined) {
        const r = Number(nodeBody.r), c = Number(nodeBody.c);
        const START = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆';
        const END   = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:END ◆◆◆';
        const sIdx  = WBAPI._rawSrc.indexOf(START) + START.length;
        const eIdx  = WBAPI._rawSrc.indexOf(END);
        let section = WBAPI._rawSrc.slice(sIdx, eIdx);
        const closeIdx = section.lastIndexOf('\n};');
        section = section.slice(0, closeIdx + 1) + `  ${code}:{r:${r},c:${c}},\n` + section.slice(closeIdx + 1);
        WBAPI._rawSrc = WBAPI._rawSrc.slice(0, sIdx) + section + WBAPI._rawSrc.slice(eIdx);
        WBAPI.nodeCoords[code] = { r, c };
      }
      results.nodesCreated.push(code);
    }
    WBAPI._buildIndexes();

    // 2. Quests from all cycles
    for (const cycle of cycles) {
      for (const act of (cycle.acts || [])) {
        const id = act.id;
        if (!id) { results.errors.push({ type:'quest', error:'missing id', cycle: cycle.num }); continue; }
        if (WBAPI.questDb[id]) { results.questsSkipped.push(id); continue; }
        const missing = ['title','activateNode','desc','passText','failText'].filter(f => !act[f]);
        if (missing.length) { results.errors.push({ type:'quest', id, error:`missing: ${missing.join(', ')}` }); continue; }
        // §EDITOR-03 (UQF W8b): cycles compile to UQF — a skill_check (or W4-style
        // combat fight-roll) bit whose onPass writes the act's pass flag; a bare-
        // identifier activateCond becomes gate:{flags:[…]}, real JS passes through.
        // (Legacy check*/monster* roots are retired; monsterHP/AC were already
        // dropped silently by the old serializer.)
        const passFlag = act.checkPassFlag || `${id}_passed`;
        const bareCond = act.activateCond && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(String(act.activateCond).trim());
        const questBody = {
          id,
          schema: 'UQF-1.0',
          type: (act.monster && !act.checkStat) ? 'combat' : 'skill_check',
          title:        act.title,
          desc:         act.desc,
          passText:     act.passText,
          failText:     act.failText,
          activateNode: act.activateNode,
          gate: bareCond ? { flags: [String(act.activateCond).trim()] } : {},
          bits: [{ kind: 'skill_check', stat: act.checkStat || 'str', dc: act.checkDC || 12,
                   onPass: [{ kind: 'flag_write', set: [passFlag] }], onFail: [] }],
          ...(act.npc && { npc: act.npc }),
          ...(act.activateCond && !bareCond && { activateCond: act.activateCond }),
        };
        const entry = serializeQuestLiteral(id, questBody);
        const ins   = insertBeforeSectionClose('QUEST_DB', entry);
        if (!ins.ok) { results.errors.push({ type:'quest', id, error: ins.error }); continue; }
        const FN_FIELDS = ['activateCond','completeFn','onPass','onFail'];
        WBAPI.questDb[id] = Object.fromEntries(Object.entries(questBody).filter(([k]) => !FN_FIELDS.includes(k)));
        results.questsCreated.push(id);
      }
    }
    WBAPI._buildIndexes();

    // 3. NPC dialogue entries (optional — creates NPC_DIALOGUES card for each)
    // Each entry: { key, quote, meta?, impartial?, questActive?, friendly?, dearFriend? }
    for (const npc of npcs) {
      const key = npc.key;
      if (!key) { results.errors.push({ type:'npc', error:'missing key' }); continue; }
      if (WBAPI.npcDialogues[key]) { results.npcsSkipped.push(key); continue; }
      const enriched = {
        meta:       npc.meta       || {},
        impartial:  npc.impartial  || [],
        questActive: npc.questActive || [],
        friendly:   npc.friendly   || [],
        dearFriend: npc.dearFriend || [],
        quote:      npc.quote      || '',
      };
      WBAPI.npcDialogues[key] = enriched;
      const ins = replaceSection('NPC_DIALOGUES', serializeNpcDialoguesSection());
      if (!ins.ok) { results.errors.push({ type:'npc', key, error: ins.error || 'serialize failed' }); WBAPI.npcDialogues[key] = undefined; continue; }
      results.npcsCreated.push(key);
    }

    // 4. Single save (§DX-02k — temp + rename, no dated snapshot left behind)
    const before = collectionSizes();
    const prevText = fs.readFileSync(GAME_FILE, 'utf8');
    const saveR = saveGameFile();
    if (!saveR.ok) return saveR.stale
      ? json(res, 409, { ok:false, stale:true, error: saveR.error, results })
      : json(res, 500, { ok:false, error: saveR.overwrite ? saveR.error : `save failed: ${saveR.error}`, results });
    try {
      const bad = reloadGuarded(before, prevText);
      if (bad) return json(res, 500, { ...bad, results });
    } catch(e) {
      return json(res, 500, { ok:false, error:`reload failed: ${e.message}`, results });
    }

    const total = { nodes: Object.keys(WBAPI.nodeMap).length, quests: Object.keys(WBAPI.questDb).length };
    logResponse(method, url.pathname, 201,
      `${book}: +${results.nodesCreated.length} nodes, +${results.questsCreated.length} quests  (${results.errors.length} errors)`);
    return json(res, 201, { ok: true, ...results, total, saved: saveR.path });
  }

  // ── POST /api/batch/npc — bulk-patch npc field on quests, single save ──────
  // Body: { updates: [{id, npc}, ...] }
  if (type === 'batch' && rawId === 'npc' && method === 'POST') {
    let body;
    try { body = await readBody(req); } catch(e) { return json(res, 400, { error:'Invalid JSON' }); }
    const updates = body.updates || [];
    if (!updates.length) return json(res, 400, { error:'updates array required' });
    const patched = [], skipped = [], errors = [], aliased = [];
    for (const { id, npc } of updates) {
      if (!id || !npc) { errors.push({ id, error:'missing id or npc' }); continue; }
      if (!WBAPI.questDb[id]) { skipped.push(id); continue; }
      WBAPI.questDb[id].npc = npc;
      const r = WBAPI.editField('quest', id, 'npc', npc);
      if (r.ok && r.aliased) aliased.push({ id, ...r.aliased });   // §AUDIT-03k
      if (r.ok) patched.push(id);
      else errors.push({ id, error: r.error });
    }
    WBAPI._buildIndexes();
    const before = collectionSizes();
    const prevText = fs.readFileSync(GAME_FILE, 'utf8');
    const saveR = saveGameFile();   // §DX-02k — temp + rename, no dated snapshot
    if (!saveR.ok) return saveR.stale
      ? json(res, 409, { ok:false, stale:true, error: saveR.error })
      : json(res, 500, { ok:false, error: saveR.overwrite ? saveR.error : `save failed: ${saveR.error}` });
    try {
      const bad = reloadGuarded(before, prevText);
      if (bad) return json(res, 500, bad);
    } catch(e) {
      return json(res, 500, { ok:false, error:`reload failed: ${e.message}` });
    }
    logResponse(method, url.pathname, 200,
      `batch/npc: ${patched.length} patched  ${skipped.length} skipped  ${errors.length} errors`
      + (aliased.length ? `  ${aliased.length} alias(es) collapsed` : ''));
    return json(res, 200, { ok:true, patched: patched.length, skipped: skipped.length, errors,
                            ...(aliased.length ? { aliased } : {}), saved: saveR.path });
  }

  // ── POST /api/{quest|node|terrain|monster} (create new entity) ────────────
  if (!rawId && method === 'POST' && (type === 'quest' || type === 'node' || type === 'terrain' || type === 'monster' || type === 'npc')) {
    let body;
    try { body = await readBody(req); } catch(e) {
      return json(res, 400, { error:'Invalid JSON' });
    }
    if (type === 'quest') {
      const { id } = body;
      // §DX-02lc — serializeQuestLiteral omits a name it does not list, so an unknown field
      // would vanish under a 201. Refuse it in PUT's shape (§DX-02gy).
      {
        const vocab = new Set([...fieldVocabulary('quest'), ...Object.keys(QUEST_POST_UNDECLARED), ...QUEST_POST_ENVELOPE]);
        const unknown = Object.keys(body).filter((f) => !vocab.has(f));
        if (unknown.length) {
          logResponse(method, url.pathname, 400, `unknown quest field(s): ${unknown.join(', ')}`);
          return json(res, 400, { ok:false,
            error: `Unknown quest field(s): ${unknown.join(', ')}. No quest in the corpus carries `
                 + `${unknown.length === 1 ? 'that name' : 'those names'} and the field schema does not declare `
                 + `${unknown.length === 1 ? 'it' : 'them'}, so the create would drop it and answer 201.`,
            unknownFields: unknown,
            accepted: [...vocab].sort(),
            hint: 'GET /api/schema/quest for what each field means.' });
        }
      }
      // Hard required fields
      let aliasedNpc = null;   // §AUDIT-03k — set below if a display-name anchor was collapsed
      const hardMissing = ['id','type','title','activateNode'].filter(f => !body[f]);
      if (hardMissing.length) {
        logResponse(method, url.pathname, 400, `missing required fields: ${hardMissing.join(', ')}`);
        return json(res, 400, { ok:false, error:'Missing required fields', missing: hardMissing.map(f => ({ field:f, required:true })) });
      }
      // Placeholder activateNode guard
      if (body.activateNode && PLACEHOLDER_NODES.has(body.activateNode.toUpperCase().trim())) {
        const bookCode = (id || '').match(/^([a-z]{2,4})_/)?.[1]?.toUpperCase() || '';
        const mdHint = bookCode ? `Read 1367-sources/${bookCode}-*.md — find the city/location where this act fires.` : 'Read the source book markdown and find the city where this act fires.';
        logResponse(method, url.pathname, 422, `activateNode "${body.activateNode}" is a placeholder`);
        return json(res, 422, {
          ok: false,
          error: `activateNode "${body.activateNode}" is a placeholder, not a valid node code`,
          hint: `Find the real geographic location for this quest act. ${mdHint} Then check GET /api/list/node for the correct node code.`,
          lookups: [`GET http://localhost:${PORT}/api/list/node`, bookCode ? `1367-sources/${bookCode}-*.md — Quest API Stub section` : ''].filter(Boolean),
        });
      }
      // Incomplete data guard — reject with 422 so importer must supply all fields
      const incomplete = [];
      if (!body.desc) incomplete.push({ field:'desc', msg:'Player-facing quest description text shown in quest log. Quest renders blank without it.' });
      if (!body.passText) incomplete.push({ field:'passText', msg:'Text shown to player on quest success / TOKEN received.' });
      if (!body.failText) incomplete.push({ field:'failText', msg:'Text shown to player on quest failure or retry gate.' });
      if (incomplete.length) {
        logResponse(method, url.pathname, 422, `incomplete quest: missing ${incomplete.map(f=>f.field).join(', ')}`);
        return json(res, 422, {
          ok: false,
          error: 'Quest data incomplete — submission rejected to prevent audit warnings',
          incomplete,
          hint: 'Supply all missing fields and resubmit. See GET /api/schema/quest for field descriptions.',
        });
      }
      if (WBAPI.questDb[id]) {
        logResponse(method, url.pathname, 409, `quest "${id}" already exists`);
        return json(res, 409, { error:`Quest "${id}" already exists` });
      }
      // §AUDIT-03k — a create bypasses editField (it serializes a fresh literal), so the
      // one chokepoint that normalizes an anchor does not see it. Collapse the display-name
      // alias here, BEFORE the world-logic check — otherwise the check rejects the very
      // string the world model hands an author, instead of writing the key it means.
      for (const f of ['npc', 'npcKey']) {
        if (!body[f]) continue;
        const canon = WBAPI.npcCanonicalKey(String(body[f]));
        if (canon !== String(body[f])) { aliasedNpc = { field:f, from:String(body[f]), to:canon }; body[f] = canon; }
      }
      // §ARCH-02 Phase 5 — world-logic checks before write
      {
        const nodeKeys  = new Set(Object.keys(WBAPI.nodeMap));
        const monKeys   = new Set(Object.keys(WBAPI.monsterPool));
        const _npcOk    = k => WBAPI.npcKeyOk(k);     // §AUDIT-03b — shared 4-registry vocabulary (wbapi-core)
        const worldErrors = [];
        if (body.activateNode && !nodeKeys.has(body.activateNode))
          worldErrors.push(`activateNode "${body.activateNode}" not found in NODE_MAP`);
        if (body.waypointNode && !nodeKeys.has(body.waypointNode))
          worldErrors.push(`waypointNode "${body.waypointNode}" not found in NODE_MAP`);
        const npcKey = body.npc || body.npcKey;
        if (npcKey && !_npcOk(npcKey))
          worldErrors.push(`npc "${npcKey}" not found in BIRKA_NPC, NODE_MAP, NPC_DIALOGUES or EB_NPC_DIALOGUE`);
        // §EDITOR-03 (UQF W8b): walk the RUNTIME bit vocabulary — q.bits, an
        // array-valued onComplete, and skill_check onPass/onFail outcome chains.
        const _walkBits = (arr, path, fn) => (Array.isArray(arr) ? arr : []).forEach((bit, i) => {
          fn(bit, `${path}[${i}] ${bit.kind}`);
          if (bit.kind === 'skill_check') { _walkBits(bit.onPass, `${path}[${i}].onPass`, fn); _walkBits(bit.onFail, `${path}[${i}].onFail`, fn); }
          if (bit.kind === 'choice') (bit.options || []).forEach((o, j) => _walkBits(o.bits, `${path}[${i}].options[${j}]`, fn));
        });
        const _checkBit = (bit, p) => {
          if (bit.kind === 'combat') {
            if (bit.nodeCode && !nodeKeys.has(bit.nodeCode)) worldErrors.push(`${p}: nodeCode "${bit.nodeCode}" not in NODE_MAP`);
            if (bit.key && !monKeys.has(bit.key)) worldErrors.push(`${p}: monster key "${bit.key}" not in MONSTER_POOL`);
          }
          if (bit.kind === 'favor' && bit.npc && !_npcOk(bit.npc))
            worldErrors.push(`${p}: npc "${bit.npc}" not found in BIRKA_NPC, NODE_MAP, NPC_DIALOGUES or EB_NPC_DIALOGUE`);
        };
        _walkBits(body.bits, 'bit', _checkBit);
        if (Array.isArray(body.onComplete)) _walkBits(body.onComplete, 'onComplete', _checkBit);
        if (worldErrors.length) {
          logResponse(method, url.pathname, 422, `world-logic: ${worldErrors[0]}`);
          return json(res, 422, { ok:false, error:'World-logic check failed', worldErrors, hint:'Fix all worldErrors before resubmitting. Run ./bin/api audit to confirm world state.' });
        }
      }
      const entry = serializeQuestLiteral(id, body);
      const ins = insertBeforeSectionClose('QUEST_DB', entry);
      if (!ins.ok) { logResponse(method, url.pathname, 500, ins.error); return json(res, 500, ins); }
      const FN_FIELDS = ['activateCond','completeFn','onPass','onFail'];
      WBAPI.questDb[id] = Object.fromEntries(Object.entries(body).filter(([k]) => !FN_FIELDS.includes(k)));
      WBAPI._buildIndexes();
      const hasFns = FN_FIELDS.some(f => body[f] !== undefined);
      logRow('id', id);
      logRow('title', `${body.title}  ·  type: ${body.type}  ·  node: ${body.activateNode}`);
      if (hasFns) logRow('note', 'function fields written to source');
      if (aliasedNpc) logRow('npc', `${aliasedNpc.from} → ${aliasedNpc.to}  (§AUDIT-03k display-name alias collapsed)`);
      logResponse(method, url.pathname, 201, `created quest/${id}`);
      return saveAndRestart(res, 201, { ok:true, id, ...(aliasedNpc ? { aliasedNpc } : {}), ...questConnections(id) });
    }

    if (type === 'node') {
      const code = body.code;
      if (!code || !body.name || !body.label || body.act === undefined) {
        logResponse(method, url.pathname, 400, 'missing required fields');
        return json(res, 400, { error:'Required fields: code, name, label, act' });
      }
      if (WBAPI.nodeMap[code]) {
        logResponse(method, url.pathname, 409, `node "${code}" already exists`);
        return json(res, 409, { error:`Node "${code}" already exists` });
      }
      // §CELL-08: reject deprecated direction fields — exits are derived from cell grid adjacency
      const _badNodeFields = ['N','E','S','W'].filter(f => f in body);
      if (_badNodeFields.length) {
        logResponse(method, url.pathname, 400, `node create: deprecated fields ${_badNodeFields.join(',')}`);
        return json(res, 400, { ok:false, error:`Fields ${_badNodeFields.join(', ')} are deprecated — exits are derived from cell-grid adjacency, not stored. Place the node at (r,c) to establish connections.`, deprecated: _badNodeFields });
      }
      if (refuseUnkeptCreateFields('node', body, method, url, res)) return;
      const hasRC = body.r !== undefined && body.c !== undefined;
      const place = hasRC ? coordPlacement(code, Number(body.r), Number(body.c), body.locale) : { ok:true, locale:null };
      if (!place.ok) {
        logResponse(method, url.pathname, 409, `node create ${code}: ${place.occupiedBy.join(',')} at ${body.r},${body.c}`);
        return json(res, 409, { ok:false, error:place.error, occupiedBy:place.occupiedBy });
      }
      const entry = serializeNodeLiteral(code, body);
      const ins = insertAfterLastParsedNode(entry);
      if (!ins.ok) { logResponse(method, url.pathname, 500, ins.error); return json(res, 500, ins); }
      const maxNum = Object.values(WBAPI.nodeMap).reduce((m, n) => Math.max(m, n.num || 0), 0);
      const { code: _code, r: _r, c: _c, locale: _locale, ...nodeFields } = body;
      WBAPI.nodeMap[code] = { ...nodeFields, num: body.num !== undefined ? Number(body.num) : maxNum + 1 };
      // If r,c provided, also insert into NODE_COORDS
      let coordNote = '';
      if (hasRC) {
        const r = Number(body.r), c = Number(body.c);
        {
          WBAPI.nodeCoords[code] = { r, c };
          const START = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆';
          const END   = '// ◆◆◆ WORLDBUILDER:NODE_COORDS:END ◆◆◆';
          const sIdx  = WBAPI._rawSrc.indexOf(START) + START.length;
          const eIdx  = WBAPI._rawSrc.indexOf(END);
          let section = WBAPI._rawSrc.slice(sIdx, eIdx);
          const closeIdx = section.lastIndexOf('\n};');
          section = section.slice(0, closeIdx + 1) + `  ${code}:{r:${r},c:${c}},\n` + section.slice(closeIdx + 1);
          WBAPI._rawSrc = WBAPI._rawSrc.slice(0, sIdx) + section + WBAPI._rawSrc.slice(eIdx);
          coordNote = `  coords: r:${r},c:${c}${place.locale ? `  locale, primary ${place.locale.primary}` : ''}`;
        }
      } else {
        coordNote = ' — no r,c provided; add coords via PUT /api/coords/{code}';
      }
      WBAPI._buildIndexes();
      logRow('code', code);
      logRow('label', `${body.label}  ·  Act ${body.act}  ·  terrain: ${body.name||'—'}${coordNote}`);
      logTrace('node create', `code=${code} terrain=${body.name} label="${(body.label||'').slice(0,40)}" act=${body.act} coords=${coordNote.trim()}`);
      logResponse(method, url.pathname, 201, `created node/${code}`);
      return saveAndRestart(res, 201, { ok:true, code, coords: WBAPI.nodeCoords[code] || null, ...(place.locale ? { locale: place.locale } : {}), ...nodeConnections(code) });
    }

    if (type === 'terrain') {
      const key = body.key;
      if (!key) {
        logResponse(method, url.pathname, 400, 'terrain create: missing body.key');
        return json(res, 400, { error:'Required fields: key, label, monsters (array of monster keys)' });
      }
      if (WBAPI.worldDb[key]) {
        logResponse(method, url.pathname, 409, `terrain "${key}" already exists`);
        return json(res, 409, { error:`Terrain "${key}" already exists` });
      }
      if (refuseUnkeptCreateFields('terrain', body, method, url, res)) return;
      const monsterKeys = Array.isArray(body.monsters) ? body.monsters : [];
      const badKeys = monsterKeys.filter(mk => !WBAPI.monsterPool[mk]);
      if (badKeys.length) {
        logResponse(method, url.pathname, 400, `unknown monster keys: ${badKeys.join(', ')}`);
        return json(res, 400, { error:`Monster keys not in MONSTER_POOL: ${badKeys.join(', ')}` });
      }
      const entry = serializeTerrainLiteral(key, body);
      const ins = insertBeforeSectionClose('WORLD_DB', entry);
      if (!ins.ok) { logResponse(method, url.pathname, 500, ins.error); return json(res, 500, ins); }
      WBAPI.worldDb[key] = { label: body.label || key, icon: body.icon || '', monsters: monsterKeys };
      WBAPI._buildIndexes();
      logRow('key', `${key}  ·  ${body.icon||''}  ${body.label||key}`);
      logRow('monsters', `${monsterKeys.length}  →  ${sample(monsterKeys, 4)}`);
      logResponse(method, url.pathname, 201, `created terrain/${key}`);
      return saveAndRestart(res, 201, { ok:true, key, entity: WBAPI.worldDb[key], connections: { monsters: monsterKeys } });
    }

    // §DX-01c — was WBAPI Hazard #2 ("post monster is BROKEN — do not use it").
    // Delegates to WBAPI.monsters.create, which validates against the live 9-field
    // contract and splices into MONSTER_POOL rather than the trophy-drops map.
    // Incomplete or wrong-schema bodies are now REJECTED (422) instead of silently
    // written half-formed — the row's "fail loudly" requirement, applied to bad input.
    if (type === 'monster') {
      const key = body.key;
      if (WBAPI.monsterPool[key]) {
        logResponse(method, url.pathname, 409, `monster "${key}" already exists`);
        return json(res, 409, { error:`Monster "${key}" already exists` });
      }
      const errors = WBAPI.monsters.validate(key, body);
      if (errors.length) {
        logResponse(method, url.pathname, 422, `monster data invalid: ${errors[0]}`);
        return json(res, 422, {
          ok:false, error:'Monster data invalid — nothing written', errors,
          hint:'MONSTER_POOL entries are {key,name,ac,hp,atk,dmgDie,dmgCount,dmgFlat,tier}. Damage is dmgCount·d(dmgDie)+dmgFlat; tier is one of trivial|easy|medium|hard|deadly. See GET /api/schema/monster.',
          example:{ key:'dock_rat', name:'Dock Rat', ac:11, hp:6, atk:2, dmgDie:4, dmgCount:1, dmgFlat:0, tier:'trivial' },
        });
      }
      if (refuseUnkeptCreateFields('monster', body, method, url, res)) return;
      const cr = WBAPI.monsters.create(key, body);
      if (!cr.ok) { logResponse(method, url.pathname, 500, cr.error); return json(res, 500, cr); }
      logRow('key', key);
      logRow('stats', `${body.name}  ·  AC ${body.ac}  HP ${body.hp}  ATK +${body.atk}  dmg ${body.dmgCount}d${body.dmgDie}+${body.dmgFlat}  ·  tier: ${body.tier}`);
      logRow('note', 'no terrain yet — add it with PUT /api/terrain/{key} monsters=[…]');
      logResponse(method, url.pathname, 201, `created monster/${key}`);
      return saveAndRestart(res, 201, { ok:true, key, entity: WBAPI.monsterPool[key], line: cr.line });
    }

    if (type === 'npc') {
      const key = body.key;
      if (!key || !body.name || !body.node) {
        logResponse(method, url.pathname, 400, 'npc create: missing required fields');
        return json(res, 400, { error:'Required fields: key, name, node. Optional: occupation, neutral{greeting,dialogue}, friendly{greeting,dialogue,special}, dearFriend{greeting,dialogue}' });
      }
      if (!/^[a-z_][a-z0-9_]*$/.test(key)) {
        logResponse(method, url.pathname, 400, `npc key "${key}" invalid`);
        return json(res, 400, { error:'key must be snake_case (a-z, 0-9, underscore, no leading digit)' });
      }
      if (WBAPI.birkaNpcs[key]) {
        logResponse(method, url.pathname, 409, `npc "${key}" already exists`);
        return json(res, 409, { error:`NPC "${key}" already exists` });
      }
      if (!WBAPI.nodeMap[body.node]) {
        logResponse(method, url.pathname, 400, `node "${body.node}" not in NODE_MAP`);
        return json(res, 400, { error:`node "${body.node}" not found in NODE_MAP` });
      }
      if (refuseUnkeptCreateFields('npc', body, method, url, res)) return;
      const entry = serializeNpcLiteral(key, body);
      const ins = insertBeforeSectionClose('BIRKA_NPC', entry);
      if (!ins.ok) { logResponse(method, url.pathname, 500, ins.error); return json(res, 500, ins); }
      const { key: _k, ...npcFields } = body;
      WBAPI.birkaNpcs[key] = npcFields;
      WBAPI._buildIndexes();
      logRow('key', key);
      logRow('npc', `${body.name}  ·  ${body.occupation||'—'}  ·  node: ${body.node}`);
      logResponse(method, url.pathname, 201, `created npc/${key}`);
      return saveAndRestart(res, 201, { ok:true, key, ...npcConnections(key) });
    }
  }

  // ── GET /api/quest?{node|arc|type}= (shorthand filter) ────────────────────
  if (type === 'quest' && !rawId && method === 'GET') {
    const nodeFilter = url.searchParams.get('node');
    const arcFilter  = url.searchParams.get('arc');
    const typeFilter = url.searchParams.get('type');
    if (nodeFilter || arcFilter || typeFilter) {
      let list = WBAPI.quests.all();
      if (nodeFilter) list = list.filter(q => q.activateNode===nodeFilter || q.waypointNode===nodeFilter);
      if (typeFilter) list = list.filter(q => q.type === typeFilter);
      if (arcFilter)  list = list.filter(q => q.id.startsWith(arcFilter));
      const out = list.map(q => ({
        id:q.id, title:q.title, type:q.type,
        activateNode:q.activateNode, waypointNode:q.waypointNode, npc:q.npc,
        _meta:{ downstream:WBAPI.quests.chain(q.id).downstream.length,
                canDelete:WBAPI.quests.chain(q.id).downstream.length === 0 }
      }));
      const filters2 = [nodeFilter&&`node=${nodeFilter}`, arcFilter&&`arc=${arcFilter}`, typeFilter&&`type=${typeFilter}`].filter(Boolean);
      logRow('filter', filters2.join('  '));
      logRow('matched', `${out.length} of ${WBAPI.quests.all().length}`);
      logRow('sample', sample(out, 4));
      logResponse(method, url.pathname, 200, `${out.length} quests`);
      return json(res, 200, out);
    }
  }

  // ── /api/count[/{subtype}] — must be before the !rawId guard ────────────
  if (type === 'count') {
    const subtype = rawId; // undefined = master count
    const allNodes   = WBAPI.nodes.all();
    const allQuests  = WBAPI.quests.all();
    const allMonsters= WBAPI.monsters.all();
    const allNpcs    = WBAPI.npcs.all().filter(n=>!n._inline);
    const allTerrains= Object.keys(WBAPI.worldDb);
    const allCoords  = WBAPI.nodeCoords;
    const countBy = (arr, key) => {
      const out = {};
      arr.forEach(x => { const v = x[key]; if(v!==undefined&&v!==null) out[v]=(out[v]||0)+1; });
      return Object.fromEntries(Object.entries(out).sort((a,b)=>b[1]-a[1]));
    };

    if (!subtype) {
      const nodesByAct = countBy(allNodes.map(n=>({act:n.act})),'act');
      const questsByType = countBy(allQuests.map(q=>({type:q.type})),'type');
      const monsByTier = countBy(allMonsters.map(m=>({tier:m.tier})),'tier');
      const nodesWithCoords  = allNodes.filter(n=>allCoords[n.id]).length;
      const nodesWithQuests  = allNodes.filter(n=>(WBAPI._questsByNode[n.id]||[]).length>0).length;
      const junctions        = allNodes.filter(n=>n.junction||n.id.match(/^J\d+$/)).length;
      return json(res, 200, {
        _hint:'Master counts. Drill into: GET /api/count/nodes | /quests | /monsters | /npcs | /terrains | /coords',
        totals:{ nodes:allNodes.length, quests:allQuests.length, monsters:allMonsters.length,
                 npcs:allNpcs.length, terrains:allTerrains.length,
                 fish:(WBAPI.fishPool?.length||0)+(WBAPI.nightFishPool?.length||0),
                 lakeMagic:Object.keys(WBAPI.lakeMagicDb||{}).length, coords:Object.keys(allCoords).length },
        nodes:{ total:allNodes.length, withCoords:nodesWithCoords, withoutCoords:allNodes.length-nodesWithCoords,
                withQuests:nodesWithQuests, junctions, content:allNodes.length-junctions, byAct:nodesByAct },
        quests:{ total:allQuests.length, byType:questsByType,
                 withNpc:allQuests.filter(q=>q.npc).length, withComplete:allQuests.filter(q=>q.questComplete).length },
        monsters:{ total:allMonsters.length, byTier:monsByTier,
                   withDrops:Object.keys(WBAPI.monsterDrops||{}).length },
        npcs:{ total:allNpcs.length },
        terrains:{ total:allTerrains.length },
        routes:['nodes','quests','monsters','npcs','terrains','coords'].map(t=>`/api/count/${t}`),
      });
    }
    if (subtype==='nodes'||subtype==='node') {
      const byAct=countBy(allNodes.map(n=>({act:n.act})),'act');
      const byTerrain=countBy(allNodes.map(n=>({terrain:n.name})),'terrain');
      const wc=allNodes.filter(n=>allCoords[n.id]).length;
      const noCoords=allNodes.filter(n=>!allCoords[n.id]).map(n=>n.id);
      return json(res,200,{ type:'nodes',total:allNodes.length, byAct, byTerrain,
        withCoords:wc, withoutCoords:allNodes.length-wc,
        withQuests:allNodes.filter(n=>(WBAPI._questsByNode[n.id]||[]).length>0).length,
        withNpcs:allNodes.filter(n=>WBAPI.npcs.byNode(n.id).length>0).length,
        junctions:allNodes.filter(n=>n.junction||n.id.match(/^J\d+$/)).length,
        content:allNodes.filter(n=>!n.junction&&!n.id.match(/^J\d+$/)).length,
        nodesWithoutCoords:noCoords, filters:'GET /api/list/node?act=1&terrain=city&no_coords=true&ids=true' });
    }
    if (subtype==='quests'||subtype==='quest') {
      const byType=countBy(allQuests.map(q=>({type:q.type})),'type');
      const byArc={};
      allQuests.forEach(q=>{const arc=q.id.replace(/_act\d+$/,'').replace(/_\d+$/,'');byArc[arc]=(byArc[arc]||0)+1;});
      const topArcs=Object.fromEntries(Object.entries(byArc).sort((a,b)=>b[1]-a[1]).slice(0,20));
      const byNode=countBy(allQuests.map(q=>({node:q.activateNode})),'node');
      return json(res,200,{ type:'quests',total:allQuests.length, byType, topArcs,
        topNodes:Object.fromEntries(Object.entries(byNode).sort((a,b)=>b[1]-a[1]).slice(0,20)),
        withNpc:allQuests.filter(q=>q.npc).length, withoutNpc:allQuests.filter(q=>!q.npc).length,
        withComplete:allQuests.filter(q=>q.questComplete).length, withPassFlag:allQuests.filter(q=>q.checkPassFlag).length,
        filters:'GET /api/list/quest?type=combat&node=BK&arc=shk&has_npc=true&complete=true&ids=true' });
    }
    if (subtype==='monsters'||subtype==='monster') {
      const byTier=countBy(allMonsters.map(m=>({tier:m.tier})),'tier');
      const withDrops=Object.keys(WBAPI.monsterDrops||{}).length;
      const byTerrain={};
      allMonsters.forEach(m=>m.terrains.forEach(t=>{byTerrain[t]=(byTerrain[t]||0)+1;}));
      return json(res,200,{ type:'monsters',total:allMonsters.length, byTier, withDrops, withoutDrops:allMonsters.length-withDrops,
        withNoTerrain:allMonsters.filter(m=>m.terrains.length===0).length,
        topTerrains:Object.fromEntries(Object.entries(byTerrain).sort((a,b)=>b[1]-a[1]).slice(0,15)),
        filters:'GET /api/list/monster?tier=easy&terrain=forest&has_drop=true&ids=true' });
    }
    if (subtype==='npcs'||subtype==='npc') {
      const byNode=countBy(allNpcs.map(n=>({node:n.node})),'node');
      return json(res,200,{ type:'npcs',total:allNpcs.length,
        withQuests:allNpcs.filter(n=>(WBAPI._deps.npc(n.key)?.quests?.length||0)>0).length,
        topNodes:Object.fromEntries(Object.entries(byNode).sort((a,b)=>b[1]-a[1]).slice(0,10)),
        filters:'GET /api/list/npc?node=BK&occupation=merchant&q=guard&ids=true' });
    }
    if (subtype==='terrains'||subtype==='terrain') {
      const withMon=allTerrains.filter(t=>(WBAPI._terrainToMonsters[t]||[]).length>0).length;
      const withNodes=allTerrains.filter(t=>Object.values(WBAPI.nodeMap).some(n=>n.name===t)).length;
      return json(res,200,{ type:'terrains',total:allTerrains.length,
        withMonsters:withMon, withoutMonsters:allTerrains.length-withMon,
        usedByNodes:withNodes, unusedByNodes:allTerrains.length-withNodes,
        allKeys:allTerrains, filters:'GET /api/list/terrain?q=city&ids=true' });
    }
    if (subtype==='coords') {
      const total=Object.keys(allCoords).length;
      const inMap=allNodes.filter(n=>allCoords[n.id]).length;
      const orphan=Object.keys(allCoords).filter(k=>!WBAPI.nodeMap[k]).length;
      const noCoords=allNodes.filter(n=>!allCoords[n.id]).map(n=>n.id);
      return json(res,200,{ type:'coords',total, inNodeMap:inMap, orphanCoords:orphan,
        nodesWithoutCoords:allNodes.length-inMap, nodesWithoutCoordsList:noCoords.slice(0,50),
        note:noCoords.length>50?`...and ${noCoords.length-50} more`:'all nodes have coords',
        filters:'GET /api/coords | GET /api/list/node?no_coords=true' });
    }
    return json(res,404,{ error:`Unknown count sub-type: "${subtype}"`,
      available:['nodes','quests','monsters','npcs','terrains','coords'],
      routes:['nodes','quests','monsters','npcs','terrains','coords'].map(t=>`/api/count/${t}`),
      masterCount:'/api/count' });
  }

  // location can work without rawId (lists all locations), count is already handled above
  if (!type || (!rawId && type !== 'location')) {
    logResponse(method, url.pathname, 400, 'missing type/id');
    return json(res, 400, { error: 'Path: /api/{type}/{id}', hint:'GET /api/list for all entity types and counts', routeIndex:'/api/list' });
  }

  // ── Location (composite) ──
  if (type === 'location') {
    // /api/location — list all locations with counts (no id needed)
    if (!rawId || rawId === 'list') {
      const allLocs = WBAPI.nodes.all().map(n => {
        const q  = (WBAPI._questsByNode[n.id]||[]).length;
        const np = WBAPI.npcs.byNode(n.id).length;
        const mn = (WBAPI._nodeToMonsters?.[n.id] || (WBAPI._terrainToMonsters[n.name]||[])).length;
        return { code:n.id, label:n.label, terrain:n.name, act:n.act,
                 counts:{ quests:q, npcs:np, monsters:mn },
                 hasCoords:!!WBAPI.nodeCoords[n.id] };
      });
      const actQ = url.searchParams.get('act');
      const terrainQ = url.searchParams.get('terrain');
      const q = url.searchParams.get('q');
      const hasQuestsQ = url.searchParams.get('has_quests');
      let filtered = allLocs;
      if (actQ) filtered = filtered.filter(l=>String(l.act)===String(actQ));
      if (terrainQ) filtered = filtered.filter(l=>l.terrain===terrainQ);
      if (q) filtered = filtered.filter(l=>(l.label||'').toLowerCase().includes(q.toLowerCase())||l.code.toLowerCase().includes(q.toLowerCase()));
      if (hasQuestsQ==='true') filtered = filtered.filter(l=>l.counts.quests>0);
      if (hasQuestsQ==='false') filtered = filtered.filter(l=>l.counts.quests===0);
      const idsOnly = url.searchParams.get('ids')==='true';
      if (idsOnly) return json(res, 200, { count:filtered.length, ids:filtered.map(l=>l.code) });

      const hint = (!actQ&&!terrainQ&&!q&&!hasQuestsQ) ? {
        _hint:`Listing all ${allLocs.length} locations. Filter with: ?act=1 ?terrain=city ?q=birka ?has_quests=true ?ids=true`,
        _filters:[
          {param:'act',        example:'1',      desc:'Act number'},
          {param:'terrain',    example:'city',   desc:'Terrain key'},
          {param:'q',          example:'birka',  desc:'Label/code search'},
          {param:'has_quests', example:'true',   desc:'Only locations with quests'},
          {param:'ids',        example:'true',   desc:'IDs only'},
        ],
      } : null;
      const out = hint ? [hint, ...filtered] : filtered;
      logResponse(method, url.pathname, 200, `${filtered.length} locations`);
      return json(res, 200, out);
    }

    const prof = WBAPI.location.profile(rawId);
    if (prof) {
      const node = WBAPI.nodeMap[rawId] || {};
      const coords = WBAPI.nodeCoords[rawId] || null;
      const neighbours = Object.fromEntries(Object.entries(cellNeighbours(rawId)).map(([d, code]) => [d, code && {
        code, label:WBAPI.nodeMap[code]?.label||code, terrain:WBAPI.nodeMap[code]?.name||null }]));
      const out = {
        ...prof,
        coords,
        neighbours,
        counts: { monsters:prof.monsters?.length||0, quests:prof.quests.length, waypointQuests:prof.waypointQuests.length, npcs:prof.npcs.length, neighbours:Object.values(neighbours).filter(Boolean).length,
          flagReads:prof.flagReads.length, flagWrites:prof.flagWrites.length },
        _detail: `Full entity: GET /api/node/${rawId}`,
        _nearby: `Nearby coords: GET /api/coords/near/${rawId}?radius=8`,
        _validate: `Walkability: GET /api/graph/validate/${rawId}`,
      };
      // §DX-02kn — the heavy keys are opt-in. `location` is the orientation call,
      // and it inlined 177 full quest bodies at NUE — 264 KB of desc/passText/hint for a
      // question usually answered by `coords` and `counts`. They are DELETED from the
      // assembled object rather than assembled conditionally, so `?with=all` is the same
      // object in the same key order as before the flag existed.
      // §DX-02kr — `<collection>:summary` inlines ids and titles only: {id,title} per quest,
      // {key,name} per monster and npc. The editor's strip reads nothing else.
      const OPTIONAL = ['monsters', 'quests', 'waypointQuests', 'npcs', 'flagReads', 'flagWrites'];
      const SUMMARY = { monsters: (m) => ({ key:m.key, name:m.name }), npcs: (n) => ({ key:n.key, name:n.name }),
        quests: (q) => ({ id:q.id, title:q.title }), waypointQuests: (q) => ({ id:q.id, title:q.title }),
        flagReads: (f) => f, flagWrites: (f) => f };
      const depth = {}, unknownWith = [];
      for (const item of (url.searchParams.get('with') || '').split(',').map((x) => x.trim()).filter(Boolean)) {
        const [k, d = 'full'] = item.split(':');
        const keys = k === 'all' ? OPTIONAL : [k];
        if (!keys.every((x) => OPTIONAL.includes(x)) || !['full', 'summary'].includes(d)) { unknownWith.push(item); continue; }
        for (const x of keys) depth[x] = d;
      }
      if (unknownWith.length) {
        logResponse(method, url.pathname, 422, `location/${rawId}: unknown ?with=${unknownWith.join(',')}`);
        return json(res, 422, { error:`Unknown ?with value(s): ${unknownWith.join(', ')}`,
          available:[...OPTIONAL, 'all'], depths:['<collection>:summary', 'all:summary'] });
      }
      const withSet = new Set(OPTIONAL.filter((k) => depth[k] === 'full'));
      const omitted = OPTIONAL.filter((k) => !depth[k]);
      for (const k of omitted) delete out[k];
      for (const k of OPTIONAL) if (depth[k] === 'summary') out[k] = (out[k] || []).map(SUMMARY[k]);
      // `terrain.monsters` is the SAME roster as the top-level `monsters`, resolved through
      // the `P.<key>` proxy into full statblocks — 3,658 B of the 7,941 B LHR default, and
      // the larger half of the duplication §DX-02kn names. The two travel together: asking
      // for neither drops both, asking for `monsters` restores both. `out.terrain` is a live
      // `worldDb` reference, so this replaces it with a copy and never mutates the parse.
      if (!withSet.has('monsters') && out.terrain && 'monsters' in out.terrain) {
        const { monsters: _roster, ...thin } = out.terrain;
        out.terrain = thin;
      }
      if (omitted.length) out._with = `Inline them: GET /api/location/${rawId}?with=${omitted.join(',')} (or ?with=all). ` +
        `\`monsters\` also restores terrain.monsters. Ids and titles only: ?with=all:summary, or quests:summary and the like.`;
      logRow('location', `${rawId}  ·  ${node.label||rawId}  ·  Act ${node.act||'?'}`);
      logRow('connections', `${out.counts.monsters} monsters  ·  ${out.counts.quests} quests  ·  ${out.counts.npcs} NPCs  ·  ${out.counts.neighbours} neighbours`);
      logResponse(method, url.pathname, 200, `location/${rawId}`);
      return json(res, 200, out);
    }
    // Verbose 404 — list what's available
    const allIds = WBAPI.nodes.all().map(n=>n.id);
    logResponse(method, url.pathname, 404, `location "${rawId}" not found`);
    return json(res, 404, { error:`Location "${rawId}" not found`, hint:'GET /api/location lists all locations', allNodeCodes:allIds, count:allIds.length });
  }

  // ── Node Talk registry (NPC_DIALOGUE) ── §DX-02km
  //
  // The singular, node-keyed registry the Talk button renders, and the only world-data
  // section that had no verb at all: §DX-02cv needed six entries and hand-edited them,
  // which is the one thing §2.5 forbids. It is genuinely hybrid — 41 of 74 entries are
  // `quoteFn` closures and fourteen distinct `S_story` flags are written from inside
  // them — so a write over `quoteFn` goes through the §DX-02iv `--fns` path like any
  // other closure field, and `name`/`quote` are plain strings on all 74.
  if (type === 'npcdialogue') {
    const code = String(rawId || '').toUpperCase();
    const entry = WBAPI.npcDialogue[code];
    if (!entry) {
      const all = Object.keys(WBAPI.npcDialogue);
      logResponse(method, url.pathname, 404, `npcdialogue "${rawId}" not found`);
      return json(res, 404, { error: `No Talk entry for node "${rawId}"`,
        hint: 'GET /api/list/ids/npcdialogue lists every keyed node', count: all.length, allCodes: all });
    }

    if (method === 'GET') {
      const node = WBAPI.nodeMap[code] || null;
      const speaks = 'quoteFn' in entry ? 'quoteFn (closure — use ?fns=1 to read the source)' : 'quote';
      // §DX-02iv — the shared ?fns=1 re-read sits on the CONNECT path this handler does not
      // take, and a silent `quoteFn: null` under --fns is the failure class that rule exists
      // for: it reads as "there is no closure" rather than "you are not being shown it".
      let fnsMeta = null, shown = { ...entry };
      if (/^(1|true)$/.test(url.searchParams.get('fns') || '')) {
        const wf = WBAPI.entryWithFns('npcdialogue', code);
        if (wf.ok) { shown = { ...wf.entry }; fnsMeta = { markers: wf.fnCount, shape: "{__fn:'<source>'}", note: 'pass these back unchanged in PUT to keep the closures' }; }
        else fnsMeta = { error: wf.error };
      }
      logRow('talk', `${code}  ·  ${entry.name || '(unnamed)'}`);
      logRow('renders', speaks);
      logResponse(method, url.pathname, 200, `npcdialogue/${code}`);
      return json(res, 200, {
        entity: { ...shown, code },
        ...(fnsMeta ? { _fns: fnsMeta } : {}),
        connections: { node: node ? { code, label: node.label, act: node.act } : null },
        _meta: { speaks, canDelete: false,
          blockedBy: { reason: 'the Talk button reads this registry directly; removing an entry silences a node' } },
      });
    }

    if (method === 'PUT') {
      let body;
      try { body = await readBody(req); } catch (e) { return json(res, 400, { error:'Invalid JSON' }); }
      // `quoteFn` is deliberately NOT editable: it holds a closure, and a string write
      // inserts a second one that wins by last-key (§DX-02km's guard in editField; the
      // general form is §DX-02kp). The data half of the section — the two authored
      // strings on all 74 entries — is what this verb exists to write.
      const allowed = ['name', 'quote'];
      const unknown = Object.keys(body).filter(f => !allowed.includes(f));
      if (unknown.length || !Object.keys(body).length) {
        const err = unknown.length
          ? `Field(s) not directly editable: ${unknown.join(', ')}. Editable: ${allowed.join(', ')}`
          : 'No fields given. Editable: ' + allowed.join(', ');
        logResponse(method, url.pathname, 422, `npcdialogue/${code}: ${err}`);
        return json(res, 422, { ok:false, error: err, editable: allowed });
      }
      // All-or-nothing, validated before source is touched (§DX-01c's create shape).
      // `quote` and `quoteFn` are the same slot rendered two ways: a node that holds a
      // closure and is given a plain `quote` keeps rendering the closure, so refuse it
      // rather than write a field nothing reads (§DX-02gy's class).
      if ('quote' in body && 'quoteFn' in entry) {
        const err = `"${code}" renders through quoteFn, so a plain quote would be written and never read (§DX-02gy's class) — edit the closure by hand with the server stopped`;
        logResponse(method, url.pathname, 422, `npcdialogue/${code}: quote under a live quoteFn`);
        return json(res, 422, { ok:false, error: err });
      }
      for (const [field, value] of Object.entries(body)) {
        if (value === null) continue;
        if (typeof value !== 'string') {
          logResponse(method, url.pathname, 422, `npcdialogue/${code}: ${field} must be a string`);
          return json(res, 422, { ok:false, error:`Field "${field}" must be a string — nothing was written` });
        }
      }

      const results = [];
      for (const [field, value] of Object.entries(body)) {
        const r = WBAPI.editField('npcdialogue', code, field, value);
        results.push({ field, ok: !!r.ok, ...(r.ok ? {} : { error: r.error }) });
      }
      const allOk = results.every(r => r.ok);
      logRow('target', `npcdialogue › ${code}`);
      results.forEach(r => logRow(r.field, r.ok ? `${C.green}\u2713${C.reset}` : `${C.red}\u2717 ${r.error}${C.reset}`));
      if (!allOk) {
        logResponse(method, url.pathname, 422, `npcdialogue/${code}: no field written`);
        return json(res, 422, { ok:false, fields: results, error:'npcdialogue PUT failed — source NOT modified' });
      }
      logResponse(method, url.pathname, 200, `npcdialogue/${code} updated`);
      // The proof is the re-parse from disk, never the echo (§DX-02gy).
      return saveAndVerify(res, 200, { ok:true, fields: results }, null, null, null, () => {
        const e2 = WBAPI.npcDialogue[code];
        return Object.entries(body).map(([field, value]) => ({
          field, ok: value === null ? !(field in (e2 || {})) : (e2 || {})[field] === value,
        }));
      });
    }
  }

  // ── Terrain (WORLD_DB) ──
  if (type === 'terrain') {
    const tk = resolveId('terrain', rawId) || rawId;
    const t  = WBAPI.worldDb[tk];
    if (!t) {
      logResponse(method, url.pathname, 404, `terrain "${rawId}" not found`);
      return json(res, 404, { error: `Terrain "${rawId}" not found` });
    }

    if (method === 'GET') {
      const monsterList = (WBAPI._terrainToMonsters[tk]||[]).map(mk => ({
        key: mk, name: WBAPI.monsterPool[mk]?.name||mk, tier: WBAPI.monsterPool[mk]?.tier||'?'
      }));
      const nodes = Object.entries(WBAPI.nodeMap)
        .filter(([,n])=>n.name===tk)
        .map(([code,n])=>({ code, label:n.label, act:n.act }));
      logRow('terrain', `${t.icon||''}  ${t.label||tk}`);
      logRow('monsters', `${monsterList.length}  →  ${sample(monsterList.map(m=>m.name), 4)}`);
      logRow('nodes', nodes.length ? sample(nodes.map(n=>n.code), 6) : '(none)');
      logResponse(method, url.pathname, 200, `terrain/${tk}  ·  ${monsterList.length} monsters  ·  ${nodes.length} nodes`);
      return json(res, 200, {
        entity: { ...t, key:tk },
        connections: { monsters: monsterList, nodes },
        _meta: { canDelete: nodes.length === 0, blockedBy: nodes.length ? { nodes } : null },
      });
    }

    if (method === 'PUT') {
      let body;
      try { body = await readBody(req); } catch(e) {
        return json(res, 400, { error:'Invalid JSON' });
      }
      // §DX-02h — this handler used to set WBAPI.worldDb[tk][field] and return ok:true
      // WITHOUT calling save(): every terrain PUT reported success and persisted nothing,
      // and because the mutation lived in memory, GET read it back for the rest of the
      // process's life. That is Hazard #5 (§DX-01d/i) in a fifth write path, with the
      // read path corroborating the lie. It now writes at SOURCE level and round-trips.
      const allowed = ['label','icon','monsters'];
      const unknown = Object.keys(body).filter(f => !allowed.includes(f));
      if (unknown.length || !Object.keys(body).length) {
        const err = unknown.length
          ? `Field(s) not directly editable: ${unknown.join(', ')}. Editable: ${allowed.join(', ')}`
          : 'No fields given. Editable: ' + allowed.join(', ');
        logResponse(method, url.pathname, 422, `terrain/${tk}: ${err}`);
        return json(res, 422, { ok:false, error: err, editable: allowed });
      }
      // All-or-nothing: validate the whole body before touching source, so a bad field
      // can never leave a half-applied entry behind (§DX-01c's create-validation shape).
      for (const [field, value] of Object.entries(body)) {
        if (field === 'monsters') continue;
        if (typeof value !== 'string') {
          logResponse(method, url.pathname, 422, `terrain/${tk}: ${field} must be a string`);
          return json(res, 422, { ok:false, error:`Field "${field}" must be a string — nothing was written` });
        }
      }
      // `monsters` accepts a JSON array or a comma-separated string (./bin/api put
      // terrain sewers monsters=giant_rat,zombie). Every key is validated against
      // MONSTER_POOL by editTerrainRoster, which refuses without touching source.
      let roster = null;
      if ('monsters' in body) {
        roster = Array.isArray(body.monsters) ? body.monsters
               : (typeof body.monsters === 'string' ? body.monsters.split(',').map(s=>s.trim()).filter(Boolean) : null);
        if (!roster) {
          logResponse(method, url.pathname, 422, `terrain/${tk}: monsters must be an array or comma-separated string`);
          return json(res, 422, { ok:false, error:'Field "monsters" must be an array of monster keys or a comma-separated string — nothing was written' });
        }
      }

      const results = [];
      let warning = null;
      for (const [field, value] of Object.entries(body)) {
        const r = field === 'monsters'
          ? WBAPI.editTerrainRoster(tk, roster)
          : WBAPI.editField('terrain', tk, field, value);
        if (r.warning) warning = r.warning;
        results.push({ field, ok: !!r.ok, ...(r.ok ? {} : { error: r.error }) });
      }
      const allOk = results.every(r=>r.ok);
      logRow('target', `terrain › ${tk}`);
      results.forEach(r => logRow(r.field, r.ok ? `${C.green}✓${C.reset}` : `${C.red}✗ ${r.error}${C.reset}`));
      if (warning) logRow('warning', `${C.yellow||''}${warning}${C.reset}`);
      if (!allOk) {
        logResponse(method, url.pathname, 422, `terrain/${tk}: no field written`);
        return json(res, 422, { ok:false, fields: results, error:'terrain PUT failed — source NOT modified' });
      }
      logResponse(method, url.pathname, 200, `terrain/${tk} updated`);
      // The proof of a terrain write is the RE-PARSE from disk, not the echo: verify
      // every field against the freshly loaded WORLD_DB before reporting success.
      return saveAndVerify(res, 200, { ok:true, fields: results, ...(warning?{warning}:{}) }, null, null, null, () => {
        const t2 = WBAPI.worldDb[tk];
        if (!t2) return { ok:false, error:`terrain "${tk}" missing after reload` };
        const mism = [];
        for (const [field, value] of Object.entries(body)) {
          if (field === 'monsters') {
            const got = WBAPI._terrainToMonsters[tk] || [];
            if (got.length !== roster.length || got.some((k,i)=>k!==roster[i]))
              mism.push(`monsters: [${got.join(', ')}] != [${roster.join(', ')}]`);
          } else if (t2[field] !== value) {
            mism.push(`${field}: ${JSON.stringify(t2[field])} != ${JSON.stringify(value)}`);
          }
        }
        if (mism.length) return { ok:false, error:`terrain "${tk}" did not survive the round trip — ${mism.join(' · ')}` };
        return { verifiedOnDisk: Object.keys(body), entity: { ...t2, key:tk, monsters: WBAPI._terrainToMonsters[tk] || [] } };
      });
    }
  }

  // POST /api/section/:SECTION/sub — substitute a phrase inside a data section's comments.
  if (type === 'section' && action === 'sub' && method === 'POST') {
    let body;
    try { body = await readBody(req); } catch(e) { return json(res, 400, { error:'Invalid JSON' }); }
    const r = WBAPI.substituteComment(rawId, body.from, body.to);
    logRow('target', `section \u203a ${rawId}`);
    if (!r.ok) {
      logRow('sub', `${C.red}\u2717 ${r.error}${C.reset}`);
      logResponse(method, url.pathname, 422, `section sub failed: ${r.error}`);
      return json(res, 422, { ok:false, error:r.error });
    }
    logRow('sub', `${C.green}\u2713${C.reset} ${r.count} comment occurrence(s)  ${JSON.stringify(r.from)} \u2192 ${JSON.stringify(r.to)}`);
    logResponse(method, url.pathname, 200, `${r.count} occurrence(s) substituted in ${rawId}'s comments`);
    return saveAndVerify(res, 200, { ok:true, section:rawId, from:r.from, to:r.to, count:r.count, strategy:r.strategy }, null, null, null, () => {
      const onDisk = WBAPI.sectionText(rawId);
      return onDisk === r.expected ? { verifiedOnDisk: true } : { ok:false, error:`${rawId} on disk is not the patched section` };
    });
  }

  if (!CONNECT[type]) {
    logResponse(method, url.pathname, 400, `Unknown type "${type}"`);
    return json(res, 400, { error: `Unknown type "${type}". Use: node quest monster npc terrain location fish lake-magic count`, availableTypes: ['node','quest','monster','npc','terrain','location','fish','lake-magic','count'], routeIndex: '/api/list' });
  }

  const key = resolveId(type, rawId);

  // ── GET ──
  if (method === 'GET') {

    // GET /api/npc/{id}/speak?prompt=...&state=neutral|friendly|dearFriend
    // Claude SDK — one uncached call per request; the system block is WBAPI.npcSpeakSystem.
    // Falls back to seed replay if ANTHROPIC_API_KEY not set.
    if (type === 'npc' && action === 'speak') {
      const npc = WBAPI.birkaNpcs[key];
      if (!npc) {
        logResponse(method, url.pathname, 404, `npc "${key}" not found`);
        return json(res, 404, { error: `NPC "${key}" not found` });
      }

      const prompt    = url.searchParams.get('prompt') || 'Good afternoon.';
      const state     = url.searchParams.get('state')  || 'neutral';
      const model     = url.searchParams.get('model')  || 'claude-haiku-4-5-20251001';
      const stateData = npc[state] || npc.neutral;

      if (!stateData) {
        logResponse(method, url.pathname, 400, `npc "${key}" has no state data`);
        return json(res, 400, { error: `NPC "${key}" has no state data. Available: ${Object.keys(npc).filter(k => typeof npc[k] === 'object').join(', ')}` });
      }

      const AI_KEY = process.env.ANTHROPIC_API_KEY;

      // ── Stub fallback (no key) ──────────────────────────────────────────────
      if (!AI_KEY) {
        const reply = [stateData.greeting, stateData.dialogue].filter(Boolean).join(' ');
        logResponse(method, url.pathname, 200, `${npc.name} — seed fallback (no API key)`);
        return json(res, 200, {
          npc: key, name: npc.name, state, reply,
          status: 'SEED FALLBACK — set ANTHROPIC_API_KEY in .env for live Claude responses',
          seed: { greeting: stateData.greeting||null, dialogue: stateData.dialogue||null, special: stateData.special||null },
        });
      }

      // ── Claude voiced response ──────────────────────────────────────────────
      const { text: systemText, nodeLabel } = WBAPI.npcSpeakSystem(key, state);

      logRow('npc',    `${npc.name}  ·  state: ${state}  ·  node: ${nodeLabel}  ·  model: ${model}`);
      logRow('prompt', prompt);

      try {
        const client = new Anthropic({ apiKey: AI_KEY });
        const msg = await client.messages.create({
          model,
          max_tokens: 256,
          // No cache_control: Haiku 4.5's minimum cacheable prefix is 4096 tokens and the
          // largest of the 204 NPC system blocks is ~700; below the floor the API caches
          // nothing and reports nothing. Padding to reach it would cost more than it saves.
          system: [{ type: 'text', text: systemText }],
          messages: [{ role: 'user', content: prompt }],
        });

        const reply = msg.content?.[0]?.text || '';
        const usage = msg.usage || {};

        // ── Verbose speak log — every Claude response dated and full ───────
        const ts     = new Date().toISOString().replace('T', ' ').slice(0, 23);
        const divider = '─'.repeat(72);
        const logEntry = [
          `\n${divider}`,
          `[${ts}]  NPC: ${key} (${npc.name})  |  node: ${npc.node} (${nodeLabel})`,
          `         state: ${state}  |  model: ${model}`,
          `SYSTEM PROMPT:\n${systemText}`,
          `PROMPT: ${prompt}`,
          `REPLY:\n${reply}`,
          `TOKENS: input:${usage.input_tokens} output:${usage.output_tokens} cache_read:${usage.cache_read_input_tokens||0} cache_write:${usage.cache_creation_input_tokens||0}`,
          divider,
        ].join('\n');
        fs.appendFileSync(SPEAK_LOG_FILE, logEntry + '\n');

        logRow('reply',  reply.slice(0, 100) + (reply.length > 100 ? '…' : ''));
        logRow('tokens', `in:${usage.input_tokens} out:${usage.output_tokens} cache_read:${usage.cache_read_input_tokens||0} cache_write:${usage.cache_creation_input_tokens||0}`);
        logResponse(method, url.pathname, 200, `${npc.name} spoke  [logged → npc-speak.log]`);
        return json(res, 200, {
          npc: key, name: npc.name, state, prompt, reply, model,
          location: { code: npc.node, label: nodeLabel },
          usage: {
            input:      usage.input_tokens,
            output:     usage.output_tokens,
            cacheRead:  usage.cache_read_input_tokens    || 0,
            cacheWrite: usage.cache_creation_input_tokens || 0,
          },
        });
      } catch (e) {
        const msg = e?.message || String(e);
        logResponse(method, url.pathname, 502, `Claude error: ${msg}`);
        return json(res, 502, { error: `Claude API error: ${msg}` });
      }
    }

    // GET /api/npc/{id}/dialogue[/{field}[/{index}]]
    if (type === 'npc' && action === 'dialogue') {
      const dlg = WBAPI.npcDialogues[key];
      if (!dlg) {
        logResponse(method, url.pathname, 404, `no NPC_DIALOGUES entry for "${key}"`);
        return json(res, 404, { error:`No NPC_DIALOGUES entry for "${key}". Create one with POST /api/npc/${key}/dialogue` });
      }
      const dlgField = parts[3];
      const dlgIdx   = parts[4] !== undefined ? parseInt(parts[4], 10) : undefined;

      if (dlgField) {
        const val = dlg[dlgField];
        if (val === undefined) {
          logResponse(method, url.pathname, 404, `field "${dlgField}" not in dialogue for "${key}"`);
          return json(res, 404, { error:`Field "${dlgField}" not found. Available: ${Object.keys(dlg).join(', ')}` });
        }
        if (dlgIdx !== undefined) {
          // GET /api/npc/:key/dialogue/:array/:index
          if (!Array.isArray(val)) {
            logResponse(method, url.pathname, 400, `"${dlgField}" is not an array`);
            return json(res, 400, { error:`"${dlgField}" is not an array` });
          }
          if (isNaN(dlgIdx) || dlgIdx < 0 || dlgIdx >= val.length) {
            logResponse(method, url.pathname, 404, `${dlgField}[${dlgIdx}] out of range (length ${val.length})`);
            return json(res, 404, { error:`${dlgField}[${dlgIdx}] out of range (length: ${val.length})` });
          }
          logRow('npc', key);
          logRow('line', `${dlgField}[${dlgIdx}]  →  ${String(val[dlgIdx]).slice(0,80)}`);
          logResponse(method, url.pathname, 200, `dialogue/${key}/${dlgField}/${dlgIdx}`);
          return json(res, 200, { ok:true, key, field:dlgField, index:dlgIdx, text: val[dlgIdx] });
        }
        // GET /api/npc/:key/dialogue/:field
        logRow('npc', key);
        logRow('field', `${dlgField}  →  ${Array.isArray(val) ? val.length+' lines' : String(val).slice(0,60)}`);
        logResponse(method, url.pathname, 200, `dialogue/${key}/${dlgField}`);
        return json(res, 200, { ok:true, key, field:dlgField, value:val, ...(Array.isArray(val) ? { count:val.length } : {}) });
      }

      logRow('npc', key);
      logRow('quote', (dlg.quote||'').slice(0,80));
      const fieldSummary = Object.entries(dlg)
        .map(([f,v]) => Array.isArray(v) ? `${f}[${v.length}]` : f).join('  ·  ');
      logRow('fields', fieldSummary);
      logResponse(method, url.pathname, 200, `dialogue/${key}`);
      return json(res, 200, { ok:true, key, dialogue: dlg,
        _meta: { hasBirkaProfile: !!WBAPI.birkaNpcs[key] } });
    }

    // GET /api/monster/{id}/drop
    if (type === 'monster' && action === 'drop') {
      const drop = WBAPI.monsterDrops[key];
      if (!drop) {
        logResponse(method, url.pathname, 404, `no drop for monster "${key}"`);
        return json(res, 404, { error:`No MONSTER_DROPS entry for "${key}". Create one with POST /api/monster/${key}/drop` });
      }
      logRow('drop', dropLogLine(drop));
      logResponse(method, url.pathname, 200, `drop/${key}`);
      return json(res, 200, { ok:true, key, drop });
    }

    // GET /api/quest/{id}/chain
    if (type === 'quest' && action === 'chain') {
      const q = WBAPI.questDb[key];
      if (!q) {
        logResponse(method, url.pathname, 404, `quest "${key}" not found`);
        return json(res, 404, { error:`quest "${key}" not found` });
      }
      const chain = WBAPI.quests.chain(key);
      const enrich = id => ({
        id,
        title:       WBAPI.questDb[id]?.title,
        type:        WBAPI.questDb[id]?.type,
        activateNode:WBAPI.questDb[id]?.activateNode,
      });
      logRow('quest', `${key}  ·  ${WBAPI.questDb[key]?.title||'—'}`);
      logRow('chain', `↑${chain.upstream.length} upstream  ·  ↓${chain.downstream.length} downstream  ·  ${chain.upstream.length+1+chain.downstream.length} total`);
      logResponse(method, url.pathname, 200,
        `chain for "${key}" — length ${chain.upstream.length + 1 + chain.downstream.length}`);
      return json(res, 200, {
        id:         key,
        upstream:   chain.upstream.map(enrich),
        current:    enrich(key),
        downstream: chain.downstream.map(enrich),
        length:     chain.upstream.length + 1 + chain.downstream.length,
      });
    }

    const r = CONNECT[type](key);
    if (r) {
      // ── ENRICH: add full details to every entity GET ──────────────────────
      const ent = r.entity || {};

      // §DX-02iv — ?fns=1 re-reads the entry from source with its function bodies
      // carried as {__fn:'<source>'}. That value is what PUT accepts back without
      // dropping the closure; the default read still erases them to null.
      if (r.entity && /^(1|true)$/.test(url.searchParams.get('fns') || '')) {
        const wf = WBAPI.entryWithFns(type, key);
        if (wf.ok) {
          Object.assign(r.entity, wf.entry);
          r._fns = { markers: wf.fnCount, shape: "{__fn:'<source>'}", note: 'pass these back unchanged in PUT to keep the closures' };
        } else {
          r._fns = { error: wf.error };
        }
      }

      if (type === 'node') {
        // Full coordinates
        r.entity.coords = WBAPI.nodeCoords[key] || null;
        r.entity.neighbours = cellNeighbours(key);
        // Quest count + list on entity
        const qlist = (WBAPI._questsByNode[key]||[]);
        r.entity.questCount = qlist.length;
        r.entity.questIds   = qlist.map(q=>q.id);
        // NPC count
        r.entity.npcCount = WBAPI.npcs.byNode(key).length;
        // Walkability helpers
        r._lookups = [
          `GET /api/location/${key}`,
          `GET /api/graph/validate/${key}`,
          `GET /api/coords/near/${key}?radius=8`,
          `GET /api/list/quest?node=${key}`,
          `GET /api/list/npc?node=${key}`,
        ];
        const exits = Object.entries(r.entity.neighbours).filter(([, c]) => c).map(([d, c]) => `${d}:${c}`).join(' ');
        logRow('entity', `${ent.label||key}  ·  Act ${ent.act}  ·  terrain: ${ent.name||'—'}`);
        logRow('connections', `${qlist.length} quests  ·  ${r.entity.npcCount} NPCs  ·  ${(r.connections?.monsters||[]).length} monsters${exits?' ·  exits: '+exits:''}`);

      } else if (type === 'quest') {
        // Full node details
        const qnode = WBAPI.nodeMap[ent.activateNode];
        r.entity.nodeDetails   = qnode ? { code:ent.activateNode, label:qnode.label, terrain:qnode.name, act:qnode.act, coords:WBAPI.nodeCoords[ent.activateNode]||null } : null;
        // Full NPC details if attached
        const qnpc = ent.npc ? WBAPI.npcs.get?.(ent.npc) : null;
        r.entity.npcDetails = qnpc ? { key:qnpc.key, name:qnpc.name, node:qnpc.node, occupation:qnpc.occupation } : null;
        // All schema fields with nulls shown explicitly
        const QUEST_FIELDS = ['id','type','title','desc','passText','failText','activateNode','waypointNode',
          'npc','checkStat','checkDC','checkPassFlag','activateCond','questComplete','monster',
          'monsterHP','monsterAC','grantItem','takeItem','activateMissionBit'];
        QUEST_FIELDS.forEach(f => { if (r.entity[f] === undefined) r.entity[f] = null; });
        r._lookups = [
          `GET /api/quest/${key}/chain`,
          `GET /api/location/${ent.activateNode||''}`,
          `GET /api/list/quest?arc=${key.replace(/_act\d+$/,'')}`,
        ];
        const up = (r.connections?.upstream||[]).length, dn = (r.connections?.downstream||[]).length;
        logRow('entity', `${ent.title||key}  ·  type: ${ent.type}  ·  node: ${ent.activateNode||'—'}`);
        logRow('chain', `↑${up} upstream  ·  ↓${dn} downstream${ent.npc?' ·  NPC: '+ent.npc:''}`);

      } else if (type === 'monster') {
        // All schema fields
        const MON_FIELDS = ['key','name','tier','ac','hp','atk','dmg','xp','morale','loot'];
        MON_FIELDS.forEach(f => { if (r.entity[f] === undefined) r.entity[f] = null; });
        // Full drop details
        const drop = WBAPI.monsterDrops?.[key];
        r.entity.drop = drop || null;
        // Associated quests
        const questsWithMon = WBAPI.quests.all().filter(q=>q.monster===key);
        r.entity.questCount = questsWithMon.length;
        r.entity.questIds   = questsWithMon.map(q=>q.id);
        // Full terrain details
        if (r.connections?.terrains) {
          r.connections.terrainDetails = r.connections.terrains.map(tk => ({
            key:tk, label:WBAPI.worldDb[tk]?.label||tk, icon:WBAPI.worldDb[tk]?.icon||'',
            nodeCount: Object.values(WBAPI.nodeMap).filter(n=>n.name===tk).length
          }));
        }
        r._lookups = [
          `GET /api/loot-drop?monster=${key}`,
          `GET /api/list/monster?tier=${ent.tier||''}`,
        ];
        logRow('entity', `${ent.name||key}  ·  AC ${ent.ac}  HP ${ent.hp}  ATK +${ent.atk}  tier: ${ent.tier||'?'}`);
        logRow('terrains+quests', `${(r.connections?.terrains||[]).length} terrains  ·  ${questsWithMon.length} quest refs${drop?' ·  drop: '+dropLogLine(drop):''}`);

      } else if (type === 'npc') {
        // Full node details
        const nnode = WBAPI.nodeMap[ent.node];
        r.entity.nodeDetails = nnode ? { code:ent.node, label:nnode.label, terrain:nnode.name, act:nnode.act, coords:WBAPI.nodeCoords[ent.node]||null } : null;
        // All quests this NPC appears in — full detail
        const npcQuests = WBAPI.quests.all().filter(q=>q.npc===key);
        r.entity.questCount  = npcQuests.length;
        r.entity.questIds    = npcQuests.map(q=>q.id);
        r.entity.questsDetail= npcQuests.map(q=>({ id:q.id, title:q.title, type:q.type, activateNode:q.activateNode }));
        // All schema fields
        const NPC_FIELDS = ['key','name','node','role','occupation','desc','state'];
        NPC_FIELDS.forEach(f => { if (r.entity[f] === undefined) r.entity[f] = null; });
        r._lookups = [
          `GET /api/location/${ent.node||''}`,
          `GET /api/list/quest?node=${ent.node||''}`,
        ];
        logRow('entity', `${ent.name||key}  ·  ${ent.occupation||''}  ·  node: ${ent.node||'—'}`);
        logRow('quests', `${npcQuests.length} quests reference this NPC`);

      } else {
        const connSummary = Object.entries(r.connections||{})
          .filter(([,v]) => Array.isArray(v) ? v.length : v)
          .map(([k,v]) => `${k}:${Array.isArray(v)?v.length:1}`).join('  ·  ');
        if (connSummary) logRow('connections', connSummary);
      }

      logRow('can delete', r._meta?.canDelete ? `${C.green}yes${C.reset}` : `${C.red}no — blocked by ${JSON.stringify(r._meta?.blockedBy||{})}${C.reset}`);
      logResponse(method, url.pathname, 200, `${type}/${key}`);
      return json(res, 200, r);
    }

    // Verbose 404 — show all valid IDs for this type
    logResponse(method, url.pathname, 404, `${type} "${rawId}" not found`);
    const allIds404 = type==='node' ? WBAPI.nodes.all().map(n=>n.id)
      : type==='quest'   ? WBAPI.quests.all().map(q=>q.id)
      : type==='monster' ? WBAPI.monsters.all().map(m=>m.key)
      : type==='npc'     ? WBAPI.npcs.all().filter(n=>!n._inline).map(n=>n.key)
      : type==='terrain' ? Object.keys(WBAPI.worldDb)
      : [];
    return json(res, 404, {
      error: `${type} "${rawId}" not found`,
      hint: `Use GET /api/list/${type} to browse all ${type}s, or GET /api/list/ids/${type} for all valid IDs`,
      count: allIds404.length,
      allValidIds: allIds404,
    });
  }

  // ── PUT ──
  if (method === 'PUT') {
    let body;
    try { body = await readBody(req); } catch(e) {
      logResponse(method, url.pathname, 400, `Invalid JSON: ${e.message}`);
      return json(res, 400, { error:'Invalid JSON' });
    }

    // PUT /api/monster/:key/drop
    if (type === 'monster' && action === 'drop') {
      if (!WBAPI.monsterDrops[key]) {
        logResponse(method, url.pathname, 404, `no drop for "${key}" — create first with POST`);
        return json(res, 404, { error:`No drop for "${key}". Create with POST /api/monster/${key}/drop` });
      }
      const existing = WBAPI.monsterDrops[key];
      if (Array.isArray(existing)) {
        logResponse(method, url.pathname, 400, `drop for "${key}" is a weighted table`);
        return json(res, 400, { ok:false,
          error:`Drop for "${key}" is a weighted table of ${existing.length} entries, not a single trophy. A flat {name,icon,sell} update cannot address it.`,
          entries: existing,
          hint:`Edit the table in MONSTER_DROPS via PUT /api/monster/${key}/drop/<index> with {name,icon,sell,weight}.` });
      }
      const merged = { ...existing, ...body };
      if (body.sell !== undefined) merged.sell = Number(body.sell);
      const rep = WBAPI.replaceEntrySource('MONSTER_DROPS', key, serializeDropLiteral(key, merged));
      if (!rep.ok) { logResponse(method, url.pathname, 500, rep.error); return json(res, 500, rep); }
      WBAPI.monsterDrops[key] = merged;
      logRow('updated', `drop › ${key}  →  ${merged.icon||''} ${merged.name}  ·  ${merged.sell}gp`);
      logResponse(method, url.pathname, 200, `drop/${key} updated`);
      return saveAndRestart(res, 200, { ok:true, key, drop: merged, was: rep.was });
    }

    // PUT /api/npc/:key/dialogue[/{field}[/{index}]]
    if (type === 'npc' && action === 'dialogue') {
      if (!WBAPI.npcDialogues[key]) {
        logResponse(method, url.pathname, 404, `no dialogue for "${key}" — create first with POST`);
        return json(res, 404, { error:`No NPC_DIALOGUES entry for "${key}". Create with POST /api/npc/${key}/dialogue` });
      }
      const dlg      = WBAPI.npcDialogues[key];
      const dlgField = parts[3];
      const dlgIdx   = parts[4] !== undefined ? parseInt(parts[4], 10) : undefined;

      // PUT /api/npc/:key/dialogue/:array/:index — replace one line
      if (dlgField && dlgIdx !== undefined) {
        const arr = dlg[dlgField];
        if (!Array.isArray(arr)) {
          logResponse(method, url.pathname, 400, `"${dlgField}" is not an array`);
          return json(res, 400, { error:`"${dlgField}" is not an array` });
        }
        if (isNaN(dlgIdx) || dlgIdx < 0 || dlgIdx >= arr.length) {
          logResponse(method, url.pathname, 404, `${dlgField}[${dlgIdx}] out of range`);
          return json(res, 404, { error:`${dlgField}[${dlgIdx}] out of range (length: ${arr.length})` });
        }
        const text = body.text ?? body.line ?? body.value;
        if (text === undefined) {
          logResponse(method, url.pathname, 400, 'body.text required');
          return json(res, 400, { error:'body.text required' });
        }
        arr[dlgIdx] = String(text);
        const r = replaceSection('NPC_DIALOGUES', serializeNpcDialoguesSection());
        if (!r.ok) { logResponse(method, url.pathname, 500, r.error); return json(res, 500, r); }
        logRow('updated', `${key}.${dlgField}[${dlgIdx}]  →  ${String(text).slice(0,60)}`);
        logResponse(method, url.pathname, 200, `dialogue/${key}/${dlgField}/${dlgIdx} replaced`);
        return saveAndRestart(res, 200, { ok:true, key, field:dlgField, index:dlgIdx, text: arr[dlgIdx] });
      }

      // PUT /api/npc/:key/dialogue/quote
      if (dlgField === 'quote') {
        const text = body.text ?? body.value ?? body.quote;
        if (text === undefined) {
          logResponse(method, url.pathname, 400, 'body.text required');
          return json(res, 400, { error:'body.text required' });
        }
        dlg.quote = String(text);
        const r = replaceSection('NPC_DIALOGUES', serializeNpcDialoguesSection());
        if (!r.ok) { logResponse(method, url.pathname, 500, r.error); return json(res, 500, r); }
        logRow('updated', `${key}.quote  →  ${String(text).slice(0,80)}`);
        logResponse(method, url.pathname, 200, `dialogue/${key}/quote updated`);
        return saveAndRestart(res, 200, { ok:true, key, field:'quote', quote: dlg.quote });
      }

      // PUT /api/npc/:key/dialogue/meta — patch meta fields
      if (dlgField === 'meta') {
        const META_FIELDS = ['name','occupation','worldTruth','missionBit','enemy','node'];
        if (!dlg.meta) dlg.meta = {};
        const updated = [];
        for (const [k, v] of Object.entries(body)) {
          if (META_FIELDS.includes(k)) { dlg.meta[k] = String(v); updated.push(k); }
        }
        if (!updated.length) {
          logResponse(method, url.pathname, 400, 'no valid meta fields');
          return json(res, 400, { error:`Valid meta fields: ${META_FIELDS.join(', ')}` });
        }
        const r = replaceSection('NPC_DIALOGUES', serializeNpcDialoguesSection());
        if (!r.ok) { logResponse(method, url.pathname, 500, r.error); return json(res, 500, r); }
        logRow('updated', `${key}.meta  →  ${updated.join(', ')}`);
        logResponse(method, url.pathname, 200, `dialogue/${key}/meta updated`);
        return saveAndRestart(res, 200, { ok:true, key, field:'meta', meta: dlg.meta });
      }

      // PUT /api/npc/:key/dialogue/:array — replace whole array
      if (dlgField) {
        const ARRAY_FIELDS = ['impartial','questActive','friendly','dearFriend'];
        if (!ARRAY_FIELDS.includes(dlgField)) {
          logResponse(method, url.pathname, 400, `"${dlgField}" not a replaceable array field`);
          return json(res, 400, { error:`Replaceable array fields: ${ARRAY_FIELDS.join(', ')}. Use PUT /dialogue/quote or /dialogue/meta for those fields.` });
        }
        const lines = body.value ?? body.lines ?? body[dlgField];
        if (!Array.isArray(lines)) {
          logResponse(method, url.pathname, 400, 'body.value must be an array of strings');
          return json(res, 400, { error:'body.value must be an array of strings' });
        }
        dlg[dlgField] = lines.map(String);
        const r = replaceSection('NPC_DIALOGUES', serializeNpcDialoguesSection());
        if (!r.ok) { logResponse(method, url.pathname, 500, r.error); return json(res, 500, r); }
        logRow('replaced', `${key}.${dlgField}  →  ${lines.length} lines`);
        logResponse(method, url.pathname, 200, `dialogue/${key}/${dlgField} replaced (${lines.length} lines)`);
        return saveAndRestart(res, 200, { ok:true, key, field:dlgField, count: lines.length, value: dlg[dlgField] });
      }

      // PUT /api/npc/:key/dialogue — merge full object
      {
        const DLG_ARRAYS = ['impartial','questActive','friendly','dearFriend'];
        const DLG_META   = ['name','occupation','worldTruth','missionBit','enemy','node'];
        const vocab = new Set([...DLG_ARRAYS, 'quote', 'meta']);
        for (const e of Object.values(WBAPI.npcDialogues)) for (const f of Object.keys(e)) vocab.add(f);
        const accepted = [...vocab].sort();

        const fields = Object.keys(body);
        if (!fields.length) {
          logResponse(method, url.pathname, 400, 'empty body');
          return json(res, 400, { ok:false, error:'Body must carry at least one field', accepted });
        }
        const unknownFields = fields.filter((f) => !vocab.has(f));
        if (unknownFields.length) {
          logResponse(method, url.pathname, 400, `unknown field(s): ${unknownFields.join(', ')}`);
          return json(res, 400, { ok:false, error:`Unknown field(s) for NPC_DIALOGUES: ${unknownFields.join(', ')}`, unknownFields, accepted });
        }
        for (const f of DLG_ARRAYS) {
          if (body[f] === undefined) continue;
          if (!Array.isArray(body[f]))
            return json(res, 400, { ok:false, error:`"${f}" must be an array of strings` });
        }
        if (body.quote !== undefined && typeof body.quote === 'object')
          return json(res, 400, { ok:false, error:'"quote" must be a string' });
        if (body.meta !== undefined) {
          if (typeof body.meta !== 'object' || body.meta === null || Array.isArray(body.meta))
            return json(res, 400, { ok:false, error:'"meta" must be an object', accepted: DLG_META });
          const badMeta = Object.keys(body.meta).filter((f) => !DLG_META.includes(f));
          if (badMeta.length)
            return json(res, 400, { ok:false, error:`Unknown meta field(s): ${badMeta.join(', ')}`, unknownFields: badMeta, accepted: DLG_META });
        }

        for (const [f, v] of Object.entries(body)) {
          if (f === 'meta')                  { dlg.meta = { ...(dlg.meta || {}) }; for (const [mk, mv] of Object.entries(v)) dlg.meta[mk] = String(mv); }
          else if (DLG_ARRAYS.includes(f))   dlg[f] = v.map(String);
          else if (f === 'quote')            dlg.quote = String(v);
          else                               dlg[f] = v;
        }
        const r = replaceSection('NPC_DIALOGUES', serializeNpcDialoguesSection());
        if (!r.ok) { logResponse(method, url.pathname, 500, r.error); return json(res, 500, r); }
        logRow('updated', `dialogue › ${key}  (${fields.join(', ')})`);
        logResponse(method, url.pathname, 200, `dialogue/${key} updated`);
        return saveAndRestart(res, 200, { ok:true, key, fields, dialogue: dlg });
      }
    }

    const col = { node:WBAPI.nodeMap, quest:WBAPI.questDb, monster:WBAPI.monsterPool, npc:WBAPI.birkaNpcs }[type];
    const resolvedKey = WBAPI._findKey(col, rawId) || rawId;
    if (!col[resolvedKey]) {
      logResponse(method, url.pathname, 404, `${type} "${resolvedKey}" not found`);
      return json(res, 404, { ok:false, error:`${type} "${resolvedKey}" not found` });
    }

    logTrace('PUT', `type=${type} key=${resolvedKey} fields=${Object.keys(body).join(',')}`);

    // §CELL-08: reject deprecated fields on node PUT — exits + junction are derived, not stored
    if (type === 'node') {
      const _badPutFields = ['N','E','S','W','junction'].filter(f => f in body);
      if (_badPutFields.length) {
        logResponse(method, url.pathname, 400, `node PUT: deprecated fields ${_badPutFields.join(',')}`);
        return json(res, 400, { ok:false, error:`Fields ${_badPutFields.join(', ')} are deprecated on node PUT. Exits are derived from cell-grid adjacency — move the node with PUT /api/coords/${resolvedKey} to change its connections.`, deprecated: _badPutFields });
      }
    }

    // Auto-junction rule: if setting a directional field (N/E/S/W) on a node
    // that already has 3 connections (deg=3), automatically create a junction
    // node first so the source stays at deg=3 and the junction gets the 4th slot.
    // Body can pass autoJunction:false to bypass this behaviour.
    const autoJunctionEnabled = type === 'node' && body.autoJunction !== false;
    const autoJunctionCreated = [];
    if (autoJunctionEnabled) {
      const DIRS4 = ['N','E','S','W'];
      const OPP4  = {N:'S',S:'N',E:'W',W:'E'};
      const DR4   = {N:-1,S:1,E:0,W:0};
      const DC4   = {N:0,S:0,E:1,W:-1};
      const srcNode = WBAPI.nodeMap[resolvedKey];
      if (srcNode) {
        const currentDeg = DIRS4.filter(d => srcNode[d] && WBAPI.nodeMap[srcNode[d]]).length;
        logTrace('auto-junction check', `node=${resolvedKey} currentDeg=${currentDeg} dirFields=${DIRS4.filter(d=>d in body&&body[d]).join(',')}`);
        if (currentDeg >= 3) {
          for (const dirField of DIRS4) {
            if (!(dirField in body) || !body[dirField]) continue; // only for set directions
            if (srcNode[dirField]) continue; // slot already taken — let normal handler run
            logTrace('auto-junction trigger', `${resolvedKey}(deg=${currentDeg}).${dirField}→${body[dirField]} — will insert junction`);
            // Degree is 3 and we're trying to set the 4th slot → auto-junction
            const targetCode  = body[dirField];
            const srcCoord    = WBAPI.nodeCoords[resolvedKey];
            // Generate a junction code
            const jNums = Object.keys(WBAPI.nodeMap).filter(c=>/^J\d+$/.test(c)).map(c=>+c.slice(1));
            const jCode = `J${(jNums.length?Math.max(...jNums):0)+1}`;
            // Place junction 1 step in the chosen direction from src
            const jR = srcCoord ? srcCoord.r + DR4[dirField] : null;
            const jC = srcCoord ? srcCoord.c + DC4[dirField] : null;
            // Verify the cell is free
            const occupied = jR !== null && Object.entries(WBAPI.nodeCoords).some(([c,p]) => p.r===jR && p.c===jC);
            if (!occupied && jR !== null) {
              const srcNode2 = WBAPI.nodeMap[resolvedKey];
              const terrain  = srcNode2?.name || 'junction';
              const srcLabel = (srcNode2?.label||resolvedKey).split(/[—–]/)[0].trim().slice(0,20);
              const tgtLabel = (WBAPI.nodeMap[targetCode]?.label||targetCode).split(/[—–]/)[0].trim().slice(0,20);
              const jBody = {
                name: terrain, label: `${srcLabel} ↔ ${tgtLabel} Junction`,
                text: `Signpost says: The road between ${srcLabel} and ${tgtLabel}. Junction auto-created at degree-3 node.`,
                act: srcNode2?.act||1, junction:true,
                [OPP4[dirField]]: resolvedKey, [dirField]: targetCode,
              };
              const jEntry = serializeNodeLiteral(jCode, jBody);
              const ins = insertBeforeSectionClose('NODE_MAP', jEntry);
              logTrace('auto-junction create', `code=${jCode} at r=${jR} c=${jC} between ${resolvedKey} and ${targetCode}`);
              if (ins.ok) {
                const newNum = Object.values(WBAPI.nodeMap).reduce((m,n)=>Math.max(m,n.num||0),0)+1;
                WBAPI.nodeMap[jCode] = { ...jBody, num:newNum };
                WBAPI.nodeCoords[jCode] = { r:jR, c:jC };
                // Write coord into source
                const CS='// ◆◆◆ WORLDBUILDER:NODE_COORDS:START ◆◆◆', CE='// ◆◆◆ WORLDBUILDER:NODE_COORDS:END ◆◆◆';
                const si=WBAPI._rawSrc.indexOf(CS)+CS.length, ei=WBAPI._rawSrc.indexOf(CE);
                let sec=WBAPI._rawSrc.slice(si,ei);
                const ci=sec.lastIndexOf('\n};');
                sec=sec.slice(0,ci+1)+`  ${jCode}:{r:${jR},c:${jC}},\n`+sec.slice(ci+1);
                WBAPI._rawSrc=WBAPI._rawSrc.slice(0,si)+sec+WBAPI._rawSrc.slice(ei);
                // Wire back from target to junction
                WBAPI.editField('node', targetCode, OPP4[dirField], jCode);
                // Replace the requested field with junction connection
                body[dirField] = jCode;
                autoJunctionCreated.push({ jCode, direction:dirField, target:targetCode, at:{r:jR,c:jC} });
                logRow('auto-junction', `${resolvedKey}(deg=3) → ${jCode} → ${targetCode}`);
              }
            }
          }
        }
      }
    }

    // §DX-02gy(a) — a field name the corpus and the schema have both never seen is a typo,
    // and appending it to the entity literal makes it inert data with a green receipt.
    const vocab = fieldVocabulary(type);
    const unknown = Object.keys(body).filter((f) => f !== 'autoJunction' && !vocab.has(f));
    if (unknown.length) {
      logResponse(method, url.pathname, 400, `unknown ${type} field(s): ${unknown.join(', ')}`);
      return json(res, 400, { ok:false,
        error: `Unknown ${type} field(s): ${unknown.join(', ')}. No ${type} in the corpus carries `
             + `${unknown.length === 1 ? 'that name' : 'those names'} and the field schema does not declare `
             + `${unknown.length === 1 ? 'it' : 'them'}, so the write would land where nothing reads it.`,
        unknownFields: unknown,
        accepted: [...vocab].sort(),
        hint: `GET /api/schema/${type} for what each field means. A field that belongs to another `
            + `section has its own endpoint — see the "related" block of the schema.` });
    }

    // §DX-02gy(b) — route a `related` field to the writer that owns its section, instead of
    // appending it to this entity's literal. `drop` is declared { section:'MONSTER_DROPS' }.
    const routed = [];
    for (const field of Object.keys(body)) {
      const relSection = relatedSection(type, field);
      if (!relSection) continue;
      if (!(type === 'monster' && field === 'drop')) {
        logResponse(method, url.pathname, 400, `"${field}" lives in ${relSection}`);
        return json(res, 400, { ok:false,
          error: `"${field}" lives in ${relSection}, not on the ${type} entry, and this server has no writer that routes it there.`,
          hint: `Add one to wbapi-server.js before writing it — do not hand-edit ${relSection}.` });
      }
      const patch = typeof body[field] === 'string' ? JSON.parse(body[field]) : body[field];
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        logResponse(method, url.pathname, 400, 'drop must be an object');
        return json(res, 400, { ok:false, error:'drop must be an object {icon,name,sell}' });
      }
      const existing = WBAPI.monsterDrops[key];
      if (Array.isArray(existing)) {
        logResponse(method, url.pathname, 400, `drop for "${key}" is a weighted table`);
        return json(res, 400, { ok:false,
          error:`Drop for "${key}" is a weighted table of ${existing.length} entries, not a single trophy.`,
          hint:`PUT /api/monster/${key}/drop/<index>.` });
      }
      const merged = existing ? { ...existing, ...patch } : { icon: patch.icon || '📦', name: patch.name, sell: Number(patch.sell || 0) };
      if (patch.sell !== undefined) merged.sell = Number(patch.sell);
      if (!merged.name) {
        logResponse(method, url.pathname, 400, 'drop.name required');
        return json(res, 400, { ok:false, error:'drop.name is required' });
      }
      const w = existing
        ? WBAPI.replaceEntrySource('MONSTER_DROPS', key, serializeDropLiteral(key, merged))
        : insertBeforeSectionClose('MONSTER_DROPS', serializeDropLiteral(key, merged));
      if (!w.ok) { logResponse(method, url.pathname, 500, w.error); return json(res, 500, w); }
      WBAPI.monsterDrops[key] = merged;
      logRow(existing ? 'updated' : 'drop', `drop › ${key}  →  ${merged.icon||''} ${merged.name}  ·  ${merged.sell}gp  (routed from PUT /api/${type}/${key})`);
      routed.push({ field, section: relSection, drop: merged, created: !existing });
      delete body[field];
    }

    const results = [];
    for (const [field, value] of Object.entries(body)) {
      if (field === 'autoJunction') continue; // internal flag, not a real field
      if (typeof value === 'string' || value === null) {
        const r = WBAPI.editField(type, resolvedKey, field, value);
        // §AUDIT-03k — editField collapses a quest's display-name npc alias onto the profile
        // key. Say so in the response: a silent rewrite of what the author sent is the kind
        // of "it worked, but not the way you think" this repo keeps paying for.
        results.push({ field, ok: r.ok, error: r.error, inserted: r.inserted || false, removed: r.removed || false, strategy: 'editField',
                       ...(r.aliased ? { aliased: r.aliased } : {}) });
      } else if (Array.isArray(value) || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'object') {
        // §WBAPI-01 ph3 (+§MATH-01: plain objects too — serializeJsLiteral already handles
        // them; the old ns.put path was memory-only and silently lost on file-watch reload):
        // arrays/objects/numbers/booleans patch _rawSrc at source level (persist through save()).
        const r = WBAPI.editStructuredField(type, resolvedKey, field, value,
          { dropComments: /^(1|true)$/.test(url.searchParams.get('dropComments') || '') });
        results.push({ field, ok: r.ok, error: r.error, inserted: r.inserted || false, strategy: 'editStructuredField',
                       ...(r.droppedComments ? { droppedComments: r.droppedComments } : {}) });
      } else {
        results.push({ field, ok: false, error: `unsupported value type: ${typeof value}` });
      }
    }

    const allOk = results.every(r => r.ok);
    const failed = results.filter(r => !r.ok);
    if (!allOk) {
      logRow('target', `${type} › ${resolvedKey}`);
      failed.forEach(r => logRow(r.field, `${C.red}✗ ${r.error||'failed'}${C.reset}`));
      logResponse(method, url.pathname, 422,
        `PUT failed: ${failed.map(r => r.field + (r.error ? ' — ' + r.error : '')).join('; ')}`);
      return json(res, 422, { ok:false, error:'Some fields could not be written to source', failed, results });
    }

    logRow('target', `${type} › ${resolvedKey}`);
    results.forEach(r => logRow(r.field, `${C.green}✓${C.reset} ${r.inserted ? 'inserted' : 'updated'}`
      + (r.aliased ? `  ${C.yellow}(${r.aliased.from} → ${r.aliased.to}, §AUDIT-03k alias)${C.reset}` : '')));
    logResponse(method, url.pathname, 200, `${results.length} field${results.length>1?'s':''} written to source`);
    // Collect expected values for disk-verification (string fields only — non-string are in-memory only)
    const expectedFields = {};
    for (const r of results) {
      // §AUDIT-03k — verify against what editField actually WROTE, not what the caller sent.
      // A collapsed npc alias is a deliberate rewrite; comparing to the request made the
      // round trip report `ok:false — field mismatch` on a write that was entirely correct.
      if (r.ok && r.strategy === 'editField' && !r.removed) expectedFields[r.field] = String(r.aliased ? r.aliased.to : body[r.field]);
    }
    const putReminder = type === 'node' ? { reminder: 'Use API only: PUT /api/node/{code}, PUT /api/coords/{code} — never edit play.html directly.' } : {};
    const autoJunctionInfo = autoJunctionCreated.length
      ? { autoJunctionsCreated: autoJunctionCreated, note: `${autoJunctionCreated.length} junction(s) auto-inserted (source was deg=3). Pass autoJunction:false to bypass.` }
      : {};
    // §DX-02gy(b) — a routed field is reported as routed, with the section it went to.
    const routedInfo = routed.length ? { routed, note: routed.map((r) => `"${r.field}" was written to ${r.section}, not onto the ${type} entry`).join('; ') } : {};
    return saveAndVerify(res, 200, { ok:true, fields: results, ...routedInfo, ...autoJunctionInfo, ...putReminder }, expectedFields, type, resolvedKey);
  }

  // ── DELETE ──
  if (method === 'DELETE') {
    // Nonce-free: DELETE /api/npc/:key/dialogue/:array/:index — single line removal
    if (type === 'npc' && action === 'dialogue' && parts[3] && parts[4] !== undefined) {
      const ARRAY_FIELDS = ['impartial','questActive','friendly','dearFriend'];
      const dlgField = parts[3];
      const dlgIdx   = parseInt(parts[4], 10);
      if (!ARRAY_FIELDS.includes(dlgField)) {
        logResponse(method, url.pathname, 400, `"${dlgField}" is not a removable array`);
        return json(res, 400, { error:`Removable array fields: ${ARRAY_FIELDS.join(', ')}` });
      }
      const dlg = WBAPI.npcDialogues[key];
      if (!dlg) {
        logResponse(method, url.pathname, 404, `no NPC_DIALOGUES entry for "${key}"`);
        return json(res, 404, { error:`No NPC_DIALOGUES entry for "${key}"` });
      }
      const arr = dlg[dlgField];
      if (!Array.isArray(arr) || isNaN(dlgIdx) || dlgIdx < 0 || dlgIdx >= arr.length) {
        logResponse(method, url.pathname, 400, `${dlgField}[${dlgIdx}] out of range`);
        return json(res, 400, { error:`${dlgField}[${dlgIdx}] out of range (length: ${Array.isArray(arr) ? arr.length : 0})` });
      }
      const removed = arr.splice(dlgIdx, 1)[0];
      const r = replaceSection('NPC_DIALOGUES', serializeNpcDialoguesSection());
      if (!r.ok) { logResponse(method, url.pathname, 500, r.error); return json(res, 500, r); }
      logRow('removed', `${key}.${dlgField}[${dlgIdx}]  →  ${String(removed).slice(0,60)}`);
      logRow('remaining', arr.length);
      logResponse(method, url.pathname, 200, `removed dialogue/${key}/${dlgField}/${dlgIdx}`);
      return saveAndRestart(res, 200, { ok:true, key, field:dlgField, removed, remaining: arr.length });
    }

    // DELETE /api/{type}/{id}/field/{field} — remove one top-level field, key and all.
    // Nonce-gated like every other DELETE that removes authored data; ./bin/api unset
    // fetches it for you. `put field=null` clears a scalar and refuses a structured value
    // (§DX-02ee), so before this the write path could not delete a field at all.
    if (action === 'field' && parts[3]) {
      const fieldName = decodeURIComponent(parts[3]);
      const nonce = req.headers['x-nonce'] || url.searchParams.get('nonce');
      if (!nonce) {
        logResponse(method, url.pathname, 403, 'DELETE field requires X-Nonce');
        return json(res, 403, { ok:false,
          error:`DELETE field requires a nonce. POST /api/nonce with {type:"${type}",id:"${key}"} first, or use ./bin/api unset ${type} ${key} ${fieldName}.` });
      }
      const nc = nonceConsume(nonce, type, key);
      if (!nc.ok) {
        logResponse(method, url.pathname, 403, `nonce rejected: ${nc.error}`);
        return json(res, 403, { ok:false, error: nc.error });
      }
      const r = WBAPI.removeField(type, key, fieldName, { dropComments: url.searchParams.get('dropComments') === '1' });
      if (!r.ok) {
        logResponse(method, url.pathname, 400, r.error);
        return json(res, 400, r);
      }
      logRow('removed', `${type} › ${key}.${fieldName}  ·  was ${String(r.was).slice(0,60)}`);
      logResponse(method, url.pathname, 200, `removed ${type}/${key}/${fieldName}`);
      return saveAndRestart(res, 200, r);
    }

    // DELETE /api/monster/:key/drop — remove a drop entry (nonce type:monster, id:key)
    if (type === 'monster' && action === 'drop') {
      const nonce = req.headers['x-nonce'] || url.searchParams.get('nonce');
      if (!nonce) {
        logResponse(method, url.pathname, 403, 'DELETE drop requires X-Nonce');
        return json(res, 403, { ok:false,
          error:'DELETE drop requires a nonce. POST /api/nonce with {type:"monster",id:"<key>"} first.',
          hint:`NONCE=$(curl -s -XPOST http://localhost:${PORT}/api/nonce -H 'Content-Type: application/json' -d '{"type":"monster","id":"${key}"}' | jq -r .nonce) && curl -XDELETE http://localhost:${PORT}/api/monster/${key}/drop -H "X-Nonce: $NONCE"` });
      }
      const nc = nonceConsume(nonce, 'monster', key);
      if (!nc.ok) {
        logResponse(method, url.pathname, 403, `nonce rejected: ${nc.error}`);
        return json(res, 403, { ok:false, error: nc.error });
      }
      if (!WBAPI.monsterDrops[key]) {
        logResponse(method, url.pathname, 404, `no drop entry for "${key}"`);
        return json(res, 404, { ok:false, error:`No drop entry for "${key}"` });
      }
      // Remove the entry line from MONSTER_DROPS section in _rawSrc
      const DS = '// ◆◆◆ WORLDBUILDER:MONSTER_DROPS:START ◆◆◆';
      const DE = '// ◆◆◆ WORLDBUILDER:MONSTER_DROPS:END ◆◆◆';
      const dsIdx = WBAPI._rawSrc.indexOf(DS) + DS.length;
      const deIdx = WBAPI._rawSrc.indexOf(DE);
      if (dsIdx < DS.length || deIdx === -1) {
        logResponse(method, url.pathname, 500, 'MONSTER_DROPS section not found in source');
        return json(res, 500, { ok:false, error:'MONSTER_DROPS section markers not found in source' });
      }
      const dropSec = WBAPI._rawSrc.slice(dsIdx, deIdx);
      const lineRe  = new RegExp(`[ \\t]*${key}\\s*:\\s*\\{[^\\n]*\\},?[ \\t]*\\n`);
      const patchedDrop = dropSec.replace(lineRe, '');
      if (patchedDrop === dropSec) {
        logResponse(method, url.pathname, 404, `drop line for "${key}" not found in source text`);
        return json(res, 404, { ok:false, error:`Drop entry "${key}" not found in source text` });
      }
      WBAPI._rawSrc = WBAPI._rawSrc.slice(0, dsIdx) + patchedDrop + WBAPI._rawSrc.slice(deIdx);
      const removed = { ...WBAPI.monsterDrops[key] };
      delete WBAPI.monsterDrops[key];
      logRow('deleted', `drop › ${key}  ·  ${removed.icon||''} ${removed.name}`);
      logResponse(method, url.pathname, 200, `deleted drop/${key}`);
      return saveAndVerify(res, 200, { ok:true, key, deleted: removed }, {}, null, null);
    }

    // Require a valid nonce issued by POST /api/nonce
    const nonce = req.headers['x-nonce'] || url.searchParams.get('nonce');
    if (!nonce) {
      logResponse(method, url.pathname, 403, 'DELETE requires X-Nonce — call POST /api/nonce first');
      return json(res, 403, { ok:false, error:'DELETE requires a nonce token. Call POST /api/nonce with {type,id} first, then include the token in the X-Nonce request header.' });
    }
    const nc = nonceConsume(nonce, type, key);
    if (!nc.ok) {
      logResponse(method, url.pathname, 403, `nonce rejected: ${nc.error}`);
      return json(res, 403, { ok:false, error: nc.error });
    }

    const r = CONNECT[type](key);
    if (!r) {
      logResponse(method, url.pathname, 404, `${type} "${rawId}" not found`);
      return json(res, 404, { error: `${type} "${rawId}" not found` });
    }

    if (!r._meta.canDelete) {
      logRow('DELETE blocked', JSON.stringify(r._meta.blockedBy));
      logResponse(method, url.pathname, 409, `DELETE blocked for ${type}:${key}`);
      return json(res, 409, { ok:false, error:'Delete blocked — nested content exists',
        blockedBy: r._meta.blockedBy, connections: r.connections });
    }

    const ns = { node:WBAPI.nodes, quest:WBAPI.quests, monster:WBAPI.monsters, npc:WBAPI.npcs }[type];
    const del = ns.delete(key);
    const ent = r.entity || {};
    if (!del.ok) {
      logRow('DELETE failed', del.error || JSON.stringify(del.blockedBy || {}));
      logResponse(method, url.pathname, 409, del.error || `delete blocked for ${type}:${key}`);
      return json(res, 409, { ...del, wasEntity: r.entity });
    }
    logRow('deleted', `${type} › ${key}${ent.label||ent.name||ent.title ? '  ·  ' + (ent.label||ent.name||ent.title) : ''}`);
    if (del.dropRemoved)   logRow('cascaded', `MONSTER_DROPS › ${key}`);
    if (del.coordsRemoved) logRow('cascaded', `NODE_COORDS › ${key}`);
    if (del.coordsWarning) logRow('coords', `${C.yellow}⚠ ${del.coordsWarning}${C.reset}`);
    // §DX-01d/i — the delete family used to end here, at `json(...)`: no save, no
    // reload, and (until WBAPI.deleteEntrySource) no source patch either, so the
    // operator was told `✓ deleted` while the file on disk still held the entry.
    // Persist through the same save+reload every other write path uses, then prove
    // from the RE-PARSED collections that the entry is actually gone.
    logResponse(method, url.pathname, 200, `deleted ${type}/${key}`);
    return saveAndVerify(res, 200, { ...del, wasEntity: r.entity }, {}, null, null, () => {
      const col = { node:WBAPI.nodeMap, quest:WBAPI.questDb, monster:WBAPI.monsterPool, npc:WBAPI.birkaNpcs }[type];
      if (col[key]) {
        logRow('verify', `${C.red}✗ ${type}:${key} survived save+reload — delete did NOT persist${C.reset}`);
        return { ok:false, deleteVerified:false,
          error:`${type} "${key}" is still present after save+reload — the delete did not persist` };
      }
      logRow('verify', `${C.green}✓ ${type}:${key} absent from disk after reload${C.reset}`);
      return { deleteVerified:true };
    });
  }

  // ── POST (special operations) ──
  if (method === 'POST') {
    let body;
    try { body = await readBody(req); } catch(e) {
      logResponse(method, url.pathname, 400, `Invalid JSON: ${e.message}`);
      return json(res, 400, { error:'Invalid JSON' });
    }
    // POST /api/:type/:id/sub — substitute an authored phrase inside one entry's strings.
    // The write path for a phrase that lives inside a structured field whose literal also
    // carries comments: PUT replaces the whole literal and takes the comments with it
    // (§DX-02ix), and dropComments is the only escape it can offer. See substituteText.
    if (action === 'sub' && ['quest','node','npc','monster'].includes(type)) {
      const from = body.from, to = body.to;
      const r = WBAPI.substituteText(type, key, from, to);
      if (!r.ok) {
        logRow('target', `${type} \u203a ${key}`);
        logRow('sub', `${C.red}\u2717 ${r.error}${C.reset}`);
        logResponse(method, url.pathname, 422, `sub failed: ${r.error}`);
        return json(res, 422, { ok:false, error:r.error });
      }
      logRow('target', `${type} \u203a ${key}`);
      logRow('sub', `${C.green}\u2713${C.reset} ${r.count} occurrence(s)  ${JSON.stringify(from)} \u2192 ${JSON.stringify(to)}`);
      logResponse(method, url.pathname, 200, `${r.count} occurrence(s) substituted in ${type}/${key}`);
      return saveAndVerify(res, 200, { ok:true, key, from, to, count:r.count, strategy:r.strategy }, null, type, key);
    }

    // POST /api/npc/:key/dialogue/:array — append one line
    if (type === 'npc' && action === 'dialogue' && parts[3]) {
      const ARRAY_FIELDS = ['impartial','questActive','friendly','dearFriend'];
      const dlgField = parts[3];
      if (!ARRAY_FIELDS.includes(dlgField)) {
        logResponse(method, url.pathname, 400, `"${dlgField}" is not appendable`);
        return json(res, 400, { error:`Appendable fields: ${ARRAY_FIELDS.join(', ')}. Use PUT /dialogue/quote or /dialogue/meta for those.` });
      }
      const dlg = WBAPI.npcDialogues[key];
      if (!dlg) {
        logResponse(method, url.pathname, 404, `no NPC_DIALOGUES entry for "${key}"`);
        return json(res, 404, { error:`No NPC_DIALOGUES entry for "${key}". Create with POST /api/npc/${key}/dialogue` });
      }
      const text = body.text ?? body.line ?? body.value;
      if (!text) {
        logResponse(method, url.pathname, 400, 'body.text required');
        return json(res, 400, { error:'body.text required' });
      }
      if (!Array.isArray(dlg[dlgField])) dlg[dlgField] = [];
      dlg[dlgField].push(String(text));
      const idx = dlg[dlgField].length - 1;
      const r = replaceSection('NPC_DIALOGUES', serializeNpcDialoguesSection());
      if (!r.ok) { logResponse(method, url.pathname, 500, r.error); return json(res, 500, r); }
      logRow('appended', `${key}.${dlgField}[${idx}]  →  ${String(text).slice(0,60)}`);
      logRow('count', dlg[dlgField].length);
      logResponse(method, url.pathname, 201, `appended to dialogue/${key}/${dlgField}`);
      return saveAndRestart(res, 201, { ok:true, key, field:dlgField, index:idx, text: dlg[dlgField][idx], count: dlg[dlgField].length });
    }

    // POST /api/monster/:id/drop  — create drop entry
    if (type === 'monster' && action === 'drop') {
      if (!body.name) {
        logResponse(method, url.pathname, 400, 'body.name required');
        return json(res, 400, { error:'Required fields: name. Optional: icon, sell' });
      }
      if (WBAPI.monsterDrops[key]) {
        logResponse(method, url.pathname, 409, `drop for "${key}" already exists — use PUT to update`);
        return json(res, 409, { error:`Drop for "${key}" already exists. Use PUT /api/monster/${key}/drop to update.` });
      }
      if (!WBAPI.monsterPool[key]) {
        logResponse(method, url.pathname, 404, `monster "${key}" not found`);
        return json(res, 404, { error:`Monster "${key}" not found` });
      }
      const entry = serializeDropLiteral(key, body);
      const ins = insertBeforeSectionClose('MONSTER_DROPS', entry);
      if (!ins.ok) { logResponse(method, url.pathname, 500, ins.error); return json(res, 500, ins); }
      WBAPI.monsterDrops[key] = { icon: body.icon||'📦', name: body.name, sell: Number(body.sell||0) };
      logRow('drop', `${key}  →  ${body.icon||'📦'} ${body.name}  ·  ${body.sell||0}gp`);
      logResponse(method, url.pathname, 201, `created drop for monster/${key}`);
      return saveAndRestart(res, 201, { ok:true, key, drop: WBAPI.monsterDrops[key] });
    }

    // POST /api/npc/:id/dialogue  — create NPC_DIALOGUES entry
    if (type === 'npc' && action === 'dialogue') {
      if (!body.quote) {
        logResponse(method, url.pathname, 400, 'body.quote required');
        return json(res, 400, { error:'Required: quote (string). Optional: meta{name,occupation,worldTruth,enemy,missionBit,node}, impartial[], questActive[], friendly[], dearFriend[]; a top-level name/occupation is folded into meta' });
      }
      if (WBAPI.npcDialogues[key]) {
        logResponse(method, url.pathname, 409, `dialogue for "${key}" already exists — use PUT to update`);
        return json(res, 409, { error:`NPC_DIALOGUES entry for "${key}" already exists.` });
      }
      // serializeNpcDialogueLiteral writes meta, the four pools and quote, so anything else
      // would answer 201 and be gone after the reload. A top-level name/occupation is folded
      // into meta, where _npcDisplayName reads it; a BIRKA_NPC key already resolves without it.
      const DLG_CREATE = ['quote', 'meta', 'impartial', 'questActive', 'friendly', 'dearFriend', 'name', 'occupation', 'nonce'];
      const unknownFields = Object.keys(body).filter((f) => !DLG_CREATE.includes(f));
      if (unknownFields.length) {
        logResponse(method, url.pathname, 400, `dialogue create: unkept field(s): ${unknownFields.join(', ')}`);
        return json(res, 400, { ok:false, error:`dialogue create would drop ${unknownFields.join(', ')} and answer 201.`,
          unknownFields, accepted: DLG_CREATE.filter((f) => f !== 'nonce') });
      }
      if (body.meta !== undefined && (typeof body.meta !== 'object' || body.meta === null || Array.isArray(body.meta)))
        return json(res, 400, { ok:false, error:'"meta" must be an object' });
      const { name, occupation, nonce, ...kept } = body;
      const meta = { ...(body.meta || {}) };
      if (name && !meta.name) meta.name = name;
      if (occupation && !meta.occupation) meta.occupation = occupation;
      const enriched = { ...kept, meta };
      const entry = serializeNpcDialogueLiteral(key, enriched);
      const ins = insertBeforeSectionClose('NPC_DIALOGUES', entry);
      if (!ins.ok) { logResponse(method, url.pathname, 500, ins.error); return json(res, 500, ins); }
      WBAPI.npcDialogues[key] = enriched;
      logRow('dialogue', `${key}  ·  quote: ${body.quote.slice(0,60)}…`);
      logResponse(method, url.pathname, 201, `created dialogue for npc/${key}`);
      return saveAndRestart(res, 201, { ok:true, key, dialogue: WBAPI.npcDialogues[key] });
    }

    // POST /api/monster/:id/rename
    if (action === 'rename') {
      if (!body.name) {
        logResponse(method, url.pathname, 400, 'body.name required');
        return json(res, 400, { error:'body.name required' });
      }
      const r = WBAPI.monsters.rename(key, body.name);
      logRow('monster', key);
      logRow('rename', r.ok ? `"${r.from}" → "${r.to}"  (key unchanged  ·  ${r.terrains?.length||0} terrains)` : r.error);
      logResponse(method, url.pathname, r.ok ? 200 : 400, r.ok ? `renamed` : r.error);
      return json(res, r.ok ? 200 : 400, { ...r, ...(r.ok ? monsterConnections(key) : {}) });
    }

    // POST /api/monster/:id/fork
    if (action === 'fork') {
      if (!body.newKey) {
        logResponse(method, url.pathname, 400, 'body.newKey required');
        return json(res, 400, { error:'body.newKey required' });
      }
      const r = WBAPI.monsters.fork(key, body.newKey, body.overrides);
      logRow('fork', `${key}  →  ${body.newKey}`);
      if (body.overrides) logRow('overrides', JSON.stringify(body.overrides));
      logResponse(method, url.pathname, r.ok ? 201 : 400, r.ok ? `forked ${key} → ${body.newKey}` : r.error);
      return json(res, r.ok ? 201 : 400, { ...r, ...(r.ok ? monsterConnections(body.newKey) : {}) });
    }

    // POST /api/terrain/:id/swap
    if (action === 'swap') {
      if (!body.oldKey || !body.newKey) {
        logResponse(method, url.pathname, 400, 'body.oldKey and body.newKey required');
        return json(res, 400, { error:'body.oldKey and body.newKey required' });
      }
      const r = WBAPI.worlds.swapMonster(key, body.oldKey, body.newKey);
      logRow('terrain', key);
      logRow('swap', `${body.oldKey}  →  ${body.newKey}`);
      logResponse(method, url.pathname, r.ok ? 200 : 400, r.ok ? `swapped in terrain/${key}` : r.error);
      return json(res, r.ok ? 200 : 400, r);
    }

    // POST /api/node/:id/move
    if (action === 'move') {
      if (!body.newCode) {
        logResponse(method, url.pathname, 400, 'body.newCode required');
        return json(res, 400, { error:'body.newCode required' });
      }
      if (!WBAPI.nodeMap[key]) {
        logResponse(method, url.pathname, 404, `Node "${key}" not found`);
        return json(res, 404, { error:`Node "${key}" not found` });
      }
      if (WBAPI.nodeMap[body.newCode]) {
        logResponse(method, url.pathname, 409, `Code "${body.newCode}" already exists`);
        return json(res, 409, { error:`Code "${body.newCode}" already exists` });
      }
      WBAPI.nodeMap[body.newCode] = { ...WBAPI.nodeMap[key] };
      if (WBAPI.nodeCoords[key]) { WBAPI.nodeCoords[body.newCode] = WBAPI.nodeCoords[key]; delete WBAPI.nodeCoords[key]; }
      let qUpdated = 0, nUpdated = 0;
      for (const q of Object.values(WBAPI.questDb))
        for (const f of ['activateNode','waypointNode'])
          if (q[f] === key) { q[f] = body.newCode; qUpdated++; }
      for (const n of Object.values(WBAPI.birkaNpcs))
        if (n.node === key) { n.node = body.newCode; nUpdated++; }
      delete WBAPI.nodeMap[key];
      // Patch _rawSrc so the key rename survives the next save
      const renamed = WBAPI.renameNodeKey(key, body.newCode);
      WBAPI._buildIndexes();
      logRow('move', `${key}  →  ${body.newCode}`);
      logRow('updated refs', `${qUpdated} quests  ·  ${nUpdated} NPCs`);
      logRow('rawSrc sections', `${renamed.sections} patched`);
      logResponse(method, url.pathname, 200, `moved node/${key} → ${body.newCode}`);
      return json(res, 200, { ok:true, from:key, to:body.newCode, questsUpdated:qUpdated, npcsUpdated:nUpdated,
        rawSrcSections: renamed.sections, ...nodeConnections(body.newCode) });
    }
  }

  logResponse(method, url.pathname, 405, `Method ${method} not allowed`);
  json(res, 405, { error:`Method ${method} not allowed on ${url.pathname}` });
}

// ═══════════════════════════════════════════════════════════════════════════
// Server
// ═══════════════════════════════════════════════════════════════════════════
async function onRequest(req, res) {
  const declared = parseInt(req.headers['content-length'] || '', 10);
  if (declared > BODY_MAX) {
    // Answering while the sender is still writing lets the close reach it first
    // (EPIPE, no reason given), so a body within DRAIN_MAX is discarded unparsed
    // and the 413 goes out once it has arrived.
    const refuse = () => {
      logResponse(req.method, req.url, 413, `body of ${declared} bytes refused unread`);
      res.writeHead(413, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ ok: false, error: `request body of ${declared} bytes exceeds the ${BODY_MAX}-byte limit` }));
    };
    if (declared > BODY_MAX * 8) return refuse();
    req.on('end', refuse);
    req.on('error', () => {});
    req.resume();
    return;
  }
  try {
    await route(req, res);
  } catch(e) {
    log('ERROR', `Unhandled exception: ${e.message}`, { stack: e.stack?.split('\n')[1]?.trim() });
    json(res, 500, { error: e.message });
  }
}
const server = TLS ? https.createServer(TLS, onRequest) : http.createServer(onRequest);

// Port 1367 wins: if another instance already owns the port, exit cleanly
// so the wbapi-toggle restart loop does NOT relaunch (exit 0 ≠ exit 67).
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    writeError(`Port ${PORT} already in use — port 1367 wins; this instance exits.`);
    process.exit(0);
  }
  writeError(`server.listen failed: ${err.message}`, err.stack);
  process.exit(1);
});

server.listen(PORT, BIND_ADDR, () => {
  // §MESH-01 b/c: seed the peer table from the static bootstrap ladder and start
  // the gossip heartbeat. With no peers configured every round is a cheap no-op,
  // so a solo dev server (:1367) is completely unaffected.
  loadStaticPeers();
  setInterval(() => { meshGossipRound(); persistPeerCache(); }, MESH_GOSSIP_MS).unref();
  // §MESH-01d: pull the text-file backup (gist/PHP/scp'd file), then start the
  // tracker announce heartbeat. Both are no-ops when nothing is configured.
  // §MESH-01-FU 12: in tracker mode the bootstrap's `tracker <url>` lines feed
  // FEDERATION (addTrackerUrl), so the post-fetch round is the federate one.
  fetchBootstrapUrls().then(() => TRACKER_MODE ? trackerFederateRound() : trackerAnnounceRound());
  if (!TRACKER_MODE) packApplyQueued().then(ledgerReleaseHeld).catch((e) => logRow('pack', `${C.red}✗ apply queue: ${e.message}${C.reset}`));
  setInterval(trackerAnnounceRound, MESH_ANNOUNCE_MS).unref();
  // §MESH-01d2: tracker federation heartbeat. Started unconditionally in
  // tracker mode (a round with no peers is a no-op) — peers.txt/BOOTSTRAP_URLS
  // can add federation peers at/after boot, not just --tracker-peer flags.
  if (TRACKER_MODE) {
    trackerLoadCache();   // §MESH-01-FU 12: serve peers immediately after a quick restart
    setInterval(trackerPersist, TRACKER_PERSIST_MS).unref();
    trackerFederateRound();
    setInterval(trackerFederateRound, MESH_ANNOUNCE_MS).unref();
    if (TRACKER_PEER_URLS.length) console.log(`  Federate:  ${TRACKER_PEER_URLS.join(', ')}`);
  }
  if (TRACKER_MODE) console.log(`  Mode:      TRACKER (rendezvous only — /api/tracker/announce + /peers; worlds grouped by proto/engineVer/worldHash)`);
  if (MESH.peers.size) console.log(`  Mesh:      ${MESH.peers.size} bootstrap peer(s) · serverId ${getServerId().slice(0, 8)} · worldHash ${getManifest().worldHash}`);
  if (meshConfigured()) console.log(`  Reach:     bind ${BIND_ADDR} · advertise ${meshAdvertise()}`);
  for (const w of meshReachabilityWarnings())
    console.warn(`${C.bold}${C.yellow}  ⚠ MESH REACHABILITY:${C.reset}${C.yellow} ${w}${C.reset}`);
  const line = '═'.repeat(60);
  console.log(`\n${C.bold}${C.magenta}${line}${C.reset}`);
  console.log(`${C.bold}  WBAPI Server  —  http://localhost:${PORT}/api${C.reset}`);
  console.log(`${C.dim}  Paul Richeson  —  MIT License  —  Public Domain${C.reset}`);
  console.log(`${C.magenta}${line}${C.reset}`);
  console.log(`  Game file: ${C.cyan}${GAME_FILE}${C.reset}`);
  console.log(`  Log file:  ${C.cyan}${LOG_FILE}${C.reset}`);
  const modeColor = { fast: C.dim, debug: C.yellow, trace: C.cyan }[currentMode] || C.white;
  console.log(`  Mode:      ${modeColor}${C.bold}${currentMode.toUpperCase()}${C.reset}  ${C.dim}verbose=${VERBOSE} trace=${TRACE}  · ./bin/api mode [fast|debug|trace]${C.reset}`);
  console.log(`\n  ${C.dim}Endpoints:${C.reset}`);
  const routes = [
    ['GET',    '/api/help[/{topic}]             → man-page style docs (read|write|nonce|wizard|curl|...)'],
    ['GET',    '/api/ping'],
    ['GET',    '/api/mode'],
    ['POST',   '/api/mode                           body: {mode} (fast|debug|trace)'],
    ['GET',    '/api/source                         → raw HTML source (worldbuilder Load from Server)'],
    ['GET',    '/api/audit[?format=text]             → integrity scan (errors/warnings/suggestions/connectivity)'],
    ['GET',    '/api/audit/data[?format=text&section=node|quest|monster|terrain|coords]  → deep schema + bloat + explosion validator'],
    ['POST',   '/api/audit/data/clean[?dryRun=true]   → remove explosion J-nodes + orphan coords'],
    ['GET',    '/api/audit/map[?format=text]         → map layout: density / market-proximity / missing-coords'],
    ['POST',   '/api/layout/apply                    body: {coords:{code:{r,c},...}} → mass-update NODE_COORDS'],
    ['GET',    '/api/roads                           → road net for the overlay: ROAD_RUNS + cells/junctions + pins file (§NAV-01h)'],
    ['GET',    '/api/roads/pins                      → roads-pins.json: {pins, links, locked} (§NAV-01g worldbuilder)'],
    ['PUT',    '/api/roads/pins                      body: {pins, links} → save the authored net (locked preserved; §NAV-01h)'],
    ['PUT',    '/api/roads                           Reweave Net: build-roads.js --apply + check:roads (rollback on red; §NAV-01h)'],
    ['PUT',    '/api/roads/lock                      body: {code, locked} → 🔒 toggle; geo-seed never moves locked cities'],
    ['GET',    '/api/cell/:r/:c                      → node at grid cell (code, terrain, exits)'],
    ['GET',    '/api/cell/:r/:c/neighbors            → N/E/S/W neighbors of cell (code, terrain, passable)'],
    ['GET',    '/api/grid/region?r1=&c1=&r2=&c2=    → 2D array of cells in bounding box'],
    ['GET',    '/api/grid/heatmap                    → all cells with adjacency heat (0-4)'],
    ['GET',    '/api/grid/reachability[?hub=LHR]     → reachable vs unreachable cells from hub'],
    ['POST',   '/api/session/nonce                   → {nonce, serverId, ttlMs} — single-use challenge for a signed session/start (§MESH-03a)'],
    ['POST',   '/api/session/start                   body: {name, seed?, playerKey?, pub?, nonce?, sig?, transfers?, xpub?, xsig?} → {sessionId, pid, ledgerPid, r, c, node, desc, exits} (pub+sig over "codex-session-v1\\n<serverId>\\n<nonce>" proves a player key; playerKey alone is the legacy bearer id, refused once bound or under MESH_REQUIRE_PLAYER_SIG; transfers: [{from, to, sig}] hands a bound character to a new key; xpub + xsig publish a signed ECDH key for private messages)'],
    ['POST',   '/api/session/move                    body: {sessionId, dir} → {r, c, node, desc, exits, players, room, encounter}'],
    ['GET',    '/api/session/look?sessionId=          → current cell + exits + co-present players + room (§NAV-01f MUD room object)'],
    ['GET',    '/api/session/who                     → all active sessions'],
    ['POST',   '/api/session/say                     body: {sessionId, msg} → chat broadcast (look/start replay the last few lines per cell)'],
    ['GET',    '/api/session/dmkey?pid=               → {pid, name, pub, xpub, xsig, server} — a keyed player\'s message key, local or from a gossip peer\'s roster (§MESH-03f-FU)'],
    ['POST',   '/api/session/dm                      body: {sessionId, env: {v:1, to, from, ts, epk, iv, ct, sig}} → end-to-end private message, SSE "dm" on the recipient\'s server, relayed by POST /api/mesh/dm; nothing stored offline (§MESH-03f-FU)'],
    ['POST',   '/api/session/end                     body: {sessionId} → remove session'],
    ['GET',    '/api/session/events?sessionId=        → SSE stream (player_arrived, chat)'],
    ['POST',   '/api/sentry/deploy                   body: {node, dailyFee?} → station a §MESH-01h sentry bot at a junction (suppresses encounters + auto-assists there)'],
    ['POST',   '/api/sentry/recall                   body: {sentryId} → recall a sentry'],
    ['GET',    '/api/sentry/list                     → all deployed sentries'],
    ['POST',   '/api/ledger/mint                     body: {sessionId, item:{key,name,qty?}, quest?} → §MESH-01i mint event (mintId = [serverId, seq]; only minted items trade). A pack item needs quest: the pack quest whose reward grants it, at most that reward per player (§MESH-03e-FU)'],
    ['GET',    '/api/ledger/owner?mintId=            → ownership resolution (pure fn of the chains; carries the voided double-spend hashes)'],
    ['GET',    '/api/ledger/owned?pid=               → every item a pid currently owns [{mintId, mintKey, item, tipHash}] (the trade UI read surface)'],
    ['GET',    '/api/ledger/chain[?pid=]             → a player’s hash chain (or the full event log)'],
    ['GET',    '/api/ledger/held                     → foreign events held for packs not applied here, each missing pack with its state (§MESH-03e)'],
    ['GET',    '/api/ledger/status                   → ledger seq/events/origins/pending trades'],
    ['POST',   '/api/ledger/ingest                   body: {serverId, proto, engineVer, worldHash, universeHash, addr?, events:[…]} → validated foreign-event ingest (the gossip PUSH receive path; compat+ACL gated)'],
    ['POST',   '/api/ledger/sync                     body: {serverId, proto, engineVer, worldHash, addr?, vv} → events above the caller’s vv (anti-entropy PULL; compat+ACL gated)'],
    ['POST',   '/api/trade/propose                   body: {sessionId, to, give:[mintId…], want:[mintId…]} → {tradeId, ttlMs} (60s)'],
    ['POST',   '/api/trade/accept                    body: {tradeId, sessionId} → ONE co-signed dual-chain trade event'],
    ['POST',   '/api/trade/cancel                    body: {tradeId} → drop the proposal (no event)'],
    ['GET',    '/api/schema[/{type}]                → canonical field schema'],
    ['GET',    '/api/flags                          → list _S_DEFAULTS flags'],
    ['POST',   '/api/flags                          body: {name, defaultValue, comment?}'],
    ['GET',    '/api/list/{node|quest|monster|npc|terrain}[?node=&terrain=&type=]'],
    ['GET',    '/api/quest?node={code}              → filter quests (shorthand)'],
    ['GET',    '/api/{node|quest|monster|npc|terrain}/{id}  → entity + connections + _meta'],
    ['GET',    '/api/quest/{id}/chain               → upstream + downstream chain'],
    ['GET',    '/api/location/{code}               → composite view'],
    ['PUT',    '/api/{node|quest|monster|npc}/{id}  body: {field:value,...}'],
    ['PUT',    '/api/terrain/{id}                  body: {label?,icon?,monsters?:[keys]}'],
    ['POST',   '/api/nonce                          body: {type,id} → 16-char token (required for DELETE)'],
    ['DELETE', '/api/{node|quest|monster|npc}/{id}  X-Nonce: <token> required (409 if nested content)'],
    ['POST',   '/api/quest                          body: {id, type, title, activateNode, ...}'],
    ['POST',   '/api/node                           body: {code, name, label, act, ...}'],
    ['POST',   '/api/terrain                        body: {key, label, icon?, monsters:[keys]}'],
    ['POST',   '/api/monster                        body: {key, name, ac?, hp?, atk?, dmg?, xp?, tier?}'],
    ['POST',   '/api/npc                           body: {key, name, node, occupation?, neutral?, friendly?, dearFriend?}'],
    ['GET',    '/api/export/{collection}[?format=json|js|module]  → node_map|quest_db|monster_pool|world_db|...'],
    ['GET',    '/api/fish[/{key}][?rank=&night=]     → fish list or single'],
    ['POST',   '/api/fish/simulate                  body: {dexMod, catchMod, typeMod, luckMod, rodBonus}'],
    ['POST',   '/api/fish                           body: {key, name, rank, desc?, isNight?}'],
    ['GET',    '/api/lake-magic[/{key}][?effect=&minRank=] → magic item list or single'],
    ['POST',   '/api/lake-magic                     body: {key, name, effect, ...}'],
    ['GET',    '/api/drops[?sell=&q=]                → drop table list/filter'],
    ['GET',    '/api/monster/{id}/drop              → single drop entry'],
    ['POST',   '/api/monster/{id}/drop              body: {name, icon?, sell?}'],
    ['PUT',    '/api/monster/{id}/drop              body: {name?, icon?, sell?}'],
    ['DELETE', '/api/monster/{id}/drop              X-Nonce: <token>  (nonce type:monster,id:key)'],
    ['GET',    '/api/loot                           → d100 consumable table (potions/scrolls/gold) with rollRanges, gap'],
    ['PUT',    '/api/loot                           body: {entries:[{weight,_type},...]}  (consumables only — no magic weapons)'],
    ['PUT',    '/api/loot/{index}                   body: {weight?,_type?}'],
    ['GET',    '/api/loot-drop[?terrain=&monster=&fishing=&bonus=&name=] → unified drop query (monster+fishing)'],
    ['GET',    '/api/context/{NODE} | /api/context?arc=<arc> → questline neighbourhood: quests, npcs, flags read/written, unwritten flags, deadlocks, cell primacy'],
    ['POST',   '/api/context/prove  {quests:[…]}         → the mission wizard\'s Prove step: unstandable nodes, unwritten gate flags, self-deadlocks in a draft arc'],
    ['GET',    '/api/npc/{id}/dialogue[/{field}[/{index}]]  → whole entry, one field, or one line'],
    ['POST',   '/api/npc/{id}/dialogue              body: {quote, meta?, impartial?, ...}  (create)'],
    ['PUT',    '/api/npc/{id}/dialogue              body: {quote?,meta?,impartial?,...}  (merge whole entry)'],
    ['POST',   '/api/npc/{id}/dialogue/{array}      body: {text}  (append line)'],
    ['PUT',    '/api/npc/{id}/dialogue/quote        body: {text}'],
    ['PUT',    '/api/npc/{id}/dialogue/meta         body: {worldTruth?,missionBit?,...}'],
    ['PUT',    '/api/npc/{id}/dialogue/{array}      body: {value:[...]}  (replace array)'],
    ['PUT',    '/api/npc/{id}/dialogue/{array}/{i}  body: {text}  (replace one line)'],
    ['DELETE', '/api/npc/{id}/dialogue/{array}/{i}  (nonce-free — removes one line)'],
    ['DELETE', '/api/{type}/{id}/field/{field}    remove one top-level field (nonce; ./bin/api unset)'],
    ['POST',   '/api/monster/{id}/rename            body: {name}'],
    ['POST',   '/api/monster/{id}/fork              body: {newKey, overrides?}'],
    ['POST',   '/api/terrain/{id}/swap              body: {oldKey, newKey}'],
    ['POST',   '/api/node/{id}/move                 body: {newCode}'],
    ['POST',   '/api/save                           body: {outputPath?}'],
    ['POST',   '/api/reload'],
    ['POST',   '/api/restart                        → exit(0); external process handles relaunch'],
  ];
  const methodColor = { GET:C.green, PUT:C.yellow, DELETE:C.red, POST:C.blue };
  for (const [m, path] of routes)
    console.log(`  ${(methodColor[m]||C.white)+m.padEnd(7)+C.reset} ${C.dim}${path}${C.reset}`);
  console.log(`${C.magenta}${line}${C.reset}`);

  // ── Quick-start examples ──
  const b = `http://localhost:${PORT}`;
  console.log(`\n${C.bold}  Quick-start examples${C.reset}`);
  console.log(`  ${C.dim}Open in browser (or edit.html):${C.reset}`);
  console.log(`    ${C.cyan}open edit.html${C.reset}  ${C.dim}← click "Localhost Server" card${C.reset}`);
  console.log(`\n  ${C.dim}curl:${C.reset}`);
  console.log(`    ${C.green}curl${C.reset} ${C.dim}${b}/api/ping${C.reset}`);
  console.log(`    ${C.green}curl${C.reset} ${C.dim}${b}/api/node/BK${C.reset}           ${C.dim}# node by code${C.reset}`);
  console.log(`    ${C.green}curl${C.reset} ${C.dim}${b}/api/quest/quest_wis_01${C.reset}  ${C.dim}# quest by id${C.reset}`);
  console.log(`    ${C.green}curl${C.reset} ${C.dim}${b}/api/monster/goblin${C.reset}     ${C.dim}# monster by key${C.reset}`);
  console.log(`    ${C.green}curl${C.reset} ${C.dim}${b}/api/list/node${C.reset}          ${C.dim}# full node list${C.reset}`);
  console.log(`    ${C.green}curl${C.reset} ${C.dim}${b}/api/audit${C.reset}             ${C.dim}# integrity report${C.reset}`);
  console.log(`    ${C.green}curl${C.reset} ${C.dim}${b}/api/source${C.reset} ${C.dim}-o out.html${C.reset}  ${C.dim}# download game HTML${C.reset}`);
  console.log(`\n  ${C.dim}Delete with nonce:${C.reset}`);
  console.log(`    ${C.yellow}NONCE=$(curl -s -XPOST ${b}/api/nonce -H 'Content-Type: application/json'${C.reset}`);
  console.log(`    ${C.yellow}      -d '{"type":"node","id":"XX"}' | jq -r .nonce)${C.reset}`);
  console.log(`    ${C.red}curl${C.reset} ${C.dim}-XDELETE ${b}/api/node/XX -H "X-Nonce: \$NONCE"${C.reset}`);
  console.log(`${C.magenta}${line}${C.reset}\n`);

  clearError(); // successful start — remove any stale error file
  setInterval(sessionPrune, SESSION_TTL / 2).unref(); // prune stale sessions every 15 min, even without traffic
  log('INFO', `Server listening on http://127.0.0.1:${PORT}`);
  logStream.write('═'.repeat(60) + '\n');

  // Crash handlers — write error file and log the stack, then exit cleanly.
  // The server never exits with code 67. All restart/relaunch is handled by
  // an external process (monitor-snapshots.py keepalive or wbapi-toggle.sh).
  // Crashes exit 1 (hard stop). POST /api/restart exits 0 (clean stop).
  process.on('uncaughtException', (err) => {
    writeError(`CRASH uncaughtException: ${err.message}`, err.stack);
    logStream.write(`CRASH: ${err.stack || err.message}\n`);
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? reason.message : String(reason);
    const stack = reason instanceof Error ? reason.stack : '';
    writeError(`CRASH unhandledRejection: ${msg}`, stack);
    logStream.write(`CRASH (rejection): ${stack || msg}\n`);
    process.exit(1);
  });

  // Watch for external edits to the game file and auto-reload
  let _watchDebounce = null;
  let _lastMtime = fs.statSync(GAME_FILE).mtimeMs;
  fs.watch(GAME_FILE, () => {
    clearTimeout(_watchDebounce);
    _watchDebounce = setTimeout(() => {
      try {
        const mtime = fs.statSync(GAME_FILE).mtimeMs;
        if (mtime === _lastMtime) return; // no actual change
        _lastMtime = mtime;
        log('LOAD', `External edit detected — reloading ${path.basename(GAME_FILE)}`);
        reload();
      } catch (e) {
        log('INFO', `Watch reload failed: ${e.message}`);
      }
    }, 200);
  });
});
