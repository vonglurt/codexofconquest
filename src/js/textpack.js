// SPDX-License-Identifier: MIT — Copyright (c) 2026 Paul Richeson
'use strict';
// textpack.js — the coc-textpack v1 exchange for quest wording (docs/api/textpack.md).
//
// A pack is plain text: one `=== <quest id>` block per quest, one `--- <field> @<rev>`
// block per text field. The rev is a hash of the value the pack was pulled from, so an
// apply can prove the editor saw what is on disk now and refuse anything stale.

const crypto = require('crypto');

const TEXT_FIELDS = ['title', 'desc', 'hint', 'passText', 'failText', 'vignetteText', 'rumor'];
const ALWAYS_SHOWN = new Set(['title', 'desc', 'hint', 'passText', 'failText']);
const HEADER = '#coc-textpack v1';
const BAD_LINE = /^(=== |--- )/;

function rev(id, field, value) {
  return crypto.createHash('sha256').update(`${id}\u0000${field}\u0000${value}`).digest('hex').slice(0, 8);
}

// An arc is a quest id less its step: `quest_kg_01` → `quest_kg`, `ada02_act1` → `ada02`,
// `ath_c1a1` → `ath_c1`, `quest_d0201_a1` → `quest_d0201`. An id with no step is its own arc.
const STEP = [/_act\d+$/, /(?<=c\d+)a\d+$/, /_a\d+$/, /_\d+$/];
function arcOf(id) {
  for (const re of STEP) if (re.test(id)) return id.replace(re, '');
  return id;
}

function naturalSort(ids) {
  return [...ids].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

function fieldState(q, field) {
  if (!Object.prototype.hasOwnProperty.call(q, field) || q[field] === undefined) return { kind: 'absent' };
  const v = q[field];
  if (typeof v === 'string') return { kind: 'text', value: v };
  return { kind: 'locked' };
}

function place(W, code) {
  if (!code) return null;
  const n = W.nodeMap[code];
  return n && n.label ? `${code} ${n.label}` : code;
}

function contextLine(W, id, inScope) {
  const q = W.questDb[id] || {};
  const s = (W._questSeq && W._questSeq[id]) || { upstream: new Set(), downstream: new Set() };
  const up = naturalSort([...s.upstream].filter((x) => inScope.has(x)));
  const down = naturalSort([...s.downstream].filter((x) => inScope.has(x)));
  const from = place(W, q.activateNode), to = place(W, q.waypointNode);
  const where = from && to && from !== to ? `${from} → ${to}` : (from || to || 'no node');
  let npc = q.npc ? String(q.npc) : null;
  if (npc && W.birkaNpcs && W.birkaNpcs[npc] && W.birkaNpcs[npc].name) npc = `${npc} (${W.birkaNpcs[npc].name})`;
  const items = q.completion && Array.isArray(q.completion.items) && q.completion.items.length
    ? ` · reward: ${q.completion.items.join(', ')}` : '';
  const rolls = q.schema === 'UQF-1.0' && Array.isArray(q.bits) && q.bits.some((x) => x && x.kind === 'skill_check');
  const unshown = rolls ? '' : ' · failText unshown (no skill_check bit)';
  return `#ctx ${q.type || '?'} · ${where} · npc ${npc || '—'} · after: ${up.join(', ') || '—'}`
    + ` · before: ${down.join(', ') || '—'}${items}${unshown}`;
}

function resolveIds(W, scope) {
  const all = Object.keys(W.questDb);
  if (scope.all) return { ids: naturalSort(all), label: 'all' };
  const ids = [], missing = [];
  for (const a of scope.arcs || []) {
    const hit = all.filter((id) => arcOf(id) === a);
    if (!hit.length) missing.push(`arc ${a}`);
    ids.push(...hit);
  }
  for (const id of scope.ids || []) {
    if (W.questDb[id]) ids.push(id); else missing.push(`quest ${id}`);
  }
  const label = [...(scope.arcs || []).map((a) => `arc=${a}`), ...(scope.ids || []).map((i) => `id=${i}`)].join(' ');
  return { ids: naturalSort(new Set(ids)), label, missing };
}

function emitPack(W, scope, opts = {}) {
  const r = resolveIds(W, scope);
  if (r.missing && r.missing.length) return { ok: false, error: `not found: ${r.missing.join(', ')}` };
  if (!r.ids.length) return { ok: false, error: 'nothing in scope: give arcs, ids, or all' };
  const inScope = new Set(r.ids);
  const out = [HEADER, `#scope ${r.label} quests=${r.ids.length}`];
  if (opts.brief) for (const line of opts.brief.split('\n')) if (line.trim()) out.push(`# ${line}`);
  let fields = 0;
  for (const id of r.ids) {
    const q = W.questDb[id] || {};
    out.push('', `=== ${id}`, contextLine(W, id, inScope));
    for (const f of TEXT_FIELDS) {
      const st = fieldState(q, f);
      if (st.kind === 'absent' && !ALWAYS_SHOWN.has(f)) continue;
      if (st.kind === 'text') {
        out.push(`--- ${f} @${rev(id, f, st.value)}`, st.value);
      } else if (st.kind === 'locked') {
        out.push(`--- ${f} @fn`, '# computed in code; not editable here');
      } else {
        out.push(`--- ${f} @new`);
      }
      fields++;
    }
  }
  return { ok: true, text: out.join('\n') + '\n', quests: r.ids.length, fields };
}

function parsePack(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const errors = [], blocks = [];
  if ((lines[0] || '').trim() !== HEADER) errors.push(`line 1: expected "${HEADER}"`);
  let quest = null, cur = null;
  const close = () => {
    if (!cur) return;
    while (cur.body.length && cur.body[cur.body.length - 1].trim() === '') cur.body.pop();
    cur.value = cur.body.join('\n');
    delete cur.body;
    blocks.push(cur);
    cur = null;
  };
  lines.forEach((line, i) => {
    const n = i + 1;
    if (line.startsWith('=== ')) {
      close();
      quest = line.slice(4).trim();
      if (!quest) errors.push(`line ${n}: empty quest id`);
      return;
    }
    if (line.startsWith('--- ')) {
      close();
      const m = /^--- (\S+) @(\S+)\s*$/.exec(line);
      if (!m) { errors.push(`line ${n}: field header must read "--- <field> @<rev>"`); return; }
      if (!quest) { errors.push(`line ${n}: field before any "=== <quest id>"`); return; }
      cur = { id: quest, field: m[1], rev: m[2], line: n, body: [] };
      return;
    }
    if (!cur) {
      if (line.trim() && !line.startsWith('#')) errors.push(`line ${n}: text outside a field block`);
      return;
    }
    if (cur.rev === 'fn' && line.startsWith('#')) return;
    cur.body.push(line);
  });
  close();
  const seen = new Set();
  for (const b of blocks) {
    const k = `${b.id}.${b.field}`;
    if (seen.has(k)) errors.push(`line ${b.line}: ${k} appears twice`);
    seen.add(k);
  }
  return { ok: !errors.length, errors, blocks };
}

function planApply(W, blocks) {
  const changes = [], unchanged = [], problems = [];
  for (const b of blocks) {
    const where = `line ${b.line}: ${b.id}.${b.field}`;
    const q = W.questDb[b.id];
    if (!q) { problems.push({ ...ref(b), kind: 'unknown-quest', error: `${where} — no such quest` }); continue; }
    if (!TEXT_FIELDS.includes(b.field)) {
      problems.push({ ...ref(b), kind: 'not-text', error: `${where} — not a text field (${TEXT_FIELDS.join(', ')})` });
      continue;
    }
    if (b.value.split('\n').some((l) => BAD_LINE.test(l))) {
      problems.push({ ...ref(b), kind: 'bad-line', error: `${where} — a body line may not begin with "=== " or "--- "` });
      continue;
    }
    const st = fieldState(q, b.field);
    if (b.rev === 'fn' || st.kind === 'locked') {
      if (b.rev === 'fn' && st.kind === 'locked' && /^\s*$/.test(b.value)) { unchanged.push(ref(b)); continue; }
      problems.push({ ...ref(b), kind: 'locked', error: `${where} — holds code, not text; edit it with ./bin/api put --fns` });
      continue;
    }
    if (b.rev === 'new') {
      if (st.kind === 'text') {
        problems.push({ ...ref(b), kind: 'stale', error: `${where} — was absent at pull, now has text; pull again` });
        continue;
      }
      if (b.value.trim() === '') { unchanged.push(ref(b)); continue; }
      changes.push({ ...ref(b), action: 'insert', before: null, after: b.value });
      continue;
    }
    if (st.kind !== 'text') {
      problems.push({ ...ref(b), kind: 'stale', error: `${where} — no longer holds text; pull again` });
      continue;
    }
    if (rev(b.id, b.field, st.value) !== b.rev) {
      problems.push({ ...ref(b), kind: 'stale', error: `${where} — changed since the pull (rev ${b.rev}); pull again` });
      continue;
    }
    if (b.value === st.value) { unchanged.push(ref(b)); continue; }
    if (b.value.trim() === '') {
      problems.push({ ...ref(b), kind: 'empty', error: `${where} — empty body; remove a field with ./bin/api unset` });
      continue;
    }
    changes.push({ ...ref(b), action: 'update', before: st.value, after: b.value });
  }
  return { ok: !problems.length, changes, unchanged, problems };
}

function ref(b) { return { id: b.id, field: b.field, line: b.line }; }

function arcIndex(W) {
  const arcs = {};
  for (const id of naturalSort(Object.keys(W.questDb))) {
    const a = arcOf(id);
    if (!arcs[a]) arcs[a] = { arc: a, count: 0, first: id, title: (W.questDb[id] || {}).title || null };
    arcs[a].count++;
  }
  return Object.values(arcs);
}

function extractBrief(md) {
  const m = /<!-- textpack:brief -->\n([\s\S]*?)<!-- \/textpack:brief -->/.exec(String(md || ''));
  return m ? m[1].trim() : '';
}

module.exports = { TEXT_FIELDS, rev, arcOf, emitPack, parsePack, planApply, arcIndex, extractBrief };
