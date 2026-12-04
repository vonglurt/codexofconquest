<!-- SPDX-License-Identifier: MIT — Copyright (c) 2026 Paul Richeson -->

# Lab Report — The Mission-Text Directive and the Textpack Exchange

### A storytelling method for quest wording, a token-guarded file exchange through the WBAPI, and its first application to the `quest_kg` arc

**Date:** 2026-12-02
**Subject:** `docs/story/directive.md`, `src/js/textpack.js`, `GET/POST /api/textpack`, `./bin/api textpack`, gate `check:textpack`
**Backlog:** §TEXT-01 (the pass), §DX-02ms and §DX-02mr (found on the path)

---

## Abstract

Quest wording in `play.html` was written in many sittings, by several hands, with no shared
method and no bulk path for revising it: each field went through `./bin/api put` one at a time,
and a reviewer had no way to read an arc whole, edit it whole, and prove the edit was made
against the text on disk. This report records three things built together and then used. A
**directive** turns eight storytelling principles (predictive hook, establishing shot, word
pictures, chosen structure, Chekhov's gun, a villain with a record, instruction carried by
drama, the bookend) into rules and pass/fail tests for each of the seven player-facing quest
fields. A **textpack** carries any set of quests as one plain-text file in which every field
has a rev token (a hash of the value at pull time), so one call pulls an arc with its context
and the directive's brief, and one call writes every change back, all or nothing. Its **first
application** rewrote the eleven-quest `quest_kg` arc: 33 fields in one write, no id, number,
item, NPC or mechanic changed. On the way the arc rule was found to give 2,703 groups across
2,853 quests. Corrected, it gives 670.

## I. Introduction

The player never reads a quest as a record. The game shows one field at a time, at the moment
that state is reached: the `title` and `desc` when a mission is offered, the `hint` in the
journal while it is open, `passText` or `failText` once it resolves, a `vignetteText` on
arrival, a `rumor` overheard. Each field therefore has one job, at one moment, and is read
without the others on screen. That is the constraint the directive is written against, and the
reason the work is framed as part of the interface: the right text is the one that does its
field's job with the limited data the player has at that point in play.

The engineering problem is the other half. A writing pass over 2,853 quests needs a unit
larger than a field (an arc read start to finish), a write that cannot clobber concurrent
changes, and a record of what the text said before.

## II. Procedure

The work ran in one session, synchronously, with the server started by the user and every
write through the API. The trail, in order:

| # | Step | Command | Result |
|---|---|---|---|
| 1 | Sync | `git pull --ff-only` | already up to date at `f56f28a` |
| 2 | Ground the data | read `QUEST_DB`, `_questArcs`, `editField`, `saveAndRestart` | text fields: `title desc hint passText failText vignetteText rumor`; function-valued fields parse to `null` with the key kept |
| 3 | Plan | `docs/notes/textpack-plan.md` | written before code |
| 4 | Directive | `docs/story/directive.md` | eight principles, field table, procedure, brief block |
| 5 | Build | `src/js/textpack.js`, routes, CLI, gate | — |
| 6 | Prove the format | `node src/scripts/check-textpack.js` | 2,853 quests · 14,384 fields round-trip unchanged |
| 7 | Gates | `npm run check:walk --prefix src` | 46/46 after the gate's own index row was added |
| 8 | Server (user) | `make wbapi` · `./bin/api ping` | `✓ server alive http://localhost:1367` |
| 9 | Arc index (user) | `./bin/api textpack > thisoutput` | **2,703 arcs**: finding F1 |
| 10 | Pull (user) | `./bin/api textpack quest_kg --out build/textpack/quest_kg.txt` | 11 quests · 55 fields; finding F2 (synopsis noise) |
| 11 | Review + edit | `build/textpack/quest_kg.edit.txt` | 33 changed blocks, 22 left out |
| 12 | Dry run | `./bin/api textpack apply build/textpack/quest_kg.edit.txt --dry` | would write 33 · 0 unchanged · 0 problems |
| 13 | Apply | `./bin/api textpack apply build/textpack/quest_kg.edit.txt` | written 33 · `autoSaved` · `play.html` 33+ / 33− |
| 14 | Read back | `./bin/api get quest quest_kg_11` | new `passText` read from disk |
| 15 | Guard test | re-run step 12 on the same file | refused: **stale** on every block. The pack is spent once applied |
| 16 | Fix F1 | `arcOf` in `textpack.js` | 2,703 → **670** arcs; selftest 19/19 |

The pulled file (`quest_kg.txt`) is the record of the original text, and Appendix A reproduces
it beside the revision.

## III. Architecture

Four layers, each usable without the ones above it.

| Layer | Where | Does | Knows nothing of |
|---|---|---|---|
| **Method** | `docs/story/directive.md` | what good text is: principles, field jobs, tests, procedure | files, APIs |
| **Format** | `src/js/textpack.js` | `emitPack`, `parsePack`, `planApply`, `rev`, `arcOf`. Pure functions over a world object | HTTP, disk |
| **Transport** | `GET/POST /api/textpack` in `wbapi-server.js` | scope resolution, brief injection, all-or-nothing apply through `WBAPI.editField`, one `saveAndRestart` | wording |
| **Operator** | `./bin/api textpack` in `src/api/wb.js` | arc index, `--out`, `apply --dry`, coloured before/after diff | the format's internals |

**The token.** A rev is the first 8 hex of `sha256(id ␀ field ␀ value)`. It is content-derived,
not issued: it needs no server-side store, survives restarts, never expires, and is the same on
every host holding the same text. An apply recomputes it from disk and refuses the whole pack
if any block's rev differs. `@new` marks an absent field the editor may fill; `@fn` marks a
field holding code, which no text may replace. Step 15 shows the property this buys: a pack
cannot be applied twice, and an edit made against text someone else has since changed cannot
land.

**One prompt in.** The pack header carries the directive's brief (copied from between
`<!-- textpack:brief -->` markers at pull time) and each quest carries a `#ctx` line: type,
start → destination node with labels, NPC key and name, the quests before and after it inside
the scope, and reward items. Everything a reviewer needs to edit an arc arrives in the one
file the edit goes back in.

**All or nothing.** The plan is computed in full before any write. Any problem (stale, locked,
empty, unknown quest, non-text field, reserved line start) returns 409 with every problem
listed and nothing changed. If a write fails after planning, the server reloads from disk
before answering, so memory never holds half a pack.

## IV. Results — `quest_kg`

**Review note** (directive §Procedure step 2):

| Item | Decision |
|---|---|
| Shape (P4) | Hero's journey: signed at the gate → schooled → tested in the pit → broken by the chair → sent east changed |
| Beats | 01 opening image (the name signed) · 02 crossing · 03–04 trials of form · 05–06 the pit · 07 carrying trust · 08 threshold · 09 ordeal (the chair fails) · 10 return to rest · 11 the new world (the quiet line) |
| Antagonist (P6) | The Fabrika's chairs: a system that writes faster than it reads, with a record ("half the district … not waking") |
| Opening image → bookend (P8) | Volkov writes your name at the gate → Lena writes it on the rolled logs "the way Volkov wrote it at the gate" |
| Plants → payoffs (P5) | grey wax seal (02 desc → 02 pass) · the blue core's shine (06 → 07 hum → 07 pass) · "Safe now. Mostly." (08 pass → 09 failure) · "The east is short of people" (01 → 11) |
| Fixed | every count (3, 4, 1, 3+3), DC and stat, item name, node, NPC, every `hint` and `title` |

| Measure | Before | After |
|---|---:|---:|
| Fields written | — | 33 (`desc`, `passText`, `failText` × 11) |
| Fields left as pulled | — | 22 (`title`, `hint` × 11) |
| `passText` that restated its `desc` near-verbatim | 4 (01, 03, 05, 08) | 0 |
| `failText` that only restated the goal | 9 | 0. Each now shows the world waiting or worsening |
| Concrete sensory detail per `desc` (P3) | 2 of 11 | 11 of 11 |
| Gendered pronoun for the player | 1 (02 "his own paperwork") | 0 |
| Arc rule groups over the corpus | 2,703 | 670 (textpack); `context --arc` still 2,703 (§DX-02ms) |

### IV-B. Second pass — one batch, four scopes (2026-12-02)

The user set the standing rules for the rest of the pass: most arcs parody a public-domain
classic; each arc is treated as written as intended; missing or cut text gets a reasonable
continuation of the story as written; sources and background come through the user. The
directive gained §Source likeness and §Stub repair to carry them.

The server was stopped for the user's Playwright run (passed, 0 failed, 10:38), so the packs
were pulled **offline**: `emitPack` over `play.html` gives the same revs the server would,
because a rev is a hash of content. Four edit packs were merged into one file,
`build/textpack/batch-2026-12-02.txt`, and planned offline: **54 changes, 0 problems**.

| Scope | Source | Fields | What the pass did |
|---|---|---:|---|
| `mq` (7) | original frame story | 6 | `mq_6` said "came this far with **six**" when the player holds five: corrected. `mq_3` `failText` said "The crossing is closed", a free-movement violation: rewritten. `mq_1`'s bare "Follow the trail." became a pointing breath (P7). `mq_7` `passText` now lays the bloodstained map from `mq_1` on the stones (P8 bookend across the whole campaign) |
| `zth01` (5) | *Odyssey* XII, the Sirens | 19 | Stage-direction `desc`s rewritten as prose; DCs moved to new `hint`s from the `skill_check` bits; "the Fighter" → "you"; `act3`'s "combat 2× AC 13 HP 16 if failed" removed, because `onFail` runs nothing (§TEXT-02). Bookend kept: "the gaps are part of it" (act 1) → "Those are the record" (act 5, the original line, untouched) |
| `ada02` (5) | *Ramayana*, Uttara Kanda: Sita returns to the earth | 21 | Title cut at 30 chars restored ("…Isn't for the Court"). The ordeal is staged as a second judicial review; Maryam's study now has a **bare packed-earth floor** (act 3), which Sweelinck's untouched line in act 5 pays off: "The earth was her choice of court." |
| ADA titles (9) | *Ramayana* episodes the titles name | 9 | Cut titles completed from the episode: the crow's eye and the grass-blade arrow that **could not be recalled**; Bharata's speech to the sandals, **someone who could not answer**; the sage's wish-cow feeding the **army** |

### IV-C. Third pass — the Birka originals, applied by the agent (2026-12-02)

With the server up, these two arcs ran the full loop in-session: pull, edit, dry run, apply,
read back. Both are original Birka arcs; their stylisation is the point and was kept.

| Arc | Fields | What the pass did |
|---|---:|---|
| `quest_inn` (6) | 8 | Three `desc`s narrated the outcome before the player acted ("You came back in the morning."): rewritten as offers. Typo "The Innmother Hall" fixed. A brass key on its own nail, planted in `_06`'s `desc`, closes the arc and returns to `_01`'s room ("the second bed still works"). Quests 02–04, all vignettes and the "kindness meter moves" feedback untouched |
| `quest_cat` (6) | 8 | Gangster-film parody, patter kept. Bare quota `desc`s became scenes; Jimmy's fishbone toothpick opens (`_01`) and closes (`_06`) the arc. `_04`'s "THREE more past the fish market" plant already paid off in `_06`. **Open:** `_06` is titled "Tommy:" while its NPC is `jimmy`; left as written, question to the user |
| `quest_tour` (6) | 8 | Comic fishing ladder. Every `passText` ended "<Name> has been beaten."; each rival's line is now a moment. Stakes, names and "Nice Day For Fishing. Yugurt!" kept. Pip (`_01`, stick and string) returns on the jetty in `_06`'s `passText` |
| `quest_glut` (6) | 3 | One of the strongest arcs; left as written but for `_06`: node code "HG1" out of prose, item name "Glut's Gift" restored in `failText`, and a closing line that returns to the arc's first image (the endless offer) |
| `quest_wane` (6) | 0 | Reviewed, **no change**: every principle already holds, and "she looks at her own hands" is the spine. **Open:** `_02` `passText` "You give her the mark back" where the arc otherwise says "The mark comes"; left as written, question to the user |
| `quest_whisper` (6) | 1 | Left as written but for `_05` `failText`'s bare imperative ("Watch the still water edge.") |

### IV-D. Fourth pass — two answers, and the Odyssey continues (2026-12-02)

The user answered both open questions. **Tommy is a character:** Tommy No-Ears DeVito gives
`quest_cat_06` (its `onActivate`), Jimmy closes it (its `disposition`); the earlier pass had
put Tommy's "You're the hero. You go." in Jimmy's mouth, now corrected. **The Wane reversal
was not deliberate:** `quest_wane_02` now reads "She gives you the mark", and keeps the arc's
spine: "…does not seem to know what to do with her empty hand."

| Arc | Source | Fields | What the pass did |
|---|---|---:|---|
| `zth02` (5) | *Odyssey* XXI, the bow of Iphitus | 14 | Guest-gift as xenia property. `act4`'s "Combat 2× AC 13 HP 22" was a STR check: rewritten as a struggle for the seal (§TEXT-02, one fewer) |
| `zth03` (5) | *Odyssey* II, XIX, Penelope's shroud | 14 | The worn thread as evidence of patience; customs inspector "pricing it by the fiber" |
| `zth04` (5) | *Odyssey* XIV, Eumaeus | 12 | The tallies nobody commissioned; `act5` `desc` no longer steals Sweelinck's line from its own `passText` |

Census after this pass: DC in `desc` **267 → 246**; "the Fighter" **221 → 217**; unbacked fights
**16 → 14**.

### IV-E. Fifth pass — the Odyssey to the twins (2026-12-02)

| Arc | Source | Fields | What the pass did |
|---|---|---:|---|
| `zth05` (5) | *Odyssey* VI–VIII, Nausicaa | 11 | The unsent letter that must stay sealed; stage directions to prose, hints from the bits. Sweelinck's "Unsent Letters" entry untouched |
| `zth06` (5) | *Odyssey* XI, Anticlea in the underworld | 11 | Testimony from the dead; the grieving mother's "could Anticlea hold him … No." untouched |
| `zth07` (5) | *Odyssey* XII, the cattle of the Sun | 10 | "He was not present. This is deduction, not witness." Node code "SIT" out of prose |
| `zth_c1` (5) | *Odyssey* XIX–XXII, Euryclea's account | 8 | Already full prose: hints added; `a3`'s "Two soldiers, AC 12, HP 18" removed, the quest runs no fight; `a4`'s meta "At Act 5" removed |

**Finding — twin arcs (§TEXT-03).** `zth08` was about to be edited when its text matched
`zth_08` word for word. A census of identical `passText`s found **13 twin arc pairs** in three
books (*Iliad* `ath08`–`12`, *Inferno* `flr08`–`11`, *Odyssey* `zth08`–`11`): 65 quests per
family, same nodes, same checks. The underscore family is gated (52/65) and twice as long; the
plain family is ungated (0/65) and condensed. Which stays is a content decision, asked of the
user. **Decided the same day: keep the underscore family.** A reference census found no plain id
named elsewhere, no flag of theirs read outside the family, nothing downstream; the 65 were
deleted through `./bin/api del` (`2a66188f`). Quests 2,853 → 2,788, arcs 670 → 657,
shared-`passText` groups 13 → 0.

### IV-F. Sixth pass — the fuller Odyssey (2026-12-02)

`zth_08`–`zth_11` are the twins kept by §TEXT-03. A defect scan over all 20 quests found
**none** of the stub patterns (no DC in prose, no "the Fighter", no phantom fight, no meta
"Act" reference). What they lacked was a `hint` on every quest. The pass added 20 hints and
changed nothing else; decision D14 below explains why the long `desc`s were not trimmed.

| Arc | Source | Fields |
|---|---|---:|
| `zth_08` (5) | *Odyssey* V–VII, Ogygia: the tally board against a goddess | 5 hints |
| `zth_09` (5) | *Odyssey* XII, the mast binding | 5 hints |
| `zth_10` (5) | *Odyssey* XIII–XIX, the beggar's wallet | 5 hints |
| `zth_11` (5) | *Odyssey* XXIII–XXIV, the bed that could not be moved | 5 hints |

**Example — a STR hint read from its outcome, not its setup.** `zth_08_act4`'s `desc` has the
ferryman demanding proof the board is genuine, which reads like a talking check, but the
quest is `STR DC 14`, and its `passText` resolves it physically: *"You take the pole from him
and hold the raft steady until he steps back."* The hint follows the data:

> `Hold the ferry steady and make the crossing on your own terms (STR · Athletics, DC 14).`

The same reading gave the other three fourth acts their hints: hold the bridge, get the
wallet out, stand between the men and the bow rack.

### IV-G. Running totals (2026-12-02)

Every number below is recomputed from `play.html`, not carried forward by hand; a first
draft that added deltas by hand was wrong on four rows.

| Measure | Start of day | Now |
|---|---:|---:|
| Arcs through the pass | 0 | 220 (+10 ADA titles) |
| Fields written by textpack | 0 | 3,336 (sum of the apply receipts) |
| Quests | 2,853 | 2,723 (130 twins retired: §TEXT-03 65, §TEXT-05 65) |
| Arcs (textpack rule) | 2,703 (old rule) | 644 |
| Quests with DC in `desc` | 267 | **0** (162 by rewrite, 105 retired with the twins) |
| Quests calling the player "the Fighter" | 221 (case-sensitive; 270+ with lowercase forms) | **0** |
| `desc`s promising a fight no data runs | 16 | **0** (12 rewritten, 4 retired with the twins) |
| Twin arc pairs sharing text | 13 | 0 |
| Reworded twin arc pairs (§TEXT-05) | 13 | 0 (user deleted the 65 plain quests, `b7a73de9`) |
| Hints in the old form `STAT Skill DC n.` | 48 | 17, all in the dead `blq_05`–`blq_10` stubs |
| Hints leading with the check (`Skill DC n — …`) | 195 | 0 |
| Player text with a stat-block fight (§TEXT-06a) | 59 | 0 |
| `failText`s the game can never show (D29) | — | 187 quests, marked in packs |
| Prefixed skill names | 4 | 0 |
| `check:walk` gates | 45 | 46 (`check:textpack`) |

### IV-H. Seventh pass — the fuller Iliad (2026-12-02)

`ath_08`–`ath_12`, kept by §TEXT-03, had the same profile as the fuller Odyssey: 25 quests,
none with a hint, and "the Fighter" in four fields of two STR quests.

| Arc | Source | Fields |
|---|---|---:|
| `ath_08` (5) | *Iliad* I, Apollo's plague: mules, then dogs, then men | 5 hints + 1 `desc` |
| `ath_09` (5) | *Iliad* X, the Doloneia | 5 hints |
| `ath_10` (5) | *Iliad* XVI–XVIII, Achilles's armor | 5 hints |
| `ath_11` (5) | *Iliad* XXIV, Priam's ransom | 5 hints |
| `ath_12` (5) | *Iliad* XVIII, Thetis on the sea floor | 5 hints + 3 fields |

**Example — a contradiction resolved in favor of its payoff.** `ath_08_act4`'s `desc` said the
ivory tablet "is at no physical risk" and, in the same sentence, that it could "crack on stone
if dropped". Its `failText` pays off the second ("a corner of the ivory chips"), so the
revision keeps the risk:

> *Before:* The tablet, being ivory, is at no physical risk, but the Fighter must make camp…
>
> *After:* …The ivory tablet is the one thing you cannot set down carelessly: small enough to
> lose in the dark, hard enough to crack on stone if it falls.

**Finding — prefixed skill names (§TEXT-04).** Choosing hint skills meant checking which skill
names the corpus actually uses. The census found 24 distinct names over 283 named checks, and
four that repeat their stat (`"INT Investigation"`, `"WIS Perception"`, `"INT Arcana"` ×2),
which the roll line prints verbatim. Filed as a 🟢 data fix.

### IV-I. Eighth pass — the fuller Dante, a data fix, and a second twin set (2026-12-02)

**`flr_08`–`flr_11` (22 fields).** The Inferno, Purgatorio and Paradiso twins kept by §TEXT-03:
20 hints, and "the Fighter" → "you" in two `desc`s. Two STR quests narrate guards going down in
their `passText` ("Both retainers are down."); that is the check resolving the confrontation,
not a promised extra fight, so D8 does not apply and the text stays.

**§TEXT-04 shipped (`aa7b339f`).** The four prefixed skill names were rewritten through the
API. Because a `bits` array can hold code, each was fetched with `--fns`, edited in one string,
written back, re-fetched and compared:

```
quest_iodine_01  "INT Investigation" → "Investigation"   bits identical apart from skill: true
quest_shore_02   "WIS Perception"    → "Perception"      bits identical apart from skill: true
quest_forge_01   "INT Arcana"        → "Arcana"          bits identical apart from skill: true
quest_sunken_01  "INT Arcana"        → "Arcana"          bits identical apart from skill: true
```

**Finding — reworded twins (§TEXT-05).** §TEXT-03's census compared `passText`s word for word,
so it could not see a twin that had been reworded. Matching **act titles by position** and
**check sequences** found 13 more pairs:

| Family | Quests | Gated | DC in `desc` | Avg `desc` |
|---|---:|---:|---:|---:|
| `ath01`–`ath07` (plain) | 35 | 0 | 29 | 243 |
| `ath_c1`–`ath_c7` | 35 | 28 | 2 | 338 |
| `lis08`–`lis13` (plain) | 30 | 0 | 30 | 342 |
| `lis_08`–`lis_13` | 30 | 24 | 0 | 463 |

Act by act the stories line up even where titles drift:

```
ath01_act3  SKN CHA14  "The Herald's Tablet — Scaean Gate"   |  ath_c1a3  SKN CHA14  "The Scaean Gate Road"
ath02_act2  …   …      "Helen at the Funeral — Checkpoint"   |  ath_c2a2  …   …      "The Camp Perimeter"
```

The reference census over the 65 plain quests is clean (0 outside ids, 0 outside flag readers,
0 downstream). The agent then tried to apply D13's rule to them and **the session's permission
check stopped the deletion**: the user's approval covered §TEXT-03's 65, not these. That stop is
correct and is recorded as such; the decision is the user's (§TEXT-05). Generic act titles
("— I", "— Act II") produced 498 false pairs in the title census, which is why the finding rests
on the check sequence as well.

**Outcome.** The user ran the deletion one-liner from the hand-off themselves, through
`./bin/api del quest`. The agent then verified from disk and committed it (`b7a73de9`):

```
quests 2723 left 0          # 0 of the 65 ids remain
arcs 644                    # 657 → 644
39505 play.html             # 39,640 → 39,505 (−135: 65 entries, most of them two lines)
✓ 46/46 gates green
```

Two of §TEXT-02's unbacked-fight quests (`ath01_act3`, `ath02_act4`) left with the family,
so that row now lists 10. The hand-off pattern — the agent prepares the census, the exact
command and the expected count; the user runs it — is D18.

### IV-J. Ninth pass — Dante's first seven stories (2026-12-02)

After §TEXT-05 the census was recounted from disk: **121 quests in 36 arcs** still carried their
DC in `desc`, and the largest block was Dante, `flr01`–`flr07`: 35 quests, 28 with a DC in the
prose, none with a hint, and three with a combat stat line that no data runs. This pass took
all seven arcs as one pack (35 quests, 175 fields pulled, 67 written).

| Arc | Source (Inferno) | Shape (P4) | Antagonist (P6) | Bookend (P8) |
|---|---|---|---|---|
| `flr01` | Pier della Vigna, the wood of the suicides (XIII) | Hero's journey, monastery → Weimar | courtiers who forged the treason charge, and every office that would bury the proof | the seal "cold from the floor" → filed in the general section |
| `flr02` | Brunetto Latini (XV) | Problem–Agitation–Solution | the Venetian dealer's forty-eight-hour guild right | the last line of the *Tesoretto* → "Maestro Brunetto would be glad" |
| `flr03` | Francesca (V) | And–But–Therefore | the Malatesta heir's representative, category by category | "a French romance, unspecified" → "has no missing page" |
| `flr04` | Bocca degli Abati (XXXII) | Save the Cat, compressed | the Abati family's challenges | thirty years unheard → a category of his own |
| `flr05` | the neutrals of the Vestibule (III) | And–But–Therefore | the White Guelph's petition | "abstention" → "the distinction is a date" |
| `flr06` | Ugolino and Ruggieri (XXXIII) | Problem–Agitation–Solution | the Ruggieri estate and its writ | page three → "The Tower is in Dante" |
| `flr07` | *Purgatorio* X–XII, the carved cliff of the proud (D22, §IV-M) | Hero's journey | the merchants' heirs and their lawyer | the cracking cliff → "objects that outlasted their categories" |

**What changed, by repair (directive §Stub repair).**

| Repair | Count | Example |
|---|---:|---|
| `hint` added in the house form | 35 | `flr04_act3`: *Find the category on the wall behind the clerk (WIS · Insight, DC 11).* |
| stage-direction `desc` → prose, DC moved out | 30 | `flr01_act4`: "A harbor fire blocks the direct route … Athletics DC 13 to navigate the blocked district in time." → "Smoke over the harbor: a warehouse fire has closed the direct road to the city registrar, and the registrar seals his book at the second bell." |
| "the Fighter" → "you" | 5 | `flr02_act3`: "He asks the Fighter to read him the last line" → "asks you to read him the last line" |
| combat stat line removed | 3 | `flr02_act4` "Combat 2× AC 12 HP 20.", `flr06_act3` "Combat 2× AC 13 HP 22.", `flr01_act3` "combat 2× AC 13 HP 18 if failed" |
| text squared with itself | 2 | `flr02_act4` `passText` "Both riders are down" against a `desc` of three riders; `flr01_act3` `failText` "while the fight is happening" with no fight in data |

**Skills (D16).** The prose named the skill in 21 of the 28 DC sentences (Insight, Persuasion,
Athletics), each consistent with its bit's stat. The seven bare "WIS DC 11/12" sentences and the
five closing Weimar quests took Insight, which is what every named WIS check in these arcs
tests; `flr02_act4`, a STR check with no DC in its prose, took Athletics like the other four
STR quests. No skill name outside the corpus's 24 was used.

**The three fights (D19).** Two of them, `flr02_act4` and `flr06_act3`, are STR checks whose
`passText` already narrates the riders going down, so the check *is* the fight, as with
`flr_09`'s retainers in §IV-I; the stat line left, the riders stayed. The third, `flr01_act3`,
is a CHA check that promised a fight "if failed"; its `failText` now has the soldiers hold the
desk instead. §TEXT-02 drops from 10 to 7.

```
$ ./bin/api textpack apply build/textpack/flr01-07.edit.txt --dry
…
✓ dry run — would write 67 field(s) · 0 unchanged
$ ./bin/api textpack apply build/textpack/flr01-07.edit.txt
✓ written 67 field(s) · 0 unchanged · autoSaved
$ npm run check:walk --prefix src
✓ 46/46 gates green
```

One example in full, `flr01_act1`, the opening of the set:

> *Original `desc`:* The last monk of a dissolving monastery, Brother Tommaso, presents a sealed
> packet bearing the imperial chancellery device — a sworn deposition naming the courtiers who
> fabricated the treason charges against Pier della Vigna. The seal has never been broken. The
> packet has been under the monastery floor for fifty years. Insight DC 12: understand why it
> must reach the general record, not restricted access.
>
> *Revised `desc`:* The packet has been under the monastery floor for fifty years, and the seal
> has never been broken. Brother Tommaso, the last monk of a dissolving house, sets it on the
> table: the imperial chancellery device in cracked red wax. Inside is a sworn deposition naming
> the courtiers who fabricated the treason charges against Pier della Vigna. He will hand it only
> to someone who understands why it belongs in the general record, not restricted access.
>
> *New `hint`:* Show Brother Tommaso you see why the general record matters (WIS · Insight, DC 12).

The hook (P1) moves to the front: fifty years under a floor is a question. The red wax is the
word picture (P3), and the `passText` already pays it off ("The seal is cold from the floor").
All the appendix entries are in Appendix I.

### IV-K. Tenth pass — Tasso, *Jerusalem Delivered* (2026-12-02)

`jrs01`–`jrs07` retell seven episodes of Tasso's crusade epic as the token cycle. The text names
its source plainly (Clorinda, Tancred, Erminia, Armida, Ismen, Olindo and Sophronia, Godfrey),
so no question to the user was needed. 35 quests, all with the DC in `desc`, none with a hint;
one pack, 85 fields written.

| Arc | Episode (Tasso) | Shape (P4) | Antagonist (P6) | Bookend (P8) |
|---|---|---|---|---|
| `jrs01` | Arsetes and Clorinda's birth: the queen's vow to St George (XII) | Hero's journey | every office that would hold or tax a gift in transit | a letter "travelling thirty years" → "She was kept" |
| `jrs02` | Olindo and Sophronia (II) | Problem–Agitation–Solution | the expedited closure and its official | a false record → "Both will be read" |
| `jrs03` | Tancred kills Clorinda (XII) | And–But–Therefore | competing claims on the valley | "this is where she died" → a category for such places |
| `jrs04` | Ismen and the enchanted forest (XIII) | Save the Cat, compressed | the destruction order and its enforcers | "burn it" on the cover → the order filed with the notebook |
| `jrs05` | Erminia among the shepherds (VI–VII) | Hero's journey | suspicion of the silver armor | "what I look like without armor or wool" → identity records |
| `jrs06` | Armida's conversion (XX) | And–But–Therefore | the property flag, then Rome | the stylus not moving → "declared as herself" |
| `jrs07` | Godfrey's dispatch, Raymond's rival account | Problem–Agitation–Solution | Raymond of Toulouse's agent | the eagle seal → a crack whose origin you can testify to |

**Repairs.**

| Repair | Count | Example |
|---|---:|---|
| `hint` added | 35 | `jrs02_act2`: *Cite the exclusion clause before he reaches the desk (CHA · Persuasion, DC 13).* |
| stage-direction `desc` → prose, DC moved out | 35 | `jrs05_act4`: "Road north from Jerusalem — a ford running high from spring snowmelt. … Athletics DC 11: knee-deep, fast current, loose gravel footing, document held above head." → "North of Jerusalem the ford runs high and brown with spring snowmelt, over loose gravel, knee-deep. The grant is parchment and Godfrey's seal is wax." |
| "the Fighter" → "you" | 9 quests | `jrs01_act1` `passText`: "The Fighter picks it up." → "You take it." |
| node codes in prose → place names | 2 | `jrs01_act3` "toward [the shrine's node code]" → "toward the Shrine of St. George at Lydda"; `jrs04_act2` "PKR quarter gate" |
| unbacked combat removed (D19) | 1 | `jrs01_act3` `failText` "Combat: two soldiers, AC 12, HP 14 each." → the servants let go first, under orders not to damage the pouch |
| meta and mechanics in `failText` | 5 | "argues again at DC 11", "in Act II", "Delay.", "No delay; minor resource cost" |
| unpaid name planted (P5) | 1 | `jrs03_act2`'s `passText` says "Bernard"; its `desc` said only "a knight". Now he is named where he appears |

**Prose skill against data stat (D20).** In four Weimar quests the prose named an INT skill
on a WIS check: `jrs03_act5`, `jrs04_act5` and `jrs06_act5` say "Investigation", `jrs05_act5`
says "Religion". The roll uses the bit (`sc.skill || sc.stat`) and the bits carry WIS with no
skill, so the game rolls WIS. The hint follows the data: `(WIS · Insight, DC 11)`. Two CHA
checks keep the prose's "Deception" (`jrs04_act4`, `jrs06_act4`): the hero shrinks a document's
importance for a man with a papal letter, which is spin, and the arc meant it.

**A payoff the text gained.** `jrs01_act4`'s fail branch used to read "The toll is paid. No
delay; minor resource cost." The data charges nothing, so the cost had to go; the line now
pays off the desc's own detail: *"It is a small sum, and it goes to the roof the letter was
meant to mend."*

```
$ ./bin/api textpack apply build/textpack/jrs01-07.edit.txt --dry
✓ dry run — would write 85 field(s) · 0 unchanged
$ ./bin/api textpack apply build/textpack/jrs01-07.edit.txt
✓ written 85 field(s) · 0 unchanged · autoSaved
$ npm run check:walk --prefix src
✓ 46/46 gates green
```

Every field is in Appendix J.

### IV-L. Eleventh pass — Camões, *The Lusiads* (2026-12-02)

`lis01`–`lis07` are the plain Lisbon family that §TEXT-05 did *not* touch: `lis08`–`lis13` were
the twins, these seven have no fuller counterpart. 35 quests, all with the DC in `desc`, none with
a hint; 76 fields written.

| Arc | Episode (Camões) | Antagonist (P6) | Bookend (P8) |
|---|---|---|---|
| `lis01` | the poet's swim ashore with the manuscript (the Mekong wreck, sung in X) | the Venetian buyer and every closed register | the salt tideline → a quire accessioned as returning property |
| `lis02` | Melinde and the giant of the Cape (II, V) | the Tangier agent and the maritime court | "before the fleet" → "Ahmed's name in the compiler's column. Not the fleet's" |
| `lis03` | the Old Man of Restelo (IV) | the chronicle commission's appendix | a speech never written down → a category for speech nobody recorded |
| `lis04` | Inês de Castro (III) | the men who prefer the question open | a curiosity box → "Quod Deus conjunxit" |
| `lis05` | Duarte Pacheco Pereira, praised and left poor (X) | the commission that abandoned him | the thumb-mark seal → "a man who could not hold a stylus" |
| `lis06` | Monsaide, the Moor who helps the fleet (VII–VIII) | the Tangier agent's commercial claim | three knotted circles → "a conscience, not a side-change" |
| `lis07` | Adamastor's prophecy of wrecks (V) | the maritime holding order | a deposition the sea "has not finished with" → the seal opened before the wax cooled |

**Repairs.** 35 hints; 35 descs rewritten; three node codes that stood in prose as place
names (the monastery's, the copyists' quarter's and the archive's) replaced by the places;
`lis01_act3`'s "Combat 2× monastery porters AC 12 HP 16 if failed" removed from desc and
`failText` (a CHA check, so D19 takes the fight out of every field; the porters now block the
door until the prior decides); `lis02_act4`'s combat stat line dropped and its officials kept (a
STR check whose `passText` already has them down). Three Weimar quests (`lis03_act5`,
`lis05_act5`, `lis06_act5`) named Investigation on a WIS check and take Insight (D20).

**Two openings, one motif.** `lis02_act1` and `lis06_act1` share their beat word for word in the
original: a Tangier agent, three weeks in the Melinde trading district, following the document
and not the friar. They are separate stories (Ahmed's manuscript, Monsaide's letter) with
separate payoffs, so the pass kept both and differentiated only the skill: `lis02_act1` is a
bare WIS check about watching and takes Perception, `lis06_act1` keeps the Insight its prose
named. Whether the repeat is a deliberate rhyme between the two arcs is a question for the user.

**A gate caught the report.** Gate #44 `check:nodehomes` (§DX-02lq) counts any tracked
`*.md` outside the backlog and archive as a node's documentation, so §IV-K's quote of
`jrs01_act3`'s original ("toward" plus the shrine's code) made the gate believe the node was now
documented, and it went red on the next full walk. The quote now brackets the code. A report
quoting a defect is not a description of the node, and the ratchet list should not shrink for it.

```
$ ./bin/api textpack apply build/textpack/lis01-07.edit.txt
✓ written 76 field(s) · 0 unchanged · autoSaved
$ npm run check:walk --prefix src
✗ 44/46 · red: check:npcregs (deadline), check:nodehomes
$ npm run check:walk --prefix src -- --only check:nodehomes      # after the bracket
✓ 1/1
$ npm run check:walk --prefix src -- --only check:npcregs --timeout 300000
✓ 1/1 · 41.1s                                                     # the red was load, not data
```

Every field is in Appendix K; node codes in quoted originals are bracketed the same way.

### IV-M. Twelfth pass — two answers, and the last dice in a description (2026-12-02)

**`flr07`'s source (D22).** The user allowed research. `vendor/1367-sources/` is not on this
host and no repo doc names the episode, so the reading rests on the text and on Dante. Every
clue points to *Purgatorio* X–XII, the terrace of the proud:

| Clue in `flr07` | Dante |
|---|---|
| testimony carved into a cliff face "where no court could erase" it | the reliefs God carved into the cliff wall, *visibile parlare*, "visible speech" (X) |
| names cut in stone, "a single word after each" | the carved pavement of fallen pride, one example per stone (XII) |
| named merchant families, and heirs who sue | the usurers of *Inferno* XVII, known only by the family arms on their purses |
| Sweelinck: "objects that outlasted their categories" | the carvings outlast the proud they judge |

Confidence: high for the carved cliff (X–XII), lower for the usurers' echo. The §IV-J table
row is corrected. No `flr07` text changes: the arc's images already point at the carving, and
naming Dante in the text would explain the joke.

**`lis02_act1` and `lis06_act1` (D23).** The user asked for a decision, one or the other.
Decision: **keep the echo and make it a record.** Both arcs open in Melinde with a Tangier
agent who has watched the trading district for three weeks and follows the document, not the
friar. Two copies of one beat read as a pipeline repeat. One man who follows *every* scholar's
document out of Melinde is an antagonist with a record (P6). `lis06_act1` now says so without
depending on play order (the arcs are ungated, so either may come first):

> *Revised:* … The friar knows the Tangier agent in the trading district by sight now.
> Whatever leaves Melinde in a scholar's hands, he follows.

`lis02_act1` is unchanged: it is the first sighting in either order.

**The last 24.** The remaining DC-in-`desc` quests were 22 Birka and 1367 quests, which already
had hints that repeated the dice in the old form (`… INT Investigation DC 12.`), and two
`ath_c` crossings with no hint. 50 fields: 23 descs lose the dice clause and keep their
sentence; 24 hints move to the house form; the four 1367 hints, already in voice, keep every
word and gain the check:

> *Original `hint`:* The pamphlet is inside your coat. The bishop's man is looking at your face, not your coat.
> *Original `desc` tail:* … past a bishop's checkpoint. DC 13 Deception.
>
> *Revised `hint`:* The pamphlet is inside your coat. The bishop's man is looking at your face, not your coat (CHA · Deception, DC 13).

Two retired codes left player text on the way: `quest_hunt2_01`/`02` said "the J1 fork road"
(junction `J1` was removed from `NODE_MAP`; the quest sits at the Midlands Road Fork), and
`quest_wis_03` said "SB chart room" (Keel's ship; now "Keel's chart room").

**A gate caught a quote.** `check:anchors` went red: a §WISDOM-01 row in Phase 1 anchors its
argument on `quest_wis_04`'s hint *text*, which this pass reworded. The anchor now quotes the
new hint, which still names Visby, so the row's argument stands.

```
$ ./bin/api textpack apply build/textpack/dc-last.edit.txt
✓ written 50 field(s) · 0 unchanged · autoSaved
quests with DC in desc: 0
$ npm run check:walk --prefix src
✗ 45/46 · red: check:anchors          # then the anchor fix
✓ check:anchors 1/1
```

**Next measure.** 44 hints elsewhere still carry the old form `STAT Skill DC n.` at their end
(the Birka arcs this pass did not touch). They are the next repair: same rule, no `desc` change.

### IV-N. Thirteenth pass — the old hint form (2026-12-02)

§IV-M left 44 hints that end in the pipeline's old form, `… INT Investigation DC 12.`, outside
any arc the pass had touched (re-counted at 48 with a looser pattern). One pack, hints only,
no `desc` touched: **31 written**.

**Census before writing.** Every hint's stat and DC were compared with the quest's own
`skill_check` bit before the pack was built, and three kinds of disagreement turned up:

| Kind | Quests | Rule |
|---|---|---|
| two stats offered ("CHA Persuasion or INT History DC 12") where the bit rolls one | 5 live `blq` hints (`blq_01_act5`, `blq_02_act1`, `blq_02_act2`, `blq_11_act1`, `blq_11_act2`) | name only the stat the data rolls (D24) |
| prose stat differs from the bit | `blq_11_act3` (INT in prose, CHA in data) | the bit wins (D20) |
| prose DC differs from the bit | `blq_11_act5` (DC 11 in prose, 12 in data) | the bit wins (D20) |

After the rewrite all 31 agree with their bits on stat and DC (`MISMATCH` count 0).

**One option lost, on purpose.** `blq_02_act2` read *"Avoid the watched gate or bluff past Nardo as
a guild representative. DEX Stealth or CHA Persuasion DC 12."* The bit rolls DEX. A player who
chose to bluff would still roll Dexterity, so the bluff was a promise the engine does not keep:

> *Revised:* Slip past the watched gate before Nardo sees you (DEX · Stealth, DC 12).

**Not touched: 17 dead stubs.** `blq_05`–`blq_10` keep the old form. They are `type:'skill_check'`
with no `skill_check` bit and no schema; `_rollCeremonia` documents them as the retired legacy
path ("the 30 dead blq_05–blq_10 book-stubs … gates never true"), and a permanent Wave-2ad test
holds them legacy. A hint the player can never see is not worth a write; when those arcs are
brought to life, their hints will be written against whatever bits they get.

**A gate caught a ratchet.** `check:prosecodes` keeps an allowlist of prose tokens that sit
beside a node code without being one. `quest_wis_06`'s old hint said *"at VS to choose: accept
(WIS Insight DC 14)"*; the new one names Visby and drops the code, so the `WIS` entry became
stale and the gate (correctly) failed until it was deleted. Ratchets that fail on stale
exemptions are why this pass cannot leave silent leftovers.

```
$ ./bin/api textpack apply build/textpack/oldhints.edit.txt
✓ written 31 field(s) · 0 unchanged · autoSaved
$ npm run check:walk --prefix src
✗ 45/46 · red: check:prosecodes ([stale-allow] quest:quest_wis_06.hint:WIS)
$ npm run check:walk --prefix src -- --only check:prosecodes      # after deleting the entry
✓ 1/1
```

### IV-O. Fourteenth pass — "the Fighter" (2026-12-02)

The pipeline addressed the player in the third person, as "the Fighter", in 193 quests. A
census found the defect wider than that count: **293 fields in 234 quests across 123 arcs**,
once the lowercase forms (`the fighter`, `; fighter continues east`) and one capital-T
lowercase-f form (`The fighter walks beside her.`) were included. (Commit `a4769a66` says 129
arcs and 294 fields; 294 is the number of writes, one field was written twice, and 123 is the
recounted arc total.)

**Method (D25): rule, then read every sentence.** One arc at a time would have meant 123 packs
for a single, uniform repair. Instead a script drafted the change and a person-pass read every
sentence it touched (244 in the first pack, 61 in the second):

| Step | What it does | Example |
|---|---|---|
| possessive | `the Fighter's` → `your` | "into the Fighter's hands" → "into your hands" |
| subject + verb | third-person verb to second; irregulars (`is → are`, `has → have`, `does → do`) and modals kept | "The Fighter carries" → "You carry"; "the Fighter must" → "you must" |
| object | everything else → `you` | "catches up with the Fighter" → "catches up with you" |
| bare stage notes | sentence-initial `Fighter` | "Fighter is deceived; must recover…" → "You are deceived; must recover…" |
| `a Fighter` | two cases, by hand | "has found a Fighter willing" → "has found in you someone willing" |

The read caught what the rule could not:

| Defect | Count | Example (draft → shipped) |
|---|---:|---|
| second verb in the clause | 10 | "You notice the watcher outside and reads" → "and read" |
| stem cut by the `-es` rule | 2 | "You recogniz" → "recognize"; "you dy" → "die" |
| a pronoun swallowed as a verb | 2 | "gives you hi inventory" (from "the Fighter his"); "to you a scholarly information" (from "the Fighter as") |
| the player's own `his` | 1 | "You adjust his grip" → "your grip" |
| possessive predicate | 1 | "not your to give" → "not yours to give" |
| meta text exposed by the change | 3 | "You enter Act II with full context." → "You go on with full context." |
| a passive the rule made active | 1 | "fighter waves through" → "You wave through" → "You are waved through." |

The last token-level audit compared every word of every changed field with its original and
listed each pair other than the Fighter substitution; all that remained were intended
agreements (`identifies → identify` ×7, `is → are` ×12, `understands → understand` ×12, …).

**What stays.** 22 uses of "fighter(s)" are not the player: the Zavod gladiator-bots
(`quest_kg_05`), "one of the finest fighters alive" (`mol002_act1`), toll collectors who are
"not enthusiastic fighters" (`cai_c1a3`). They were read and left.

```
$ ./bin/api textpack apply build/textpack/fighter.edit.txt
✓ written 231 field(s) · 0 unchanged · autoSaved
$ ./bin/api textpack apply build/textpack/fighter2.edit.txt
✓ written 52 field(s) · 9 unchanged · autoSaved       # the 9: "The fighter …", done by hand next
$ ./bin/api textpack apply build/textpack/fighter3.edit.txt
✓ written 11 field(s) · 0 unchanged · autoSaved
player-fighter left: (none)
$ npm run check:walk --prefix src -- --jobs 1
✓ 46/46 gates green
```

**Found on the way.** A third old hint form: **191 hints** lead with the check,
`Perception DC 11 — Ser Matteo is moving toward …`. Same repair as §IV-N, checked against
each bit; it is the next pass.

### IV-P. Fifteenth pass — hints that led with the check (2026-12-02)

The third old form: **195 hints** opened with the check and a dash, `Persuasion DC 12 — Argue …`.
The pass moves the check to the end in the house form and keeps every word of the hint.

| Original | Shipped |
|---|---|
| `Perception DC 11 — Ser Matteo is moving toward the Day 4 entries. … Read it first.` | `Ser Matteo is moving toward the Day 4 entries. … Read it first (WIS · Perception, DC 11).` |

**Census against the bits (D26).** Stat and DC come from the bit, never from the hint. The skill
is the bit's, if it names one; else the hint's own skill if it belongs to the bit's ability; else
the ability's plain default (WIS Insight, CHA Persuasion, INT Investigation, STR Athletics, DEX
Stealth).

| Disagreement | Quests | Shipped |
|---|---|---|
| DC differs from the bit | `clj01_act1` (12 → 11), `clj01_act5` (12 → 11), `clj09_act5` (13 → 12) | the bit's DC |
| Religion named on a WIS roll | 6 (`hty06_act5`, `clj06_act1`/`3`/`5`, `waw06_act1`/`5`) | Insight |
| Persuasion named on WIS / INT rolls | `clj01_act1`, `clj01_act5` | Insight, Investigation |
| "Dialogue", not a skill | 6 (`clj02_act1`, `waw002_act1`/`2`, `nwi002_act1`, `mla002_act1`/`2`) | Insight (WIS), Persuasion (CHA) |

193 hints matched the dash form and went through by script, every draft read start and end;
two did not match (`Pass Insight DC 12 to …`, `Animal Handling DC 12 to …; or Athletics DC 12 to …`)
and were written by hand. `clj01_act2` offered an Athletics route the WIS bit never rolls, so the
route left the hint (D24):

> *Revised:* Calm the lead horse so the coachman finds his nerve and drives on (WIS · Animal
> Handling, DC 12). If the wolf holds the road, you lose eight hours and reach Klausenburg after
> Fra Bonaventura has filed his report.

**The gate saw a code.** `check:prosecodes` failed on `clj09_act3`: the new bracket put "INT"
beside "the full CLJ case", and the gate flagged the pair. The bracket was fine; the node code in
a hint was the defect. The hint now says "the whole case".

**Found on the way: §TEXT-06.** The form pass changed no words, so three classes of design-note
text are still in player view: 35 hints that promise a stat-block fight on failure, 11 quests that
name an act number, and 16 that cite arc ids like "NWI-07". Filed with every id; the 35 are
§TEXT-02's defect in a field §TEXT-02's census never read.

```
$ ./bin/api textpack apply build/textpack/skf.edit.txt
✓ written 193 field(s) · 0 unchanged · autoSaved
$ ./bin/api textpack apply build/textpack/skf2.edit.txt
✓ written 2 field(s) · 0 unchanged · autoSaved
check-first hints left: 0
$ npm run check:walk --prefix src -- --jobs 1
✗ 45/46 · red: check:prosecodes (clj09_act3 "CLJ case")
✓ check:prosecodes 1/1 after the fix
```

### IV-Q. Sixteenth pass — §TEXT-06 and §TEXT-02 closed (2026-12-02)

**(a) Stat-block fights.** §IV-P counted 35 hints that promised a fight with numbers on failure.
Widening the census to every player-facing field and to the wording "18 hit points" found 24
more (`failText`s, four `desc`s, five STR hints). **Every one of the 59 quests has an empty
`onFail`**: the game runs no battle in any of them. D19 decided each:

| Check | Rule | Example (original → shipped) |
|---|---|---|
| STR (the check is the fight) | keep the opponents and their temper; drop the numbers; add the house-form check | `cai_c7a4` "Two merchant sailors, AC 11 HP 18 each; not fighters by trade; stop at the first serious injury; …" → "Two merchant sailors, not fighters by trade, who will stop at the first real hurt; … (STR · Athletics, DC 11)." |
| any other | remove the fight; say what failing really costs | `hty07_act2` "On fail: 2 guards (AC 12, HP 20 each) hold you for a religious adjudicator" → "On fail: the guards hold you for a religious adjudicator" |
| fight wrapped round a different roll | describe the roll the data makes | `nwi001_act3` (a WIS 10 bit) "Four brigands, AC 12, 14 hit points each … After combat, Perception DC 10 to read the terrain" → "Brigands hold the ridge road …; once they scatter, read the terrain from the ridge … (WIS · Perception, DC 10)." |

The four §TEXT-02 descriptions (`nwi04_act4`, `nwi07_act4`, `mla002_act4`, `ath_c2a4`) were all
STR checks; they keep their men and lose the stat line, so **§TEXT-02 closes** (16 → 0).

**(b) Act numbers (D27).** Eleven quests told the player what would matter "in Act III". The
player sees quests, not acts, so each reference names the place or the person instead:
`hty07_act1` "less prepared for Act III" → "less prepared for Baghdad"; `clj04_act1` "this will
matter at Act III when Jacub Szabo examines the letter" → "this will matter when Jacub Szabo
examines the letter". Two first drafts named the wrong place (Buda for a deed recorded in
Klausenburg; a road the `clj08` bandits never held); both were made place-neutral before commit.

**(c) Arc ids (D27).** "CLJ-03", "NWI-07", "IST-02" are internal arc ids. Where Sweelinck writes a
filing line ("Cross-reference: WAW-01, WAW-04") they read as his shelf marks and stay; titles
that carry a series label ("SEN-01: The Oilcloth Chart (I)", "— Act III") are consistent across
whole families and stay. Everywhere else the text names the document: `nwi08_act5` "Connect this
to NWI-07 (the Scillus Deed)" → "Connect this to the Scillus Deed".

```
$ ./bin/api textpack apply build/textpack/t6a.edit.txt     ✓ written 35
$ ./bin/api textpack apply build/textpack/t6b.edit.txt     ✓ written 24
$ ./bin/api textpack apply build/textpack/t6c.edit.txt     ✓ written 20
$ ./bin/api textpack apply build/textpack/t6d.edit.txt     ✓ written 2
statblocks 0 · act-in-body 0
$ npm run check:walk --prefix src -- --jobs 1              ✓ 46/46
```

### IV-R. Seventeenth pass — the Birka originals (2026-12-02)

The five hand-written Birka arcs §TEXT-01 had deferred: `quest_wis` (8 quests), `quest_alch` (7),
`quest_spark` (5), `quest_spark2` (5), `quest_wm` (5). **47 fields** (commit `239dc5b8` says 52;
the receipts are 17 + 9 + 16 + 5). Their descriptions were already in the house voice; their
defect was the other end of the quest.

**Status lines where the payoff should be.** The pipeline had filled `passText` and `failText`
with progress reports:

> *Original `quest_wis_01` passText:* I was waiting for someone to notice. Silas Vance rope-calloused hands have been read. The gap is found.
> *Original failText:* Silas Vance at the Tilbury third berth has not been read yet. WIS Insight DC 13 required.
>
> *Revised passText:* 'I was waiting for someone to notice.' Silas Vance puts the bolt down, the way a sailor coils a line. He has never sold cloth in his life, and now someone knows it.
> *Revised failText:* Silas Vance sells you a yard of cloth you did not want, smiling, and the performance holds. The mask is good today.

Each revised fail lets the other side win a round (P6), and each pass pays off the `desc`'s plant
(P5): the rope calluses, Dorit's hand on the ledger, the navigator Keel never mentions.

**The bookend (P8).** `quest_wis_00`'s `passText` was *"The laws worked whether or not anyone
wanted them to."* — the line the arc's last quest says. It now opens the portfolio on "six laws,
six places", and `quest_wis_07` turns the opening line: *"He was right. That is why they
scattered it … And that is why scattering it did not work."*

**Smaller repairs.** `quest_alch_01` never said the shepherd was Roen; it does now.
`quest_alch_05`'s *"He dived in for a stranger stone without hesitation"* is a harbor diver who
will not take a coin. `quest_spark2_01`'s garbled *"the animal must be. It is sitting on my pen."*
is a sentence the Commissioner breaks off. `quest_spark_04` lost *"This is a who done it."*
`quest_spark_03` and five live `blq` hints still had the two-skill old form ("WIS Medicine or
Nature DC 13."); they name the bit's stat now (D24).

**`quest_wm` gets prose, not payoffs (D28).** The Weimar arc's descriptions were stage
directions ("Gain access.", "Read all three."); they are prose now, facts unchanged (the
unredacted personnel file is checked against `wmDoc3Unredacted`). None of the five has a
`passText`, and none was added: the arc completes on flags the archive panel sets, and the panel
narrates the documents itself. A `passText` would repeat it.

**A failText nobody reads (D29).** The engine displays `failText` in exactly one place,
`_resolveQuestUQF`, which only runs for a UQF quest with a `skill_check` bit. **187 quests in 108
arcs** carry a `failText` that can never appear: 110 side quests, 40 epics, 7 mains, and the 30
legacy `blq` stubs. This pass skipped the unshown ones (`quest_alch`'s travel quests, all of
`quest_wm`), and the textpack now says so in each quest's context line:

```
#ctx side · … · before: quest_alch_02 · failText unshown (no skill_check bit)
```

`check:textpack`'s selftest gained the check (20/20). The server reads `textpack.js` at start, so
the marker reaches server pulls after the next `make wbapi`; offline pulls have it already.

```
$ ./bin/api textpack apply build/textpack/quest_wis.edit.txt     ✓ written 17
$ ./bin/api textpack apply build/textpack/quest_alch.edit.txt    ✓ written 9
$ ./bin/api textpack apply build/textpack/spark-all.edit.txt     ✓ written 16
$ ./bin/api textpack apply build/textpack/quest_wm.edit.txt      ✓ written 5
$ npm run check:walk --prefix src -- --jobs 1                    ✓ 46/46
```

### IV-S. Eighteenth pass — the Ramayana from its seeds, ADA-03 to 09 (2026-12-02)

`ada03`–`ada09`, 35 quests, **140 fields** (`desc`, `hint`, `passText`, `failText` on every
quest; titles kept). This is writing, not rewording: the pipeline left each act a place name,
two generic sentences and no hint.

```
=== ada03_act1
--- desc @e8db9c0b
Grigor Bagratouni's workshop, Erzincan.
--- hint @new
--- passText @c90991e2
The document reaches its destination.
```

The story comes from three things the seed does hold, read as the arc's intent (D5, D6): the
title's episode, the five act subtitles (the beats), and each act's node, place and NPC. The
`skill_check` bit gives the stat and DC; the hint's skill is the ability's default unless the
beat names another skill of the same ability (D26), as `ada06_act1`'s cover story names
Deception and `ada07_act1`'s theology names Religion.

**The frame (D30).** The subtitles say two different things. Where they name a chapter, a
citation, an archive or a report (`ada03` *What the Engineer Wants*, `ada06` *Lanka's Geometry*,
`ada07` *The Theologian's Caution*), the token is a 1367 scholar's writing **about** the episode,
whose argument bites on a live case, so the story is named as the Rama story inside the text.
Where they name people and acts with no text (`ada05` *The Scribe's Decision*, `ada09` *The
Patron's Deadline*), the episode is **restaged** in 1367, as `ada02` restaged the earth's
judgment as a second judicial review, and the episode is never named: the regent's empty chair
with the absent lord's slippers on it; a patron given a constellation of invented southern
stars, hanging head-down in it.

| Arc | Episode | Token | Plant → payoff |
|---|---|---|---|
| `ada03` | Janaka's bow, broken by the prince | Grigor's treatise on the bow's arithmetic | three signatures on the last page → Sweelinck's *Attested by Interested Parties* |
| `ada04` | Kaikeyi's two boons | a page torn from a jurist's ledger | "before the ruling it's evidence" → filed under *Instruments*, between a letter of credit and a ransom note |
| `ada05` | Bharata's regency under the sandals | fourteen years of nightly reports to an empty chair | the slippers on the cushion → *Speech to Someone Who Could Not Answer* |
| `ada06` | Hanuman's report of Lanka | a city plan drawn from the report | the scale → "the length of a monkey's leap"; "he counted the gates while the city burned" |
| `ada07` | Sita's fire ordeal | Umar's treatise, with a red caution on the flyleaf | the caution → *Proofs Made for an Audience* |
| `ada08` | Ahalya and the god in her husband's face | a first-person statement signed with her name | "neither version" → a third drawer, empty |
| `ada09` | Trishanku's heaven | a star chart with a field of new southern stars | the head-down figure → *Regions Created by Commission* |

Every act follows the directive's shape: the act-5 `desc` is Sweelinck at the intake desk, the
`hint` is his question, the `passText` gives the category the act's subtitle names, and the
`failText` files the token in the wrong drawer, a loss the player can reverse by returning.
The four middle acts each give the other side a round on a fail (P6): the Genoese factor keeps
a page of arithmetic, the steward spreads word on the western road, the official cuts out the
flyleaf.

**Seed place against node (D31).** `ada05_act4`'s seed puts the dealer on "the road west of
Maragha", but the act activates at `WM`. The text was written to keep both: the dealer has
followed you west from Maragha and catches you at Weimar's gate. Six later acts cannot be
saved by wording: `ada18`, `ada23` and `ada34` acts 3 and 4 are set in Jerusalem and activate
at `WM`, where each arc's act 5 already sits. `JRS` exists, so the node is the defect, not the
seed; filed as **§TEXT-07**, to be settled before the pass reaches `ada18`.

**Historical fixes kept.** The seeds' polities are kept as written: the Jalayirids on the
Tigris roads, the Mamluk post at Homs, the Ottoman checkpoint above the Bosphorus, a Golden
Horde patrol at the Don crossing, and the Muzaffarid post on the Khorasan road.

```
$ ./bin/api textpack apply build/textpack/ada03-09.edit.txt --dry   ✓ would write 140 · 0 unchanged
$ ./bin/api textpack apply build/textpack/ada03-09.edit.txt         ✓ written 140 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✗ 45/46: check:badge 39,719 → 39,754 (35 hints)
```

The texts in full are in Appendix L.

### IV-T. Nineteenth pass — ADA-10 to 16 (2026-12-02)

`ada10`–`ada16`, 35 quests, **141 fields**: the four text fields on every quest and one title.
Same method and frame as §IV-S (D30). All seven arcs have subtitles that name a text or a
reader, so all seven are written about the Rama story; `ada12` and `ada15` add a 1367 case the
text bites on (a prince at Saray holding a throne for an exiled brother; a will contested in
Sivas).

| Arc | Episode | Token | Plant → payoff |
|---|---|---|---|
| `ada10` | the middle son sold for a sacrifice | Argyropoulos's brief for a hearing in Erzincan | "nobody kept Sarkis" → *Persons Not Asked* |
| `ada11` | the king who did penance to be called a sage | a copy with a license of transmission on its last leaf | the dealer's name in fresher ink, scraped off → "the most honest line in the chain" |
| `ada12` | the coats of bark | a Kipchak translation of one scene, for a prince at Saray | "it costs you" → *Renunciations, Public* |
| `ada13` | the charioteer's false track | a chapter found in a book on horse medicine | "lied to nobody who had the right to ask" → *Divided Obligations* |
| `ada14` | the vow to the river at the crossing | a palm-leaf folio that came with Malabar pepper | the copyist's line on the back, *If I arrive* → *Vows, Fulfilled*, and a pinch of pepper |
| `ada15` | the boy at the river and the blind parents' curse | Bahram's commentary on the curse across three languages | "the one line no translator changed" → filed under Curses and Prophecies both |
| `ada16` | the sage's wish-cow that fed and then fought the army | a logistics chapter with a ration table | "an army is stopped by whoever feeds it" → the cow filed with the cavalry, on a fail |

**A cut title (D6).** `ada15_act5`'s subtitle stopped at 30 characters, *"The Curse That Was Also
a Prop"*. The arc's last beat makes the ending certain, and it is restored as *"…a Prophecy"*.
A census of every ADA title part at exactly 30 characters found two more, both whole words
that happen to be 30 long (*"The Cross-Tradition Specialist"*, *"The Token That Creates the
War"*).

**One seed fact softened.** `ada11_act3`'s seed names the Mir-i Arab madrasa in Bukhara, which
was built in the sixteenth century. The text says "a Bukhara madrasa"; nothing else reads the
name.

```
$ ./bin/api textpack apply build/textpack/ada10-16.edit.txt         ✓ written 141 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✗ 45/46: check:badge 39,754 → 39,789 (35 hints)
```

The texts in full are in Appendix M.

### IV-U. Twentieth pass — ADA-17 to 23, and §TEXT-07 (2026-12-02)

**§TEXT-07 first.** Six acts whose seeds are set in Jerusalem activated at Weimar (D31). Nothing
else reads them: each id and each pass flag occurs once in `play.html`, at its definition. Each
was moved through the API and read back from disk:

```
$ ./bin/api put quest ada18_act3 activateNode=JRS      (and ada18_act4, ada23_act3/4, ada34_act3/4)
ada18_act3 JRS · ada18_act4 JRS · ada23_act3 JRS · ada23_act4 JRS · ada34_act3 JRS · ada34_act4 JRS
```

`ada18`'s and `ada23`'s Jerusalem acts were then written for the lower court there; `ada34`'s are
placed and wait for their increment.

**The arcs.** `ada17`–`ada23`, 35 quests, **140 fields**, same frame (D30); every arc's subtitles
name a text, so all seven are scholars' writings about the Rama story.

| Arc | Episode | Token | Plant → payoff |
|---|---|---|---|
| `ada17` | the crow and the blade of grass | Yusuf's essay on proportion, Georgios's note in its margin | "it couldn't be called back" → "only where it landed" |
| `ada18` | Javalin's argument and retraction | a copy with the retraction page cut out | the knife-cut at the gutter → "the retraction was tactics" |
| `ada19` | the sage who waited, then entered the fire | a scorched leaf, filed on glass | "I waited for this, and now I am finished" → *The Voluntary Expenditure* |
| `ada20` | the hermit lent a sword to keep | an opinion for a court scribe in Fez who will not wear one | "carrying it changes the man" → Sweelinck moves his letter-knife away |
| `ada21` | the demon fed to guests as a ram, and the sage who digested him | Chrysoberges's treatise, with Mehmed's Arabic margin | "he finished first" → *The Sovereign Interior* |
| `ada22` | the golden deer | Ali's two pages on a single observation | "she did see a golden deer" → a cross-reference card: *see deer* |
| `ada23` | the demon king's sister's lecture on kingship | the speech copied out alone, unsigned | "nobody listens to a wounded woman" → filed without her, her name on the card |

`ada18`'s *Javalin* is the arc's own spelling of the priest's name and is kept.

```
$ ./bin/api textpack apply build/textpack/ada17-23.edit.txt         ✓ written 140 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✗ 45/46: check:badge 39,789 → 39,824 (35 hints)
```

The texts in full are in Appendix N.

### IV-V. Twenty-first pass — ADA-24 to 30 (2026-12-03)

`ada24`–`ada30`, 35 quests, **140 fields**, same frame (D30). Every arc's subtitles name a text,
so all seven are scholars' writings about the Rama story.

| Arc | Episode | Token | Plant → payoff |
|---|---|---|---|
| `ada24` | Maricha refuses the demon king and confesses he sees the prince in every tree | Grigor's essay, Giorgi's Neoplatonic margin, one quire from a silent copyist | "terror that turned into attention" → a new drawer, *The Third Category* |
| `ada25` | the river Godavari saw the abduction and stayed silent from fear | Theodoros's witness statement in court form; the monk's deer clipped to the back | the missing "Reasons Given" → "who it was afraid of. That's testimony too" |
| `ada26` | Jatayu fights the demon king, dies, and is buried with a son's rites | Bahram's record of debts to animals; a Komnenian patron wants an eagle | "the debt was family" → "he paid what a son pays" |
| `ada27` | Kabandha, cursed into a headless monster, freed by fire, gives the best advice | Umar's question, Hassan's draft opinion, a Basra advocate's real case | "is there a third answer" → *The Third Status*, between Liability and Insanity |
| `ada28` | Hanuman as envoy: spared under the rule, his tail set alight, the city burned | Yusuf's register of envoy speech, Ibrahim's file of parallel cases | the missing third part, consequence → "the city burned with the same fire" |
| `ada29` | Sita drops her ornaments to the monkeys; the brother knows only the anklets | Khalil's custody case; Ahmad's boatman's strongbox | "not a finder, a trustee" → *The Placed Objects*, anklets on the card |
| `ada30` | Tara warns Vali that his brother has an ally; Vali goes out and dies | Nikephoros's treatise; Mehmed's page on brothers; a Manzikert appendix | "accurate, and it changed nothing" → *The Decision Not to Hear* |

**Seed place against node (D31), six more.** Each second act's seed is a road post short of the
node; each is written to stand at the node's gate: `ada24_act2` at Tbilisi's south gate, reading
the pass the Jalayirid post stamped east of Erzurum; `ada25_act2` at Adrianople's western gate,
off the Egnatia road; `ada27_act2` at Basra's north gate, which Basra calls the Baghdad gate;
`ada28_act2` at Antioch's coast gate, on the road from Tripoli; `ada29_act2` at Aleppo's Antioch
gate, where the Orontes bridge road ends; `ada30_act2` at Adrianople's eastern gate, the one the
garrison calls the Bosphorus gate. None needed a node moved.

**One DEX act.** `ada24_act4` (DEX 12) is the copyist: lift each sheet off the drying board
without breaking his line, Stealth per D26.

```
$ ./bin/api textpack apply build/textpack/ada24-30.edit.txt         ✓ written 140 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✗ 45/46: check:badge 39,824 → 39,859 (35 hints)
```

The texts in full are in Appendix O.

### IV-W. Twenty-second pass — ADA-31 to 37 (2026-12-03)

`ada31`–`ada37`, 35 quests, **140 fields**, same frame (D30); every arc's subtitles name a text.

| Arc | Episode | Token | Plant → payoff |
|---|---|---|---|
| `ada31` | Vali shot from cover, and his dying questions | Masud's two speeches; Khalid's alliance opinion; the academy's dissent | "why from the trees" is never answered → *The Standing Question and the Record*, folder left open |
| `ada32` | Sampati's wings, burned shielding his brother, regrown as he tells the truth | Vardan's account; Father Nikolaos's monk struck dumb for a lie | he testifies grieving his brother (`ada26`) → *The Cost Discharged*: "the debt was paid when he spoke" |
| `ada33` | the golden palace under the mountain, left with eyes shut | Yusuf's three impossibilities; Hasan's engineer's note; the hunger theory | "the door nobody could build" → *The Impossible Record* |
| `ada34` | Trijata dreams her own king's ruin | Mahmud's chapter; Baraka's dream standard, with a fourth test added | "against her interest" → *The Credible Enemy* |
| `ada35` | Sita refuses Hanuman's offer to carry her home, and sends her hair-jewel | Mariam's pages; Theodoros on procedure; the objection about the dead | "come properly" → *The Token That Creates the War* |
| `ada36` | Mandodari mistaken for Sita; her warning and her lament | Basilios's paper; Ibrahim's laments; a copy released by the new king | "released by the new king" → *The Record of the Warning*: "the winners kept it" |
| `ada37` | Sarama tells the captive the severed head is a trick | Ahmad's paper; Rashid's four kinds of informant | "nothing" underlined → a fifth heading, *The Compassion Archive* |

**D31, five more.** `ada31_act2` (the military caravan) arrives at Damascus's gate; `ada32_act2` at the
foot of the Zigana road where it reaches Trebizond; `ada33_act2`'s seed post "near Mosul" becomes the
Jalayirid post on Basra's Tigris quay, which takes the Mosul boats; `ada34_act2` at Cairo's eastern
gate, where the Sinai road starts; `ada36_act2` at Aleppo's north road gate; `ada37_act2` at Cairo's
river gate. `ada34_act3`/`act4` are written for Jerusalem's lower court, where §TEXT-07 put them.

**Found on the path: §TEXT-08.** 18 ADA acts carry the node's resident NPC instead of
`archivus_sweelinck` (`armida_dam` on `ada06`/`ada18`/`ada31`, `konstantinos_philanthropenos` on
`ada08`/`ada16`/`ada30`/`ada39`, `hamid_al_sarakhsi` on `ada07`). `_getNPCDialogue` picks the
`questActive` pool for an NPC with an active quest, so Armida would speak her own declaration line
during a Ramayana act. No text in these arcs names her; filed as a row, not fixed inline.

**Found on the path: §TEXT-09.** `CAI` is the Pharaoh's Vault dungeon; Cairo is `KHR`. The ten ADA acts
at `CAI` (`ada13_act2`–`4`, `ada23_act1`–`2`, `ada34_act1`–`2`, `ada37_act2`–`4`) are all written for Cairo.
Same shape as §TEXT-07 (D31: move the node, not the story); filed as a row.

**Correction, 2026-12-03 (§TEXT-08 closed, `72d9550d`).** The symptom above is wrong. `_hasActiveQuestFor`
reads a hard-coded table of six NPCs, so Armida's `questActive` pool never fires for any quest
of hers or anyone's. A quest's `npc` reaches only `_checkDearFriendUpgrade` on completion and the
giver named in API context lines. The 18 were set to `archivus_sweelinck` on D30's ground, not
for a leak; §TEXT-09's ten moved to `KHR` in the same commit. `check:walk` 46/46.

```
$ ./bin/api textpack apply build/textpack/ada31-37.edit.txt         ✓ written 140 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge bumped 39,859 → 39,894 first)
```

The texts in full are in Appendix P.

### IV-X. Twenty-third pass — ADA-38 to 48, the Ramayana complete (2026-12-03)

`ada38`–`ada48`, 55 quests, **220 fields** in two packs (140 + 80), same frame (D30). With this
pass every ADA arc, `ada02`–`ada48`, is written; none is a seed.

| Arc | Episode | Token | Plant → payoff |
|---|---|---|---|
| `ada38` | the prince promises shelter to anyone who asks, even the demon king | Yusuf's treatise; Georgios's sanctuary canons; a military teacher's objection | "it rested on him asking" → *The Unconditional* |
| `ada39` | Nala's floating causeway | Nikephoros's sums; Tarchaneiotes's review with one mark | "everything depends on the floating" → *The Gap in the Engineering* |
| `ada40` | the serpent-arrows, and the eagle they flee | a Trebizond physician's report; Muhsin's analysis | "it could be scared off" → *The Living Weapon* |
| `ada41` | the disarmed demon king sent home to rest | Umar's question; Ahmad's law of war; a jurist's count of the second day's dead | "beaten at his best" → *The Meaning of the Battle* |
| `ada42` | Kumbhakarna objects to the war and fights it | Ahmad's clinical account; Hassan's paper; a will/act split rejected | "choosing to obey was an act of the will" → *The Organized Act* |
| `ada43` | the illusory queen killed before Hanuman | Grigor's paper; Mahmud's limit on ruses; a Sufi's identical harm | "the woman was false and the grief was real" → *The Perfect Counterfeit* |
| `ada44` | the queen's ordeal by fire | Fatima's chapter; Ibrahim's institutional trust, with its price | "it was for everyone watching" → *The Priority Question*, next to `ada02`'s first drawer |
| `ada45` | the demon king's lineage and learning | Ibrahim's list of credentials; Aisha's notes; the crimes written beside them | "the next one will be learned too" → *The Complete Record* |
| `ada46` | King Shibi, the dove and the scale | Hassan's half-crossed-out law of graduated cost; Umar's logic | "all of him or none" → *The Scale That Did Not Level*, next to *The Unconditional* |
| `ada47` | the hymn to the Sun taught before the last fight | Umar's copy of the names; Ali's four columns; the Sufi's note | "a sky" → *The Complete Cosmology* |
| `ada48` | Vibhishana warns, is cast out, crosses over, is crowned | Aisha's defection brief, with the warning added; Ibrahim; the city's reading | "he was sent away" → *The Final Document*; Sweelinck closes the cabinet |

**Episode identification.** `ada46`'s title and subtitles (a suppliant dove, a scale that does not
level) name King Shibi's story, which the Rama tradition cites as precedent for shelter; it is
written as that precedent, read by a Basra jurist. `ada47`'s hymn is described, never quoted.

**D31.** Every second act's road post becomes the gate of its node: Nicaea's (Bithynian road),
outside Thessaloniki's eastern gate (Egnatia), Sivas's northern, Mosul's south, Erzincan's south,
Tabriz's western, eastern and southern, Sultaniya's (twice), Baghdad's south.

**Applied with the user's go-ahead to start the server** ("do it", 2026-12-03); it was already up.

```
$ ./bin/api textpack apply build/textpack/ada38-44.edit.txt         ✓ written 140 · autoSaved
$ ./bin/api textpack apply build/textpack/ada45-48.edit.txt         ✓ written 80 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge bumped 39,894 → 39,949 first)
```

The texts in full are in Appendix Q.

### IV-Y. Twenty-fourth pass — the Shah-Nameh, `kya_c1` to `kya_c6` (2026-12-03)

First source book after the Ramayana, chosen by census: `kya` had the most quests without a `hint`
(60 of 60). Unlike ADA these arcs are written; the pass is wording and stub repair, not writing.
30 quests, **78 fields**: 30 new hints, 30 `desc`, 18 `failText`; no title or `passText` changed.

| Arc | Artifact carried | Act 5 filing (unchanged) |
|---|---|---|
| `kya_c1` | five Great Mongol Shah-Nameh folios, Kavah's apron | Ilkhanid Manuscript Records — Shah-Nameh, Kavah Episode |
| `kya_c2` | the two-falls commentary, four annotations in three hands | Legal Questions of Uncertain Provenance |
| `kya_c3` | the Fire Chain Scroll, 88 keepers | Fire Custody Chain, Siddeh Origin |
| `kya_c4` | the First Lesson Parchment, demon script and transcription | Teaching Documents Under Duress |
| `kya_c5` | the Zábulistán Chronicle, the queen named | Unnamed Women, Volume I |
| `kya_c6` | the guild ledger of the banner, six dynasties | Derafsh Kaviani Material Records |

**Stub repair.** (1) Every `desc` opened with a place fragment ("Weimar Archive. Archivus
Sweelinck…", "Black Sea coastal road."); each now opens on a sentence (P2). (2) Five `failText`s
promised a second check the quest does not run — "Investigation DC 11 to describe the category
system", "Athletics DC 11 to recover", "Persuasion DC 12 at the magistrate's table", "a second
argument … convinces him", "On failure of both" — rewritten as the outcome only. (3) `kya_c1a2`
said the rider "overtakes them"; now "you".

**Hint skills (D26).** Default per stat, except where the beat names another skill of the same
ability: `kya_c1a3` Deception (the pages pass as correspondence), `kya_c1a4` Religion (the
religious classification), `kya_c2a3` Sleight of Hand (the folio taken from a hand), `kya_c5a2`
Perception (spotting the handler), History on the archive acts and two INT acts that read a record.

**D31, four.** `kya_c1a4` and `kya_c4a4` ("Balkan road") trigger at `CON`: written as the road north
out of Constantinople. `kya_c2a4` ("Jalayirid-Byzantine borderland") at `TBZ`: the western road
outside Tabriz. `kya_c6a4` ("northern road through Hungary") at `DBV`: Ragusa's land gate.

```
$ ./bin/api textpack apply build/textpack/kya-c1-6.edit.txt         ✓ written 78 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 39,949 → 40,009 first; one-line entries split in three)
```

The fields in full are in Appendix R.

### IV-Z. Twenty-fifth pass — the Shah-Nameh complete, `kya_26` to `kya_30` and `kya_c7` (2026-12-03)

30 quests, **67 fields**: 30 hints, 23 `desc`, 5 `passText`, 9 `failText`. With
§IV-Y every `kya` quest (60) now has a `hint`.

**Wrong city (D31).** `kya_26_act4`, `kya_28_act4` and `kya_29_act4` trigger at `TBZ` (Tabriz) but
were written on "the Trebizond waterfront", "the Trebizond harbor market" and "the Trebizond
harbor-side customs station" — a different city on the Black Sea. All three are now at Tabriz's
caravanserai gate; `kya_26_act4`'s "Ottoman harbor official" became a Jalayirid market official
and `kya_28_act4`'s boarding became riding out. `kya_c7a2` ("Isfahan road junction") stands on
the road out of Yazd, `kya_c7a4` on the road north out of Constantinople.

**Design labels out of player text (D27).** "the KYA cycle" (`kya_29_act3` ×2, `kya_30_act1`,
`kya_30_act5` ×2, one of them "KYA Complete" in the receipt) and "the TOKEN's chain of custody/documentation"
(`kya_27_act3`, `kya_28_act2`) are gone; the cycle is "the Shah-Nameh", the token is the object.

**Promised journeys.** `kya_26_act1` ("You must return in two days") and `kya_29_act1` ("You must
travel to Tabriz and return") sent the player on trips no quest runs. Both now state the delay or
condition, and `kya_29_act1`'s condition is met by the route the arc already takes.

**State-blind text.** `kya_c7a5`'s `desc` read "the sealed case — or the opened-and-resealed case,
if the Constantinople debate was lost", a designer's branch the text cannot know. It now reads
"the ivory case … whatever Katakalon wrote on it", true on either branch.

**Hint skills (D26).** Persuasion on every CHA act including the Weimar acts at `NUE` (their bit is
CHA); History where an INT act reads a record; Religion on `kya_c7a1` (the Símúrgh); Athletics on
the three STR road fights.

```
$ ./bin/api textpack apply build/textpack/kya-rest.edit.txt         ✓ written 67 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,009 → 40,069 first)
```

The fields in full are in Appendix S.

### IV-AA. Twenty-sixth pass — Frithiof's Saga, `hft_01` to `hft_06` (2026-12-03)

Next by census: `hft` (Frithiof's Saga, Old Norse, public domain), 55 quests, none with a `hint`.
30 quests, **78 fields**: 30 hints, 30 `desc`, 9 `passText`, 9 `failText`.

**The defect in this book.** Nearly every `desc` ended with the designer's instruction to the
player — "Take the sacred flame…", "Understand that the words are the thing…", "Fight through to
Ingeborg's door…", "Persuade the court scribe…". Each instruction moved to the `hint` (P7: the
mechanic inside the drama, the instruction in the hint); the `desc` now ends on the scene. Nine
`passText`s that explained the solution ("The distinction is clear: …", "The clerk needs a formal
chain of custody statement…") became what you say or what happens.

**Hints without a skill.** Four acts roll CON (holding a flame steady, holding four sentences in
memory). CON has no skill, so their hints read `(CON, DC n)`, the form `ada02_act4` uses for STR.
Deception on the acts where the beat is concealment (`hft_02_act3`, `hft_03_act2`–`3`, `hft_05_act3`).

**Kept as written.** The alias "Thief Eriksson" and every item name; each arc's act-5 filing at Weimar.

**Found on the path: §TEXT-10.** Ring's court triggers at Balder's Grove, Constantinople and Venice;
Angantyr's Orkney hall at Balder's Grove and its harbour at Lejre's archive. No wording can stand at
those nodes, so the text follows the story (D31) and the nodes are filed, 🟠, recommending `RNG`.

```
$ ./bin/api textpack apply build/textpack/hft-a.edit.txt            ✓ written 78 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,069 → 40,099 first)
```

The fields in full are in Appendix T.

### IV-AB. Twenty-seventh pass — Frithiof's Saga complete, `hft_07` to `hft_11`; §TEXT-10 closed (2026-12-03)

25 quests, **59 fields**: 25 hints, 13 `desc`, 3 `passText`, 18 `failText`. Every `hft`
quest (55) now has a `hint`.

**Two styles in one book.** `hft_01`–`hft_07` put the player in the scene as carrier and go-between.
`hft_08`–`hft_11` are written as witnessing: you hear an oath, read letters, watch a storm, and the
roll is whether you understand what you saw ("You understand: …" / "You do not see …"). Treated
as written; the hints name the act of understanding. Three fixes inside that style:
`hft_08_act2`'s `failText` had Frithiof refuse exile and "the priests' power grows darker", an
outcome no data runs and the next act contradicts — now a misreading, like its siblings;
`hft_10_act3` rolls STR 15 in a `desc` with no "you" — the player now takes the line beside
Frithiof at the mast; `hft_11_act5`'s "Frithiof's Saga is complete. The quest is done." named the
game, not the archive.

**§TEXT-10 closed, option (a), the user's call.** The eight Ring's-court acts (`hft_05_act1`–`4`,
`hft_06_act1`–`4`) moved to `RNG`; `hft_05_act4`'s and `hft_06_act4`'s `npc` (Brother Konstantinos,
Alvise Grimani) became `memory_keeper_lejre` like their arcs. Each id occurs once in `play.html`;
each pass flag twice, its definition and the next act's gate. Left where they are under the same
call: Orkney (`hft_04_act1`–`4` at `BLG`/`HEO`), the Sognefjord dock (`hft_03_act3`–`4` at `BK`), and
two found in this pass — the Sognefjord road (`hft_07_act4` at `LDN`) and the storm at sea
(`hft_10_act1`–`4` at `BLG`).

```
$ ./bin/api put quest hft_05_act1 activateNode=RNG                (×8; npc=memory_keeper_lejre ×2)
$ ./bin/api textpack apply build/textpack/hft-b.edit.txt            ✓ written 59 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,099 → 40,124 first)
```

The fields in full are in Appendix U.

### IV-AC. Twenty-eighth pass — the Poetic Edda, `rkv_01` to `rkv_06` (2026-12-03)

Next by census: `rkv` (the Poetic Edda — Völuspá, Lokasenna, Þrymskviða, Vafþrúðnismál, Hávamál's
rune-winning), 55 quests, none with a `hint`. 30 quests, **85 fields**: 30 hints, 30
`desc`, 11 `passText`, 14 `failText`.

Same pipeline defect as `hft` (§IV-AA): each `desc` ended with the designer's instruction
("Understand what the rings are and pick them up", "Fight through to the standing stone", "Hold the
distinction without lecturing"), moved to the `hint`; eleven `passText`s that explained the solution
("The distinction is clear: …", "The bark is not the knowledge…") now say it as the scene. The
scholars' acts sit at their cities (`VEN`, `CON`, `ROM`) and the text names them there.

**Found on the path: §TEXT-11.** 319 quests across 14 books carry `npc: 'alvise_grimani'`, a Venetian
estate executor whom only `nwi04_act1`–`2` name. It is a pipeline default; its one engine effect is a
Dear Friend check for Grimani on each completion (`_checkDearFriendUpgrade(q.npc)`). Also filed
there: `rkv_06_act2` (the Alpine border) and `rkv_07_act2` (a Channel crossing) trigger inside Ægir's
hall (`AEG`). 🟠 — 319 writes is the user's call.

```
$ ./bin/api textpack apply build/textpack/rkv-a.edit.txt            ✓ written 85 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,124 → 40,154 first)
```

The fields in full are in Appendix V.

### IV-AD. Twenty-ninth pass — the Poetic Edda complete, `rkv_07` to `rkv_11`; §TEXT-11 begun (2026-12-03)

25 quests, **40 fields**: 25 hints, 6 `desc`, 4 `passText`, 5 `failText`. Every `rkv`
quest (55) now has a `hint`.

`rkv_07` (Gudrun's lament, the doubled word) is in the scholar-and-courier style and lost its
designer instructions as in §IV-AC; its last `passText` said "The Poetic Edda series is complete"
with four arcs still to come, and no longer does. `rkv_08`–`rkv_11` are witness arcs, like
`hft_08`–`hft_11`: kept as written, a hint each, and `rkv_10_act3` (STR 14 in a fight) puts you at
the back of Thrym's hall beside the scribe.

**§TEXT-11, option (c), the user's call: each book's NPCs are fixed as the pass reaches it.**
`rkv` first: 35 quests whose `npc` was not the frame — 31 `alvise_grimani`, 2
`brother_konstantinos_ist` (`rkv_05_act3`–`4`), 2 `fra_bernardo_rom` (`rkv_06_act3`–`4`); no `rkv` text
names any of them — set to `archivus_sweelinck`, whom `rkv_08`–`rkv_11` already named and at whose
desk every `rkv` arc ends. Read back: `rkv` quests with another `npc` 35 → **0**.

```
$ ./bin/api textpack apply build/textpack/rkv-b.edit.txt            ✓ written 40 · autoSaved
$ ./bin/api put quest <id> npc=archivus_sweelinck                   ×35
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,154 → 40,179 first)
```

The fields in full are in Appendix W.

### IV-AE. Thirtieth pass — the Song of Roland, `ost_01` to `ost_06` (2026-12-03)

Next by census: `ost` (the Song of Roland, Oxford text, public domain), 55 quests, none with a
`hint`. 30 quests, **40 fields**: 30 hints, 8 `desc`, 2 `failText`; no `passText` changed.

The lightest pass yet. These arcs were written in full sentences with the player in the scene,
each scene at the node it triggers (the courier's route even runs through Birka in the text).
Six `desc`s opened on a fragment ("Two men at the road-post…", "Road search outside the Alpine
pass.") or closed on the designer's instruction ("Keep it that way through the gate.", "Read the
hesitation before he gets closer."); `ost_04_act2`'s `failText` promised "a second official south
of the Alpine pass" whom no quest runs; `ost_01_act5`'s said "The mission is done… not something
you were hired to consider". `ost_04_act4` stands on the road out of Venice, its node.

**§TEXT-11 (c), second book.** `ost`: 31 `alvise_grimani` + 2 `brother_konstantinos_ist` + 2
`fra_bernardo_rom` → `archivus_sweelinck` (all 55 `ost` quests end at his desk; `ost_08`–`11` already
named him). Grimani left: 257.

```
$ ./bin/api textpack apply build/textpack/ost-a.edit.txt            ✓ written 40 · autoSaved
$ ./bin/api put quest <id> npc=archivus_sweelinck                   ×35
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,179 → 40,209 first)
```

The fields in full are in Appendix X.

### IV-AF. Thirty-first pass — the Song of Roland complete, `ost_07` to `ost_11`; §TEXT-12 (2026-12-03)

25 quests, **59 fields**: 25 hints, 17 `desc`, 6 `passText`, 11 `failText`. Every `ost` quest
(55) now has a `hint`.

**Failures that ended the story.** Eight `failText`s in `ost_08`–`ost_11` destroyed what the next act
carries: "The courier takes the tablets", "The letter is destroyed", "The sealed letter dies with
him", "The confession remains sealed", "The mason's confession is burned", and three Weimar acts
where "the archivist refuses" before act 5 shelves the same document. No data runs those outcomes
and every later act contradicts them. Each now costs something the arc can carry on from: a day,
a scorched edge, a weaker filing, a confiscated copy with the original sewn into a coat. The rule
is §V-2's: the text may not promise what the engine does not do, and a fail that ends an arc the
next quest continues is such a promise.

**Labels.** The act-4 Weimar scenes said "the archivist"; they now name Sweelinck, who is the
archivist and whose desk act 5 is. `ost_11_act5`'s `desc` ended "OST COMPLETE." (D27). `ost_07_act2`'s
`failText` promised "a second inquiry will meet you at the coast", which nothing runs.

**§TEXT-12, filed and closed in this pass.** `ost_08`–`ost_11` trigger on the Birka shore (`BK`), but six
of their scenes name places the map has: a scribe in Aix and the Aix road (`ost_08_act1`–`3`), a
monastery in the Pyrenean foothills (`ost_10_act2`–`3`), the marker at Roncevaux (`ost_11_act1`).
Moved to `AIX`, `PYR` and `RON` on the rule the user chose for §TEXT-10 (a): move what has a node,
leave what does not. Left: the widow's house and Baldwin's road (`ost_09`, no place named), the mason
in Lyons (`ost_11_act2`, no Lyons node), and the courtiers' road (`ost_11_act3`). Each moved id occurs
once in `play.html`; none has a gate or a pass flag. One `put` hung with no response and was stopped
(the harness had moved the command to the background after 600 s); it had written nothing, the
server answered the next ping, and the six moves then went through one by one under a 30 s
timeout each.

```
$ ./bin/api textpack apply build/textpack/ost-b.edit.txt            ✓ written 59 · autoSaved      (ccddda90)
$ ./bin/api put quest ost_08_act1 activateNode=AIX                  (×6, AIX/PYR/RON)           (f1e5cd4c)
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,209 → 40,254 first)
```

The fields in full are in Appendix Y.

### IV-AG. Thirty-second pass — Egil's Saga, `rix_01` to `rix_06` (2026-12-03)

Next by census: `rix` (Egil's Saga — Head-Ransom at York, Arinbjarnarkviða, Sonatorrek, Ásgerðr's
inheritance), 55 quests, none with a `hint`. 30 quests, **43 fields**: 30 hints, 6 `desc`,
7 `failText`; no `passText` changed.

Four road acts (`rix_03_act4`, `rix_04_act4`, `rix_05_act4`, `rix_06_act4`) opened on a fragment ("The
Alpine road, north of Venice.") and ended "Keep moving."; their `failText`s read "The thinking is not
part of the delivery", a designer's note to himself. Each now opens on a sentence and its failure
costs half a day spent turning the document over. `rix_02_act1`'s and `rix_02_act4`'s failures broke
the arc the next act continues (Egil finds the token himself; Egil goes in unprepared) and now set
the next act up instead. `rix_04_act1` triggers at York but put the clerk "at Winchester": he is now
at York, up from Winchester, and act 2's "southern road" is the road south from York.

**§TEXT-11 (c), third book.** `rix`'s off-frame `npc`s were mostly not Grimani but the York node's
resident: 29 `isaac_of_york` (Scott's Isaac, whom no `rix` text names), 2 `alvise_grimani`, 2
`brother_konstantinos_ist`, 2 `fra_bernardo_rom` → `archivus_sweelinck`. Grimani left: 255.

```
$ ./bin/api textpack apply build/textpack/rix-a.edit.txt            ✓ written 43 · autoSaved
$ ./bin/api put quest <id> npc=archivus_sweelinck                   ×35
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,254 → 40,284 first)
```

The fields in full are in Appendix Z.

### IV-AH. Thirty-third pass — Egil's Saga complete, `rix_07` to `rix_11` (2026-12-03)

25 quests, **38 fields**: 25 hints, 3 `desc`, 3 `passText`, 7 `failText`. Every `rix` quest
(55) now has a `hint`; every `rix` `npc` was already `archivus_sweelinck` (§IV-AG).

**Transcription removed.** `rix_11_act2` and `rix_11_act3` quoted Sonatorrek in an English
translation's own words ("Much doth it task me, my tongue to move…", "He who so blameless bore him
in life…"). The translation is old enough to be free, but the user's rule is likeness, never
transcription (§Source likeness); both are now paraphrase.

**Whose act.** `rix_08` is a witness arc: Egil carves the counter-runes and kills Bard. Its
`passText`s said "You carve the runes" and "Your blade is faster", crediting the player with Egil's
deeds; they now give the player what the rolls are about (following the runes, getting out of
the dark hall behind him).

**Arc-ending failures**, as in §IV-AF: `rix_09_act2` ("The silver goes down the road") and
`rix_11_act4` ("The tablet is lost") now cost a chest and three smudged lines. `rix_07_act4` lost its
"Keep moving" and "The thinking is not part of the delivery", like its siblings in §IV-AG.

```
$ ./bin/api textpack apply build/textpack/rix-b.edit.txt            ✓ written 38 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,284 → 40,309 first)
```

The fields in full are in Appendix AA.

### IV-AI. Thirty-fourth pass — *The Knights of the Cross*, `arn_01` to `arn_05` (2026-12-03)

Next by census: `arn` (Sienkiewicz's *Krzyżacy*: Jurand of Spychów, Danusia, Zbyszko's vow, the
Order), 50 quests, none with a `hint`. 25 quests, **30 fields**: 25 hints, 3 `desc`,
2 `failText`; no `passText` changed.

The best-written book in the census so far: every scene stands at its node, the player is in each
one, and no failure ends the arc. Three `desc`s lost a designer's closing instruction or a
fragment opening; `arn_01_act5`'s `failText` ("a question above your pay") and `arn_04_act5`'s (a
sentence that did not parse) were rewritten. **Kept as written:** `arn_05` names Grunwald (1410), past
the game's 1367; the arcs follow the novel's own years, as `hft` follows the saga's.

**§TEXT-11 (c), fourth book.** `arn`: 31 `alvise_grimani` + 2 `brother_konstantinos_ist` + 2
`fra_bernardo_rom` → `archivus_sweelinck`. Grimani left: 224.

```
$ ./bin/api textpack apply build/textpack/arn-a.edit.txt            ✓ written 30 · autoSaved
$ ./bin/api put quest <id> npc=archivus_sweelinck                   ×35
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,309 → 40,334 first)
```

The fields in full are in Appendix AB.

### IV-AJ. Thirty-fifth pass — *The Knights of the Cross* complete, `arn_06` to `arn_10`; §TEXT-13 (2026-12-03)

25 quests, **36 fields**: 25 hints, 6 `desc`, 5 `failText`; no `passText` changed. Every `arn`
quest (50) now has a `hint`.

`arn_06`/`07` are courier arcs and lost the last designer instructions ("Understand the institutional
logic…", "Resolve the procedural disagreement…", "Keep moving.") and the road-thinking `failText`s
(§IV-AG). `arn_07_act5` filed the parchment "alongside the vow parchment from cycle 4", a pipeline
label (D27); it is now "the vow the archive already holds". `arn_08`–`10` are witness arcs: kept, a
hint each; `arn_10_act2` (STR 15, a mounted duel) now has you holding Zbyszko's second horse at the
field's edge, and three failures that stalled the witness arc now cost a search, a night's doubt,
or the sight of the fight's turn.

**§TEXT-13, filed and closed.** Four witness acts triggered at the Kraków court (`KRK`) while their
text stands elsewhere on the map: the merchant arriving at Jurand's castle (`arn_08_act1`) and the
return to Jurand (`arn_09_act3`) → `JUR`; the challenge at a Teutonic garrison (`arn_10_act1`) and the
helmet taken on the field (`arn_10_act3`) → `TKT`. The §TEXT-10 (a) rule. No gate or flag reads any of
the four. The first attempt returned non-zero for all four with no write; a retry one at a time
went through, read back from disk, and `check:walk` was re-run after the moves.

```
$ ./bin/api textpack apply build/textpack/arn-b.edit.txt            ✓ written 36 · autoSaved      (120a1e02)
$ ./bin/api put quest arn_08_act1 activateNode=JUR                  (×4, JUR/TKT)               (2242cbf1)
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46, before and after the moves (badge 40,334 → 40,359)
```

The fields in full are in Appendix AC.

### IV-AK. Thirty-sixth pass — Grettir's Saga, `vby_01` to `vby_05`; §TEXT-14 (2026-12-03)

Next by census: `vby` (Grettir's Saga — the fire for the swimmer, the barrow-wight, Glámr's curse,
the sentence of outlawry, Þorsteinn's oath), 50 quests, none with a `hint`. 25 quests, **32 fields**:
25 hints, 4 `desc`, 3 `failText`; no `passText` changed.

Well written, with the player in every scene. The barrow's fourth act ended on the designer's
instruction ("Reach the chest before the beam falls…"), now the hint; three road acts lost "Keep
moving." and their "not part of the delivery" failures (§IV-AG). Hint skills by beat: Deception for
what the farmhands are told, Perception for the trap on the goat path, Acrobatics for pulling the
lamp clear of the wight.

**§TEXT-11 (c), fifth book.** `vby`: 29 `alvise_grimani`, 4 `brother_konstantinos_ist`, 2
`fra_bernardo_rom` → `archivus_sweelinck`. Grimani left: 195.

**§TEXT-14, filed and closed.** `vby_01_act5` — Grettir wading out from the Reykjaness shore with the
fire-pot — triggered on the Birka shore (`BK`); its four siblings are at `RKN`. Moved to `RKN` (the
§TEXT-10 (a) rule). The id occurs once in `play.html`; its pass flag `vbyC1A5Done` is read nowhere.

**A pattern in the hangs.** The `put` straight after a `git commit` timed out (exit 124, nothing
written) for the third time this session (§IV-AF, §IV-AJ); the retry a minute later went through.
Each time the write followed a commit within a second. Not filed yet: three cases, one host, no
server log read.

```
$ ./bin/api textpack apply build/textpack/vby-a.edit.txt            ✓ written 32 · autoSaved      (72d94b7e)
$ ./bin/api put quest <id> npc=archivus_sweelinck                   ×35
$ ./bin/api put quest vby_01_act5 activateNode=RKN                  (retry)                     (318461ec)
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46, before and after the move (badge 40,359 → 40,384)
```

The fields in full are in Appendix AD.

### IV-AL. Thirty-seventh pass — Grettir's Saga complete, `vby_06` to `vby_10` (2026-12-03)

25 quests, **37 fields**: 25 hints, 4 `desc`, 8 `failText`; no `passText` changed. Every `vby` quest
(50) now has a `hint`; every `vby` `npc` was already the frame (§IV-AK).

Two road acts and the waterfall lost their closing instructions ("Keep moving.", "Take a long
breath.") and the road-thinking failures (§IV-AG). Five failures ended an arc that the next act
continues — "You must try again or turn back", "must turn back", "It will wait for the next strong
one", "Someone else will be strong enough", "Thurid walks into the dark alone" — and now set it
back instead (§IV-AF's rule). `vby_10_act2` (WIS 14, a wound that will not close) takes Medicine, the
WIS skill its beat names; `vby_10_act4` (INT, rune-marks on a fragment) takes Arcana.

```
$ ./bin/api textpack apply build/textpack/vby-b.edit.txt            ✓ written 37 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,384 → 40,409 first)
```

The fields in full are in Appendix AE.

### IV-AM. Thirty-eighth pass — Mandeville, `bey_14`–`bey_16` and `bey_c1`–`bey_c2` (2026-12-03)

Next by census: `bey` (*Mandeville's Travels* — the balm vial, the Khan's seal formula, the skull cup
of Rybothe, the Liège manuscript, the Sultan's commission), 50 quests, none with a `hint`. Its arcs
carry their own givers (`gilles_bey`, `benedetto_bey`, …) or `archivus_sweelinck`: no §TEXT-11 work.
25 quests, **40 fields**: 25 hints, 8 `desc`, 2 `passText`, 5 `failText`.

**Failures that lost the object.** Four `failText`s gave away the thing the arc carries and every
later act still carries it: Yusuf gives the vial to the Genoese merchant, Bartolomeo sells the
transcription on the quay, the cup is outbid at auction and "leaves Ragusa in a crate of
oddities", Fatima keeps the letter act 4 then says is "slightly crumpled". Each now costs a
watcher, a wait, three ducats, a night (§IV-AF's rule).

**Labels and place.** `bey_16_act5` closed "— BEY Complete." (D27). `bey_16_act4` triggers at `KOL`
(Cologne) and was set on "the road between Frankfurt and Erfurt"; it is now the road east from
Cologne, where the collector's writ comes from (D31). `bey_14_act4`'s and `bey_c1a3`'s `desc`s and
`bey_c2a3`'s `passText` carried the designer's instruction ("Keep the outer pack between…", "Move
into the hedgerow verge…", "Name the confiscation structure directly:"). The four act-5 `desc`s at
Weimar opened on the fragment "Weimar archive, Archivus Sweelinck." Hint skills by beat: Religion
for the hermit's and the friar's theology, History for chancery honorifics and seal formulae,
Survival for the hedgerow.

```
$ ./bin/api textpack apply build/textpack/bey-a.edit.txt            ✓ written 40 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,409 → 40,459 first; one-line entries split in three)
```

The fields in full are in Appendix AF.

### IV-AN. Thirty-ninth pass — Mandeville, `bey_c3`–`bey_c7`; the book complete (2026-12-03)

The second half of `bey`: the annotated Odoric, the Prester John letter, the cotton lamb, Boldensele's
margin, the removed chapter. 25 quests, **100 fields**: 25 hints, 25 `desc`, 25 `passText`, 25
`failText`, and one node move. Every field was rewritten because every field read as a design note.

**Design notes written as scenes.** The `desc`s opened on place fragments ("Friuli, a Franciscan
monastery near Pordenone.", "Mainz, Cathedral Chapter Archive.", "Weimar Archive.") and the outcome
texts were the designer's résumé of the beat in semicolon clauses ("Systematic and comprehensive; the
full pattern only partially quantified.", "Filed under trade records; margin note noted as
historically relevant."). Five `passText`s told the player what to do ("Describe what the letter
actually says", "Offer first rights", "Offer the archive intake address", "Include his notes",
"cite Vincent of Beauvais") and two `failText`s did ("Recover in the stable when one more is down.",
"Take the alternate road. Add half a day."). Each is now what happens, in the second person, crediting
the player only with what they say or do (D29). Numerals in prose are spelled out.

**Place.** `bey_c3a1` triggers at `VEN` and opened in Friuli; Brother Luca now shows you the volume in
Venice, brought down from Pordenone. `bey_c6a4` triggered at `STR` and was set "south of Regensburg";
it is moved to `RGS` (rule (a) of §TEXT-10). `bey_c5a4`, the flooded Drava road, triggers at `CON`;
no node lies on the Drava, so the scene stays where it is, like Orkney and Lyons before it.
`bey_c4a3`'s fail had Sweelinck clearing a challenge at Regensburg in two hours; he is at Weimar, so
his clerk clears it by letter. `bey_c5a2` called a ledger of 1332–37 "30 years old" in 1367; it is
now "older than thirty".

**Hints.** History for chancery form, compilation practice and the Prester John letter; Investigation
for counting, dating and reading hands; Nature for the abbot's cotton-lamb toll; Insight for the
toll-lord's road question and the old copyist; Persuasion for every official who holds a document.

```
$ ./bin/api textpack apply build/textpack/bey-b.edit.txt            ✓ written 100 · autoSaved
$ ./bin/api put quest bey_c6a4 activateNode=RGS                     ✓ autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,459 → 40,509 first)
```

*Mandeville's Travels* is complete: all 50 `bey` quests carry a hint. The fields in full are in
Appendix AG.

### IV-AO. Fortieth pass — Shakespeare, `shk_04`–`shk_07`; §TEXT-15 (2026-12-03)

Next by census: `shk`, 47 quests, none with a `hint`. It is two families. `shk_04`–`shk_07` are
five-act token cycles, one play each: *Cymbeline* (Iachimo's bracelet), *Hamlet* (the letter to
Ophelia), *The Merchant of Venice* (the bond), *Henry V* (the Agincourt muster roll). `shk6`–`shk14`
are 27 three-act quests at `BK`, `VBY` and `NUE` with their own givers, and are the next pass. All
20 here give `archivus_sweelinck`: no §TEXT-11 work. **80 fields**: 20 hints, 20 `desc`, 20
`passText`, 20 `failText`, and ten node moves.

**As written.** Agincourt (1415) and the plays postdate 1367; the arc stages them in the frame
anyway, and the pass keeps that (directive: the frame and its joke are decisions). `shk_06_act1`
called the bond "Portia's bond document"; Portia argued against it, so it is now the bond "argued
before the Duke's court".

**Failures that lost the object.** `shk_04_act3` ("You yield the bracelet. The accusation lives
on."), `shk_05_act3` (Ophelia keeps the letter), `shk_07_act4` (the roll set on fire) each removed
what acts 4 and 5 deliver. Now the bracelet is taken back at the ford, Ophelia gives the letter at
the tide bell, the roll's outer leaf is scorched and the names survive.

**Labels and voice.** "SHK COMPLETE." and "SHK cycles are complete." are out of player text (D27);
"the archivist" is Sweelinck. The `desc`s were instructions ("You must look at it carefully", "Before
you carry it to the archive, understand what it meant", "Carry it carefully"); each is now the
scene, with the task in the `hint`. The headings Sweelinck opens move from `desc` to `passText`, so
a fail does not open them.

**Place (§TEXT-15).** All acts 1–4 triggered at `BK`. By rule (a) of §TEXT-10: `shk_04_act1`–`3`
and `shk_07_act1`–`4` → `LON`, `shk_06_act1`–`3` → `VEN`, each text rewritten to stand there.
Hamlet's acts stay at `BK` (no Elsinore node); the letter now comes off a ship from Elsinore.

**Hints.** Perception for the forced clasp and for Antonio's friends on the quay; Investigation for
the letter's two creases and the bond's dates; Stealth past Polonius's watchers and the king's men;
CON for the night ride ahead of Claudius's riders.

```
$ ./bin/api textpack apply build/textpack/shk-a.edit.txt            ✓ written 80 · autoSaved
$ ./bin/api put quest <id> activateNode=LON|VEN   (×10)             ✓ autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,509 → 40,549 first)
```

The fields in full are in Appendix AH.

### IV-AP. Forty-first pass — Shakespeare, `shk6`–`shk14`; the book complete (2026-12-03)

The second `shk` family: nine three-act cycles, each a document taken from Egil Thorvaldsen at the
Birka landing, placed by Marta at Visby, and categorised by Ulrich von Gessert in the scholars'
quarter. The plays behind them: *Henry VIII* (the cardinal's inventory sent to the wrong reader),
*Macbeth* (the stained warrant), *The Merry Wives of Windsor* (the identical letters), *Othello* (the
handkerchief), *Pericles* (the ship returned), *Romeo and Juliet* (the letter held in quarantine),
*Twelfth Night* (the forged instruction), *The Winter's Tale* (the unfinished tale), *Venus and Adonis*
(the anemone). 27 quests, **108 fields**: 27 hints, 27 `desc`, 27 `passText`, 27 `failText`. The
givers are the arcs' own: no §TEXT-11 work. No node moves: every act triggers where its text is set
(`VBY` is the Broken Tooth, so Marta now meets you there).

**Fails that were instructions.** Every act's pass flag gates the next, and a fail writes nothing, so
the act is retried. Nearly every `failText` was the designer's answer for the retry ("Propose a
test: wax composition…", "Narrow it: The Self-Authored Ruin…", "Give him one word first…"). Each is now
what went wrong, with the way back implied and the answer left to the `passText` (P6).

**Labels.** "Quest complete." closed eight act-3 `passText`s, and `shk14_act3` closed "The
Shakespeare archive is complete." Out (D27). The receipts ran Fifth to Eighth, then Tenth to
Fourteenth, with no first four and no ninth anywhere; they are plain text, not items, so each is
now "Ulrich's receipt" and the last "Ulrich's last receipt".

**As written, one wording change.** `shk6_act2` had Marta date the seal to "1527-1529 production" in
1367. The arc's joke (a cardinal's inventory from a later reign) stays; the dates a clerk could not
know are out, and the format is "known from three copies at Hamburg and Bruges".

**Found on the path: four Dante deliveries.** `flr_08_act5`–`flr_11_act5` still carried
`failText` "N/A — delivery act.", hints in the old skill-less form `(CHA, DC 12)`, `desc`s opening on
"Weimar Archive, late afternoon.", and `flr_11_act5` closed "Quest complete." and quoted the last line
of the *Paradiso* in translation. All in the same pass's scope, so fixed here: 13 fields, the fail
now the wrong drawer as in ADA, the line paraphrased.

```
$ ./bin/api textpack apply build/textpack/shk-b.edit.txt            ✓ written 108 · autoSaved
$ ./bin/api textpack apply build/textpack/flr-fix.edit.txt          ✓ written 13 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,549 → 40,576 first)
```

The Shakespeare book is complete: all 47 `shk` quests carry a hint. The fields in full are in
Appendix AI.

### IV-AQ. Forty-second pass — *The Knight in the Panther's Skin*, `tbs_c1`–`tbs_c5`; §TEXT-16 (2026-12-04)

Next by census: `tbs`, Rustaveli's *The Knight in the Panther's Skin*, 45 quests in nine arcs, none
with a `hint`. Its arcs carry their own givers (`tinatin_tbs`, `maro_tbs`, `rostevan_tbs`,
`nestan_tbs`, `asmat_tbs`, …) and `tbs_c8`–`c9` give `archivus_sweelinck`: no §TEXT-11 work. This
pass: Tinatin's capsule, the name-tablet in Tariel's cell, the crossroads inquiry, Nestan-Darejan's
letter, Asmat's vigil. 25 quests, **100 fields**: 25 hints, 25 `desc`, 25 `passText`, 25 `failText`.

**Labels and mechanics.** "TOKEN GRANTED: …" and "TOKEN TAKEN: …" closed five `passText`s (D27); each is
now "You receive …" or the act of giving. `tbs_c2a4`'s `desc` ended on the combat rule "They will stop
at half health or if given a reason to wait", and its `passText` hedged "Both guards down or persuaded
to wait"; it now tells one outcome.

**Fails that were instructions.** `tbs_c2a2` ("Try again — find the question…"), `tbs_c2a3` ("Try
again with fewer words…"), `tbs_c2a5` ("Name the one thing you have seen…"): each act's flag gates the
next, so these are retries, and each fail now says what went wrong and leaves the answer unsaid (P6).

**A contradiction.** `tbs_c3a3`'s pass had you withhold the passage on the warrior's fighting and then
said "The archive receives the complete document." Now the commander's copy leaves it out and the
archive has the whole. The argument `passText`s, written as semicolon theses, are now what you say
(D29), and the five act-5 `desc`s open in the house form rather than on "Weimar Archive."

**Place (§TEXT-16).** All of `tbs_c1` triggered at `TBS`. That code is the goblin cave's "Void
Shaman's Sanctum" (`epic_goblin_cave`, act 5), not Tbilisi: the arc prefix and the node code
collided. Tinatin's throne room is in Arabia, and the map has `RUH` Arabia, so all five acts move
there. `tbs_c1a3` named "the shale road east of the Alazani ford", a Georgian river two thousand miles
from Arabia; the ford stays and the name goes. **Correction to §IV-AO:** that pass said Elsinore had
no node and left Hamlet's letter at `BK`. `DNS`, "Danish Shore — Fengo Court Departure Dock", is the
Danish court's dock (Fengo is the older story's Claudius). `shk_05_act1`–`4` move to `DNS`, and three
fields are rewritten to stand on the dock (Appendix AJ).

```
$ ./bin/api textpack apply build/textpack/tbs-a.edit.txt            ✓ written 100 · autoSaved
$ ./bin/api textpack apply build/textpack/shk05-dns.edit.txt        ✓ written 4 · autoSaved
$ ./bin/api put quest <id> activateNode=RUH|DNS   (×9)              ✓ autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,576 → 40,626 first)
```

The first loop of nine puts stalled straight after the two applies: each put ran into its 30 s
`timeout` and the harness moved the loop to the background, where it was stopped. Nothing had moved
(read back from disk). The same puts, one at a time a minute later, returned in about a second each.

The fields in full are in Appendix AJ.

### IV-AR. Forty-third pass — *The Knight in the Panther's Skin*, `tbs_c6`–`tbs_c9`; the book complete (2026-12-04)

The brotherhood oath and the assault plan (`tbs_c6`–`c7`, the five-act cycles of the first pass's
kind), then Rustaveli's dedication and the captivity ledger (`tbs_c8`–`c9`, long-form arcs in a
different, finished voice, giving `archivus_sweelinck`). 20 quests, **53 fields**: 20 hints,
12 `desc`, 11 `passText`, 10 `failText`. No node moves; every act stands where its text is set.

**`tbs_c6`–`c7`, full pass.** "TOKEN GRANTED" twice (D27); the act-5 `desc`s opened on "Weimar
Archive."; the outcome texts were theses in semicolon clauses and are now what you say (D29).
`tbs_c6a1` set the oath on "the headland above Tbilisi harbor": Tbilisi is inland on the Kura, so it
is a bluff above the river, and Sweelinck's "three men on a headland" follows it (wording, D31).

**`tbs_c8`–`c9`, light touch.** Hints only, except: both act-5 `desc`s had Sweelinck cross-reference
"TBS cycles 1-7", a design label (D27), now "the Knight in the Panther's Skin records already in this
archive"; `tbs_c9a4`, a combat act, passed with "The fight happens at the gate with the harbor behind
you." and never ended the fight. Both acts 4 are combat on WIS, so their hints are Perception: the
passes are won by seeing the man first.

```
$ ./bin/api textpack apply build/textpack/tbs-b.edit.txt            ✓ written 53 · autoSaved
$ npm run check:walk --prefix src -- --jobs 1                       ✓ 46/46 (badge 40,626 → 40,666 first)
```

*The Knight in the Panther's Skin* is complete: all 45 `tbs` quests carry a hint. Four "TOKEN
GRANTED/TAKEN" labels remain in books not yet reached (`waw`, `nwi`, `mla`); they go with those
books. Next by census are twelve books of 35 quests each, none with a hint: `lhr`, `lcy`, `lgw`,
`gci`, `inv`, `bhd`, `sdq`, `plw`, `gdn`, `boo`, `alf`, `ksu`, … The fields in full are in Appendix AK.

## V. Considerations

1. **Text is interface.** The field table is written per moment of play, not per quest. A
   `failText` the player reads after a loss is a different screen from the `desc` they read on
   offer, and repeating one in the other (four `passText`s did) spends the player's attention on
   nothing new.
2. **Wording moves, the world does not.** A sentence may plant a detail only where data already
   pays it off, or where a later sentence in the same arc does. A plant that would need a new
   flag or item is a backlog row, not a text edit.
3. **House voice wins ties.** The principles come from persuasion writing; applied literally
   they produce hype. The directive subordinates them to the existing voice (dry, short,
   understated), and every revision in Appendix A stays within it.
4. **Hints stay plain.** P7 puts instruction inside drama for `desc` and `passText`. `hint` is the
   one field a stuck player reads for mechanics, so its counts, DCs and node codes were left as
   they were.
5. **Bulk without blindness.** Mass edit is the format's point, and the dry-run diff is its
   brake: a pack can hold every quest (`--all`), but nothing lands without the per-field
   before/after having been printable first.

## VI. Findings filed

| Id | Finding | Phase |
|---|---|---|
| §DX-02ms | `_questArcs` strips only `_\d+$`: 2,703 one-act groups. `context --arc ada02` is 404 while `textpack ada02` pulls 5 | P5 |
| §DX-02mr | every `./bin/api` command prints the 60-line synopsis to a TTY before its one-line receipt | P5 |
| §TEXT-01 | the pass itself, one arc per increment; census: 267 quests in 70 arcs with DC in `desc`, 221 "the Fighter", ADA-03…48 seed stubs | P3 |
| §TEXT-02 | 16 `desc`s promise a fight on failure that no data runs; closed `57d4c287` | P3 |
| §TEXT-03 | 13 arcs told twice (`ath`, `flr`, `zth` 08–12 vs `_08`–`_12`); closed by deletion | P3 |
| §TEXT-04 | 4 skill names repeat their stat; closed `aa7b339f` | P3 |
| §TEXT-05 | 13 reworded twin arcs (`ath01`–`07`, `lis08`–`13`); closed by the user's deletion, `b7a73de9` | P3 |
| §TEXT-06 | design-note text in player view: 59 stat-block fights, 11 "Act N", arc ids; closed `57d4c287` | P3 |
| §TEXT-07 | six Ramayana acts set in Jerusalem activate at `WM`; `JRS` exists; closed `aa21c987` | P3 |

## VI-B. Decision log

Every decision the pass has needed, in the order it was made. **Who** is the user, the
agent under the directive, or the data (when the game's own fields settled it).

| # | Decision | Who | Evidence | Example |
|---|---|---|---|---|
| D1 | A field's token is a content hash, not an issued nonce | agent | needs no server store, survives restarts, identical on every host; lets packs be pulled offline (D15) | `--- desc @7c4c382d` |
| D2 | Apply is all-or-nothing | agent | a half-applied arc is worse than none; one stale block refuses the pack | re-sending a spent pack: `✗ stale … changed since the pull` |
| D3 | An arc is the id less its step, in four shapes | agent | the old `_N` rule gave 2,703 groups over 2,853 quests | `ada02_act1` → `ada02`, `ath_c1a1` → `ath_c1` |
| D4 | `hint` stays plain; drama lives in `desc` and `passText` | agent | a stuck player reads `hint` for mechanics | `(WIS · Insight, DC 12)` |
| D5 | Parody arcs are treated as written as intended; likeness, never transcription | user | most arcs retell one of 54 public-domain books | `ada02`: the ordeal as a judicial review; the earth floor pays off "The earth was her choice of court." |
| D6 | Missing or cut text gets a reasonable continuation of the story as written | user | 10 ADA titles cut at 30 characters | "The Arrow That Could Not Be Re" → "…Recalled" |
| D7 | Mechanics move from `desc` to `hint`, stat and DC read from the `skill_check` bit | agent | 267 quests carried "Insight DC 12" in prose | `zth03_act1` `desc` ends on the image; its hint carries `(INT · History, DC 11)` |
| D8 | Text may not promise what the data does not run | agent | 16 `desc`s named a fight no `onFail` holds | `zth02_act4`: "Combat 2× AC 13 HP 22" → "Neither of them gets a hand on it." |
| D9 | No text may close a road | directive (free movement) | `mq_3` `failText` | "The crossing is closed…" → "Draketide's ship is somewhere else tonight, and the beach is only a beach." |
| D10 | "Reviewed, no change" is a valid outcome | agent | `quest_wane` already met every principle | 0 fields written; the review note is the record |
| D11 | Who speaks is read from the quest's own data | user + data | `quest_cat_06`: `onActivate` is Tommy, `disposition` is Jimmy | Tommy: "You're the hero. You go." Jimmy: "honorary Ally Cat" |
| D12 | A reversal that is not deliberate is fixed | user | `quest_wane_02` "You give her the mark back" | → "She gives you the mark, and then does not seem to know what to do with her empty hand." |
| D13 | Of twin arcs, keep the gated family; census before deleting | user | 52/65 gated vs 0/65; 0 outside ids, flags or downstream | 65 quests deleted, shared-`passText` groups 13 → 0 |
| D14 | The five-sentence `desc` cap yields to D5 in full-prose arcs | agent | `zth_08`–`11` average 527 chars of working story; trimming cuts story, not padding | 20 hints added, 0 `desc`s touched |
| D15 | Packs may be pulled offline; applies always go through the server | agent | revs are content hashes (D1), so `emitPack` over `play.html` matches the server | `batch-2026-12-02.txt`: 54 changes planned offline, applied by the user |
| D16 | A hint's skill comes from the bit when it names one; otherwise from the scene, and only from the 24 skill names the corpus already uses | agent | bits in these arcs carry a stat and a DC but no skill; inventing a skill name would teach the player a skill that does not exist | `ath_08_act3` (INT, a theologian's argument) → `(INT · Religion, DC 13)`; Religion is used once elsewhere |
| D17 | D13's rule (keep the gated twin) is not extended to a new family without the user | permission check + user | the second twin set (§TEXT-05) has the same profile, but an approval for 65 deletions is not an approval for 65 more; the session refused the attempt | §TEXT-05 filed 🟠 ASK with the census attached |
| D18 | A destructive bulk step the session will not run is handed to the user as one copy-paste line, with the census beside it and the count to expect after | user + agent | the user prefers to run terminal commands; a one-line `for … ./bin/api del` and `count quests → 2,723` let them check the result without trusting the agent | the user ran it; the agent verified 2,723 from disk, gates 46/46, then closed §TEXT-05 |
| D19 | A combat stat line in a `desc` whose STR check already narrates the fight is removed and the opponents kept; one on a non-STR check loses the fight from every field | agent | §TEXT-02's rule (the text may not promise what the engine does not run), applied the way §IV-I read `flr_09`: a check that resolves a confrontation is the confrontation | `flr02_act4`, `flr06_act3` keep their riders; `flr01_act3`'s soldiers hold the desk; §TEXT-02 10 → 7 |
| D20 | When the prose names a skill whose ability differs from the bit's stat, the hint follows the bit and picks a skill of that stat | agent | the roll prints `sc.skill \|\| sc.stat`; these bits carry WIS and no skill, so the player rolls WIS whatever the prose says | `jrs03_act5`, `jrs04_act5`, `jrs06_act5` ("Investigation"), `jrs05_act5` ("Religion") → `(WIS · Insight, DC 11)` |
| D21 | A node code that `undocumented-nodes.txt` lists is written `[node code]` when this report quotes an original | gate #44 + agent | a quote of a defect is not the node's documentation; leaving it in would shrink the §DX-02lq ratchet for a node nobody has described | §IV-K and Appendices J–K bracket the shrine's, the monastery's and the archive's codes; `check:nodehomes` green |
| D22 | `flr07` parodies *Purgatorio* X–XII (the carved cliff, "visible speech"), with an echo of *Inferno* XVII's usurers | agent, research allowed by the user | no source file on this host; four clues in the arc's own text match X–XII | §IV-J row corrected; no text change (never explain the joke) |
| D23 | `lis02_act1` and `lis06_act1`'s shared opening is kept as one recurring antagonist, not removed | user asked for a decision; agent | the beat is identical in both; one agent who follows every scholar's document out of Melinde is a villain with a record (P6) | `lis06_act1` names him as known by sight, order-independent; `lis02_act1` unchanged |
| D24 | A hint that offers two stats names only the one the bit rolls; a narrative option tied to the other stat goes with it | agent | the engine rolls `sc.stat` alone; an option rolled on the wrong ability is a promise the game breaks | 5 `blq` hints; `blq_02_act2` loses its bluff |
| D25 | A repair that is uniform across many arcs is drafted by rule and shipped only after every changed sentence and every changed token is read | agent | 123 one-arc packs for one substitution would cost more and read less carefully; the rule alone made 20 errors in draft | 293 fields; draft errors listed in §IV-O, all fixed before apply |
| D26 | A hint's skill: the bit's if named; else the hint's own if it belongs to the bit's ability; else the ability's default | agent | the roll prints the bit; a skill of another ability teaches the player a roll that never happens; "Dialogue" is not among the corpus's skills | 14 re-chosen skills, 3 DCs corrected, in §IV-P |
| D27 | Body text names places, people and documents, not acts or arc ids; titles' series labels and Sweelinck's filing cross-references keep theirs | agent | the player sees quests, not acts; a shelf mark is in-world only in the archivist's mouth | 11 act references and 6 arc-id citations rewritten; ~150 titles and the filing lines untouched |
| D28 | An arc whose completion is narrated by its own panel gets prose descriptions but no new `passText` | agent | `quest_wm` completes on flags the Weimar archive panel sets, and the panel narrates each document | five `desc`s rewritten, zero `passText`s added |
| D29 | `failText` on a quest with no UQF `skill_check` bit is not edited, and the textpack marks it | agent + data | `_resolveQuestUQF` is the only place `failText` is displayed | 187 quests; `#ctx … · failText unshown` |
| D30 | An ADA seed whose subtitles name a text gets a scholar's writing about the episode, named; one whose subtitles name only people and acts is restaged in 1367, unnamed | agent | the subtitles are the only beats the seed holds, and they divide this way; `ada02` set the restaged form | `ada03`/`04`/`06`/`07`/`08` written about the Rama story; `ada05`/`09` restaged |
| D31 | Where a seed's place and the act's node disagree, the text is written to stand at the node; where no wording can, the node is filed | agent | the player reads the text where the node is | `ada05_act4` lands at Weimar's gate; the six Jerusalem acts at `WM` filed as §TEXT-07 |

## VII. Conclusion

The directive gives a review a written standard and the textpack gives it a safe, single-file
round trip. Together they turn a corpus-wide rewrite from 14,384 individual `put`s into one pull
and one apply per arc, each proven against disk. The first arc shows the method changes how
the text reads without changing what the game does. The remaining arcs are §TEXT-01.

## VIII. References

| Ref | Source |
|---|---|
| [1] | `docs/story/directive.md`: the method |
| [2] | `docs/api/textpack.md`: the format and routes |
| [3] | `docs/notes/textpack-plan.md`: the plan as written before code |
| [4] | Transcript, *The psychology of storytelling: eight principles* (user-supplied, 2026-12-02): source of P1–P8 |
| [5] | IEEE Std 1008-1987, *Standard for Software Unit Testing*: selftest structure of `check:textpack` |

## Appendix A — `quest_kg`, original and revised


### `quest_kg_01`

**`desc`**

> *Original:* Recruiter Volkov signs your name and points at the row of dormant sparring droids by the gate. "Three droids, clean, and the Guild knows you can hold a line. Nothing you do here is a mugging — you fight who we match you against, nothing more. That is the honor of it."
>
> *Revised:* Recruiter Volkov signs your name with a pen that has signed too many others, then points it at three sparring droids rusting by the gate. "Put them down clean and the Guild knows you can hold a line. Nobody here gets mugged — you fight who we match you against, nothing more." He blots the ink. "The east is short of people who can do that."

**`passText`**

> *Original:* Three droids, clean. The Guild does not sign softness. You fight who we match you against — that is the honor of it, and you just earned your papers.
>
> *Revised:* Three droids, clean, their joints still ticking as they cool. Volkov reads your name back to you like a verdict. "The Guild does not sign softness. You just earned your papers."

**`failText`**

> *Original:* The sparring droids by the gate still stand. Volkov needs three put down clean before he signs.
>
> *Revised:* The droids by the gate are still upright, and Volkov has not blotted the page. He does not sign half a recruit.


### `quest_kg_02`

**`desc`**

> *Original:* Volkov hands you a sealed folder. "Your enlistment goes to the Komsomol School — Commissar-Instructor Roshkova reads it, not me. Carry it east and hand it over yourself. A recruit who will not run his own paperwork will not run anything."
>
> *Revised:* Volkov hands you a folder sealed in grey wax, your name already inside it. "Commissar-Instructor Roshkova at the Komsomol School reads this, not me. Carry it east yourself. A recruit who will not carry their own paperwork will not carry anything."

**`passText`**

> *Original:* Roshkova takes the folder, breaks the seal, and reads without looking up. "Recruit Volkov sent. Good. The School has you now."
>
> *Revised:* Roshkova cracks the grey seal with her thumbnail and reads without looking up. "Volkov sent you. Good. The School has you now."

**`failText`**

> *Original:* The Sealed Recruit Manifest still rides in your pack. Carry it to the Komsomol School and hand it to Roshkova.
>
> *Revised:* The grey-sealed manifest is still in your pack. Somewhere east, Roshkova has a desk with an empty space on it.


### `quest_kg_03`

**`desc`**

> *Original:* Roshkova walks you onto the sparring floor. "Four cadets. They will not go easy and neither will you. Beat them clean — no cheap shots, no ganging. The School does not correct softness; it corrects sloppiness."
>
> *Revised:* The sparring floor smells of chalk and old sweat, and four cadets are already waiting on it. Roshkova does not introduce them. "They will not go easy, and neither will you. No cheap shots, no ganging. The School does not correct softness. It corrects sloppiness."

**`passText`**

> *Original:* Four cadets, clean. No cheap shots, no ganging. The School corrects sloppiness, not softness. You corrected yourself.
>
> *Revised:* Four cadets on the chalk, all beaten clean. One of them offers you a hand up you did not need. Roshkova writes something short.

**`failText`**

> *Original:* The sparring floor still has cadets standing. Best four of them clean before Roshkova pins you.
>
> *Revised:* Cadets are still standing on the chalk. Roshkova taps her pencil once against the clipboard, which is how she says again.


### `quest_kg_04`

**`desc`**

> *Original:* Roshkova sets you against the third form — the one built to beat you. "Everyone loses this one. What I am grading is HOW. Read the form, take the fall straight, no excuse and no flinch. A cadet who cannot lose cleanly cannot win cleanly."
>
> *Revised:* Roshkova sets you against the third form, the one written to beat you. "Everyone loses this one. I am grading how." She does not say what the cadet before you did. "Read the form, take the fall straight, no excuse and no flinch."

**`passText`**

> *Original:* You lost the third form and you lost it straight — no excuse, no flinch. The School corrects you. It does not judge you. Go east.
>
> *Revised:* You lost the third form and you lost it straight. Roshkova closes the clipboard. "The School corrects you. It does not judge you. Go east — Grimka has been told."

**`failText`**

> *Original:* You flinched, or you made an excuse. Roshkova resets the form. "Again. Lose it clean this time."
>
> *Revised:* You flinched, or you reached for an excuse, and Roshkova saw which. She resets the form. "Again. Lose it clean."


### `quest_kg_05`

**`desc`**

> *Original:* Pit-Master Grimka runs the Zavod honor card. "One gladiator-bot. These were fighters before the Zavod stripped their reactors — we fight them with honor because they fought us with it. No poison, no ganging. Win or lose, you do it standing up."
>
> *Revised:* The Zavod pit is a dry reactor well, its walls scorched in rings. Pit-Master Grimka reads you the honor card. "One gladiator-bot. They were fighters before the Zavod stripped their reactors — we fight them with honor because they fought us with it. No poison, no ganging. Win or lose, you do it standing up."

**`passText`**

> *Original:* These bots were gladiators before the Zavod stripped their reactors. We fight them with honor because they fought us with it. One bout down. You lost nothing standing up.
>
> *Revised:* The gladiator-bot goes down on one knee, the way fighters do. Grimka marks the card. "One bout. You lost nothing standing up."

**`failText`**

> *Original:* The pit is still waiting. Win one clean bout against a Gladiator-Bot for Grimka.
>
> *Revised:* The pit is still waiting, and so is the bot. Grimka leaves your name chalked on the card. He does not wipe names off for losing.


### `quest_kg_06`

**`desc`**

> *Original:* "A full card," Grimka says. "Three gladiator-bots, three sparbots, all of it clean. Do that and the pit knows your name." He nods at a decommissioned core on the rack. "Win it and I will send the stripped core west with you — the Fabrika wants it."
>
> *Revised:* "A full card," Grimka says. "Three gladiator-bots, three sparbots, all of it clean, and the pit knows your name." On the rack behind him a decommissioned core gives off a faint blue shine. "Win it and that goes west with you. The Fabrika has been asking."

**`passText`**

> *Original:* A full card, all of it clean. The pit knows your name now. Take the stripped core to the Fabrika — Iosif is expecting it.
>
> *Revised:* A full card, all of it clean. The crowd says your name once, badly, and then correctly. Grimka lifts the blue core off the rack. "Iosif is expecting it."

**`failText`**

> *Original:* The card is not full yet. Grimka needs 3 Gladiator-Bots and 3 Zavod Sparbots down clean.
>
> *Revised:* The card is not full. Grimka needs three Gladiator-Bots and three Zavod Sparbots down clean, and the blue core stays on its rack until then.


### `quest_kg_07`

**`desc`**

> *Original:* Grimka seals the decommissioned core in a carry-case. "The Skill Fabrika down the line runs on cores like this one. Carry it to Technician Iosif — clean hands, honest delivery. Do not sell it on the way; a fighter who fences his own cargo fences his name with it."
>
> *Revised:* Grimka seals the core in a carry-case that hums faintly against your hip. "Technician Iosif, at the Skill Fabrika. Clean hands, honest delivery. Do not sell it on the way — a fighter who fences their cargo fences their name with it."

**`passText`**

> *Original:* Iosif takes the case, checks the seal, and nods. "Grimka sent this. Undamaged. You carry straight, recruit."
>
> *Revised:* Iosif turns the case over, checks the seal, and listens to the hum. "Grimka's. Undamaged. You carry straight, recruit."

**`failText`**

> *Original:* The Stripped Reactor Core still rides in your pack. Carry it to Technician Iosif at the Skill Fabrika.
>
> *Revised:* The carry-case still hums in your pack. Iosif's bench at the Skill Fabrika has a cradle shaped exactly like it, empty.


### `quest_kg_08`

**`desc`**

> *Original:* Iosif powers up the training floor. "The enforcers guard the chairs — three of them, running hot. Put them down and I can seat you safely. They do not feel honor, but you will fight them with it anyway. That is for you, not them."
>
> *Revised:* The Fabrika floor is a hall of chairs wired into the ceiling, and three enforcers circle them, running hot. Iosif keeps his voice low. "They guard the chairs. Put them down and I can seat you. They do not feel honor, but you will fight them with it anyway. That is for you, not them."

**`passText`**

> *Original:* Three enforcers down. They do not feel honor — you fought them with it anyway. That is for you, not them. The chair is safe now.
>
> *Revised:* Three enforcers down, vents ticking as they cool. Iosif steps over one to reach a chair. "Safe now. Mostly."

**`failText`**

> *Original:* The enforcers still run hot around the chairs. Clear three before Iosif can seat you.
>
> *Revised:* The enforcers still circle the chairs, running hot. Iosif will not seat anyone while they are on the floor.


### `quest_kg_09`

**`desc`**

> *Original:* Iosif seats you in the chair and jacks you in. "Standard sim. Should be routine." The regulator light flickers red. "...that should not. The Trainer-Bot is fighting at full — the chair is writing faster than it reads. Ride it out or I pull you. Your call, recruit."
>
> *Revised:* Iosif straps you in and jacks the cable home. "Standard sim. Routine." Then the regulator light turns red. "That should not. The Trainer-Bot is fighting at full — the chair is writing faster than it reads. Ride it out or I pull you. Your call."

**`passText`**

> *Original:* The regulator failed and the Trainer-Bot fought you at full. You held. Half the district is still in that chair. You walked out. Prime Core is yours, and a certified chit with it.
>
> *Revised:* The regulator failed, the Trainer-Bot fought at full, and you held. When you open your eyes, half the district is still strapped into the other chairs, not waking. You walk out with the Prime Core and a certified chit, and Iosif does not meet your eye.

**`failText`**

> *Original:* The chair is still warm and the sim still spikes. Ride out the overload and put the Trainer-Bot Prime down.
>
> *Revised:* The chair is still warm and the red light is still on. Inside the sim, the Trainer-Bot Prime is waiting at full.


### `quest_kg_10`

**`desc`**

> *Original:* Quartermaster Lena checks your chit against the manifest and starts refilling your pack. "Iosif certified you — good. You have earned a proper resupply and a hot ration. Sit, eat, and then we talk about the road east."
>
> *Revised:* The Rzhev Waystation smells of boiled cabbage and lamp oil. Quartermaster Lena checks your chit against the manifest and starts refilling your pack before you ask. "Iosif certified you. Good. Sit, eat, and then we talk about the road east."

**`passText`**

> *Original:* Lena stamps the chit and hands you a warm ration. "Certified and delivered. Resupply is yours. Eat — the east does not feed you."
>
> *Revised:* Lena stamps the chit and puts a hot ration in your hands. "Certified and delivered. Eat. The east does not feed you."

**`failText`**

> *Original:* The Certified Skill-Chit is still in your pack. Bring it to Quartermaster Lena at the Rzhev Waystation.
>
> *Revised:* The Certified Skill-Chit is still in your pack, and the ration Lena set aside is going cold on the counter.


### `quest_kg_11`

**`desc`**

> *Original:* Quartermaster Lena spreads the transit logs across the counter. "The line to Station 7 did not break — it stopped answering. Signal is clean, the relays are lit, and nobody is talking. Read the logs. Tell me what you see that I have been too close to catch."
>
> *Revised:* Lena spreads the transit logs across the counter, one hand flat on each end to stop them curling. "The line to Station 7 did not break. It stopped answering. Signal clean, relays lit, nobody talking. Read them. Tell me what I have been too close to see."

**`passText`**

> *Original:* You read it right — the line to Station 7 did not break, it stopped answering. Something out there chose the quiet. You are not a recruit anymore; you are whatever the east makes.
>
> *Revised:* You read it right: the line did not break, it stopped answering. Something out there chose the quiet. Lena rolls the logs and writes your name on the outside, the way Volkov wrote it at the gate. You are not a recruit anymore.

**`failText`**

> *Original:* The logs still do not add up. Lena slides them back. "Look again. The answer is in there — the line went quiet on purpose."
>
> *Revised:* The logs still do not add up. Lena slides them back across the counter. "Look again. The line went quiet on purpose. So did whoever stopped it."


## Appendix B — second pass, original and revised


### `mq_1`

**`desc`**

> *Original:* A dying courier pressed a map into your hands. He said one word — "Sweelinck" — as if that word would explain everything that came before it. You do not know what came before it. The map is bloodstained on the upper right corner. The blood is not yours. Follow the trail.
>
> *Revised:* A dying courier pressed a map into your hands. He said one word — "Sweelinck" — as if that word would explain everything that came before it. You do not know what came before it. The map is bloodstained on the upper right corner, and the blood is not yours. His last breath went toward the south road and the Tilbury docks.


### `mq_3`

**`failText`**

> *Original:* Three flashes. No answer. The crossing is closed until conditions change.
>
> *Revised:* Three flashes. No answer. Draketide's ship is somewhere else tonight, and the beach is only a beach.


### `mq_5`

**`desc`**

> *Original:* Izador al-Rashun has spent eleven years studying the djinn who has held Shard #5 for two centuries. He will take you there — not because he trusts you with it, but because there is no other way to settle a question that has been eating at him for eleven years: whether something that has held a thing for two centuries understands what it is holding, or whether it is simply holding it because no one has yet asked it to stop.
>
> *Revised:* Izador al-Rashun has spent eleven years watching the djinn who has held Shard #5 for two centuries, from a caravan tent where the sand gets into the ink. He will take you to it — not because he trusts you, but because one question has been eating at him all eleven years: does the djinn understand what it is holding, or is it holding it only because no one has asked it to stop?


### `mq_6`

**`desc`**

> *Original:* Oracle Kassiphane has been holding these coordinates for longer than she will say. She names them now because you have earned the naming — not by asking but by being the kind of person who came this far with six. The Oriental Palace. The Scholars' Quarter. She says them as if they are the last two words of a sentence she has been composing for years.
>
> *Revised:* Oracle Kassiphane has been holding these coordinates for longer than she will say. She names them now because you have earned the naming — not by asking but by being the kind of person who came this far with five. The Oriental Palace. The Scholars' Quarter. She says them as if they are the last two words of a sentence she has been composing for years.


### `mq_7`

**`desc`**

> *Original:* Sweelinck has been holding the Weimar Fragment since before you were born. He knew it would take this long. He has the method and the shard and now he has the person who earned both. Return to Birka. The Convergence is gathering above the city — the Void does not wait for dawn and Sweelinck says dawn would be better, and what Sweelinck says about timing has never yet been wrong.
>
> *Revised:* Sweelinck has held the Weimar Fragment since before you were born. He knew it would take this long. He has the method and the shard, and now he has the person who earned both. Above Birka the Convergence is gathering, and the Void does not wait for dawn. Sweelinck says dawn would be better; he has never yet been wrong about timing.

**`passText`**

> *Original:* The Convergence begins. Sweelinck steps back. This part is yours.
>
> *Revised:* The Convergence begins. Sweelinck steps back and lays the bloodstained map on the stones between you, the courier's one word answered at last. This part is yours.


### `zth01_act1`

**`desc`**

> *Original:* The scribe's port after the narration at Alcinous's court. The scribe who took dictation holds a chest: the wax tablets of Odysseus's account of the Sirens — including the passages where Odysseus said he could not continue in the usual form, and the scribe recorded those interruptions too. The account is already incomplete; the gaps are part of it. Insight DC 12.
>
> *Revised:* Lamp wax drips onto the scribe's sleeve and he does not notice. He took down Odysseus's account of the Sirens at Alcinous's court, and he holds it now in a chest of wax tablets, including every place where Odysseus stopped and could not go on in the usual form. The scribe recorded the stops too. The account is already incomplete, and the gaps are part of it.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Read what the scribe will not say about the tablets (WIS · Insight, DC 12).

**`passText`**

> *Original:* The Fighter takes the tablets with both hands. The scribe exhales.
>
> *Revised:* You take the tablets with both hands, the way he holds them. The scribe exhales for the first time since you came in.

**`failText`**

> *Original:* The Fighter asks about the content. The scribe is not going to discuss the content. After a silence he pushes the tablets forward again. TOKEN granted — but the scribe doesn't exhale; he just stops being in the room as quickly as possible.
>
> *Revised:* You ask what the tablets say. The scribe will not discuss what they say. After a silence he pushes the chest across to you anyway, and leaves the room as fast as a man can without running.


### `zth01_act2`

**`desc`**

> *Original:* A traveling sophist on the port road has heard the tablets exist. He wants to copy them for his school — he calls them 'the most significant piece of experiential philosophy since Tiresias.' The tablets are not the Sirens' song; they are Odysseus's account of what a bound man could receive of it. Copying them without this context would produce exactly the wrong effect. Persuasion DC 13.
>
> *Revised:* A traveling sophist stands in the middle of the port road as if he had paid for it. He calls the tablets "the most significant piece of experiential philosophy since Tiresias" and wants them copied for his school. They are not the Sirens' song. They are what a bound man could take in of it, and a copy without that frame would teach exactly the wrong lesson.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Talk the sophist out of copying the tablets (CHA · Persuasion, DC 13).

**`passText`**

> *Original:* The scholar notes the argument and lets the Fighter pass, though he is clearly planning to visit the archive.
>
> *Revised:* The sophist writes your argument down, nods, and lets you pass. He is clearly planning to visit the archive.

**`failText`**

> *Original:* He follows, arguing. A delay of half a day before he finally accepts the argument in its reframed form. The tablets are not touched.
>
> *Revised:* He follows you half a day down the road, arguing, until he accepts your point in a form he can call his own. The tablets stay untouched.


### `zth01_act3`

**`desc`**

> *Original:* A thick, weathered sailor waits at the dock's entrance — he served at the oars the day they passed the Sirens, ears stopped with wax. He has been waiting three days. The tablets are not what the Sirens sang; they are what Odysseus understood while bound, filtered through memory and a scribe's hand. The sailor is asking for something the tablets cannot give him. Persuasion DC 14; combat 2× AC 13 HP 16 if failed.
>
> *Revised:* A thick, weathered sailor waits at the dock's entrance with old wax still in the creases of his ears. He pulled an oar the day they passed the Sirens, and he has waited three days to hear what he missed. The tablets cannot give it to him: they hold what Odysseus understood while bound, through memory and a scribe's hand.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Make the oarsman understand what the tablets can and cannot give him (CHA · Persuasion, DC 14).

**`passText`**

> *Original:* The tablets arrive intact.
>
> *Revised:* He listens, and then he steps aside. The tablets reach the dock intact, every corner sharp.

**`failText`**

> *Original:* One corner tablet takes a glancing blow; the corner wax is chipped; the text in that corner is partially illegible. At the archive, the Archivus notes: the damaged corner is one of the scribe's interpolated passages, not Odysseus's dictation. The gap made by the corner-chip is another place where the account stops.
>
> *Revised:* He grabs for the chest. One corner tablet takes a glancing blow and its wax chips past reading. At the archive, Sweelinck will note that the lost corner was one of the scribe's own additions, not Odysseus's words: one more place where the account stops.


### `zth01_act4`

**`desc`**

> *Original:* Harbor loading dock. The tablets must be loaded onto the ship for the northern crossing. A rough crossing is expected; wax softens with heat and impact. Athletics DC 13 to secure the chest without damage.
>
> *Revised:* The loading dock smells of tar and sun-hot rope. The chest goes aboard for the northern crossing, and the crossing will be rough; wax softens with heat and with every knock. The tablets survived the Sirens once. Now they have to survive a ship's hold.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Secure the chest for the crossing without damaging the wax (STR · Athletics, DC 13).

**`passText`**

> *Original:* The chest is secured and the tablets arrive at Weimar intact.
>
> *Revised:* The chest rides the crossing lashed tight, and the tablets reach Weimar with every letter sharp.

**`failText`**

> *Original:* The crossing is rougher than expected. One tablet face softens slightly at a corner. The text is readable. Sweelinck notes it as a boundary condition.
>
> *Revised:* The crossing is rougher than promised. One tablet's face softens at the corner, still readable. Sweelinck will call it a boundary condition.


### `zth01_act5`

**`desc`**

> *Original:* Weimar archive intake. File the Wax Account — Odysseus's partial account of the Sirens' song, including the passages where the account fails. The gaps are not defects but boundary conditions: the bound man's record of survivable knowledge. Insight DC 12.
>
> *Revised:* Sweelinck clears his desk to the wood before he lets you open the chest. The Wax Account: Odysseus's partial telling of the Sirens' song, with every place it fails. He wants to know whether you see what he sees — that the gaps are not defects but the record of what a bound man could survive knowing.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help Sweelinck read the gaps for what they are (WIS · Insight, DC 12).

**`failText`**

> *Original:* Filed under Odyssean Narration, Alcinous Court. The tablets are in the archive.
>
> *Revised:* Sweelinck files it under Odyssean Narration, Alcinous Court, on the ordinary shelf. The tablets are safe. What they mean waits for a better reading.


### `ada02_act1`

**`title`**

> *Original:* Sita Into the Earth — The Letter That Isn't for the
>
> *Revised:* Sita Into the Earth — The Letter That Isn't for the Court

**`desc`**

> *Original:* Ahmad ibn Tawfiq's study, Baghdad. Ahmad tests whether you understand the letter is necessary but not sufficient — that the choice to hold remains Maryam's alone. Insight DC 12.
>
> *Revised:* Ahmad ibn Tawfiq's study in Baghdad smells of lamp oil and cut reed pens, and the letter on his desk is sealed twice. Maryam al-Basri is under judicial review in Basra, asked once more to prove what she has already proved. Ahmad will not send a courier. He wants to know whether you understand that the letter is necessary but not sufficient: the choice it carries is Maryam's alone.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show Ahmad you understand whose choice the letter carries (WIS · Insight, DC 12).

**`passText`**

> *Original:* 'Then you understand why I'm sending a person instead of a courier.'
>
> *Revised:* "Then you understand why I am sending a person instead of a courier." He presses the letter into your hands, seals up.

**`failText`**

> *Original:* He hands you the letter with minimal context: 'Don't let it be opened.'
>
> *Revised:* He gives you the letter with almost no context. "Do not let it be opened."


### `ada02_act2`

**`desc`**

> *Original:* Tigris river road checkpoint, south of Baghdad. Officer has a list of persons under judicial review. Asks who the letter is addressed to. Deception DC 12: provide a false addressee description.
>
> *Revised:* The checkpoint on the Tigris road south of Baghdad is a table under an awning and an officer with a list of persons under judicial review. Maryam's name is on it. He asks who the letter is for.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Give the officer an addressee who is not on his list (CHA · Deception, DC 12).

**`passText`**

> *Original:* He stamps it 'private correspondence — personal contents' and waves you through.
>
> *Revised:* He stamps it "private correspondence — personal contents" and waves you through without looking up.

**`failText`**

> *Original:* Three-day hold. Returned with wax showing signs of examination.
>
> *Revised:* Three days in a holding room. The letter comes back to you with its wax showing the marks of a careful knife.


### `ada02_act3`

**`desc`**

> *Original:* Maryam al-Basri's study, Basra. Maryam reads the letter, adds a release note, hands both to Fighter. A court official arrives and asks what was handed over. Persuasion DC 13: establish the transaction is complete and not subject to judicial review.
>
> *Revised:* Maryam al-Basri reads the letter standing, in a study whose floor is bare packed earth. She writes a release note beneath it and hands both to you without a word. Then a court official is in the doorway, asking what was just handed over.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Persuade the official the exchange is complete and outside his review (CHA · Persuasion, DC 13).

**`passText`**

> *Original:* Official notes it and leaves. Fighter exits with both documents.
>
> *Revised:* The official writes one line, finds nothing to add to it, and leaves. You walk out with both documents.

**`failText`**

> *Original:* Official logs 'unknown courier, possible correspondence from Ahmad ibn Tawfiq.' Fighter exits before full inspection.
>
> *Revised:* The official logs "unknown courier, possible correspondence from Ahmad ibn Tawfiq." You are gone before he thinks to search you.


### `ada02_act4`

**`desc`**

> *Original:* River road north from Basra. Two of the judge's agents on horseback. Warrant to confiscate 'correspondence from Ahmad ibn Tawfiq.'
>
> *Revised:* Two of the judge's agents ride you down on the river road north of Basra, dust to their knees and a warrant to confiscate "correspondence from Ahmad ibn Tawfiq." The warrant is real. What it names is in your pack.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Keep both documents out of the agents' hands (STR, DC 13).

**`passText`**

> *Original:* Both documents intact. Warrant recovered.
>
> *Revised:* Both documents are intact, and the warrant is in your pack now too.

**`failText`**

> *Original:* Combat loss — documents at risk.
>
> *Revised:* They get a hand on the satchel before you break away. Both documents are still yours, but the seal on the letter has cracked.


### `ada02_act5`

**`desc`**

> *Original:* Weimar archive intake desk. Sweelinck creates a new category. History DC 11: understand the distinction between justice and vindication as he describes it.
>
> *Revised:* The Weimar intake desk has one lamp and nothing else on it. Sweelinck reads Ahmad's letter and Maryam's release note side by side, and then, unusually, opens a new category. He describes the difference between justice and vindication once, and waits to see whether you can say it back.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Follow Sweelinck's distinction between justice and vindication (INT · History, DC 11).

**`failText`**

> *Original:* He files both documents. You leave without the category name.
>
> *Revised:* He files both documents and closes the drawer. You leave without the category's name.


### `ada05_act5`

**`title`**

> *Original:* The Sandals on the Throne — Speech to Someone Who Could No
>
> *Revised:* The Sandals on the Throne — Speech to Someone Who Could Not Answer


### `ada16_act5`

**`title`**

> *Original:* The Sage's Feast — The Supply That Stopped the Ar
>
> *Revised:* The Sage's Feast — The Supply That Stopped the Army


### `ada17_act5`

**`title`**

> *Original:* The Crow's Eye — The Arrow That Could Not Be Re
>
> *Revised:* The Crow's Eye — The Arrow That Could Not Be Recalled


### `ada18_act5`

**`title`**

> *Original:* Javalin's Retraction — The Argument Without the Retra
>
> *Revised:* Javalin's Retraction — The Argument Without the Retraction


### `ada23_act5`

**`title`**

> *Original:* Surpanakha's Lecture — The Analysis Without the Speak
>
> *Revised:* Surpanakha's Lecture — The Analysis Without the Speaker


### `ada28_act1`

**`title`**

> *Original:* The Envoy's Grammar — The Register of Diplomatic Spe
>
> *Revised:* The Envoy's Grammar — The Register of Diplomatic Speech


### `ada31_act5`

**`title`**

> *Original:* The Hidden Shot — The Standing Question and the
>
> *Revised:* The Hidden Shot — The Standing Question and the Record


### `ada34_act3`

**`title`**

> *Original:* Trijata's Dream — The Prophetic Evidence Standar
>
> *Revised:* Trijata's Dream — The Prophetic Evidence Standard


### `ada40_act4`

**`title`**

> *Original:* The Serpent Noose — The Vulnerability Classificati
>
> *Revised:* The Serpent Noose — The Vulnerability Classification

## Appendix C — third pass, original and revised


### `quest_inn_01`

**`desc`**

> *Original:* The room is at the end of the hall. The second bed is the one that works. Sleep happens — not comfortably, not badly. You came back in the morning.
>
> *Revised:* The Innmother hands you the key to the room at the end of the hall, the one guests do not ask for twice. The second bed is the one that works. She does not say whether anyone has come down from it in the morning.

**`passText`**

> *Original:* You slept in the bad room and came back in the morning. No one does that.
>
> *Revised:* You slept in the bad room and came down in the morning. She looks up from the ledger as if checking a sum. No one does that.

**`failText`**

> *Original:* The room at the end of the hall is still waiting. You have not slept at The Innmother Hall yet.
>
> *Revised:* The room at the end of the hall is still waiting, its key on the nail. You have not slept at The Innmother's Hall yet.


### `quest_inn_05`

**`desc`**

> *Original:* You left the hall. You came back. She notes this.
>
> *Revised:* The Innmother watches the door the way some people watch weather. Guests leave through it. She stopped expecting the other half a long time ago.

**`passText`**

> *Original:* You came back. No one has come back before you. She notes this.
>
> *Revised:* You came back. No one has come back before you. She notes this in the ledger, in ink.


### `quest_inn_06`

**`desc`**

> *Original:* The Kindness Meter has reached its threshold. She gives you the key. Sleep is free here for the remainder of the run.
>
> *Revised:* A brass key hangs behind the desk on a nail of its own. It is not for rent. The Innmother has never said what it is for, and nobody has stayed long enough to ask twice.

**`passText`**

> *Original:* She gives you the key. Sleep is free here for the remainder of the run.
>
> *Revised:* She takes the brass key off its nail and puts it in your hand without a word. Sleep is free here for the remainder of the run. The room at the end of the hall is yours, and the second bed still works.

**`failText`**

> *Original:* The Kindness Meter has not yet reached its threshold. The key is still behind the desk.
>
> *Revised:* The brass key is still on its nail behind the desk.


### `quest_cat_01`

**`desc`**

> *Original:* Jimmy Two-Tails wants the Cat Quarter settled. Clear the riff-raff — 5 strays and 3 fluffies.
>
> *Revised:* Jimmy Two-Tails picks his teeth with a fishbone on an upturned crate and tells you the Cat Quarter is getting noisy. Noisy is bad for business. "Five strays, three fluffies. Settle 'em, kid, and then we talk."


### `quest_cat_02`

**`desc`**

> *Original:* Three Beefy Toms are running muscle for a rival outfit. Take them down and collect the proof.
>
> *Revised:* Three Beefy Toms have been leaning on the fishmongers, and Jimmy does not like the cut of their collars. "Muscle for somebody else's outfit. Take 'em down. Bring me the claws, so I know."


### `quest_cat_03`

**`desc`**

> *Original:* A Capo and a Boss Lady are circling each other. Kill them SEPARATE — let them merge and you're dealing with a Taz Devil.
>
> *Revised:* Sandy talks fast and keeps one eye on the rooftops. "A Capo and a Boss Lady, circling each other like they're picking a song. Kill 'em SEPARATE. Let 'em merge and you got a Taz Devil, and nobody wants a Taz Devil."


### `quest_cat_04`

**`desc`**

> *Original:* Two Honchos merged. A Taz Devil — Furball Tornado — is loose in the Cat Quarter. Take it down.
>
> *Revised:* Somebody let them merge. A Taz Devil — Furball Tornado — is spinning through the Cat Quarter, and the washing lines are going with it.


### `quest_cat_05`

**`desc`**

> *Original:* The Fat Merchant Cats are using Corrupted Cats as enforcers. Sandy wants Don Fluffissimo gone.
>
> *Revised:* The Fat Merchant Cats smell of sardine oil and good brandy, and lately they have hired Corrupted Cats as enforcers: void-touched, working for coin. Sandy wants Don Fluffissimo gone from her neighborhood.

**`passText`**

> *Original:* The merchants used Corrupted Cats as enforcers. Void-touched kitties doing dirty work for coin. Sandy does not like it in her neighborhood. Don Fluffissimo is down.
>
> *Revised:* Don Fluffissimo goes down in a cloud of expensive fur. Void-touched kitties doing dirty work for coin — Sandy does not like it in her neighborhood, and now there is less of it.


### `quest_cat_06`

**`desc`**

> *Original:* Three Taz Devils merged at the fish market. The Cat-King has awoken. You're the hero. You go.
>
> *Revised:* Three Taz Devils merged at the fish market, just like Jimmy said they would. The Cat-King has woken, and the gulls have left town. "You're the hero," Jimmy says. "You go."

**`passText`**

> *Original:* You did good. Real good. You are honorary Ally Cat now. Do not tell nobody. It is not a thing they advertise.
>
> *Revised:* Jimmy flicks the fishbone away. "You did good. Real good. You are honorary Ally Cat now. Do not tell nobody. It is not a thing they advertise."

### `quest_tour_01`

**`desc`**

> *Original:* A kid at Yugurt Cabin has issued a fishing challenge. Stake: 50gp. He uses a stick and string. He's been practicing.
>
> *Revised:* A kid at Yugurt Cabin has issued a fishing challenge, written on bark and nailed to the jetty. Stake: 50gp. He fishes with a stick and a length of string. He has been practicing.

**`passText`**

> *Original:* I have been practicing. Every day. The challenge is met. The 50gp stake is won.
>
> *Revised:* "I have been practicing," Pip says. "Every day." He pays the 50gp stake in coppers, counted twice, and goes straight back to practicing.


### `quest_tour_02`

**`passText`**

> *Original:* This counts as a team-building exercise per company policy. Renard has been beaten. The spreadsheet was not useful.
>
> *Revised:* Renard records the loss in a new column. "This counts as a team-building exercise per company policy," he says. The spreadsheet was not useful.


### `quest_tour_03`

**`passText`**

> *Original:* The lake does not have a mood. We are the ones who want it to mean something. Bog Mudwhistle has been beaten.
>
> *Revised:* "The lake does not have a mood," Bog says, wringing out a sleeve. "We are the ones who want it to mean something." He goes back to fishing for his dinner.


### `quest_tour_04`

**`passText`**

> *Original:* The fish does not care about your feelings. Vera Hookline has been beaten. Rule twelve was not read.
>
> *Revised:* "The fish does not care about your feelings," Vera says, and closes the laminated rulebook. Rule twelve stays unread. She seems a little disappointed.


### `quest_tour_05`

**`passText`**

> *Original:* I do not fish for fun. I fish for tonnage. Dirk Troutslap has been beaten.
>
> *Revised:* "I do not fish for fun," Dirk says. "I fish for tonnage." He writes your catch down in pounds, and then, after a while, underlines it.


### `quest_tour_06`

**`desc`**

> *Original:* The Master of Yugurt will fish against you. Stake: 1,500gp. He has been here eleven years. The lake may be on his side.
>
> *Revised:* The Master of Yugurt has fished this lake for eleven years from the same flat rock, worn to the shape of him. Stake: 1,500gp. The lake may be on his side.

**`passText`**

> *Original:* Nice Day For Fishing. Yugurt! The Fisherman has been beaten. Eleven years and the lake was not enough.
>
> *Revised:* "Nice Day For Fishing. Yugurt!" The Fisherman stands up off his rock for the first time anyone can remember. Eleven years, and the lake was not enough. On the jetty, Pip is already practicing against you.


### `quest_glut_06`

**`desc`**

> *Original:* The jar Glut gave you at first arrival has been in your coat since HG1. You are back at the pool. The gesture is simple.
>
> *Revised:* The jar Glut gave you has ridden in your coat since your first night at the pool. You are back on the bank. The gesture is simple.

**`passText`**

> *Original:* You gave it back. Most people keep the jar. The jar is not the gift — the returning is the gift.
>
> *Revised:* You set the jar on the bank, still warm. Most people keep the jar. The jar was never the gift — the returning is. Glut does not offer you anything. For her, that is the whole sentence.

**`failText`**

> *Original:* Glut gift is still in your coat. The pool is here. The jar has not been returned yet.
>
> *Revised:* Glut's Gift is still in your coat. The pool is here. The jar has not been returned yet.


### `quest_whisper_05`

**`failText`**

> *Original:* Whisper has not yet tended the cairn on this visit. Watch the still water edge.
>
> *Revised:* Whisper has not tended the cairn yet on this visit. The stones at the still water's edge are waiting for her hands.

## Appendix D — fourth pass, original and revised


### `quest_cat_06`

**`desc`**

> *Original:* Three Taz Devils merged at the fish market, just like Jimmy said they would. The Cat-King has woken, and the gulls have left town. "You're the hero," Jimmy says. "You go."
>
> *Revised:* Three Taz Devils merged at the fish market. The Cat-King has woken, and the gulls have left town. Tommy No-Ears DeVito is pacing the alley mouth with his fur on end. "You're the hero," he says. "You go."


### `quest_wane_02`

**`passText`**

> *Original:* You move the stone. Not with cleverness — with weight, with work, with your body in the correct position and the correct application of effort. It moves. She watches. She had already decided what she would say when it moved. "I forgot," she says. "I forgot the stone was not fixed." You give her the mark back. She does not know what to do with it.
>
> *Revised:* You move the stone. Not with cleverness — with weight, with work, with your body in the correct position and the correct application of effort. It moves. She watches. She had already decided what she would say when it moved. "I forgot," she says. "I forgot the stone was not fixed." She gives you the mark, and then does not seem to know what to do with her empty hand.


### `zth02_act1`

**`desc`**

> *Original:* Notary Konon's house in Messenia. Dexithea, Iphitus's granddaughter, has the attestation in front of her — the document that confirms Iphitus gave the bow to Odysseus as a guest-gift, which would classify it as xenia property and remove it from the suitors' contest. She is asking whether the filing changes what the friendship was. Persuasion DC 12.
>
> *Revised:* Notary Konon's house in Messenia smells of wax and old olive wood. Dexithea, Iphitus's granddaughter, has the attestation in front of her: proof that Iphitus gave his bow to Odysseus as a guest-gift, which makes it xenia property and takes it out of the suitors' contest. Her pen is not moving. She wants to know whether filing it changes what the friendship was.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help Dexithea see what the filing does and does not change (CHA · Persuasion, DC 12).

**`failText`**

> *Original:* She signs without getting the answer she needed. The attestation is complete. But she does not look at the Fighter again.
>
> *Revised:* She signs without the answer she needed. The attestation is complete, but she does not look at you again.


### `zth02_act2`

**`desc`**

> *Original:* The Messenian road. A Lacedaemonian official with a writ covering documents relating to the Ithaca dispute reads the carrier as an agent of the interested party. The distinction between neutral carrier and agent is the argument. INT DC 12.
>
> *Revised:* On the Messenian road a Lacedaemonian official holds a writ covering every document that touches the Ithaca dispute, and he has decided you are the interested party's agent. You are not. You are only carrying it. The whole argument lives in that difference.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show the official the difference between a neutral carrier and an agent (INT, DC 12).


### `zth02_act3`

**`desc`**

> *Original:* The harbor tavern. A representative of three suitors' families offers significant coin for a two-day delay. He is not explaining the legal consequence: a two-day delay lets the suitors' preliminary filing close first, making the attestation a minority view. Persuasion DC 13.
>
> *Revised:* In the harbor tavern, a man who speaks for three of the suitors' families slides a heavy purse across the table for a two-day delay. He does not say why two days: if the suitors' preliminary filing closes first, the attestation becomes a minority view.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Turn down the delay and name what it would really buy (CHA · Persuasion, DC 13).


### `zth02_act4`

**`desc`**

> *Original:* Two hired men at the Ithaca harbor. They want the document, not its destruction — but the seal must remain intact. Combat 2× AC 13 HP 22.
>
> *Revised:* Two hired men are waiting on the Ithaca quay. They want the document, not its destruction: the seal has to stay whole for whatever they plan next.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Keep the sealed attestation out of their hands (STR, DC 13).

**`passText`**

> *Original:* Both men are down. The seal is unbroken.
>
> *Revised:* Neither of them gets a hand on it. The seal is unbroken.


### `zth02_act5`

**`desc`**

> *Original:* Polyphron at the Ithaca estate registry desk. The suitors' preliminary filing is in the pending column. He asks about the custody chain. WIS DC 11: reconstruct the chain from Dexithea's stylus to this desk in the precise form the prior-category rule requires.
>
> *Revised:* Polyphron keeps the Ithaca estate registry in two columns, and the suitors' preliminary filing sits in the pending one. He asks about the custody chain, from Dexithea's stylus to his desk, in the exact form the prior-category rule requires.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Reconstruct the custody chain for Polyphron (WIS, DC 11).


### `zth03_act1`

**`desc`**

> *Original:* Euryclea's quarters, Ithaca. A section of the funeral shroud Penelope wove and unpicked for three years — the most-rewoven section, worn by the nightly undoing. Euryclea cut it before Penelope burned the rest. History DC 11: understand why the worn thread is the evidence of the patience, not its failure.
>
> *Revised:* Euryclea keeps the cloth folded in her quarters on Ithaca: a section of the shroud Penelope wove by day and unpicked by night for three years. It is the most-rewoven part, the thread gone soft and pale from undoing. Euryclea cut it free before Penelope burned the rest.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand why the worn thread is proof of the patience, not its failure (INT · History, DC 11).

**`passText`**

> *Original:* You understand before she explains. She folds the cloth carefully.
>
> *Revised:* You understand before she explains. She folds the cloth along its old creases.

**`failText`**

> *Original:* You carry the cloth without grasping the distinction. Euryclea adds a note in her own hand.
>
> *Revised:* You carry the cloth without grasping the distinction. Euryclea pins a note to it in her own hand.


### `zth03_act2`

**`desc`**

> *Original:* Ithaca harbor road. A mainland weaver wants to provide a technical attestation that would classify the cloth as common linen rather than evidence — stripping its archival context. Insight DC 12: understand why her technical attestation is the wrong frame for the right observation.
>
> *Revised:* On the harbor road a mainland weaver turns the cloth over with expert fingers and offers a technical attestation: common linen, ordinary weave. Every word of it would be accurate, and it would strip the cloth of everything that makes it evidence.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* See why her accurate attestation is the wrong frame (WIS · Insight, DC 12).

**`passText`**

> *Original:* You decline and explain. She is skeptical but lets you pass.
>
> *Revised:* You decline, and say why. She is unconvinced, but she lets you pass.

**`failText`**

> *Original:* You accept. Her note is accurate and misses the point. You carry both.
>
> *Revised:* You accept her note. It is accurate and misses the point. You carry both.


### `zth03_act3`

**`desc`**

> *Original:* Corinthian road junction. A Lacedaemonian historian has a permission letter and wants the cloth for his private collection on Spartan women's textile practices. Penelope was an Ithacan queen, not a Spartan subject; the cloth belongs in the archive as evidence of a siege strategy, not a technical collection. Persuasion DC 13.
>
> *Revised:* At the Corinthian road junction a Lacedaemonian historian waves a permission letter. He wants the cloth for his private collection on Spartan women's weaving. Penelope was an Ithacan queen, not a Spartan subject, and the cloth is the record of a siege held without weapons.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Convince the historian the cloth belongs in the archive (CHA · Persuasion, DC 13).


### `zth03_act4`

**`desc`**

> *Original:* Corinthian port customs dock. The inspector wants to assess duty on the cloth based on fiber quality. The cloth is a cultural record in archival transit, not commercial textile. Persuasion DC 11.
>
> *Revised:* The Corinthian customs inspector rubs a corner of the cloth between finger and thumb and starts pricing it by the fiber. It is not cargo. It is a record in archival transit, and the least valuable linen in the port.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Get the cloth stamped as an archival record, not trade goods (CHA · Persuasion, DC 11).

**`passText`**

> *Original:* He accepts fine-woven. The cloth travels correctly stamped.
>
> *Revised:* He accepts it as a fine-woven record. The cloth travels correctly stamped.


### `zth03_act5`

**`desc`**

> *Original:* Weimar archive intake. File Penelope's worn shroud fragment — three years of patience held in the thread-wear. The cloth is the evidence of a siege strategy that held a household for three years without weapons.
>
> *Revised:* Sweelinck lays the cloth under the window and does not touch it for a while. Penelope's shroud fragment: three years of patience kept in the wear of the thread, the record of a siege a household survived without weapons.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help Sweelinck read what the thread-wear records (WIS · Insight, DC 11).

**`failText`**

> *Original:* Filed under Penelope's household materials. The cloth is in the archive.
>
> *Revised:* Filed under Penelope's household materials, between two inventories. The cloth is in the archive, and nobody reading the shelf would know why.


### `zth04_act1`

**`desc`**

> *Original:* Eumaeus's swineherd enclosure, Ithaca. The leather bag assembled for transit — worn clay tablets and scratched wooden tally sticks recording twenty years of livestock: stock counts, consumption records, the suitors' take per season. Kept without commission or legal authority. Insight DC 11: understand why informal tallies kept without expectation of use are more significant than a commissioned account would be.
>
> *Revised:* Eumaeus's swineherd enclosure smells of mud and acorns. The leather bag is packed: worn clay tablets and scratched tally sticks, twenty years of stock counts, consumption, and the suitors' take season by season. Nobody commissioned it. Nobody gave him the authority. He kept it anyway.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand why a tally nobody asked for outweighs a commissioned account (WIS · Insight, DC 11).

**`passText`**

> *Original:* You understand. Eumaeus nods once.
>
> *Revised:* You understand. Eumaeus nods once, which from him is a speech.


### `zth04_act2`

**`desc`**

> *Original:* Ithaca estate registry annex. The reparations clerk wants to review the tallies before they leave — the reparations proceeding has not formally opened yet, but he is preemptively asserting a claim. Documents can be filed at the archive before a proceeding opens; once filed, certified copies can be returned. Persuasion DC 12.
>
> *Revised:* In the registry annex, the reparations clerk wants to go through the tallies before they leave Ithaca. No proceeding has opened; he is staking a claim in advance. The archive can take a document before any proceeding opens, and send certified copies back.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show the clerk the tallies can be filed first and copied back (CHA · Persuasion, DC 12).


### `zth04_act3`

**`desc`**

> *Original:* Adriatic ship. The representative of three suitors' families is on the same vessel. The tallies, if authenticated, are the only primary-source account of twenty years of consumption compiled without a legal motive — the hardest to challenge. He offers to buy the bag. The ledger is not for sale. Persuasion DC 11.
>
> *Revised:* On the Adriatic crossing, the suitors' families' man has a berth on the same ship. Authenticated, the tallies are the one account of twenty years of eating that nobody kept for a lawsuit, and the hardest to challenge. He offers to buy the bag.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Refuse the sale (CHA · Persuasion, DC 11).


### `zth04_act4`

**`desc`**

> *Original:* Ragusa harbor customs warehouse. The customs inspector wants the leather bag's contents individually inventoried. The tally sticks are unremarkable; the clay tablets can crack under standard cargo inspection procedures. The bag is an archival document in transit, not commercial cargo. Persuasion DC 12.
>
> *Revised:* The Ragusa customs inspector wants every item in the bag out on his table. The tally sticks would survive it. The clay tablets might not.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Get the bag stamped as an archival document without opening it (CHA · Persuasion, DC 12).


### `zth04_act5`

**`desc`**

> *Original:* Weimar archive intake. File Eumaeus's twenty-year livestock ledger — twenty years of informal accounts kept without commission or legal authority, because not keeping them seemed wrong.
>
> *Revised:* Sweelinck unbuckles the leather bag himself. Twenty years of informal accounts, kept by a swineherd with no one to give them to.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help Sweelinck see why these tallies belong in the archive (WIS · Insight, DC 11).

**`failText`**

> *Original:* Filed under Faithful Household Accounts, Ithaca. The ledger is in the archive.
>
> *Revised:* Filed under Faithful Household Accounts, Ithaca. The ledger is in the archive. Eumaeus would not have asked for more.

## Appendix E — fifth pass, original and revised


### `zth05_act1`

**`desc`**

> *Original:* Phaeacia — Alcinous's palace archive room. The archivist Phaidon has held Nausicaa's sealed letter for three years — found in her private rooms after she married and moved away. A letter that was never sent: is it still a communication, or only a record of the moment of understanding it expressed? Insight DC 11.
>
> *Revised:* Phaidon has kept Nausicaa's sealed letter in the palace archive room for three years, ever since it turned up in her private rooms after she married and moved away. It was never sent. The tablet is small and cool in the hand, and Phaidon wants to know whether you see the question in it: is an unsent letter still a message, or only the record of the moment someone understood something?

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand what an unsent letter is (WIS · Insight, DC 11).

**`failText`**

> *Original:* You take the tablet. The archivist adds a note about the discovery circumstances.
>
> *Revised:* You take the tablet. Phaidon adds a note about where it was found.


### `zth05_act2`

**`desc`**

> *Original:* Scheria harbor. The palace steward intercepts you: a document bearing the royal seal — Alcinous's seal in miniature — is royal property. The letter was found in Nausicaa's private rooms, not the palace archives; it was written by a private person; the seal confirms origin, not ownership. Persuasion DC 12.
>
> *Revised:* At the Scheria harbor the palace steward steps into your path. The tablet carries Alcinous's seal in miniature, so in his view it is royal property. It was found in Nausicaa's private rooms and written by a private person; the seal says where it came from, not who owns it.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Separate the seal's origin from ownership (CHA · Persuasion, DC 12).


### `zth05_act3`

**`desc`**

> *Original:* Rome. A Latin scholar with Greek philosophical training wants to read the unsent letter — carefully, not keep it. But the tablet is sealed. Opening it for scholarly consultation breaks the seal that is the document's authentication. He should write to the archive after filing. Insight DC 12.
>
> *Revised:* In Rome a Latin scholar with a Greek education asks, very politely, to read the unsent letter. He does not want to keep it. But the seal is the letter's proof of itself, and opening it to be read would end it as a document. He can write to the archive once it is filed.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Explain why the seal must stay whole (WIS · Insight, DC 12).


### `zth05_act4`

**`desc`**

> *Original:* Flash flood on the river road north of Rome. The tablet is clay sealed in wax — sustained immersion in fast-moving water will lose the seal's impression, compromising authentication. Athletics DC 13 to carry it above water.
>
> *Revised:* A flash flood has taken the river road north of Rome, and the water is brown and fast. The tablet is clay sealed in wax; long enough under that current and the seal's impression will wash away.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Carry the tablet across above the water (STR · Athletics, DC 13).


### `zth05_act5`

**`desc`**

> *Original:* Weimar archive. Sweelinck holds the sealed tablet — Nausicaa's letter, still sealed. He will not break it. The archive holds unsent letters as records of moments of understanding that required writing to become themselves.
>
> *Revised:* Sweelinck turns Nausicaa's letter over in his hands, still sealed, and does not reach for a knife. The archive keeps unsent letters as records of a moment that had to be written down to become itself.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Follow Sweelinck's reason for never opening it (WIS · Insight, DC 11).


### `zth06_act1`

**`desc`**

> *Original:* Scribe's port storage. The second night's tablets — the underworld passage, Anticlea's account of Ithaca, the three attempts at embrace, the dispersion like a dream. The scribe held this chest separately. Insight DC 12: understand why testimony delivered by the dead has archival weight independent of its confirmability.
>
> *Revised:* In the scribe's port storage, a second chest sits apart from the first: the second night's tablets. The underworld passage. Anticlea's account of Ithaca, her son's three attempts to embrace her, the way she scattered like a dream. The scribe kept this chest separate on purpose.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand why testimony from the dead carries weight without proof (WIS · Insight, DC 12).

**`failText`**

> *Original:* You carry the tablets without grasping the distinction. The scribe just watches you depart.
>
> *Revised:* You carry the tablets without grasping the distinction. The scribe only watches you go.


### `zth06_act2`

**`desc`**

> *Original:* Port harbor road. A sophist argues that testimony from the underworld is epistemologically inadmissible — the dead cannot be cross-examined; the account is unfalsifiable; the archive should not hold unfalsifiable documents as primary records. The tablets record what Odysseus reports; the archive notes the provenance. Persuasion DC 13.
>
> *Revised:* A sophist on the harbor road has a neat argument ready: the dead cannot be cross-examined, so their testimony is unfalsifiable, so the archive should not hold it as a primary record. The tablets record what Odysseus reports; the archive notes where it came from.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Answer the sophist with what the archive actually claims (CHA · Persuasion, DC 13).


### `zth06_act3`

**`desc`**

> *Original:* Corinthian road. A courier from Telemachus arrives with a request to review the tablets before they are filed — he wants to know what Anticlea said about him. The tablets are not a family record; they are a public archival document; the archive's review process applies. Persuasion DC 12.
>
> *Revised:* On the Corinthian road a courier from Telemachus catches you up, out of breath. His master wants to read the tablets before they are filed. He wants to know what his grandmother said about him. They are not a family record; they are an archival document, and the archive's review comes first.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Hold to the archive's review before any reading (CHA · Persuasion, DC 12).


### `zth06_act4`

**`desc`**

> *Original:* Waystation south of Weimar. An old woman who lost her son to the sea asks what Anticlea said about Penelope — she wants to know if a dead mother's account of a wife's faithfulness is worth believing. Insight DC 11: understand what she actually needs from the conversation.
>
> *Revised:* At a waystation south of Weimar, an old woman who lost her son to the sea sits down across from you. She has heard what you carry. She wants to know what Anticlea said about Penelope, and whether a dead mother's word on a wife's faithfulness is worth believing.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand what she actually needs from you (WIS · Insight, DC 11).


### `zth06_act5`

**`desc`**

> *Original:* Weimar archive intake. File Anticlea's testimony — complete, true, and received; the message delivered by the dead that cannot be confirmed because the sender is unavailable.
>
> *Revised:* Sweelinck reads the second chest slowly. Anticlea's testimony is complete, true as far as anyone can tell, and received, and it can never be confirmed because the one who gave it cannot be asked again.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help Sweelinck name what kind of record this is (WIS · Insight, DC 11).


### `zth07_act1`

**`desc`**

> *Original:* Scribe's port. The single cedar tablet from the Alcinous narration — the passage where Odysseus, having said he was asleep, attempts to reconstruct what was said before the cattle slaughter. The scribe noted at the top: 'He was not present. This is deduction, not witness.' History DC 11: understand why a sole survivor's reconstruction of the decision that made him the sole survivor is archivable.
>
> *Revised:* One cedar tablet, alone. Odysseus told Alcinous's court he was asleep when his men decided to kill the Sun's cattle, and then tried to reconstruct what they must have said. The scribe wrote across the top: "He was not present. This is deduction, not witness."

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand why a sole survivor's reconstruction belongs in the archive (INT · History, DC 11).


### `zth07_act2`

**`desc`**

> *Original:* SIT harbor. Two relatives of sailors who died want to know what the tablet says — whether their kinsmen led the decision or were coerced. The reconstruction is Odysseus's deduction from aftermath evidence, not eyewitness testimony. Telling them the content before the archive contextualizes it gives them an unverified claim. Insight DC 12.
>
> *Revised:* Two relatives of drowned sailors wait at the harbor. They want to know whether their kinsmen led the slaughter or were pushed into it. The tablet is one man's deduction from the aftermath, not a witness's account, and told to them now it would become a certainty it is not.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help them see why the tablet cannot answer them yet (WIS · Insight, DC 12).


### `zth07_act3`

**`desc`**

> *Original:* Rome. A Roman scholar argues the cattle of Hyperion are mythological vessels, not historical livestock; the slaughter is a religious event not subject to historical documentation. The tablet documents the hunger and reasoning of twelve men — not the theological dimension. Persuasion DC 12.
>
> *Revised:* In Rome a scholar argues that the cattle of Hyperion were sacred vessels, not livestock, and that a religious event has no place in a historical archive. The tablet records twelve hungry men reasoning their way to a decision. That part is history.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Keep the human record apart from the theology (CHA · Persuasion, DC 12).


### `zth07_act4`

**`desc`**

> *Original:* Alpine pass. A mountain guide offers to carry the pack across the steepest section. Handing over the pack means the tablet is temporarily in someone else's custody. The custody hand-off is necessary but the chain should be unbroken in the archive account. Perception DC 11.
>
> *Revised:* On the Alpine pass a mountain guide offers to carry your pack over the steepest section, and you need him to. For an hour the tablet will be in someone else's hands, and the archive's custody record has to stay unbroken.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Watch the pack at every rest point (WIS · Perception, DC 11).


### `zth07_act5`

**`desc`**

> *Original:* Weimar archive intake. File the Cattle Decision Reconstruction alongside Hyperion's divine complaint — the human-side record and the divine record of the same event. Together they are the most complete account available.
>
> *Revised:* Sweelinck sets the cedar tablet beside Hyperion's divine complaint: the human record and the divine record of the same slaughter. Between them, the most complete account anyone has.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help Sweelinck place the reconstruction beside the complaint (WIS · Insight, DC 11).


### `zth_c1a1`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand why Euryclea kept this account so carefully (WIS · Insight, DC 12).

**`failText`**

> *Original:* You reach for it while asking about Odysseus's return. She pulls it back slightly — not refusing, but waiting for you to stop asking the wrong questions. Try again.
>
> *Revised:* You reach for it while asking about Odysseus's return. She draws it back an inch — not refusing, waiting for you to stop asking the wrong question.


### `zth_c1a2`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Name the tablet for what it is, so the suitor has no claim on it (CHA · Persuasion, DC 12).


### `zth_c1a3`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show Antinous's men what destroying the ledger would cost their lord (CHA · Persuasion, DC 13).

**`failText`**

> *Original:* They are not interested in the argument. Two soldiers, AC 12, HP 18. The tablet survives — they were told to take it intact.
>
> *Revised:* They are not interested in the argument. It comes to shoving on the harbor road, and you come out of it bruised with the tablet whole. They were told to take it intact, and they did not take it at all.


### `zth_c1a4`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Keep the wax dry through the squall (CON, DC 12).

**`failText`**

> *Original:* A wave takes you off your feet. The tablet takes spray but you cover it with your body. The upper scores soften slightly. At Act 5, Sweelinck will note this — 'upper layer partially softened, content recoverable.' He files it.
>
> *Revised:* A wave takes you off your feet. You fold yourself over the tablet and it takes only spray, but the upper scores soften. Sweelinck will note it later: "upper layer partially softened, content recoverable."


### `zth_c1a5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand what Sweelinck means by "while they were in the house" (WIS · Insight, DC 11).

## Appendix F — sixth pass, hints added

| Quest | Hint |
|---|---|
| `zth_08_act1` | Recognize what the tally board is (INT · History, DC 12). |
| `zth_08_act2` | Help the scribe see why the two records of the same seven years travel together (WIS · Insight, DC 12). |
| `zth_08_act3` | Ask Nausicaa for the hour on the beach in a way she can answer (CHA · Persuasion, DC 13). |
| `zth_08_act4` | Hold the ferry steady and make the crossing on your own terms (STR · Athletics, DC 14). |
| `zth_08_act5` | Account to Sweelinck for every piece of the chain, gaps included (CHA, DC 12). |
| `zth_09_act1` | Ask the widow for the tablets the way she is waiting to be asked (WIS · Insight, DC 12). |
| `zth_09_act2` | Win the old sailor's corroboration (CHA · Persuasion, DC 12). |
| `zth_09_act3` | Answer the logician's paradox without taking the tablets from his hands (CHA · Persuasion, DC 13). |
| `zth_09_act4` | Hold the bridge against the grieving men (STR · Athletics, DC 14). |
| `zth_09_act5` | Account to Sweelinck for the tablets and their provenance (CHA, DC 12). |
| `zth_10_act1` | Let Eumaeus explain why he kept the wallet before he gives it up (WIS · Insight, DC 12). |
| `zth_10_act2` | Answer Euryclea's question about whether the archive will record that she knew (CHA · Persuasion, DC 12). |
| `zth_10_act3` | Show Medon why all three cover stories are the record (INT · Investigation, DC 13). |
| `zth_10_act4` | Get the wallet out of Eupeithes's house intact (STR · Athletics, DC 14). |
| `zth_10_act5` | Lay the wallet, the statement and the three versions before Sweelinck (CHA, DC 12). |
| `zth_11_act1` | Recognize the recognition exchange on the water-damaged tablet (INT · History, DC 12). |
| `zth_11_act2` | Earn Penelope's inside account of the test (CHA · Persuasion, DC 13). |
| `zth_11_act3` | Hear Laertes past the trees to the hour he wept (WIS · Insight, DC 12). |
| `zth_11_act4` | Stand between the bow-maker's son and the bow rack (STR · Athletics, DC 14). |
| `zth_11_act5` | Lay the three recognitions before Sweelinck (CHA, DC 12). |

## Appendix G — seventh pass, original and revised


### `ath_08_act1`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Read the order the servant counted in (INT · History, DC 12).


### `ath_08_act2`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show the physicians why the tally is not theirs to keep (WIS · Insight, DC 12).


### `ath_08_act3`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show the theologian the ambiguity is the record's value (INT · Religion, DC 13).


### `ath_08_act4`

**`desc`**

> *Original:* A late afternoon rockfall on the Alpine road — a minor slide that blocks the path for a night. The tablet, being ivory, is at no physical risk, but the Fighter must make camp on the exposed road in near-freezing conditions with the tablet as the only item that cannot be set down carelessly — it is small enough to be lost in darkness and heavy enough to crack on stone if dropped.
>
> *Revised:* A rockfall closes the Alpine road late in the afternoon, and you make camp on the exposed road in near-freezing cold. The ivory tablet is the one thing you cannot set down carelessly: small enough to lose in the dark, hard enough to crack on stone if it falls.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Keep the tablet safe through a freezing night on the road (STR · Athletics, DC 14).


### `ath_08_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Account to Sweelinck for every link in the chain (CHA, DC 12).


### `ath_09_act1`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand what made Dolon a perfect witness (WIS · Insight, DC 12).


### `ath_09_act2`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Persuade the Thracian survivors to let the strip survive (CHA · Persuasion, DC 13).


### `ath_09_act3`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Separate the artifact from the scholar's theory (INT · History, DC 12).


### `ath_09_act4`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Carry the ox-hide strip across the flooded tributary above the water (STR · Athletics, DC 14).


### `ath_09_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Lay the full chain before Sweelinck (CHA, DC 12).


### `ath_10_act1`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Follow the armor's chain from divine hands to mortal ones (INT · Religion, DC 12).


### `ath_10_act2`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand what Andromache needs from the tablet (WIS · Insight, DC 12).


### `ath_10_act3`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Answer the dealer with the difference between a gift and a commission (CHA · Persuasion, DC 12).


### `ath_10_act4`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Name what the fisherman saw wrong in Hector (WIS · Insight, DC 12).


### `ath_10_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Give Sweelinck the full account of the armor (CHA, DC 12).


### `ath_11_act1`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show Idaeus you understand what the ransom list protects (CHA · Persuasion, DC 12).


### `ath_11_act2`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Hear what Hecuba wants written, and why (WIS · Insight, DC 12).


### `ath_11_act3`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Explain why the manifest cannot be reconciled with the camp's record (INT · Investigation, DC 12).


### `ath_11_act4`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Hold the ransom classification against the hospitality argument (CHA · Persuasion, DC 13).


### `ath_11_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Lay the full chain before Sweelinck (CHA, DC 12).


### `ath_12_act1`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Tell the Nereid, in order, what Thetis did when she heard her son (INT · History, DC 14).


### `ath_12_act2`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Give the old soldier the arc of Thetis's record without opening it (WIS · Insight, DC 12).


### `ath_12_act3`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Hold the archive's standard against an impossible provenance (CHA · Persuasion, DC 13).


### `ath_12_act4`

**`desc`**

> *Original:* The final transit is physical: the cylinder is sealed and will survive cold, but the road north in winter is genuinely dangerous, and Thetis's record — being divine-made — carries a faint cold weight that the Fighter can feel through the wrapping, like holding something that has been at the bottom of the sea. There is a river crossing near the German border, not flooded but frozen, with the ice uncertain in late winter.
>
> *Revised:* The last stretch is the road north in winter, and it is genuinely dangerous. The cylinder is sealed and will survive the cold, but Thetis's record, being divine-made, has a faint cold weight you can feel through the wrapping, like something brought up from the bottom of the sea. Near the German border the river is not flooded but frozen, and the ice is uncertain in late winter.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Read the ice and cross the frozen river (STR · Athletics, DC 15).

**`passText`**

> *Original:* The Fighter reads the ice correctly and crosses without breaking through. The cylinder arrives cold and dry and sealed.
>
> *Revised:* You read the ice correctly and cross without breaking through. The cylinder arrives cold and dry and sealed.

**`failText`**

> *Original:* The ice gives at the center; the Fighter goes in to the waist; the cylinder is held above water; Thetis's record stays dry but the Fighter arrives at Weimar half-frozen. Sweelinck opens the door and says nothing for a moment.
>
> *Revised:* The ice gives at the center and you go in to the waist, the cylinder held above the water. Thetis's record stays dry. You reach Weimar half-frozen, and Sweelinck opens the door and says nothing for a moment.


### `ath_12_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Lay the full chain before Sweelinck (CHA, DC 12).

## Appendix H — eighth pass, original and revised


### `flr_08_act1`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Read the ferryman's log format and the endorsement in its margin (INT · History, DC 12).


### `flr_08_act2`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Persuade Fra Simeone to authenticate both hands, not one (CHA · Persuasion, DC 13).


### `flr_08_act3`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Get past the writ-holder's retainers with the folio (STR · Athletics, DC 14).


### `flr_08_act4`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Give Giacomo the provenance chain he needs (WIS · Insight, DC 12).


### `flr_08_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Account to Sweelinck for the folio and both hands (CHA, DC 12).


### `flr_09_act1`

**`desc`**

> *Original:* Bartolo's study, Oltrarno, morning. The room smells of beeswax and old paper. He is propped in his chair with a shawl over his lap. The folio sits on the table beside an inkwell he no longer uses. He is dying. He has been dying for two weeks, slowly enough to settle his affairs. Among those affairs is this folio he has kept sealed since 1305, when a pilgrim dictated it to him on the condition that it not be opened until twenty years after his own death. The pilgrim died in 1308. It is now 1328. The seal is intact. He hands it to the Fighter with one request: that it reach an archive where it will be read.
>
> *Revised:* Bartolo's study, Oltrarno, morning. The room smells of beeswax and old paper. He is propped in his chair with a shawl over his lap, and the folio sits on the table beside an inkwell he no longer uses. He is dying, slowly enough to settle his affairs. Among them is this folio, kept sealed since 1305, when a pilgrim dictated it to him on condition it not be opened until twenty years after the pilgrim's death. The pilgrim died in 1308. It is now 1328. The seal is intact. He hands it to you with one request: that it reach an archive where it will be read.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Accept the folio and the undertaking that comes with it (INT, DC 8).


### `flr_09_act2`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Get the chancery to open an intake on the folio (CHA · Persuasion, DC 12).


### `flr_09_act3`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Climb to the convent before Fra Luca leaves at the third hour (STR · Athletics, DC 14).


### `flr_09_act4`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Ask Caterina the question that opens her full analysis (WIS · Insight, DC 12).


### `flr_09_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Account to Sweelinck for the folio and its witnesses (CHA, DC 12).


### `flr_10_act1`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Agree to Suora Margherita's condition (INT, DC 8).


### `flr_10_act2`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Persuade Fra Pietro to give the citation his afternoon (CHA · Persuasion, DC 13).


### `flr_10_act3`

**`desc`**

> *Original:* The bonded warehouse transit shed, afternoon. The factor — a thin man in good linen — is seated at a table with an abacus. Two guards stand by the archive cabinet. A Sicilian merchant family has placed a lien on the entire 1302 customs archive. The customs transit record from 1302 includes an entry describing a sealed document addressed to Florence, carried by a religious without papers. The customs clerk noted the seal device: a double wave, white and gold. The Fighter needs a certified copy of the transit entry. The factor names a fee that is three times reasonable.
>
> *Revised:* The bonded warehouse transit shed, afternoon. The factor, a thin man in good linen, sits at a table with an abacus; two guards stand by the archive cabinet. A Sicilian merchant family has placed a lien on the whole 1302 customs archive, and in it is the entry you need: a sealed document addressed to Florence, carried by a religious without papers, its seal noted as a double wave, white and gold. You need a certified copy. The factor names a fee three times what is reasonable.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Get the transit entry copied past the factor and his guards (STR · Athletics, DC 12).


### `flr_10_act4`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Meet Ser Taddeo's condition before he asks twice (WIS · Insight, DC 12).


### `flr_10_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Account to Sweelinck for the letter and its four witnesses (CHA, DC 12).


### `flr_11_act1`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Satisfy Ser Niccolo's release statement (INT, DC 8).


### `flr_11_act2`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Trust Fra Domenico with the register for a day (CHA · Persuasion, DC 12).


### `flr_11_act3`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Bring the letter up from the flooded sub-basement (STR · Athletics, DC 14).


### `flr_11_act4`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Wait out Ser Bartolomeo's three-hour comparison (WIS · Insight, DC 13).


### `flr_11_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Account to Sweelinck for the register and its comparison (CHA, DC 12).

## Appendix I — ninth pass, original and revised

Every field the `flr01`–`flr07` pack wrote, in pack order. Titles, `passText`s and `failText`s not listed were left as written.


### `flr01_act1`

**`desc`**

> *Original:* The last monk of a dissolving monastery, Brother Tommaso, presents a sealed packet bearing the imperial chancellery device — a sworn deposition naming the courtiers who fabricated the treason charges against Pier della Vigna. The seal has never been broken. The packet has been under the monastery floor for fifty years. Insight DC 12: understand why it must reach the general record, not restricted access.
>
> *Revised:* The packet has been under the monastery floor for fifty years, and the seal has never been broken. Brother Tommaso, the last monk of a dissolving house, sets it on the table: the imperial chancellery device in cracked red wax. Inside is a sworn deposition naming the courtiers who fabricated the treason charges against Pier della Vigna. He will hand it only to someone who understands why it belongs in the general record, not restricted access.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show Brother Tommaso you see why the general record matters (WIS · Insight, DC 12).


### `flr01_act2`

**`desc`**

> *Original:* A papal courier checking correspondence from dissolved institutions stops the Fighter at the road-gate. He wants to catalogue the packet as dissolved-monastery property subject to papal inventory. The monastery never officially possessed the document — it was stored, not owned. Persuasion DC 13.
>
> *Revised:* A papal courier is checking correspondence from dissolved institutions at the Palermo road-gate, and he stops you. He wants the packet catalogued as monastery property, subject to papal inventory. The monastery never owned the document. It only kept it.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Convince the courier the packet was stored, not owned (CHA · Persuasion, DC 13).


### `flr01_act3`

**`desc`**

> *Original:* The archive keeper is about to enter the document in restricted intake when a papal notary with two soldiers intervenes. The notary's authority covers documents from imperial chanceries; the deposition is testimony about imperial chancery conduct, not an imperial document itself. Persuasion DC 14; combat 2× AC 13 HP 18 if failed.
>
> *Revised:* The archive keeper has the intake book open at the restricted column when a papal notary walks in with two soldiers behind him. His authority covers documents from imperial chanceries. The deposition is not one: it is testimony about how an imperial chancery behaved.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Draw the line for the notary between a chancery document and testimony about one (CHA · Persuasion, DC 14).

**`failText`**

> *Original:* Two soldiers. The archive keeper files it in restricted intake while the fight is happening. You retrieve it from restricted intake one day later through a procedural request. It has been filed — just in the wrong column, for now.
>
> *Revised:* The notary does not move, and the soldiers stand between you and the desk while the keeper files the packet as restricted. A procedural request gets it out the next day. It has been filed, only in the wrong column, for now.


### `flr01_act4`

**`desc`**

> *Original:* A harbor fire blocks the direct route to the city registrar; the registrar closes at the second bell. Athletics DC 13 to navigate the blocked district in time.
>
> *Revised:* Smoke over the harbor: a warehouse fire has closed the direct road to the city registrar, and the registrar seals his book at the second bell.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Find a way through the burning district before the second bell (STR · Athletics, DC 13).


### `flr01_act5`

**`desc`**

> *Original:* Weimar archive. Sweelinck must decide between general and restricted filing. Insight DC 12: a specific precedent written on the wall behind the filing clerk gives Sweelinck legal cover for general intake. Recognize it before he asks.
>
> *Revised:* Weimar. Sweelinck holds the packet over two trays, general and restricted, and has not yet chosen. A precedent painted on the wall behind his filing clerk would give him cover for general intake, if someone points to it before he has to ask.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Find the precedent on the wall before Sweelinck asks (WIS · Insight, DC 12).


### `flr02_act1`

**`desc`**

> *Original:* The late notary's estate, Florence. Executor Bernardo explains the Venetian dealer's advance knowledge and the authentication problem: only Ser Goffredo da Prato can confirm Brunetto's hand, and the dealer's guild right of first examination — filed tomorrow — gives him forty-eight hours to suppress the manuscript's publication. WIS DC 12: understand the forty-eight hour window before Bernardo explains it.
>
> *Revised:* A Venetian dealer knew about the manuscript before the notary's family did. In the late notary's house in Florence, executor Bernardo unwraps the oilskin: folios in Brunetto Latini's hand, which only Ser Goffredo da Prato can still confirm. The dealer files his guild right of first examination tomorrow, and that gives him forty-eight hours to bury the manuscript.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Grasp the forty-eight-hour window before Bernardo has to spell it out (WIS · Insight, DC 12).


### `flr02_act2`

**`desc`**

> *Original:* The road to Ser Goffredo's villa. The dealer's representative Giacomo intercepts with a reasonable offer: his employer has better archive facilities in Venice. Without Ser Goffredo's authentication, the dealer's archive cannot accept the manuscript as genuine either. Persuasion DC 12.
>
> *Revised:* On the road to Ser Goffredo's villa the dealer's man Giacomo rides up beside you with a reasonable offer. His employer has better archive facilities in Venice. His employer also has no way to prove the manuscript genuine without Ser Goffredo.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Turn Giacomo's offer against him (CHA · Persuasion, DC 12).


### `flr02_act3`

**`desc`**

> *Original:* Ser Goffredo's hillside villa. He reads the manuscript for twenty minutes. He found the doubled 'l' in villano — Brunetto's characteristic hand. He asks the Fighter to read him the last line of the Tesoretto. Insight DC 12: know the last line.
>
> *Revised:* Ser Goffredo reads for twenty minutes in a villa that smells of cut hay. He stops at the doubled 'l' in villano, Brunetto's habit, and smiles. Then he closes his eyes and asks you to read him the last line of the Tesoretto.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Read him the last line, not one near it (WIS · Insight, DC 12).


### `flr02_act4`

**`desc`**

> *Original:* Two hours south of the villa, afternoon. Three of the dealer's hired riders in the vineyard section. Combat 2× AC 12 HP 20. The authentication leaf is sealed inside the oilskin — the riders do not know it is there.
>
> *Revised:* Two hours south of the villa, in the vineyard rows, three of the dealer's riders are waiting in the afternoon heat. They want the oilskin. They do not know the authentication leaf is sealed inside it.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Get the oilskin past the riders (STR · Athletics, DC 13).

**`passText`**

> *Original:* Both riders are down. The oilskin is intact. Florence at nightfall.
>
> *Revised:* Two riders are down and the third has turned his horse for Venice. The oilskin is intact. Florence by nightfall.


### `flr02_act5`

**`desc`**

> *Original:* The civic archive's literary intake desk. Ser Aldo has been told about the dealer's interest. He is deciding whether Ser Goffredo's authentication — dated this morning — is sufficient for general literary classification. WIS DC 11: understand that a living-witness attestation dated today changes the procedural category.
>
> *Revised:* Ser Aldo at the Florence civic archive's literary desk has already heard about the dealer. He is weighing whether Ser Goffredo's authentication, dated this morning, is enough for general literary classification. A living witness's attestation dated today changes the procedural category, if he sees it that way.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show Ser Aldo what today's date on the attestation changes (WIS · Insight, DC 11).


### `flr03_act1`

**`desc`**

> *Original:* The Malatesta library, Rimini. Executor Matteo is cataloguing the estate. He is about to enter a specific volume as 'a French romance, unspecified' — an entry that makes it invisible to any later search. Francesca's niece Agnese has written a sealed account naming the book by its missing page. WIS DC 11: understand why the account changes the volume's legal category.
>
> *Revised:* A book is about to be catalogued so that no one will ever find it. In the Malatesta library at Rimini, executor Matteo has his pen over the entry 'a French romance, unspecified'. Francesca's niece Agnese waits by the door with a sealed account that names the book by its missing page.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand why Agnese's account changes the volume's legal category (WIS · Insight, DC 11).


### `flr03_act2`

**`desc`**

> *Original:* Matteo is reaching for his seal. The account changes the volume's legal category from estate property to material evidence, requiring him to hold it for registry review. Persuasion DC 12: explain this without accusing him of bad faith.
>
> *Revised:* Matteo is reaching for his seal. Agnese's account turns the volume from estate property into material evidence, and material evidence must be held for registry review. He is not a bad man, and he will not take being called one.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Explain the category to Matteo without accusing him of bad faith (CHA · Persuasion, DC 12).


### `flr03_act3`

**`desc`**

> *Original:* Rimini civic inheritance registry. The Malatesta heir's representative wants the account filed in supplementary correspondence — not primary evidence. Supplementary correspondence can be ignored; primary evidence cannot. Insight DC 12: determine what he is actually contesting.
>
> *Revised:* At the Rimini inheritance registry, the Malatesta heir's representative asks politely that the account be filed as supplementary correspondence. Supplementary correspondence can be ignored. Primary evidence cannot.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Work out what the representative is really contesting (WIS · Insight, DC 12).


### `flr03_act4`

**`desc`**

> *Original:* The harbor road south. The heir's representative has a faster horse and the mail ship captain's ear. He is at the harbor when the Fighter arrives. Athletics DC 13: reach the captain before his version of what the Fighter carries is already lodged.
>
> *Revised:* The heir's representative has the faster horse and the mail-ship captain's ear. On the harbor road south he is already ahead of you, carrying his own version of what you carry.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Reach the captain before the representative's version is lodged (STR · Athletics, DC 13).


### `flr03_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help Sweelinck place the account where it belongs (WIS · Insight, DC 11).


### `flr04_act1`

**`desc`**

> *Original:* A small house on the Arno's south bank. Enrico di Giacomo, eighty-three, in a chair. He saw Bocca degli Abati's sword turn at Montaperti, September 4, 1260. He told a magistrate thirty years ago; not heard. He dictated the deposition this morning. 'The official history of Montaperti closes in three weeks. I need it in before the closing.' WIS DC 11.
>
> *Revised:* Enrico di Giacomo is eighty-three and has waited thirty years for someone to listen. In a small house on the Arno's south bank he sits with a deposition he dictated this morning: at Montaperti, on 4 September 1260, he watched Bocca degli Abati's sword turn. A magistrate heard him once and wrote nothing down. 'The official history of Montaperti closes in three weeks. I need it in before the closing.'

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Take the deposition in the spirit Enrico gives it (WIS · Insight, DC 11).


### `flr04_act2`

**`desc`**

> *Original:* Outside Enrico's house. An Abati family member steps in front of the Fighter. He is legally correct: testimony this old, from a partisan source, is not admissible without corroboration. But admissibility is for courts; the civic record is not a court — it receives documents. Persuasion DC 13.
>
> *Revised:* Outside Enrico's door, a man of the Abati family steps into your path. He is right that testimony this old, from a partisan witness, is not admissible without corroboration. But admissibility is for courts, and the civic record is not a court. It receives documents.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Talk your way past the Abati man (CHA · Persuasion, DC 13).


### `flr04_act3`

**`desc`**

> *Original:* Florentine civic archive intake desk. The twenty-two-year-old intake clerk has been told all Montaperti additions need senior review — a committee that meets monthly, past the three-week closing date. But a dying declaration with a notary's seal, filed within twenty-four hours of dictation, is a specific category that bypasses the flag. Insight DC 11: find the category written on the wall behind the clerk's desk.
>
> *Revised:* The intake clerk at the Florentine civic archive is twenty-two and has been told that every Montaperti addition goes to senior review, a committee that meets monthly, after the closing date. One category gets around the flag: a dying declaration under a notary's seal, filed within a day of dictation. It is painted on the wall behind his desk.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Find the category on the wall behind the clerk (WIS · Insight, DC 11).


### `flr04_act4`

**`desc`**

> *Original:* Road north. The Abati filed a challenge with the Venice territorial court; it will freeze the Florentine entry unless a corroborating document is filed in Venice within forty-eight hours. The notary has a second witness statement — a farrier who saw the same moment. Athletics DC 13: reach Venice in the window.
>
> *Revised:* The Abati have filed a challenge with the Venice territorial court. Unless a corroborating document is filed in Venice within forty-eight hours, it will freeze the Florentine entry. The notary gives you a second statement, from a farrier who saw the same moment.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Ride hard enough to reach Venice inside the window (STR · Athletics, DC 13).


### `flr04_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help Sweelinck find the deposition its own category (WIS · Insight, DC 11).


### `flr05_act1`

**`desc`**

> *Original:* A private room near the civic archive. Giacomo explains: his father's formal position statement is dated November 15, 1300 — three weeks before the Jubilee faction schism of December 8. The civic archive filed it as political abstention. The dates prove otherwise. The supplement closes today. WIS DC 11: understand immediately why the date is the entire argument.
>
> *Revised:* Giacomo's father went down in the record as a man who refused to choose. In a private room near the civic archive Giacomo lays out the position statement, dated 15 November 1300, three weeks before the Jubilee schism of 8 December. The archive filed it as political abstention. The supplement closes today.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* See why the date is the whole argument (WIS · Insight, DC 11).


### `flr05_act2`

**`desc`**

> *Original:* Supplement editor Messer Ottaviano: 'Three weeks is not a political issue.' He is making an editorial argument. The counter is archival: a pre-schism document and a post-schism abstention are different categories because the schism is what gives abstention its meaning. Persuasion DC 12.
>
> *Revised:* Messer Ottaviano, editor of the supplement, does not look up from his proofs: 'Three weeks is not a political issue.' His argument is editorial. Yours is archival: before the schism, abstaining from it meant nothing, so a pre-schism statement cannot be an abstention.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Win Ottaviano round to the category correction (CHA · Persuasion, DC 12).


### `flr05_act3`

**`desc`**

> *Original:* Florentine civil registry. The clerk wants a contemporary witness attestation — a dated letter confirming the document existed before the schism. Giacomo has one: a correspondent's letter from two weeks before December 8 discussing the position statement in the context of 'factions that are beginning to form.' Insight DC 11: recognize the clerk needs the letter, not an argument.
>
> *Revised:* The clerk at the Florentine civil registry wants a contemporary witness: a dated letter proving the statement existed before the schism. Giacomo has one in his coat, written two weeks before 8 December, about 'factions that are beginning to form'.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Recognize the clerk needs the letter, not an argument (WIS · Insight, DC 11).


### `flr05_act4`

**`desc`**

> *Original:* The Venice territorial court jurisdiction. The White Guelph has filed a challenge that will succeed if it reaches Venice before the amended entry. Athletics DC 12: reach Venice before the petition window opens.
>
> *Revised:* A White Guelph has filed a challenge with the Venice territorial court. If it reaches Venice before the amended entry does, it will succeed.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Reach Venice before the petition window opens (STR · Athletics, DC 12).


### `flr05_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help Sweelinck file the date where it will be read (WIS · Insight, DC 11).


### `flr06_act1`

**`desc`**

> *Original:* Lorenzo's house, Pisa. Fra Bartolomeo's account names the specific civil treason charge terms Archbishop Ruggieri used against Ugolino — civil, not ecclesiastical, which meant no appeal to Rome. The Ruggieri heir died without a direct heir last month; the estate is in probate. File the transcript in the inheritance court before the probate window closes. WIS DC 11.
>
> *Revised:* In Lorenzo's house in Pisa, a friar's transcript lies open at page three. Fra Bartolomeo wrote down the charge Archbishop Ruggieri brought against Ugolino: civil treason, not ecclesiastical, so there could be no appeal to Rome. The last Ruggieri heir died last month, the estate is in probate, and the transcript must reach the inheritance court before the window closes.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* See what the civil charge was designed to do (WIS · Insight, DC 11).


### `flr06_act2`

**`desc`**

> *Original:* Pisan inheritance court. A Ruggieri estate representative objects: the transcript relates to events from 1289, seventy-five years before the current probate, and is collateral character evidence. The counter: the specific charges bear directly on whether the estate includes properties seized from the Ugolino family under those charges — foundational, not collateral. Persuasion DC 13.
>
> *Revised:* At the Pisan inheritance court, a Ruggieri estate representative calls the transcript collateral: events of 1289, seventy-five years before this probate. But the charges decide whether the estate holds property seized from Ugolino's family under them. That makes the transcript foundational.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show the clerk the transcript is foundational, not collateral (CHA · Persuasion, DC 13).


### `flr06_act3`

**`desc`**

> *Original:* Pisa-Florence road. Three Ruggieri estate riders. The Fighter carries a certified copy — the original is in the probate file and cannot be suppressed. The writ the riders carry targets the original, which they do not have. Combat 2× AC 13 HP 22.
>
> *Revised:* Three Ruggieri estate riders block the Pisa–Florence road with a writ. The writ targets the original transcript, which is already in the probate file. You carry only a certified copy.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Get past the riders with the certified copy intact (STR · Athletics, DC 13).


### `flr06_act4`

**`desc`**

> *Original:* Florentine civic archive — the 1289 political history section. The archivist needs a contemporaneity confirmation: Fra Bartolomeo's admission records show he was in Pisa in 1289-1290 and transferred to Bologna in March 1290. The Dominican house is two streets away. Insight DC 12: recognize he needs the record, not an argument.
>
> *Revised:* The archivist of the Florentine civic archive's 1289 section wants proof the friar was there. Fra Bartolomeo's admission records show him in Pisa in 1289–1290 and transferred to Bologna in March 1290. The Dominican house is two streets away.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Recognize the archivist needs the record, not an argument (WIS · Insight, DC 12).


### `flr06_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help Sweelinck see the design on page three (WIS · Insight, DC 11).


### `flr07_act1`

**`desc`**

> *Original:* A limestone cliff above the Arno valley. Stonecutter Rinaldo found carvings four years ago while quarrying — three decades of carved testimony: names, dates, fraudulent contract terms, carved where no court could erase them. The cliff face is fracturing. The rubbing is six feet of paper. 'Take it to whoever receives things that don't fit the categories.' WIS DC 11.
>
> *Revised:* Three decades of testimony are carved into a limestone cliff above the Arno valley, and the cliff is cracking. Rinaldo the stonecutter found the carvings four years ago while quarrying: names, dates, the terms of fraudulent contracts, cut where no court could erase them. He has taken a rubbing six feet long. 'Take it to whoever receives things that don't fit the categories.'

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand why every category failed Rinaldo (WIS · Insight, DC 11).


### `flr07_act2`

**`desc`**

> *Original:* Pisan commercial court intake desk. A stonecutter's rubbing is not a primary document. But the commercial court has a historical commercial fraud category for documents that describe specific fraudulent clauses still in common use. Persuasion DC 12: argue the rubbing into the historical fraud category, not the artifact category.
>
> *Revised:* To the clerk at the Pisan commercial court, a stonecutter's rubbing is not a primary document. The court does keep a category for historical commercial fraud: documents describing fraudulent clauses still in use.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Argue the rubbing into historical fraud, not artifacts (CHA · Persuasion, DC 12).


### `flr07_act3`

**`desc`**

> *Original:* A commercial lawyer hired by named merchants' descendants has issued a defamation opinion: carving names in stone is publication; the statute covers living persons; the merchants' heirs are living persons. But the named merchants are dead. The statute covers living persons at the time of the act, not their descendants. Insight DC 13: find the gap in the defamation opinion.
>
> *Revised:* The named merchants' descendants have hired a lawyer, and his opinion is ready: carving names in stone is publication, the defamation statute protects living persons, and the heirs are living. The merchants themselves are dead.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Find the gap in the defamation opinion (WIS · Insight, DC 13).


### `flr07_act4`

**`desc`**

> *Original:* Venice harbor customs. The rubbing is six feet of paper in an oilskin tube — an unusual object under the assessable materials category. Rolling it out for inspection in the harbor air would damage it. Persuasion DC 12: satisfy customs without unrolling the rubbing in damaging conditions.
>
> *Revised:* Venice harbor customs wants to see inside the oilskin tube. Six feet of paper counts as assessable material, and the salt air on the quay would ruin the rubbing if it were unrolled here.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Satisfy customs without unrolling the rubbing on the quay (CHA · Persuasion, DC 12).


### `flr07_act5`

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help Sweelinck give the rubbing a category it fits (WIS · Insight, DC 11).

## Appendix J — tenth pass, original and revised

Every field the `jrs01`–`jrs07` pack wrote, in pack order. Fields not listed were left as written.


### `jrs01_act1`

**`desc`**

> *Original:* Pilgrim Keeper's Quarter, Jerusalem. Arsetes — old, diminishing — holds a grey linen pouch pressed with a tigress paw. Inside: the Ethiopian queen's sealed letter to the Shrine of St. George, carried thirty years and never delivered. He cannot explain. He holds the pouch out. Insight DC 12: the transfer must happen without ceremony — asking questions would require him to say the things he cannot say.
>
> *Revised:* The letter has been travelling for thirty years and has not yet arrived. In the Pilgrim Keeper's Quarter, old Arsetes holds out a grey linen pouch pressed with a tigress paw: the Ethiopian queen's sealed letter to the Shrine of St. George. He cannot explain it, and any question would make him try.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Take the pouch the way he needs it taken, without questions (WIS · Insight, DC 12).

**`passText`**

> *Original:* The Fighter picks it up. Arsetes nods once. His hand stops shaking.
>
> *Revised:* You take it. Arsetes nods once. His hand stops shaking.

**`failText`**

> *Original:* The Fighter reaches for it with a question. Arsetes pulls back. After a long silence he pushes it forward again without looking. The token is granted — but Arsetes does not nod. He turns his face to the wall.
>
> *Revised:* You reach for it with a question, and Arsetes pulls back. After a long silence he pushes the pouch forward again without looking, and does not nod. He turns his face to the wall.


### `jrs01_act2`

**`desc`**

> *Original:* Hospice gate road. A Crusade records officer has logged the pouch as an unclaimed Saracen dispatch. He wants it returned for military intelligence review. The pouch is a votive document — the Latin translation inside establishes Christian religious purpose; the seal is Ethiopian royal, not Saracen military. Persuasion DC 13.
>
> *Revised:* On the hospice gate road a Crusade records officer has logged the pouch as an unclaimed Saracen dispatch and wants it back for intelligence review. The seal is Ethiopian and royal, not Saracen and military. The Latin translation inside makes it a votive letter.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show the officer what the seal and the Latin make it (CHA · Persuasion, DC 13).

**`passText`**

> *Original:* The officer notes it as 'votive document, released to authorized carrier, destination: shrine.' He initials it. The Fighter walks through the gate.
>
> *Revised:* The officer writes 'votive document, released to authorized carrier, destination: shrine' and initials it. You walk through the gate.

**`failText`**

> *Original:* The officer keeps the pouch forty-eight hours while an interpreter is found. The Fighter waits, then argues again at DC 11. Delay: half a day.
>
> *Revised:* The officer keeps the pouch while an interpreter is found. Half a day goes by before the Latin is read aloud to him and he initials the release.


### `jrs01_act3`

**`desc`**

> *Original:* Limestone road toward [the shrine's node code; bracketed so this report does not count as the node's documentation, §DX-02lq]. Two armed servants of a relic-collecting Crusade knight are waiting. He has sent them to acquire the Ethiopian queen's sealed letter as a relic. The argument: a votive letter is not a relic — its content derives from being delivered, not from being possessed; intercepting it is stealing a payment. Persuasion DC 14; combat 2× AC 12 HP 14 if failed.
>
> *Revised:* Two armed servants wait on the white limestone road toward the Shrine of St. George at Lydda. Their master, a Crusade knight who collects relics, wants the queen's letter for his reliquary. A votive letter is not a relic: it is worth something only when delivered, so taking it is stealing a payment.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Talk the servants out of the theft (CHA · Persuasion, DC 14).

**`failText`**

> *Original:* Combat: two soldiers, AC 12, HP 14 each. After combat the pouch is intact — the servants were not authorized to damage it.
>
> *Revised:* The servants put their hands on the pouch and you do not let go. Their master told them not to damage it, and in the end that is what makes them let go first. The pouch is intact.


### `jrs01_act4`

**`desc`**

> *Original:* Shrine town outer gate. A new town-council regulation taxes sealed documents entering town to fund shrine roof repairs. A votive letter addressed to the shrine as a donation is not cargo in transit but cargo addressed here — taxing it on arrival taxes the donation fund. The gate-keeper is not persuadable; the council wrote 'sealed documents' with no exceptions. Athletics DC 13: a secondary entrance through a low wall in the eastern quarter, no toll, requires a controlled descent without dropping the old cloth.
>
> *Revised:* The shrine town has a new toll on sealed documents at its outer gate, to pay for the shrine's roof. The letter is a donation to that same shrine, so the toll would tax the gift on arrival. The gate-keeper will not bend: the council wrote 'sealed documents' and nothing else. In the eastern quarter there is a low wall and no toll.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Climb down over the eastern wall without dropping the old cloth (STR · Athletics, DC 13).

**`passText`**

> *Original:* The Fighter reaches the shrine precincts without engaging the tollgate.
>
> *Revised:* You reach the shrine precincts without passing the tollgate.

**`failText`**

> *Original:* The toll is paid. No delay; minor resource cost. But the Fighter arrives from the main entrance.
>
> *Revised:* You go in by the main gate and pay the toll. It is a small sum, and it goes to the roof the letter was meant to mend.


### `jrs01_act5`

**`desc`**

> *Original:* Shrine of St. George, donation office. Brother Matthias reads the Latin translation. He reads the date. He finds in his register an entry from thirty years past: projected donation from an Ethiopian royal family — marked 'awaited.' Insight DC 12: understand what he means when he says 'She was kept.'
>
> *Revised:* In the donation office of the Shrine of St. George, Brother Matthias reads the Latin translation and then the date. He turns back thirty years in his register to an entry: a donation promised by an Ethiopian royal family, marked 'awaited'. He looks up and says, 'She was kept.'

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand what Brother Matthias means by 'She was kept' (WIS · Insight, DC 12).

**`passText`**

> *Original:* The Fighter understands: the saint's contract was performed completely across thirty years of war. The letter was late but not refused. Brother Matthias draws a line through 'awaited' and writes the date. He places the letter in the sealed vault. He says: 'She was kept.'
>
> *Revised:* You understand: the saint kept his side of the bargain through thirty years of war, and the letter was late but never refused. Brother Matthias draws a line through 'awaited' and writes today's date. He places the letter in the sealed vault.


### `jrs02_act1`

**`desc`**

> *Original:* Jerusalem inner quarter. Olindo gives the Fighter his deposition: he ran forward and falsely claimed Sophronia's crime, trying to take her death at the stake. The Saracen court record logs it as theft and conviction — not sacrifice and false confession. The record is being transferred to permanent archive status. A scribe is waiting. WIS DC 11: understand exactly what Olindo needs from the notarized deposition.
>
> *Revised:* Olindo once ran forward to confess to Sophronia's crime so that he would burn instead of her. The Saracen court record calls it theft and conviction, not sacrifice and false confession, and it is about to become permanent. In the inner quarter of Jerusalem he has dictated his deposition, and a scribe is waiting to certify it.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand exactly what Olindo needs the deposition to say (WIS · Insight, DC 11).


### `jrs02_act2`

**`desc`**

> *Original:* Jerusalem archive, outside the land registry. A Crusade administration official wants to file an expedited closure on the conviction record before the deposition can be entered — expedited closure makes permanent filing immediate. There is an exclusion clause in the archive regulations for records under active deposition challenge. Persuasion DC 13: cite the exclusion clause before he reaches the desk.
>
> *Revised:* Outside the land registry, a Crusade administration official is walking toward the desk to file an expedited closure on the conviction record. Once it is closed, the deposition can never be entered. The archive regulations exclude records under active deposition challenge.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Cite the exclusion clause before he reaches the desk (CHA · Persuasion, DC 13).


### `jrs02_act3`

**`desc`**

> *Original:* Archive registrar Alexios's office. You need the exact window before the conviction record is permanently sealed. WIS DC 11: understand Alexios's answer precisely — he gives the window in archival time, not clock time.
>
> *Revised:* In his office, registrar Alexios will tell you how long you have before the conviction record is sealed for good. He answers in archival time, not clock time.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Hear the exact window in Alexios's answer (WIS · Insight, DC 11).


### `jrs02_act4`

**`desc`**

> *Original:* Sophronia is in the next room. She has read the deposition. She knows that signing it makes her lie — the false confession that saved the community — a matter of permanent record. WIS DC 12: understand what she means when she says 'Olindo knew what I was doing.'
>
> *Revised:* Sophronia has read the deposition in the next room. Signing it puts her own lie on the permanent record: the false confession that saved her community. She says, 'Olindo knew what I was doing.'

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand what Sophronia means about Olindo (WIS · Insight, DC 12).

**`passText`**

> *Original:* She says: 'Olindo knew what I was doing.' She picks up the stylus. She signs carefully, her name in full. She hands it back without looking at it.
>
> *Revised:* She picks up the stylus and signs carefully, her name in full. She hands it back without looking at it.

**`failText`**

> *Original:* She takes the deposition and signs without speaking. She does not look at the Fighter afterward. She has decided something and is keeping it to herself.
>
> *Revised:* She takes the deposition and signs without speaking. She does not look at you afterward. She has decided something and is keeping it to herself.


### `jrs02_act5`

**`desc`**

> *Original:* Alexios's desk, within the two-hour window. The dual-signed deposition versus the conviction record. WIS DC 11: understand what 'formal supplementation' means — it places both documents in the permanent record side by side rather than the conviction record alone.
>
> *Revised:* Alexios's desk, inside the two-hour window. On one side lies the conviction record; on the other, the deposition with two signatures. Alexios can enter the deposition as formal supplementation, which puts both documents in the permanent record side by side.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Understand what formal supplementation will do (WIS · Insight, DC 11).


### `jrs03_act1`

**`desc`**

> *Original:* Jerusalem land allocation session, one hour before close. Tancred's petition tablet: an olive-wood board with five boundary marks of a small valley northwest of the city wall — the valley where he killed Clorinda — and a chapel site request. On the reverse, scratched in haste: 'this is where she died.' Persuasion DC 12: ask the desk clerk to log the petition as received before the session ends.
>
> *Revised:* Tancred is asking the city for the valley where he killed Clorinda. His petition is an olive-wood board marked with five boundary points northwest of the wall and a request for a chapel site. On the back, scratched in haste: 'this is where she died.' The land allocation session in Jerusalem closes in an hour.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Get the clerk to log the petition before the session ends (CHA · Persuasion, DC 12).


### `jrs03_act2`

**`desc`**

> *Original:* A knight waiting outside has a competing orchard petition for the same valley. History DC 11: the valley is the site of a named combat in the Crusade's military record — that classification makes it unavailable for agricultural allocation.
>
> *Revised:* Bernard, a knight waiting outside, has a competing petition: an orchard in the same valley. The valley is listed in the Crusade's military record as the site of a named combat, and that rules it out for agriculture.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Cite the military record's classification (INT · History, DC 11).


### `jrs03_act3`

**`desc`**

> *Original:* Constantinople. A Byzantine collector wants the tablet as a relic — the reverse line ('this is where she died'). Insight DC 12: the line requires the five boundary marks to be meaningful; removed from its registry function it becomes grief-decoration without context. He needs a geographer's copy, not the original.
>
> *Revised:* In Constantinople a Byzantine collector wants the tablet for one line, the one on the back. Without the five boundary marks the line means nothing; it only becomes grief, framed. A geographer's copy would give him what he wants without taking the original.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show the collector a copy serves him better (WIS · Insight, DC 12).


### `jrs03_act4`

**`desc`**

> *Original:* Byzantine customs requires written authorization for carved objects leaving Constantinople. Athletics DC 12: collect the authorization, return, and reach the evening gate before closure — two trips through a busy customs district without damaging the olive-wood tablet.
>
> *Revised:* Byzantine customs will not let a carved object leave Constantinople without written authorization. That means two trips across a crowded customs district before the evening gate closes, with an olive-wood tablet that cannot be knocked.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Fetch the authorization and make the gate in time (STR · Athletics, DC 12).


### `jrs03_act5`

**`desc`**

> *Original:* Weimar archive. Sweelinck reads both faces of the tablet. Investigation DC 11: confirm no existing category covers sites whose significance is simultaneous with the event that created them.
>
> *Revised:* Sweelinck reads both faces of the tablet in Weimar: the boundary marks, then the line on the back. No category he has holds a place whose meaning was made by the event that happened there.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Confirm that no existing category fits (WIS · Insight, DC 11).


### `jrs04_act1`

**`desc`**

> *Original:* Pilgrim's Quarter. Magister Aldo found Ismen's architectural notebook in his quarters after the sorcerer was killed — seventy pages documenting how the enchanted forest was built layer by layer. The destruction order on the cover classifies it as 'materials employed in black art, to be burned.' Aldo's argument: the notebook documents architectural method; it does not employ enchantment. History DC 11: the distinction holds under archive law.
>
> *Revised:* The order on the cover says burn it. Magister Aldo found Ismen's notebook in the sorcerer's quarters: seventy pages on how the enchanted forest was built, layer by layer. The order classes it as 'materials employed in black art'. Aldo's argument is that it documents a method and employs nothing.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Make Aldo's distinction your own before anyone asks (INT · History, DC 11).

**`failText`**

> *Original:* You carry the notebook without internalizing the distinction. You will need to make the argument under pressure in Act II without preparation.
>
> *Revised:* You carry the notebook without making the argument your own. When someone at the gate asks for it, you will have to find it on the spot.


### `jrs04_act2`

**`desc`**

> *Original:* PKR quarter gate. A Crusade captain enforcing the destruction order stops the Fighter. The order reads 'materials employed in black art.' The notebook documents the architecture of enchantment; it does not employ enchantment. Persuasion DC 13: 'employed' requires active use; documentation is passive.
>
> *Revised:* At the Pilgrim Keeper's Quarter gate, a Crusade captain enforcing the destruction order stops you. The order says 'materials employed in black art'. The notebook describes how the enchantment was built; it has never been used to cast one.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Argue that 'employed' means use, not record (CHA · Persuasion, DC 13).

**`failText`**

> *Original:* He detains the notebook for twenty-four hours pending council review. The Fighter waits.
>
> *Revised:* He holds the notebook for twenty-four hours pending council review. You wait.


### `jrs04_act3`

**`desc`**

> *Original:* Venice archive district. A Venetian factor wants to purchase the notebook for a Levantine collector with genuine scholarly interest. Insight DC 12: the scholarly interest deserves the correct answer — the archive provides access to researchers without transferring custody to a private collection where the destruction order's status remains unresolved.
>
> *Revised:* In the Venice archive district, a factor offers to buy the notebook for a Levantine collector whose interest is real and scholarly. He deserves the true answer: the archive gives researchers access, and a private collection would leave the destruction order unresolved.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Give the factor the answer his client's interest deserves (WIS · Insight, DC 12).


### `jrs04_act4`

**`desc`**

> *Original:* Venice harbor road. A Dominican friar carries a Papal letter authorizing him to collect 'materials related to black magic.' He is polite and believes he is performing a service. Deception DC 13: the notebook is an architectural record of method — not a spellbook or active instrument. His authorization cannot logically cover a technical manual without also covering every alchemical notebook in Venice.
>
> *Revised:* On the Venice harbor road a Dominican friar shows you a papal letter: he may collect 'materials related to black magic'. He is polite and sure he is doing good. If his letter covers a technical record of method, it covers every alchemist's notebook in Venice.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Present the notebook as a manual, not a spellbook (CHA · Deception, DC 13).


### `jrs04_act5`

**`desc`**

> *Original:* Weimar archive. Sweelinck reads the architectural diagrams. He reads the harmonic sequence tables. He looks at the destruction order on the cover and begins to remove the wax seal. Investigation DC 11: stop him — the order is the central evidence of the notebook's survival and belongs with the record.
>
> *Revised:* Sweelinck reads the diagrams in Weimar, then the tables of harmonic sequences. He turns to the destruction order on the cover and starts to lift its wax seal. That order is the proof the notebook survived.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Stop him before the order comes off (WIS · Insight, DC 11).


### `jrs05_act1`

**`desc`**

> *Original:* Jerusalem inner quarter. Erminia hands the Fighter Godfrey's estate grant and says: 'He does not know what I look like without armor or wool.' Insight DC 11: the identity problem is not the document's — it is hers. The garrison commander has seen Clorinda's silver armor but not Erminia.
>
> *Revised:* Erminia gives you Godfrey's estate grant in Jerusalem's inner quarter and says, 'He does not know what I look like without armor or wool.' The garrison commander has seen Clorinda's silver armor. He has never seen Erminia.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* See that the problem is her face, not the document (WIS · Insight, DC 11).


### `jrs05_act2`

**`desc`**

> *Original:* Garrison commander's office. He has a report: Clorinda's silver armor was seen moving through the Christian camp at night. He suspects espionage. Persuasion DC 12: she borrowed the armor to heal Tancred, not gather intelligence; she was lost when the patrol chased her; she found the shepherds. Godfrey's grant was issued on the basis of the full account.
>
> *Revised:* The garrison commander has a report on his desk: Clorinda's silver armor, seen moving through the Christian camp at night. He thinks it was a spy. It was Erminia, in borrowed armor, going to heal Tancred; the patrol chased her, she was lost, and the shepherds found her. Godfrey issued the grant knowing all of it.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Walk the commander through what happened that night (CHA · Persuasion, DC 12).

**`failText`**

> *Original:* He forwards the armor question to a Crusade security assessment. The file is open pending review. Delay.
>
> *Revised:* He sends the armor question to a Crusade security assessment. The file stays open while it is reviewed.


### `jrs05_act3`

**`desc`**

> *Original:* Land registry desk. A records clerk: Erminia's father was a Saracen vassal ruler; estates held by Saracen rulers are subject to administrative review before any grant to Saracen-lineage heirs can be finalized. History DC 12: Godfrey's grant is not a succession instrument — it is a new-administration grant to a specific named person based on her current Christian ally status.
>
> *Revised:* The land registry clerk has found Erminia's father: a Saracen vassal ruler. Estates once held by Saracen rulers go to administrative review before any grant to their heirs. But Godfrey's grant is not an inheritance. It is a new grant to a named person, for what she is now.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show the clerk what kind of grant this is (INT · History, DC 12).

**`failText`**

> *Original:* The clerk files a request for legal opinion. Two weeks.
>
> *Revised:* The clerk files a request for a legal opinion. It will take two weeks.


### `jrs05_act4`

**`desc`**

> *Original:* Road north from Jerusalem — a ford running high from spring snowmelt. The estate grant is parchment; Godfrey's seal is wax. The document cannot get wet. Athletics DC 11: knee-deep, fast current, loose gravel footing, document held above head.
>
> *Revised:* North of Jerusalem the ford runs high and brown with spring snowmelt, over loose gravel, knee-deep. The grant is parchment and Godfrey's seal is wax.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Cross with the grant held above your head (STR · Athletics, DC 11).


### `jrs05_act5`

**`desc`**

> *Original:* Weimar archive. Sweelinck reads the grant. He reads the garrison commander's identity verification notation. He says: 'She was a shepherd for how long?' Religion DC 11: the grant references Erminia's father's tomb — under pilgrimage access provisions, tomb access is a separate legal category from property inheritance. Note this before he closes the file.
>
> *Revised:* Sweelinck reads the grant, then the garrison commander's note confirming who Erminia is. 'She was a shepherd for how long?' The grant also mentions her father's tomb, and under the pilgrimage provisions, access to a tomb is not the same as inheriting land.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Point out the tomb provision before he closes the file (WIS · Insight, DC 11).


### `jrs06_act1`

**`desc`**

> *Original:* Damascus. Armida stands at the window of the house she will not see again. The declaration is on the table — she has already written it. Her stylus is in her hand and she is not moving. Persuasion DC 13: give her the specific distinction — signing opens the process of claiming her Damascus properties under Christian protection, not surrendering them.
>
> *Revised:* Armida stands at the window of a Damascus house she will not see again. Her declaration is already written on the table, and the stylus is in her hand, not moving. Signing does not give up her Damascus properties. It starts the process of claiming them under Christian protection.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Give her that distinction (CHA · Persuasion, DC 13).


### `jrs06_act2`

**`desc`**

> *Original:* Damascus city gate. A civil official has a contested-property flag on outbound documents naming those estates — his interpretation is that a conversion declaration affecting property rights is a property document. Insight DC 12: a personal religious status declaration is not a property document; it precedes property decisions and is independent of them.
>
> *Revised:* At the Damascus city gate a civil official has flagged every outbound document that names those estates. To him, a conversion that touches property is a property document. A declaration of personal religious status comes before any property decision and does not depend on one.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show him what kind of document it is (WIS · Insight, DC 12).


### `jrs06_act3`

**`desc`**

> *Original:* Constantinople Byzantine ecclesiastical administration. The official wants a Bishop's countersignature before ratifying Christian protection for a converted sorceress. Persuasion DC 12: Rinaldo's countersignature under field authority is sufficient — the same authority as all other legal instruments of the campaign; requiring episcopal co-signature retroactively would invalidate them all.
>
> *Revised:* The Byzantine ecclesiastical office in Constantinople wants a bishop's countersignature before it ratifies protection for a converted sorceress. Rinaldo countersigned under field authority, as he signed every other legal instrument of the campaign. If his signature needs a bishop now, all of them do.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Defend Rinaldo's field authority (CHA · Persuasion, DC 12).

**`failText`**

> *Original:* He writes a letter requesting episcopal review. The declaration is valid but with a conditional notation. Delay.
>
> *Revised:* He writes to request episcopal review. The declaration stands, with a conditional notation that will follow it.


### `jrs06_act4`

**`desc`**

> *Original:* Road junction north of Constantinople. A Dominican agent on horseback with Papal instructions to divert the declaration to Rome as a diplomatic precedent. Deception DC 13: it is a private status document — one woman's legal status, not an international precedent. Rome may make a formal archival request if they want a copy.
>
> *Revised:* At a road junction north of Constantinople, a Dominican on horseback carries papal instructions to send the declaration to Rome as a diplomatic precedent. It is one woman's legal status, not a precedent. If Rome wants a copy, it can make a formal archival request.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Make the declaration sound as small as it is (CHA · Deception, DC 13).


### `jrs06_act5`

**`desc`**

> *Original:* Weimar archive. Sweelinck reads both copies. He looks at the damascene rose impression in the wax — she designed her own seal. He reads the Damascus property attachment. Investigation DC 11: standard conversion categories don't fit; she came as a weapon and declared as herself — the archive needs the category that holds both before and after.
>
> *Revised:* Sweelinck reads both copies in Weimar. He looks at the damascene rose pressed into the wax; she designed her own seal. The standard conversion categories do not fit someone who came as a weapon and declared as herself.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help him find a category that holds her before and after (WIS · Insight, DC 11).


### `jrs07_act1`

**`desc`**

> *Original:* Pilgrim hospice back room. The courier has a crossbow bolt wound and beginning fever. He cannot give you the ship departure time, recipient name, or routing instructions. He holds an oiled leather cylinder — Godfrey's eagle seal — and pushes it toward the Fighter. Insight DC 11: the commission is to carry the letter to Rome before the sailing window closes, not to understand it.
>
> *Revised:* The courier in the hospice back room has a crossbow bolt wound and the beginning of a fever. He cannot tell you the ship, the recipient or the route. He pushes an oiled leather cylinder across the blanket: Godfrey's eagle seal. What he needs is for it to reach Rome before the sailing window closes. Understanding it can wait.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Take the commission without asking what he cannot answer (WIS · Insight, DC 11).


### `jrs07_act2`

**`desc`**

> *Original:* PKR harbor road. Raymond of Toulouse's agent is waiting. He wants to delay you thirty minutes with a false countersignature requirement — long enough for Raymond's own dispatch to be loaded first. Persuasion DC 12: Godfrey's dispatches carry command authority by unanimous election; the blank receipt is a delay mechanism, not a procedural requirement.
>
> *Revised:* Raymond of Toulouse's agent is waiting on the harbor road with a blank receipt and a countersignature requirement that does not exist. Thirty minutes is all he needs for Raymond's own dispatch to sail first. Godfrey's dispatches carry command authority by unanimous election.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Refuse the false requirement and keep moving (CHA · Persuasion, DC 12).


### `jrs07_act3`

**`desc`**

> *Original:* Vatican archive intake, Rome. The records official wants to file under 'Crusade Administration — General Dispatches' — an uncatalogued section effectively burying it. History DC 12: a commander's dispatch describing the conclusion of a Papal-sanctioned campaign is a primary command document with its own canon law category.
>
> *Revised:* The records official at the Vatican archive intake reaches for the shelf marked 'Crusade Administration — General Dispatches', an uncatalogued section where documents go to be forgotten. A commander's dispatch on the end of a papally sanctioned campaign has its own category in canon law.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Name the canon-law category (INT · History, DC 12).


### `jrs07_act4`

**`desc`**

> *Original:* Alpine pass north of Rome. A single bridge over the runoff channel — twelve feet, wet planks, slick rope rail, fast channel eight feet below. The oiled leather cylinder must not be submerged. Athletics DC 13: cross with the cylinder held inside your cloak, one hand on the rope rail, weight distributed carefully.
>
> *Revised:* In the Alpine pass north of Rome, one bridge crosses the runoff channel: twelve feet of wet planks, a slick rope rail, and fast water eight feet below. The cylinder must not go under.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Cross with the cylinder inside your cloak and one hand on the rail (STR · Athletics, DC 13).


### `jrs07_act5`

**`desc`**

> *Original:* Weimar archive. Sweelinck reads the dispatch. He reads the Crusade seal on both ends. He notices a hairline crack across the eagle's wing on the right-side seal. 'This crack — is it new?' Perception DC 11: the crack is from the Alpine crossing; the seal was intact in Jerusalem; the letter was not opened.
>
> *Revised:* Sweelinck reads the dispatch in Weimar, then the seals on both ends. A hairline crack runs across the eagle's wing on the right-hand seal. 'This crack — is it new?'

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Remember where the crack happened, and say so (WIS · Perception, DC 11).

## Appendix K — eleventh pass, original and revised

Every field the `lis01`–`lis07` pack wrote, in pack order. Fields not listed were left as written.


### `lis01_act1`

**`desc`**

> *Original:* Lisbon Copyist's Quarter. Afonso the copyist explains the authentication chain for a water-stained quire in Camões's own hand — pages 12–17 bear a crystallized tideline at the exact height the sea reached the night he swam ashore holding the manuscript above his head. Insight DC 12: understand the specific phrase — 'the salt on the binding' — that only Father Bento's memory of the original dedication letter can confirm.
>
> *Revised:* The proof is a stain. In the Copyist's Quarter, Afonso unwraps a quire in Camões's own hand: pages 12 to 17 carry a crust of salt at the exact height the sea reached the night he swam ashore holding the poem above his head. Only Father Bento, who read the original dedication letter, can confirm one phrase in it: 'the salt on the binding'.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Catch the phrase that only Father Bento can confirm (WIS · Insight, DC 12).

**`passText`**

> *Original:* You hear the specific phrase before he says it. You move for [node code] immediately.
>
> *Revised:* You hear the phrase before he says it, and you are on the road to the mountain monastery before he has finished.


### `lis01_act2`

**`desc`**

> *Original:* Mountain road to Father Bento's villa. A Venetian buyer's agent intercepts and demands the quire for 'independent transport.' Persuasion DC 13: breaking chain of custody destroys the authentication value he claims to protect — without Bento's memory of the original dedication letter confirmed in sequence, the tideline cannot be authenticated.
>
> *Revised:* On the mountain road to Father Bento, a Venetian buyer's agent rides up and asks for the quire, for 'independent transport'. Without Bento's memory confirmed in sequence, the tideline cannot be authenticated, and the quire is worth nothing to anyone, his employer included.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show him that breaking the chain ruins what he wants (CHA · Persuasion, DC 13).


### `lis01_act3`

**`desc`**

> *Original:* Mountain monastery. Bento's dedication letter has been mistakenly sent to the scriptorium; the prior will not release documents without the abbot's seal. Persuasion DC 14: the rule does not apply to property received in error — the letter is not the monastery's document. Combat 2× monastery porters AC 12 HP 16 if failed.
>
> *Revised:* Bento's dedication letter was sent to the monastery scriptorium by mistake, and the prior releases nothing without the abbot's seal. But the letter is not the monastery's document. It only arrived there.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Argue that the rule does not cover property received in error (CHA · Persuasion, DC 14).

**`failText`**

> *Original:* Combat: two porters, AC 12, HP 16. The letter is released afterward — they were defending procedure, not the document.
>
> *Revised:* Two porters plant themselves in front of the scriptorium door. It takes the prior an hour to decide they are defending a rule, not the letter, and then he releases it.


### `lis01_act4`

**`desc`**

> *Original:* Mountain road back to the city — partially blocked by mudslide. Alternate path is passable but slow. Athletics DC 13: reach the notary before vespers.
>
> *Revised:* A mudslide has half-buried the mountain road back to the city. The other path is open but slow, and the notary closes at vespers.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Take the long path fast enough to beat vespers (STR · Athletics, DC 13).


### `lis01_act5`

**`desc`**

> *Original:* Weimar archive. The notary has closed the intake register for the day. His assistant Luca recognizes the quire. Insight DC 12: the reframing that gives Caspar professional cover — re-registration of prior property, not a new submission.
>
> *Revised:* Caspar the notary has closed his intake register for the day, and he does not reopen it for new submissions. His assistant Luca recognizes the quire. It is not new: it is old property coming back to be registered again.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Give Caspar the reframing that lets him reopen without breaking his rule (WIS · Insight, DC 12).


### `lis02_act1`

**`desc`**

> *Original:* Melinda, East Africa. Ahmed ibn Yusuf's manuscript — a bound record of African traditional knowledge of the Cape spirit, predating the Portuguese fleet's first passage. Frei António gives you the manuscript and explains: a Tangier agent has been in the trading district for three weeks. WIS DC 12: the agent is following the manuscript, not the friar.
>
> *Revised:* In Melinde, on the East African coast, Frei António hands you Ahmed ibn Yusuf's manuscript: the coast's own knowledge of the spirit of the Cape, written down before the Portuguese fleet ever passed it. A Tangier agent has been in the trading district for three weeks. He has never once approached the friar.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Watch the agent before you leave (WIS · Perception, DC 12).


### `lis02_act2`

**`desc`**

> *Original:* Lisbon harbor. A Portuguese harbor official — Sebastião — wants to log the manuscript's subject entry before it leaves the port. He is considering 'indigenous spirit tradition — maritime implications.' Persuasion DC 12: it is cultural correspondence, not intelligence — 'cultural correspondence, traditional coastal knowledge, Melinda court series.'
>
> *Revised:* Sebastião, a harbor official in Lisbon, wants a subject entry before the manuscript leaves port, and his pen is hovering over 'indigenous spirit tradition — maritime implications'. That line would reach the maritime court before the ship does. There is a truer one: cultural correspondence.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Give Sebastião the right words for his ledger (CHA · Persuasion, DC 12).


### `lis02_act3`

**`desc`**

> *Original:* On the ship. The factor Luís presses about the package's contents — he will mention it to a colleague at the Lisbon dock if not satisfied, creating a gap in the chain of custody. Persuasion DC 13: describe Ahmed's work as what it preserves, not what it claims.
>
> *Revised:* On board, the factor Luís keeps asking what is in the package. If he is not satisfied he will mention it to a colleague on the Lisbon dock, and that mention is a gap in the chain of custody.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Describe Ahmed's work by what it preserves, not what it claims (CHA · Persuasion, DC 13).


### `lis02_act4`

**`desc`**

> *Original:* Lisbon harbor arrival. Maritime court officials board looking for the manuscript. Combat 2× officials AC 12 HP 18 if they invoke detention provisions — the seal must remain intact as the only evidence the chain of custody was never broken.
>
> *Revised:* Maritime court officials come up the gangway as the ship docks in Lisbon, looking for the manuscript and ready to invoke detention. The seal must stay whole: it is the only proof the chain of custody never broke.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Keep the sealed manuscript out of the officials' hands (STR · Athletics, DC 13).

**`passText`**

> *Original:* Both officials are down. The seal is intact. You reach Lisbon at first light.
>
> *Revised:* Both officials are down. The seal is intact. You are off the quay by first light.

**`failText`**

> *Original:* They invoke a maritime compact provision. The manuscript is held overnight. You are present at the release the following morning — they found no grounds to seize. One day lost.
>
> *Revised:* They invoke a maritime compact provision and hold the manuscript overnight. You are there when it is released the next morning, because they found no grounds to keep it. A day is lost.


### `lis02_act5`

**`desc`**

> *Original:* Weimar archive. Frei Tomás at the humanist intake desk. The archive receives Ahmed ibn Yusuf's manuscript — the African traditional knowledge of the Cape spirit, predating the Portuguese fleet. WIS DC 11: name each hand the manuscript passed through from Ahmed's study to this desk.
>
> *Revised:* Frei Tomás at the humanist intake desk receives Ahmed ibn Yusuf's manuscript. Before he writes, he wants every hand it passed through, from Ahmed's study to this desk.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Name each hand in the chain, in order (WIS · Insight, DC 11).


### `lis03_act1`

**`desc`**

> *Original:* Mountain monastery, Sintra Hills. Dying Brother Sebastião wants the quire of the Old Man of Restelo's complete speech — written by one private monk, held for forty-five years, never in any official chronicle — filed at the royal chronicle commission. WIS DC 11: the commission would file it as an appendix subordinated to the official account; the humanist archive preserves it independently.
>
> *Revised:* Brother Sebastião is dying in the monastery in the Sintra hills, and he wants one thing filed. It is the complete speech of the Old Man of Restelo, written down by one monk and kept for forty-five years, never in any official chronicle. He asks for the royal chronicle commission, which would make it an appendix to the official account.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* See why the speech belongs in the humanist archive instead (WIS · Insight, DC 11).


### `lis03_act2`

**`desc`**

> *Original:* Monastery gate. A royal herald has an order for 'documents of historical interest' from the monastery. Persuasion DC 12: a private monk's private copy of a private citizen's speech is not a crown document — it is intellectual property of the monk's estate, designated by his authorization to the humanist archive.
>
> *Revised:* A royal herald at the monastery gate holds an order for 'documents of historical interest'. A private monk's copy of a private citizen's speech is not a crown document. It belongs to the monk's estate, and he has named the humanist archive.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show the herald whose property the quire is (CHA · Persuasion, DC 12).


### `lis03_act3`

**`desc`**

> *Original:* Lisbon, approach to the archive. A chronicle commission official offers appendix filing — broad visibility but subordinated to the official account's toleration of the dissent. WIS DC 12: an appendix changes the document from dissent itself into a qualification of the official account.
>
> *Revised:* Outside the Lisbon archive, a chronicle commission official offers an appendix: wide visibility, filed under the official account. An appendix would turn the dissent into a footnote to what it dissented from.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* See what an appendix would make of the speech (WIS · Insight, DC 12).


### `lis03_act4`

**`desc`**

> *Original:* Flooded river ford — twenty pages of Brother Sebastião's handwriting, ink cannot get wet. Athletics DC 11: steady crossing, dry route.
>
> *Revised:* The ford is in flood, and the quire is twenty pages of Brother Sebastião's handwriting in ink that runs.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Find a steady, dry way across (STR · Athletics, DC 11).


### `lis03_act5`

**`desc`**

> *Original:* Weimar archive. Sweelinck reads the speech. Investigation DC 11: confirm no existing category covers public speech at an official gathering officially not admitted — not suppressed, simply not recorded.
>
> *Revised:* Sweelinck reads the speech in Weimar. It was made in public at an official gathering and heard by thousands. Nobody suppressed it; nobody ever wrote it into the record.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Confirm that no existing category covers a speech nobody recorded (WIS · Insight, DC 11).


### `lis04_act1`

**`desc`**

> *Original:* Lisbon Copyist's Quarter. A notary's estate is being settled — the executor is selling historical materials as curiosities. A folded parchment marked 'Portugal, 14th century, marriage documentation, royal adjacent.' History DC 11: three men were ordered to execute Inês de Castro; if Pedro's marriage to her was legally valid, their act was regicide, not execution. The executor does not know what he is selling.
>
> *Revised:* In the Copyist's Quarter a notary's executor is selling the estate's papers as curiosities. One folded parchment is labelled 'Portugal, 14th century, marriage documentation, royal adjacent.' If Pedro's marriage to Inês de Castro was valid, the three men who killed her committed regicide, not an execution. The executor does not know what he is selling.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Recognize what the parchment proves (INT · History, DC 11).


### `lis04_act2`

**`desc`**

> *Original:* CVP street. Two men watching the estate. They follow you. One speaks: he represents interests that preferred a particular reading of the 14th century. Persuasion DC 12: destroying it doesn't erase the marriage — it leaves the classification permanently uncertain; a definitive answer either way is more useful to posterity than sustained ambiguity.
>
> *Revised:* Two men have been watching the estate sale, and now they are following you down the street. One says he represents interests that prefer a certain reading of the fourteenth century. Destroying the parchment will not undo the marriage. It will only leave the question open for ever.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Persuade them a definite answer serves them better than doubt (CHA · Persuasion, DC 12).


### `lis04_act3`

**`desc`**

> *Original:* Rome, Vatican archive approach. A canon law scholar wants a brief loan of the attestation for an active Curia precedent case. Insight DC 12: active use in one proceeding consumes its primary evidential status; filed at a neutral archive it is available to any future case including ones not yet foreseeable.
>
> *Revised:* On the approach to the Vatican archive, a canon lawyer asks to borrow the attestation for a case before the Curia. Used as evidence in one proceeding, it stops being primary evidence for any other. Filed in a neutral archive, it serves every case to come.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show him why filing serves him better than a loan (WIS · Insight, DC 12).

**`failText`**

> *Original:* He follows you into the archive vestibule arguing the urgency. The archivist has to manage the entry.
>
> *Revised:* He follows you into the archive vestibule, arguing urgency, until the archivist has to take the entry out of his hands.


### `lis04_act4`

**`desc`**

> *Original:* Alpine pass north of Rome — frozen stone footbridge, twelve glazed steps, guide rope, ten-foot footbridge over a frozen trickle. The parchment must arrive dry and unfolded. Athletics DC 11: weight on the guide rope, heels down, hands steady.
>
> *Revised:* North of Rome the Alpine path drops down twelve stone steps glazed with ice, with a guide rope, to a ten-foot footbridge over a frozen trickle. The parchment must arrive dry and unfolded.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Go down with your weight on the rope and your hands steady (STR · Athletics, DC 11).


### `lis04_act5`

**`desc`**

> *Original:* Weimar archive. Sweelinck reads the attestation. He reads the reverse line: 'Quod Deus conjunxit.' 'Someone knew this might matter.' Perception DC 11: verify the three witness signatures and notary stamp are in the same ink age as the date notation — not added afterward.
>
> *Revised:* Sweelinck reads the attestation in Weimar, then turns it over. On the back: 'Quod Deus conjunxit.' 'Someone knew this might matter.' The three witness signatures and the notary's stamp must be no younger than the date.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Check that the signatures and stamp share the date's ink (WIS · Perception, DC 11).


### `lis05_act1`

**`desc`**

> *Original:* Lisbon Humanist Archive. Historian Fernão has the sealed folio — three months of Pacheco's dictated sessions, ending with his thumb-mark because his writing hand won't close properly. Fernão wants to file through the royal chronicle commission first. Insight DC 11: the commission that abandoned Pacheco would hold editorial authority over the testimony's access.
>
> *Revised:* The folio is sealed with a thumb-mark because Pacheco's writing hand would no longer close. At the Lisbon Humanist Archive, the historian Fernão holds three months of his dictated sessions. Fernão wants to file through the royal chronicle commission first, the same commission that abandoned Pacheco.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show Fernão what the commission would do with the testimony (WIS · Insight, DC 11).


### `lis05_act2`

**`desc`**

> *Original:* [node code] gate. A crown secretary wants review before archival deposit. His authorization covers standard testimonies. Persuasion DC 12: sealed by the deponent's explicit condition — breaking the seal voids the commission's terms; his authorization cannot cover testimonies with sealed-by-deponent conditions.
>
> *Revised:* At the archive gate a crown secretary wants to review the testimony before it is deposited. His authority covers standard testimonies. This one is sealed on the deponent's own condition, and breaking that seal voids the terms Pacheco set.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Point him to the condition on the cover (CHA · Persuasion, DC 12).


### `lis05_act3`

**`desc`**

> *Original:* Venice archive district. A Venetian merchant consortium factor wants to acquire Pacheco's testimony for a trade claim against the Portuguese crown. Insight DC 12: private acquisition makes it one party's instrument; filed at a neutral archive it is available to any proceeding including theirs.
>
> *Revised:* In the Venice archive district a merchant consortium's factor wants to buy Pacheco's testimony for a trade claim against the Portuguese crown. Bought, it is one party's weapon. Filed in a neutral archive, it is available to every proceeding, theirs included.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show the factor that open access serves his claim too (WIS · Insight, DC 12).


### `lis05_act4`

**`desc`**

> *Original:* Wet weather north of the Alps — a wayside hostel, the only heat from a fireplace. The wax seal cannot soften. Athletics DC 11: sleep in the cold corner of the hostel with the sealed folio between you and the wall.
>
> *Revised:* North of the Alps it rains for a week. The only warmth in the wayside hostel is its fireplace, and the folio's wax seal must not soften.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Spend the night in the cold corner with the folio against the wall (STR · Athletics, DC 11).

**`failText`**

> *Original:* The seal softens slightly overnight. It rehardened in a different impression — the eagle-device is now partially obscured. Sweelinck will note it as a minor provenance deviation.
>
> *Revised:* The seal softens a little overnight and hardens again in a new shape; the eagle device is half obscured. Sweelinck will record it as a minor provenance deviation.


### `lis05_act5`

**`desc`**

> *Original:* Weimar archive. Sweelinck breaks the seal according to Pacheco's instruction — this is the designated unsealing location. He reads forty minutes of session sheets. The thumb-marks. He says: 'Seven engagements. A hundred men. Seven assembled armies. Then an almshouse.' Investigation DC 11: a category that names the gap between commission performed and recognition never paid.
>
> *Revised:* Pacheco named Weimar as the place to break the seal, and Sweelinck does. He reads forty minutes of session sheets, each ending in a thumb-mark. 'Seven engagements, a hundred men, seven assembled armies. Then an almshouse.'

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help him name the gap between service done and recognition never paid (WIS · Insight, DC 11).


### `lis06_act1`

**`desc`**

> *Original:* Melinda Scholar's Court. Frei António gives you the codex — Monsaide's three-session letter in Arabic with Latin translation, knotted circles at each session end. A Tangier agent has been in the Melinda trading district for three weeks and has not approached the friar directly. Insight DC 11: the agent is following the codex, not the friar — watch before leaving.
>
> *Revised:* Frei António gives you the codex in the Melinde scholars' court: Monsaide's letter in three sessions, Arabic with a Latin translation, and a knotted circle drawn at the end of each. A Tangier agent has been in the trading district for three weeks and has never approached the friar.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Watch the agent before you leave (WIS · Insight, DC 11).


### `lis06_act2`

**`desc`**

> *Original:* Melinda harbor. The Tangier agent intercepts. He claims the letter names family business arrangements — private commercial information. Persuasion DC 12: the business arrangements are context for Monsaide's moral decision, not its subject; a conscience-letter is not suppressed by commercial privacy interests in its contextual details.
>
> *Revised:* The Tangier agent stops you on the Melinde waterfront. He says the letter names family business arrangements, which are private commercial matters. The business is only the background to Monsaide's choice. It is not what the letter is about.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Argue conscience over commerce (CHA · Persuasion, DC 12).


### `lis06_act3`

**`desc`**

> *Original:* Constantinople trade administration. A Byzantine official wants to classify the codex under commercial intelligence — the named Moorish merchants have ongoing arrangements in his district. Insight DC 12: commercial names embedded in a moral testimony are context; classifying under trade records permanently misclassifies the letter's subject.
>
> *Revised:* A Byzantine trade official in Constantinople wants to file the codex as commercial intelligence, because the Moorish merchants it names still trade in his district. Filed as a trade record, the letter would be misclassified for good.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show the official the merchants' names are only context (WIS · Insight, DC 12).


### `lis06_act4`

**`desc`**

> *Original:* River crossing north of Constantinople, slow ferry, tight ship connection — the codex cannot cross by any route involving wading. Athletics DC 11: hold the right pace, know the exact path from the landing to the port.
>
> *Revised:* North of Constantinople there is only a slow ferry over the river, and the ship will not wait. The codex cannot go by any route that means wading.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Keep the pace and know the road from the landing to the port (STR · Athletics, DC 11).


### `lis06_act5`

**`desc`**

> *Original:* Weimar archive. Sweelinck reads all three sessions. He says: 'He did not convert. He did not change sides. He made a specific calculation about what his assistance would prevent.' Investigation DC 11: no category covers the act that was neither conversion nor treason but a named moral calculation.
>
> *Revised:* Sweelinck reads all three sessions in Weimar. 'He did not convert. He did not change sides. He made a specific calculation about what his help would prevent.' The archive has categories for conversion and for treason, and this was neither.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Help him name what Monsaide did (WIS · Insight, DC 11).


### `lis07_act1`

**`desc`**

> *Original:* Lisbon Humanist Archive. Survivor Carlos Ferreira has the sealed deposition but a maritime holding order prevents filing — 'evidence pending hearing' for an inquiry the commission will never actually conduct. Persuasion DC 12: a holding order for a proceeding that will never occur is void on its own terms.
>
> *Revised:* Carlos Ferreira survived the Cape, and the sea has not finished with his deposition. At the Lisbon Humanist Archive a maritime holding order blocks it as 'evidence pending hearing' for an inquiry the commission will never hold. An order for a proceeding that will never happen voids itself.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Show the clerk the order defeats itself (CHA · Persuasion, DC 12).


### `lis07_act2`

**`desc`**

> *Original:* [node code] gate. A maritime court official reads the holding order as covering all documentation from the Cape inquiry — an expansion beyond the order's actual language. Insight DC 12: his expanded reading would need a separate order; he does not yet have it and cannot act on what he does not have.
>
> *Revised:* At the archive gate a maritime court official reads the holding order as covering everything from the Cape inquiry. The order does not say that. To act on his reading he would need a new order, and he does not have one yet.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Hold him to the order's actual words (WIS · Insight, DC 12).


### `lis07_act3`

**`desc`**

> *Original:* Constantinople Portuguese trade office. A trade representative wants the deposition routed through the royal archive for controlled access — it documents that Adamastor's prophecy was accurate. Persuasion DC 12: the archive does not adjudicate the prophecy's accuracy; routing to a controlled archive is directing suppression through institutional channels.
>
> *Revised:* At the Portuguese trade office in Constantinople, a representative wants the deposition sent to the royal archive under controlled access. The reason is plain: it shows Adamastor's prophecy came true. The archive does not rule on prophecies, and controlled access is suppression by another route.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Hold to the archive's neutrality (CHA · Persuasion, DC 12).


### `lis07_act4`

**`desc`**

> *Original:* Mountain terrain north of Constantinople — forty feet of loose shale on the path's steep left descent. The sealed parchment deposition cannot be cracked against stone. Athletics DC 12: controlled steps, back flat against the hill if needed, pack held against the body.
>
> *Revised:* North of Constantinople the path drops steeply over forty feet of loose shale. The sealed parchment cannot be knocked against stone.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Take the descent slowly with the pack held to your body (STR · Athletics, DC 12).


### `lis07_act5`

**`desc`**

> *Original:* Weimar archive. Sweelinck reads the deposition and finds a hairline repair at the fold edge — the wax was opened and re-pressed. Perception DC 11: the re-pressing is shallow, consistent with a brief opening at the maritime court's office before the wax cooled.
>
> *Revised:* Sweelinck finds a hairline repair at the fold edge of the deposition: the wax was opened and pressed shut again. The second impression is shallow, as if it was pressed before the wax had cooled.

**`hint`**

> *Original:* *(absent)*
>
> *Revised:* Read the re-pressing: when, and where (WIS · Perception, DC 11).


## Appendix L — eighteenth pass, ADA-03 to 09 written from their seeds

Each seed carried a place in `desc`, the generic *"The document reaches its destination."* /
*"The document continues with complications."* in `passText` and `failText`, and no `hint`. The
originals are given once per quest; the four revised fields follow.

### `ada03_act1`

> *Original `desc`:* Grigor Bagratouni's workshop, Erzincan.

> *Revised `desc`:* Grigor Bagratouni's workshop in Erzincan smells of horn glue and sawn yew. Pinned over his bench is a drawing of the bow from the Rama story, the one that gods and a hall full of kings could not string, and that a young prince strung and snapped in front of the whole court. Grigor has spent a winter on its arithmetic. The treatise is bound for the archive at Weimar, by way of a librarian in Trebizond whose reading he wants on record. Before he hands it over, he wants to know whether you see what he is claiming.
>
> *Revised `hint`:* Work out what Grigor's figures prove about the bow (INT · Investigation, DC 12).
>
> *Revised `passText`:* "It was built never to be strung," you say. "The real test was who would break it." Grigor laughs once, signs the last page as its first witness, and wraps the treatise in oilcloth.
>
> *Revised `failText`:* He gives you the treatise without the explanation. "The librarian will understand it," he says, in the voice of a man who doubts that you will. He signs the last page anyway.


### `ada03_act2`

> *Original `desc`:* Zigana pass, Pontine Alps.

> *Revised `desc`:* The road from Erzincan to the sea climbs through the Zigana pass, and today the pass is inside a cloud. Your muleteer stops where the track forks. Someone has kicked over the cairn that marks the way down, and one of the two branches ends at a drop he will not name.
>
> *Revised `hint`:* Read the ground and choose the true branch down to Trebizond (WIS · Survival, DC 12).
>
> *Revised `passText`:* The true path is the one a century of mules has worn into a groove. By dusk you can smell the sea, and the treatise is dry under its oilcloth.
>
> *Revised `failText`:* You take the wrong branch and lose half a day climbing back to the fork. When you reach Trebizond the gates are closing, and a Genoese factor has already heard that a document is coming down from the pass.


### `ada03_act3`

> *Original `desc`:* Harbor caravanserai, Trebizond.

> *Revised `desc`:* At the harbor caravanserai a Genoese factor examines everything that comes down from the pass, and he has been waiting for you. He has read enough of the first page to find the word 'draw-weight'. In Genoa, a man who knows how to build a stronger bow is worth a ship, and the factor would like to know why this treatise is going to an archive and not to the arsenal.
>
> *Revised `hint`:* Convince the factor the treatise is about a story, not an arsenal (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* He reads two more pages, finds a god where he expected a crossbow, and loses interest. Out of habit he writes his examination on the back of the last page, and so becomes the second witness.
>
> *Revised `failText`:* He copies the figures out before he hands it back, slowly, while you watch. The treatise goes on whole, and a page of Grigor's arithmetic is on a ship to Genoa.


### `ada03_act4`

> *Original `desc`:* Scholar quarter, Trebizond.

> *Revised `desc`:* The librarian in Trebizond's scholar quarter reads the treatise in one sitting and then asks to keep it. His library holds the Persian rendering of the Rama story that Grigor worked from, and the two belong together, he says. He is not wrong. But the treatise has Weimar written on its wrapping.
>
> *Revised `hint`:* Persuade the librarian to sign the treatise and let it go on (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* He has a copy made overnight, signs the last page under the factor's note, and walks you to the harbor himself. Three names now stand on the last page.
>
> *Revised `failText`:* He keeps it a week to have it copied. When it comes back his signature is on the last page, and the margins are full of his corrections to Grigor's arithmetic, not all of them right.


### `ada03_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* The Weimar intake desk. Sweelinck turns the treatise over and reads the last page first: an engineer's signature, a factor's note of examination, a librarian's name. In the story, the prince broke the bow in front of a hall full of kings, because nobody would have believed it otherwise. Sweelinck wants to know what each of these three was willing to swear to.
>
> *Revised `hint`:* Tell Sweelinck what each witness wanted from the treatise (WIS · Insight, DC 12).
>
> *Revised `passText`:* "The engineer wanted to be right. The factor wanted a weapon. The librarian wanted it for his shelf." Sweelinck files the treatise under a new heading, Attested by Interested Parties, and says it is the most honest heading he owns.
>
> *Revised `failText`:* He files it under Engineering and closes the drawer. The three names on the last page go unremarked.


### `ada04_act1`

> *Original `desc`:* Abd al-Karim's study, Baghdad.

> *Revised `desc`:* Abd al-Karim keeps his legal opinions in a ledger, and the page he has just signed is about the Rama story: the queen who saved a king's life in battle, was promised two wishes, and held them for years until the night before the prince's coronation. In Mosul, a qadi is about to hear a case with the same shape, an old promise called due at the worst possible moment. The opinion must reach the court before the hearing, and Abd al-Karim will not say why the timing matters.
>
> *Revised `hint`:* Work out why the opinion must arrive before the hearing and not after (WIS · Insight, DC 12).
>
> *Revised `passText`:* "After the ruling it's commentary. Before, it's evidence." He tears the page cleanly out of the ledger and seals it. "The queen understood that too."
>
> *Revised `failText`:* He hands you the page with nothing written on the outside but the date of the hearing. You will learn on the road why the date matters.


### `ada04_act2`

> *Original `desc`:* Tigris checkpoint, north of Baghdad.

> *Revised `desc`:* The Jalayirid post on the Tigris road north of Baghdad holds anything sealed and bound for a court until the court sends for it. The officer would be glad to keep the opinion safe for a week. The hearing is in four days.
>
> *Revised `hint`:* Get the opinion through before the hearing is lost (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* He decides that a jurist's private letter to a colleague is not court business, and stamps it so. You reach Mosul with three days in hand.
>
> *Revised `failText`:* He keeps it two days, reads none of it, and returns it with an apology. You reach Mosul the night before the hearing, and the seal is stamped HELD in red for every clerk in the court district to see.


### `ada04_act3`

> *Original `desc`:* Qadi's court district, Mosul.

> *Revised `desc`:* In the qadi's court district in Mosul, the advocate for the other side finds you before you find the court. He is courteous, he knows whose seal that is, and he would like the opinion to arrive after the hearing. His reason sounds like ethics: an opinion delivered on the eve of judgment is an ambush.
>
> *Revised `hint`:* Answer the advocate's charge that a timed opinion is an ambush (CHA · Persuasion, DC 13).
>
> *Revised `passText`:* "The queen timed her claim too," you tell him, "and nobody said the promise was void." He has read the story. He bows and lets you pass, and you see him write something down.
>
> *Revised `failText`:* He lodges a complaint with the court clerk that the opinion was timed to ambush. It still goes in, but now it goes in with a question attached.


### `ada04_act4`

> *Original `desc`:* Court district, Mosul.

> *Revised `desc`:* The hearing is over. The qadi upheld the old promise, copied Abd al-Karim's opinion into his record, and returned the original to you for Weimar, as the jurist asked. On the steps outside, the losing merchant's steward offers you a second commission: carry the opinion back to Baghdad, so the jurist can 'reconsider his wording', for a generous fee.
>
> *Revised `hint`:* Turn the steward down without making him the archive's enemy (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* He takes the refusal the way a merchant takes a bad price: a shrug and a note in his book. The opinion goes west, as Abd al-Karim intended.
>
> *Revised `failText`:* You refuse him badly. He lets you go, but by the time you leave Mosul every caravan master on the western road has heard that you carry something his household would pay for.


### `ada04_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck holds the page up to the lamp and studies the torn edge where it left Abd al-Karim's ledger. Then he asks a question of his own: is a promise a gift or an instrument? A gift is spent when it is given. An instrument can be held, and presented whenever its holder chooses.
>
> *Revised `hint`:* Tell Sweelinck what kind of thing the queen's two wishes were (WIS · Insight, DC 12).
>
> *Revised `passText`:* "An instrument. She held it for years and presented it on the night it was worth the most." Sweelinck files the page under Instruments, between a letter of credit and a ransom note.
>
> *Revised `failText`:* He files it under Promises, Broken, which is wrong. The queen's two wishes were both kept.


### `ada05_act1`

> *Original `desc`:* Habib ibn Yusuf's study, Tabriz.

> *Revised `desc`:* Habib ibn Yusuf was secretary to a regent in Tabriz who governed for fourteen years in the name of an absent lord. Every evening the regent dictated a report of the day's business to the lord's empty chair, where a pair of the lord's slippers sat on the cushion, and Habib wrote it down. The regent is dead. The lord never came back. Habib has every report in a chest at his feet, and he has not decided whether to send them to Weimar or to the fire.
>
> *Revised `hint`:* Understand what Habib is afraid the reports will show (WIS · Insight, DC 11).
>
> *Revised `passText`:* "That he could have taken the chair any night, and didn't." Habib closes the chest. "People will call it foolishness." He hands you the key.
>
> *Revised `failText`:* He gives you the chest without a word. When you look back from the street, he is standing at the window, looking at his fireplace.


### `ada05_act2`

> *Original `desc`:* Jalayirid excise post, Tabriz–Maragha road.

> *Revised `desc`:* The Jalayirid excise post on the road from Tabriz to Maragha weighs everything that moves on wheels. Fourteen years of reports weigh as much as a bale of silk, and the clerk would like to tax them as paper for sale.
>
> *Revised `hint`:* Persuade the clerk the reports are letters, not stock (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* He reads one at random: a dispute over a mill race, reported to someone who was not there. He decides that letters nobody answered are not trade, and waves the cart on.
>
> *Revised `failText`:* He charges the full rate for paper, by weight, and writes you a receipt that will follow the chest all the way to Weimar.


### `ada05_act3`

> *Original `desc`:* Observatory inn, Maragha.

> *Revised `desc`:* At the inn below the old observatory at Maragha, an astronomer asks to see the chest. The regent opened every report with the night sky, the moon's phase and what had risen, so the absent lord could know each one was written on the night it claims. The observatory still has its tables.
>
> *Revised `hint`:* Check the reports' skies against the observatory's tables (INT · Investigation, DC 12).
>
> *Revised `passText`:* Every sky matches its date, down to an eclipse of the moon in the ninth year, written up the night it happened. Nobody wrote these reports afterwards to look loyal.
>
> *Revised `failText`:* The tables have gaps, and the astronomer can vouch for only a few of the years. The rest go on to Weimar on the regent's word alone.


### `ada05_act4`

> *Original `desc`:* Road west of Maragha.

> *Revised `desc`:* A manuscript dealer has followed you west all the way from Maragha, and he catches up with you at Weimar's gate. Fourteen years of a court's private business, written down every night, is the kind of thing he sells by the page. He names a price for the chest, and then a higher one.
>
> *Revised `hint`:* Turn the dealer away before you reach the intake desk (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* You tell him there is no scandal in the chest, only fourteen years of a man not sitting in a chair. He decides there is no profit in a regent who never misbehaved, and leaves.
>
> *Revised `failText`:* He follows you to the intake desk and leaves his card with Sweelinck, who files it.


### `ada05_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads one report from the first year and one from the last. The hand is Habib's; the voice is the regent's, the same every night: here is what I did in your name, and here is your chair, with your slippers on it, which I did not sit in. Sweelinck asks who the reports were for.
>
> *Revised `hint`:* Tell Sweelinck who the regent was really reporting to (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Himself. Saying it aloud every night is how he kept from taking the chair." Sweelinck files the chest whole, under Speech to Someone Who Could Not Answer, and leaves the lid unlocked.
>
> *Revised `failText`:* He files the chest under Administration and locks it. The reports will be kept as records of a mill race and a tax dispute.


### `ada06_act1`

> *Original `desc`:* Merchants' guild conference hall, Aleppo.

> *Revised `desc`:* The merchants' guild of Aleppo holds its winter conference in a hall that smells of cedar and arguments about pepper. Between sessions, the geometer Nasir al-Halabi presses a folio into your hands: a plan of Lanka, the demon king's island city, drawn from nothing but the report of the monkey who leapt the sea to find the captive queen. Walls, gates, the grove where she was held, and a scale. On paper it is a fortress map, and the guild's officers are watching the door.
>
> *Revised `hint`:* Carry the folio out as guild business in front of the officers (CHA · Deception, DC 12).
>
> *Revised `passText`:* You complain loudly about the price of Indian pepper and leave with the folio under a sheaf of tariff schedules. Nasir does not look up.
>
> *Revised `failText`:* A guild officer asks to see your trade paper. You show him the tariffs; he sees the corner of a city plan beneath them, says nothing, and writes something in his own book.


### `ada06_act2`

> *Original `desc`:* Homs checkpoint, Aleppo–Damascus road.

> *Revised `desc`:* At Homs, on the road from Aleppo to Damascus, the Mamluk checkpoint searches every traveler for maps. The officer unrolls the folio and finds walls, gates and a scale of distances.
>
> *Revised `hint`:* Convince the officer the city on the plan does not exist (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "Lanka," he reads, and laughs. "My grandmother told me about the monkey." He rolls the folio up himself and waves you on.
>
> *Revised `failText`:* He sends a rider ahead to the citadel at Damascus with a description of the plan. The folio stays with you. The description gets there first.


### `ada06_act3`

> *Original `desc`:* Khalid al-Yafi'i's study, Damascus madrasa.

> *Revised `desc`:* Khalid al-Yafi'i reads the folio in his madrasa study and goes pale in the right places. He is the reader Nasir addressed it to, and he is the wrong one: Khalid does not see a story's city. He sees a fortress plan with a working scale, and he thinks the amir in the citadel ought to have it before the Franks do.
>
> *Revised `hint`:* Persuade Khalid the plan belongs in an archive, not the citadel (CHA · Persuasion, DC 13).
>
> *Revised `passText`:* "Ask where the scale came from," you say, and he finds it: the length of a monkey's leap. He laughs until he has to sit down, then wraps the folio again for Weimar.
>
> *Revised `failText`:* He sends a student to the citadel with a message. By the time he understands what the scale measures, the student is gone.


### `ada06_act4`

> *Original `desc`:* Damascus madrasa gate.

> *Revised `desc`:* Two of the citadel's men are waiting at the madrasa gate. They carry an order for 'the fortress plan', and they are not interested in what the scale measures.
>
> *Revised `hint`:* Get the folio out through the gate past the citadel's men (STR · Athletics, DC 13).
>
> *Revised `passText`:* You are through the gate and into the crowd of the spice market before either man has a hand on you. The folio has not left your arm.
>
> *Revised `failText`:* They tear away the outer sheet and take it to the citadel: Nasir's covering letter, with his name on it. The plan is still yours. Nasir will have questions to answer in Aleppo.


### `ada06_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck unrolls the plan on the intake desk and weighs its corners with an inkwell and two seals. A city drawn from one report, made by a monkey running for his life across its rooftops, and still accurate enough to frighten a citadel. He asks what made the report so good.
>
> *Revised `hint`:* Tell Sweelinck why the monkey's report could be drawn (WIS · Insight, DC 12).
>
> *Revised `passText`:* "He counted the gates while the city burned behind him." Sweelinck files the plan under Reconnaissance, a heading that has been empty since he made it.
>
> *Revised `failText`:* He files it under Maps and closes the drawer. The leap that set the scale goes unrecorded.


### `ada07_act1`

> *Original `desc`:* Umar al-Nishapuri's study, Nishapur.

> *Revised `desc`:* Umar al-Nishapuri has written forty pages on one scene of the Rama story: the queen, rescued at last, walks into a fire to prove she was faithful, and the fire will not burn her. Everyone remembers the fire. Umar's argument is that it proved nothing the prince did not already know. He will release the treatise only to a carrier who sees why that sentence makes him nervous.
>
> *Revised `hint`:* Find what in the treatise Umar fears will be misused (INT · Religion, DC 12).
>
> *Revised `passText`:* "Someone will read it backwards, as proof that ordeals work." Umar nods and writes a caution on the flyleaf in red ink: Not a precedent for trial by fire.
>
> *Revised `failText`:* He gives you the treatise as it is. The flyleaf, where he meant to write something, stays blank.


### `ada07_act2`

> *Original `desc`:* Muzaffarid checkpoint, Khorasan road.

> *Revised `desc`:* On the Khorasan road, a Muzaffarid checkpoint is gathering written opinions on law for the court at Merv. The officer has a list of subjects, and 'proof' is on it.
>
> *Revised `hint`:* Convince the officer the treatise comments on a poem, not on law (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* He reads the first paragraph, finds a demon king in it, and stamps the cover Poetry.
>
> *Revised `failText`:* He copies the title and your destination into his list. Someone at court in Merv will know the treatise is coming.


### `ada07_act3`

> *Original `desc`:* Mahmud al-Marvazi's study, Merv.

> *Revised `desc`:* Mahmud al-Marvazi was once Umar's student, and he reads the treatise in his study in Merv with the face of a man finding his own arguments in someone else's hand. When he finishes, he calls the caution on the flyleaf cowardice. A fire that does not burn is a sign, he says, and a sign is a proof.
>
> *Revised `hint`:* Hear what is really behind Mahmud's objection (WIS · Insight, DC 12).
>
> *Revised `passText`:* It is not theology. The court has asked him for an opinion on a public oath, and Umar's treatise makes that opinion harder to write. He admits it, and signs the treatise as read.
>
> *Revised `failText`:* He keeps the argument going until the lamp gutters. You leave with the treatise and no idea why he cares so much.


### `ada07_act4`

> *Original `desc`:* Merv gate, Muzaffarid court official.

> *Revised `desc`:* At the Merv gate, a Muzaffarid court official asks for the treatise by name. A noblewoman of the court is to swear her innocence in public next week, and the court would welcome a learned opinion that the public test is the proof. Umar's treatise says it is not. The official would gladly accept it without the flyleaf.
>
> *Revised `hint`:* Keep the treatise whole, caution and all (CHA · Persuasion, DC 13).
>
> *Revised `passText`:* You tell him the caution is the treatise: without it, it argues nothing. He reads the red line, understands he is holding a document against his own case, and hands it back as if it were hot.
>
> *Revised `failText`:* He cuts the flyleaf out with a penknife, politely, and keeps it. The treatise goes on to Weimar. The caution stays in Merv, where the court will not read it.


### `ada07_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads the flyleaf before the first page. He has a drawer for ordeals, and the treatise has been arguing all the way from Nishapur that it does not belong there. He asks what precedent it sets, if not trial by fire.
>
> *Revised `hint`:* Tell Sweelinck what the fire actually proved (WIS · Insight, DC 12).
>
> *Revised `passText`:* "That the crowd needed to see it. The prince didn't." Sweelinck files the treatise under Proofs Made for an Audience, and after a moment moves two old trial records into the same drawer.
>
> *Revised `failText`:* He files it under Ordeals, exactly where Umar did not want it. It can be moved, he says, by someone who can say why.


### `ada08_act1`

> *Original `desc`:* Fatima al-Bursawi's study, Bursa.

> *Revised `desc`:* Fatima al-Bursawi has written about the sage's wife in the Rama story: the woman a god seduced by wearing her husband's face, and whom the husband then cursed into stillness for years. The tellers have never agreed whether she was deceived or knew. Fatima has not written a commentary. She has written a statement, in the first person, signed with the woman's own name.
>
> *Revised `hint`:* Understand why Fatima wrote it as testimony (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Commentary gets argued with. Testimony gets heard." Fatima seals the statement and writes on the outside the name of the school near the Blachernae walls where it will be read aloud.
>
> *Revised `failText`:* "Read it on the way, then," she says, and gives it to you. The school's name is on the outside. Her reason is not.


### `ada08_act2`

> *Original `desc`:* Ottoman checkpoint near Bosphorus crossing.

> *Revised `desc`:* At the Ottoman checkpoint above the Bosphorus crossing, the officer wants to know whose statement this is. The signature is a woman's name he cannot place, and a statement without a witness is not a statement.
>
> *Revised `hint`:* Give the officer an account of the signature he will accept (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "A woman from an old story," you tell him. "She has waited a long time to give it." He decides it is a poem, and poems need no witness.
>
> *Revised `failText`:* He holds it overnight while someone looks for the woman. Nobody can find her. In the morning he gives it back, and the seal has been lifted and pressed down again.


### `ada08_act3`

> *Original `desc`:* Blachernae school, Constantinople.

> *Revised `desc`:* The school near the Blachernae walls has agreed to hear the statement read, but the master, a Greek with an ink-stained beard, wants to know first which version of the story it answers. In one, she knew. In another, she was deceived. His students will ask.
>
> *Revised `hint`:* Tell the master which version the statement answers (WIS · Insight, DC 11).
>
> *Revised `passText`:* "Neither. It doesn't accept the question." The master considers this for a long moment, then has the benches carried in.
>
> *Revised `failText`:* You choose one, and the master's face tells you it was the wrong choice to make for her. He will hear the statement anyway, but now he expects a debate.


### `ada08_act4`

> *Original `desc`:* Constantinople scholar quarter.

> *Revised `desc`:* The statement is read aloud to a room of students and two visiting priests. When it ends, one of the priests stands and says that her guilt is the point of the story: there is no curse without a sin. The room waits to see whether the statement has a defender.
>
> *Revised `hint`:* Defend the statement without arguing her guilt or her innocence (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "She waited years in stillness, and when the prince came, she stood up. The story doesn't ask what she deserved. It asks who would come." The priest sits down. The master asks for a copy.
>
> *Revised `failText`:* The priest wins the room. The statement is still yours, but the master writes 'disputed' on the outside, in a hand that will follow it to Weimar.


### `ada08_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads the statement once, then the outside, where it has gathered a school's name and the remarks of a hostile room. He keeps two drawers for statements of this kind, Victims and Accused, and he asks you which one this belongs in.
>
> *Revised `hint`:* Give Sweelinck the category the statement asks for (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Neither. She is a witness in her own case." Sweelinck opens a third drawer, empty, and files the statement there by itself.
>
> *Revised `failText`:* He files it under Accused, the drawer the priest would have chosen. Nothing inside the statement says so.


### `ada09_act1`

> *Original `desc`:* Grigor Ardzruni's observatory, Caffa.

> *Revised `desc`:* In his observatory above the harbor at Caffa, Grigor Ardzruni has a deadline and a problem. A patron has paid for a star chart with a constellation in his own name, and the sky had no room left. So Grigor made him one: a field of new stars in the far southern sky, below any horizon a Caffa man will ever see, with the patron's figure in it hanging head-down. The chart must reach the engraver at Tana before the patron's feast day.
>
> *Revised `hint`:* See what Grigor's southern stars really are (WIS · Insight, DC 12).
>
> *Revised `passText`:* "You made them up." "I made them," he corrects you. "The difference is the fee." He rolls the chart and seals it with the patron's own wax.
>
> *Revised `failText`:* You admire the chart, which is very fine. Grigor looks relieved, and that should have worried you.


### `ada09_act2`

> *Original `desc`:* Crimean steppe, near Don crossing.

> *Revised `desc`:* Near the Don crossing the steppe is flat to every horizon, and a Golden Horde patrol has stopped the Tana road. The officer wants to know what is in the tube. A rolled map, on this road, is a map of this road.
>
> *Revised `hint`:* Convince the officer the chart maps only the sky (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* You unroll it under the open sky and point upward. He compares the two, finds more stars on the chart than there are overhead, and lets you go, sure it is a foreign joke.
>
> *Revised `failText`:* He keeps it a night in the patrol's tent. In the morning it comes back rolled the wrong way, with a thumbprint in the middle of the southern sky.


### `ada09_act3`

> *Original `desc`:* Rafaello di Pesaro's workshop, Tana.

> *Revised `desc`:* Rafaello di Pesaro, the engraver at Tana, has cut plates for every captain on the Black Sea. He studies the southern field for a long time, and then asks you one question, quietly: has anyone ever seen these stars?
>
> *Revised `hint`:* Find the answer Rafaello can engrave in good conscience (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Nobody ever will. That's why the patron can have them." Rafaello laughs and engraves the field faithfully, every new star, and beneath it, very small: Here is the patron's heaven.
>
> *Revised `failText`:* You tell him what you think he wants to hear. He engraves the plate in silence and adds no mark of his own.


### `ada09_act4`

> *Original `desc`:* Workshop, patron's factor arrives.

> *Revised `desc`:* The patron's factor reaches the workshop before the ink is dry, with the feast day two days off and a question of his own. The steppe patrol has been talking: the chart, they say, shows more stars than the sky. If the patron's heaven is invented, the patron's money will want to come back.
>
> *Revised `hint`:* Persuade the factor the patron got exactly what he paid for (CHA · Persuasion, DC 13).
>
> *Revised `passText`:* "He wanted a sky with room for him. Nobody else's sky had any." The factor thinks about his master's vanity, which he knows well, and takes the first print. The proof goes to Weimar.
>
> *Revised `failText`:* He takes the print and leaves a written protest. Grigor will hear about it from the patron himself, at the feast.


### `ada09_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck lays the proof under the lamp and looks at the southern field: every star in it made on a deadline, to give a vain man a heaven of his own, with the man hanging head-down in the middle of it. He asks whether the region exists.
>
> *Revised `hint`:* Tell Sweelinck where the patron's stars are (WIS · Insight, DC 12).
>
> *Revised `passText`:* "On paper, and in the patron's house. Nowhere in between." Sweelinck files the proof under Regions Created by Commission, and then, after a moment, under Astronomy as well.
>
> *Revised `failText`:* He files it under Astronomy and closes the drawer. A sky that exists because someone paid for it goes in with the real ones.


## Appendix M — nineteenth pass, ADA-10 to 16 written from their seeds

Seeds as in Appendix L: a place in `desc`, the two generic sentences, no `hint`.

### `ada10_act1`

> *Original `desc`:* Argyropoulos's study, Trebizond.

> *Revised `desc`:* Argyropoulos has written a brief for a hearing in Erzincan. A family there sold their middle son, a boy called Sarkis, into a lord's service to clear a debt. The father kept the eldest, the mother kept the youngest, and nobody kept Sarkis. The brief cites the Rama story's sacrifice that wanted a victim: a king bought a poor man's middle son for it, at a price in cows, under exactly that arithmetic. Argyropoulos wants to know if you can see what he is actually asking the court.
>
> *Revised `hint`:* Work out what the brief wants from the hearing (WIS · Insight, DC 11).
>
> *Revised `passText`:* "Not whether the sale was legal. Whether anybody asked the boy." Argyropoulos seals the brief and addresses it to Vardan Grigoryan, who will argue it in Erzincan.
>
> *Revised `failText`:* He gives you the brief and an address in Erzincan. "Vardan will explain it," he says, and goes back to his books before you are out of the door.


### `ada10_act2`

> *Original `desc`:* Zigana pass, eastbound in rain.

> *Revised `desc`:* The Zigana pass in autumn rain. The road east toward Erzincan has turned to running water, the muleteers have stopped at the han below the summit, and the hearing will not wait for the weather.
>
> *Revised `hint`:* Find a way over the pass that keeps you and the brief dry (WIS · Survival, DC 12).
>
> *Revised `passText`:* You follow the old herders' path along the ridge, above the water. You come down into Erzincan soaked to the knee with the brief dry against your chest.
>
> *Revised `failText`:* You lose the road twice in the rain and arrive a day late. The brief is legible, but the water has run the ink of the address, and the hearing is a day closer.


### `ada10_act3`

> *Original `desc`:* Vardan Grigoryan's office, Erzincan.

> *Revised `desc`:* Vardan Grigoryan's office in Erzincan is a table, two chairs and a window onto the court steps. He reads the brief twice and then asks you a lawyer's question: the court will say a father may sell his son, it always has. So what is this brief asking the court to decide?
>
> *Revised `hint`:* Find the question the brief puts to the court (INT · Investigation, DC 11).
>
> *Revised `passText`:* On the last page Argyropoulos has underlined one line from the story: the bought son was the only one in it who never spoke, until a sage taught him the words to say. "Whether Sarkis was heard," Vardan says. "That I can argue."
>
> *Revised `failText`:* You find the price and the parties, but not the question. Vardan finds it himself, eventually, and does not thank you for the help.


### `ada10_act4`

> *Original `desc`:* Erzincan, outside Vardan's office.

> *Revised `desc`:* Outside Vardan's office, the lord's agent is waiting. He knows a brief has arrived from Trebizond, and he would like it to stay unread until after the hearing. He offers to buy it outright, at a price he has clearly worked out in advance.
>
> *Revised `hint`:* Persuade the agent the brief is not for sale (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "Nobody in this case was asked their price but the boy's father," you say. The agent hears the point and puts his purse away. The brief goes to the hearing, and from the hearing, with Vardan's note on it, to Weimar.
>
> *Revised `failText`:* He does not buy the brief, but he does tell the court that the boy's advocate is paying couriers from Trebizond. The hearing opens with that, and not with Sarkis.


### `ada10_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck lays out the brief and draws four short lines on his blotter: the father who kept the eldest, the mother who kept the youngest, the lord who bought, and the boy. He has a drawer for each of the first three: Sellers, Guardians, Buyers. He asks where the fourth goes.
>
> *Revised `hint`:* Tell Sweelinck where the boy belongs in the record (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Under his own name. He's the only one in the case who wasn't a party to it." Sweelinck labels a fourth drawer, Persons Not Asked, and files the brief there with Vardan's note on top.
>
> *Revised `failText`:* He files it under Buyers, because that is where the money went. The boy's name ends up on the index card of a lord.


### `ada11_act1`

> *Original `desc`:* Timur al-Samarqandi's stall, Samarkand bazaar.

> *Revised `desc`:* Timur al-Samarqandi's stall in the Samarkand bazaar sells books by the weight of their reputation. He has a copy of the Rama story's tale of the king who wanted to be called a sage, and spent a thousand years of penance earning the word from the one sage who could refuse it. On its last leaf is a license of transmission, a chain of teachers back to the translator. A teacher in Bukhara has ordered it, and the newest name in the chain is in fresher ink.
>
> *Revised `hint`:* Read what Timur is not telling you about the chain (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Your name is the last link." Timur sighs and scrapes his own name off with a knife. "Everyone wants to be in a chain," he says, and wraps the copy honestly.
>
> *Revised `failText`:* You pay for the copy with Timur's name in its chain of teachers. He wishes you a safe road with real warmth.


### `ada11_act2`

> *Original `desc`:* Zerafshan valley customs post.

> *Revised `desc`:* At the customs post in the Zerafshan valley, the officer wants credentials: a letter from the buyer, a license to carry books, anything with a seal. You have a copy whose whole subject is credentials, and none of your own.
>
> *Revised `hint`:* Get the copy past the officer without the papers he wants (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* You show him the license on the last leaf and the chain of names on it. He has never seen a book carry its own papers, decides they will do, and stamps them.
>
> *Revised `failText`:* He holds you until a merchant from Bukhara vouches for you, which costs a day and the merchant's goodwill.


### `ada11_act3`

> *Original `desc`:* Mir-i Arab madrasa, Bukhara.

> *Revised `desc`:* The teacher who ordered the copy has taught in a Bukhara madrasa for thirty years without a license from his own master. The master is still alive and still has not given it. The teacher reads the copy with the door shut, and you understand that he did not order it for the chain on the last leaf.
>
> *Revised `hint`:* See what the teacher wanted from the story (WIS · Insight, DC 11).
>
> *Revised `passText`:* "The ending," you say. "The other sage says the word at last." The teacher nods slowly. "He did not earn it. He waited until it was given. I wanted to know it is given at all."
>
> *Revised `failText`:* He closes the copy and thanks you formally, like a stranger. Whatever he found in it, he keeps.


### `ada11_act4`

> *Original `desc`:* Madrasa gate, Bukhara.

> *Revised `desc`:* At the madrasa gate a young scholar stops you. He has a fine new license from Samarkand and a receipt from Timur for the same copy, and he wants it now that the old teacher has read it. Its chain of names would look well beside his own.
>
> *Revised `hint`:* Persuade the young scholar the copy's chain cannot be bought into (CHA · Persuasion, DC 13).
>
> *Revised `passText`:* "Read what it's about," you tell him. He does, there in the gateway, and reaches the end of the story with his receipt in his hand. He gives you the receipt. The copy goes on to Weimar, at the old teacher's request.
>
> *Revised `failText`:* He takes the matter to the madrasa's steward, who keeps the copy a week while he decides who owns it. Timur, you suspect, has sold it three times.


### `ada11_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck turns straight to the last leaf and reads the chain of teachers, name by name, back to the translator. There is a scraped place at the end of it. He asks what a credential is, if a thousand years of penance did not make one.
>
> *Revised `hint`:* Tell Sweelinck what makes a credential (WIS · Insight, DC 12).
>
> *Revised `passText`:* "The word of the one person who could have refused it." Sweelinck files the copy under Credentials, Withheld, and notes the scraped place as the most honest line in the chain.
>
> *Revised `failText`:* He files it under Licenses, with the rest of the paperwork. The scraped place at the end of the chain goes unremarked.


### `ada12_act1`

> *Original `desc`:* Yusuf al-Tanawi's translation workshop, Tana.

> *Revised `desc`:* Yusuf al-Tanawi's translation workshop at Tana has a commission from the khan's winter court at Saray. A prince's tutor wants one scene of the Rama story put into Kipchak: the exiled prince takes off his court robes and puts on a coat of bark, in front of everyone, and walks out of the city. Only that scene. Yusuf finished it last night, and he wants your opinion on why the tutor wanted nothing else.
>
> *Revised `hint`:* See what the tutor means to do with the scene (WIS · Insight, DC 12).
>
> *Revised `passText`:* "He's planning a ceremony." Yusuf nods. "His prince holds the throne for a brother in exile, and he wants the court to see him take off the robes." He seals the translation for Saray.
>
> *Revised `failText`:* Yusuf gives you the translation with a shrug and a fee. You will find out at Saray what it is for.


### `ada12_act2`

> *Original `desc`:* Volga floodplain checkpoint.

> *Revised `desc`:* On the Volga floodplain the road to Saray crosses a checkpoint held by one of the court's factions. In this winter of rival khans, every faction stops every courier. The officer wants to know who the sealed paper is for, and whose side that person is on.
>
> *Revised `hint`:* Get the translation past the faction's checkpoint (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* You tell him it is a story for a boy's tutor, which is true. He reads the first lines, finds a coat of bark and no names he knows, and lets you through.
>
> *Revised `failText`:* He breaks the seal, reads it, understands nothing, and sends a rider to Saray to report a translation from Tana. The faction will know what is coming before the tutor does.


### `ada12_act3`

> *Original `desc`:* Khan's winter court hall, Saray.

> *Revised `desc`:* In the khan's winter court hall at Saray, the young prince his tutors call Bharat reads the translation by a brazier. He holds a throne for an elder brother who is in exile on the steppe, and at the next audience he means to take off his robes and put on a coarse coat in front of the whole court. He asks you whether it will be believed.
>
> *Revised `hint`:* Judge whether the prince means it (WIS · Insight, DC 11).
>
> *Revised `passText`:* He means it, and he is afraid of how much he wants the robes. "Then it will be believed," you tell him, "because it costs you." He folds the translation into his sleeve.
>
> *Revised `failText`:* You tell him what he wants to hear. He thanks you, and you leave unsure whether you have helped a man give a throne away or rehearse keeping it.


### `ada12_act4`

> *Original `desc`:* Court hall, Saray.

> *Revised `desc`:* The faction that profits from the prince's rule has heard about the translation. Its spokesman finds you in the court hall: a ceremony of renunciation would weaken the prince in a hard winter, he says, and the translation should go back to Tana before anyone else reads it.
>
> *Revised `hint`:* Answer the faction without taking the prince's choice from him (CHA · Persuasion, DC 13).
>
> *Revised `passText`:* "It's his coat," you tell the spokesman. "He's the only one in the hall who can take it off." The ceremony goes ahead, and afterwards the prince gives you the translation for Weimar.
>
> *Revised `failText`:* The faction delays the audience a month. The prince gives you the translation anyway, for Weimar, and asks you to note that he has not changed his mind.


### `ada12_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads the Kipchak translation and the prince's note beside it. A coat of bark proves nothing about the man inside it; a coarse coat at Saray proves nothing either. He asks what the ceremony proved.
>
> *Revised `hint`:* Tell Sweelinck what the ceremony proved (WIS · Insight, DC 12).
>
> *Revised `passText`:* "That he could take the robes off. Nobody believes that until they watch it." Sweelinck files the translation under Renunciations, Public, and the note behind it.
>
> *Revised `failText`:* He files it under Ceremonial, between a coronation order and a funeral. The prince's note goes in a different drawer.


### `ada13_act1`

> *Original `desc`:* Ahmad al-Iskandarani's study, Alexandria.

> *Revised `desc`:* Ahmad al-Iskandarani's collection fills three rooms of his house in Alexandria and has no catalogue. Somewhere in it is a chapter Rashid al-Qahiri in Cairo has asked for: the Rama story's charioteer, who drove the exiled prince out of the city at night and doubled back on his tracks, so the crowd following them would lose the way.
>
> *Revised `hint`:* Find the charioteer chapter in Ahmad's collection (INT · Investigation, DC 12).
>
> *Revised `passText`:* It is bound into a book on horse medicine, which is where a collector who loved chariots would put it. Ahmad is delighted, and charges Rashid nothing.
>
> *Revised `failText`:* You find it after two days, in the wrong book, and Ahmad charges Rashid for the two days.


### `ada13_act2`

> *Original `desc`:* Delta road checkpoint, Nile crossing.

> *Revised `desc`:* At the Nile crossing on the delta road, the Mamluk checkpoint is turning back anyone carrying papers to Cairo without a chancery pass. You have a chapter about a chariot, and no pass.
>
> *Revised `hint`:* Talk your way across the Nile crossing without a chancery pass (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* You tell the officer it is a chapter of a romance for a scholar. He reads a line about horses, decides it is beneath the chancery's notice, and waves you onto the ferry.
>
> *Revised `failText`:* He sends you back to wait for a pass. You cross the next day on a fishing boat, by the long way round.


### `ada13_act3`

> *Original `desc`:* Rashid al-Qahiri's study, Cairo.

> *Revised `desc`:* Rashid al-Qahiri reads the chapter in his study in Cairo, and you see why he asked for it. A chancery courier is under accusation for misleading a party of pursuers on his master's order. In the story, the charioteer led the city's own people astray at the prince's word, and then drove home and told the king everything.
>
> *Revised `hint`:* Understand the line Rashid needs from the chapter (WIS · Insight, DC 11).
>
> *Revised `passText`:* "He misled the people who were following, and lied to nobody who had the right to ask." Rashid writes that sentence out, word for word, for the courier's defense.
>
> *Revised `failText`:* Rashid finds the line himself, after an hour. You read the chapter twice and still do not see the distinction he is drawing.


### `ada13_act4`

> *Original `desc`:* School near al-Azhar, Cairo.

> *Revised `desc`:* A chancery note reaches the school near al-Azhar where Rashid teaches: the chapter is wanted as evidence in the courier's case, and is to be surrendered to the chancery. Surrendered, Rashid says, it will never come back.
>
> *Revised `hint`:* Persuade the chancery clerk to take a copy and leave the chapter (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* The clerk takes a fair copy made by Rashid's best student and signs for it. The chapter itself goes on to Weimar, as Ahmad asked when he lent it.
>
> *Revised `failText`:* The clerk takes the chapter and returns it a month later with a chancery stamp on every page. It goes to Weimar like that.


### `ada13_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads the charioteer chapter and Rashid's one sentence pinned to it. A servant ordered by one master to deceive the people who loved another, and who then went home and told the truth to the one who had the right to hear it. Sweelinck asks where the charioteer's duty lay.
>
> *Revised `hint`:* Tell Sweelinck where the charioteer's obligation lay (WIS · Insight, DC 12).
>
> *Revised `passText`:* "In two places, and he paid both in full." Sweelinck files the chapter under Divided Obligations, a drawer he says is fuller than the one for undivided ones.
>
> *Revised `failText`:* He files it under Deceptions, which is half the story. The half where the charioteer goes home is left out.


### `ada14_act1`

> *Original `desc`:* Syrian monastery near Antioch, Brother Theodoros's library.

> *Revised `desc`:* In a Syrian monastery outside Antioch, Brother Theodoros keeps a library that has received, among other things, a palm-leaf folio that came with a cargo of Malabar pepper. Nobody in the house can read its script. Theodoros has decided, from its shape on the page and the repetitions, that it is a prayer, and he cannot rest until he knows whose.
>
> *Revised `hint`:* Work out what kind of document the folio is (INT · Religion, DC 11).
>
> *Revised `passText`:* "Not a prayer. A vow, made at a crossing: if I come back, I will give this." Theodoros writes it on a slip of paper and tucks it into the folio, and sends you on to a man in Beirut who reads the script.
>
> *Revised `failText`:* You agree it is a prayer. Theodoros sends the folio to Beirut with a covering note that says so.


### `ada14_act2`

> *Original `desc`:* Tripoli checkpoint, Mamluk coast road.

> *Revised `desc`:* The Mamluk coast road at Tripoli has a checkpoint that stops anything leaving a monastery. A folio of palm leaves in an unknown script, carried from a Christian house, looks to the officer like exactly what he is paid to stop.
>
> *Revised `hint`:* Persuade the officer to let the folio through to Beirut (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* You tell him it is going to a Muslim scholar in Beirut to be read, which is true. He decides it is a scholars' matter and lets you pass.
>
> *Revised `failText`:* He holds it for a day while a clerk tries to read it, and fails. It comes back with a crease across two leaves.


### `ada14_act3`

> *Original `desc`:* Yusuf al-Bayruti's study, Beirut.

> *Revised `desc`:* Yusuf al-Bayruti has read scripts from every coast the Beirut ships trade with. He reads the folio aloud for you in his study: the queen of the Rama story, crossing a great river into exile, promises the river offerings if she comes home again. Then he turns the last leaf over. On the back, in a different hand, is a short line he does not translate at once.
>
> *Revised `hint`:* Read what the line on the back means to Yusuf (WIS · Insight, DC 12).
>
> *Revised `passText`:* "The copyist made the same vow," Yusuf says, "before he sailed west." He translates it: If I arrive. He looks at the folio for a while. "He did, or it did."
>
> *Revised `failText`:* Yusuf translates the vow and does not mention the line on the back. You notice it only on the road.


### `ada14_act4`

> *Original `desc`:* Outside Yusuf's study, Beirut.

> *Revised `desc`:* Outside Yusuf's study, a Beirut merchant with three ships in the harbor has heard about the folio. A vow at a crossing that brought its maker home, he says, is a thing a sailor would pay to carry. He offers a good price for it to hang in his flagship's cabin.
>
> *Revised `hint`:* Turn the merchant down without insulting the hope he is buying (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "It was a promise to give, not a charm to keep," you tell him. He takes the point, laughs, and promises a river an offering of his own. The folio goes to Weimar.
>
> *Revised `failText`:* He is offended, and tells the harbor that the archive steals sailors' luck. The folio goes to Weimar anyway, with a worse reputation.


### `ada14_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Theodoros's slip, Yusuf's translation, and the line on the back of the last leaf. A vow at a crossing, copied by a man who made the same vow and sailed west, and the folio now on a desk in Weimar. He asks what the folio is evidence of.
>
> *Revised `hint`:* Tell Sweelinck what the folio's arrival proves (WIS · Insight, DC 12).
>
> *Revised `passText`:* "That the hope arrived. Whoever wrote the back made the crossing." Sweelinck files the folio under Vows, Fulfilled, and puts a pinch of pepper from his own drawer into the envelope.
>
> *Revised `failText`:* He files it under Prayers, as Theodoros first guessed. The line on the back stays unread in the drawer.


### `ada15_act1`

> *Original `desc`:* Bahram al-Amasyawi's study, Amasya.

> *Revised `desc`:* Bahram al-Amasyawi has followed one story across three languages: the young king of the Rama story who shot at a sound in the dark by a river, killed a boy filling a water jar for his blind parents, and was cursed by them to die grieving for a son of his own. Bahram's commentary traces how the curse travelled from book to book. A seminar in Sivas has asked for it, because of a will.
>
> *Revised `hint`:* Follow the story's journey through Bahram's sources (INT · History, DC 12).
>
> *Revised `passText`:* Three languages, and the curse is the one line no translator changed. Bahram is pleased you found it. He seals the commentary for Muhsin al-Sivasi's seminar.
>
> *Revised `failText`:* You lose the thread in the second language. Bahram explains it to you slowly, and seals the commentary with the air of a man sending it with the wrong courier.


### `ada15_act2`

> *Original `desc`:* Yeşilırmak valley ford crossing.

> *Revised `desc`:* The road from Amasya to Sivas crosses the Yeşilırmak at a ford, and the spring melt has made the ford a river. The ferryman is on the far bank and is staying there.
>
> *Revised `hint`:* Get yourself and the commentary across the ford (STR · Athletics, DC 12).
>
> *Revised `passText`:* You cross on the ferry rope hand over hand, the commentary tied high on your shoulders. The ferryman watches you come up the bank and charges you anyway.
>
> *Revised `failText`:* The current takes your footing halfway. You reach the far bank downstream, the commentary wet through its oilcloth at one corner.


### `ada15_act3`

> *Original `desc`:* Muhsin al-Sivasi's seminar room, Sivas.

> *Revised `desc`:* Muhsin al-Sivasi's seminar in Sivas has been arguing about a will. An old hunter who killed a boy by accident forty years ago, and was cursed by the boy's parents, has left everything to their kin, and his heirs say the curse drove him mad. The seminar has read Bahram's commentary and reached a conclusion. Muhsin asks if you can guess it.
>
> *Revised `hint`:* Guess what the seminar concluded about the curse (WIS · Insight, DC 11).
>
> *Revised `passText`:* "That a curse which comes true is a prophecy, and a man who pays a prophecy is not mad." Muhsin nods. The seminar's opinion will go to the qadi with the commentary attached.
>
> *Revised `failText`:* Muhsin tells you the conclusion himself, at length, with references. The seminar is pleased with it. You are tired.


### `ada15_act4`

> *Original `desc`:* Outside Muhsin's study, Sivas.

> *Revised `desc`:* Outside Muhsin's study, a cousin of the hunter's heirs is waiting. The seminar's opinion will cost his family the estate, and he would like the commentary to fail to reach the qadi, or to reach him later.
>
> *Revised `hint`:* Persuade the heirs' cousin the opinion will reach the qadi regardless (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "Then the old man's will is all anyone will remember," you tell him. He thinks about his family name, and goes home. The commentary goes to the qadi and then, as Bahram asked, to Weimar.
>
> *Revised `failText`:* He follows you to the qadi's door and lodges a complaint against the seminar. The opinion goes in under a cloud, and the commentary comes out of it bound for Weimar.


### `ada15_act5`

> *Original `title`:* The Curse of the Blind Parents — The Curse That Was Also a Prop
>
> *Revised `title`:* The Curse of the Blind Parents — The Curse That Was Also a Prophecy

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Bahram's commentary and the seminar's opinion pinned to it. A curse spoken by blind parents beside a river, and a king who died of grief for his own son years later. A curse that comes true and a prophecy look the same afterwards, Sweelinck says, but they are filed in different places. He asks which this was.
>
> *Revised `hint`:* Tell Sweelinck whether the parents cursed or foretold (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Both. They gave him the shape of their own grief, and it fit." Sweelinck files the commentary under Curses, cross-indexed to Prophecies, and says that is the first time he has needed both cards for one document.
>
> *Revised `failText`:* He files it under Curses and closes the drawer. The prophecy half goes unindexed.


### `ada16_act1`

> *Original `desc`:* Nikephoros Skleros's study, Constantinople.

> *Revised `desc`:* Nikephoros Skleros is writing a military history in his study in Constantinople, and its logistics chapter rests on a story. In the Rama tale, a king and his whole army visited a forest sage, and the sage fed every man from one wish-granting cow. The king tried to take the cow. The cow made armies of her own and drove him off. Nikephoros wants the chapter read by Demetrios Tarchaneiotes in Thessaloniki, and he wants you to see what it argues first.
>
> *Revised `hint`:* Work out what the logistics chapter argues (INT · History, DC 12).
>
> *Revised `passText`:* "An army is stopped by whoever feeds it." Nikephoros laughs. "Exactly. The king saw a cow. He should have seen a supply line." He wraps the chapter for Thessaloniki.
>
> *Revised `failText`:* You read it as a story about a cow. Nikephoros wraps it in silence and gives you Demetrios's address.


### `ada16_act2`

> *Original `desc`:* Adrianople junction checkpoint, Via Egnatia.

> *Revised `desc`:* At the Adrianople junction on the Via Egnatia, a checkpoint searches westbound couriers for military papers. The chapter's first page is a table of rations for an army of ten thousand.
>
> *Revised `hint`:* Persuade the checkpoint the ration table describes a feast in a story (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* You read him the line about the cow. He reads it again himself, and then the ration table, and decides no real army ate like that. You go west.
>
> *Revised `failText`:* He copies the ration table before he lets you go. Somewhere at the junction, a quartermaster will study it seriously.


### `ada16_act3`

> *Original `desc`:* Demetrios Tarchaneiotes's study, Thessaloniki.

> *Revised `desc`:* Demetrios Tarchaneiotes reads the chapter in his study in Thessaloniki and frowns at the arithmetic. The sage's cow fed an army in one evening, and Nikephoros has costed it in grain and wine. Demetrios wants to know whether the costing holds.
>
> *Revised `hint`:* Check Nikephoros's ration arithmetic against the story (INT · Investigation, DC 11).
>
> *Revised `passText`:* It holds, to the last jar, and what it shows is a host who could feed ten thousand men without noticing. "Then he could also have starved them," Demetrios says, and signs the chapter as read.
>
> *Revised `failText`:* You find an error that is not there. Demetrios corrects you politely, and signs the chapter with a note that it was checked by someone else.


### `ada16_act4`

> *Original `desc`:* Thessaloniki, competing historian.

> *Revised `desc`:* A competing historian in Thessaloniki has his own logistics chapter, on real campaigns, and he does not want Nikephoros's story cited in the same breath. He visits Demetrios's study while you are there, and calls the chapter a fable dressed in ration tables.
>
> *Revised `hint`:* Defend the chapter against the competing historian (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "The fable is the cow," you tell him. "The ration tables are yours." He concedes the arithmetic, if not the cow. The chapter goes to Weimar with both historians' names on its cover.
>
> *Revised `failText`:* He wins the room. Demetrios sends the chapter to Weimar with a cover note that calls it 'an interesting fable'.


### `ada16_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads the logistics chapter and the signatures on its cover. A sage with one cow fed a king's army, and the same cow raised armies to drive that king away when he tried to take it. Sweelinck asks what, in the story, stopped the army.
>
> *Revised `hint`:* Tell Sweelinck what stopped the army (WIS · Insight, DC 12).
>
> *Revised `passText`:* "The supply. It fed them, and then it fought them." Sweelinck files the chapter under The Supply That Stopped the Army, and says the drawer is mostly wars.
>
> *Revised `failText`:* He files it under Military History, with the real campaigns. The cow is filed with the cavalry.


## Appendix N — twentieth pass, ADA-17 to 23 written from their seeds

Seeds as in Appendix L: a place in `desc`, the two generic sentences, no `hint`.

### `ada17_act1`

> *Original `desc`:* Yusuf al-Bursawi's study, Bursa.

> *Revised `desc`:* Yusuf al-Bursawi has a problem with proportion, and he has written it down. In the Rama story a crow, a god's son in a crow's shape, tore at the queen while the prince slept. The prince woke, charged a blade of grass with a weapon's power, and threw it. The crow fled through every world and no one would shelter it. Yusuf's essay asks how a story that admires restraint can admire that throw. He wants it read in Nicaea, and he wants to know first if you see what troubles him.
>
> *Revised `hint`:* Find what really troubles Yusuf about the throw (WIS · Insight, DC 11).
>
> *Revised `passText`:* "Not the anger. That it couldn't be called back once it left his hand." Yusuf sits back. "Then the essay is about the second half," he says, and adds a page before he seals it.
>
> *Revised `failText`:* He seals the essay as it is, without the page he might have added. "Georgios will argue with it either way," he says.


### `ada17_act2`

> *Original `desc`:* Bithynian plain road, Ottoman checkpoint.

> *Revised `desc`:* The Ottoman checkpoint on the Bithynian plain road wants to know what scholars in Bursa are sending to the Greeks in Nicaea. The officer has been told to look for anything about weapons, and the essay's first page mentions one.
>
> *Revised `hint`:* Persuade the officer the weapon in the essay is a blade of grass (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* He reads the line himself, twice, and laughs at the second reading. "A blade of grass," he says to his sergeant, and waves you on.
>
> *Revised `failText`:* He keeps the essay overnight for a scholar at the garrison to read. It comes back with a pencil mark under the word 'weapon'.


### `ada17_act3`

> *Original `desc`:* Georgios Palaiologos's study, Nicaea.

> *Revised `desc`:* Georgios Palaiologos reads Yusuf's essay in his study in Nicaea with the Greek version of the story open beside it. He says Yusuf has missed the best part: the crow came back. It had nowhere else to go, and it bargained with the prince for its life. Georgios challenges you to find the bargain in the Greek.
>
> *Revised `hint`:* Find the crow's bargain in Georgios's Greek text (INT · Investigation, DC 12).
>
> *Revised `passText`:* The weapon could not be recalled, only aimed. The crow offered an eye, and the grass took the eye and spared the rest. "There's your proportion," Georgios says. "It was negotiated afterwards." He writes it in Yusuf's margin.
>
> *Revised `failText`:* You find the flight and the throw, but not the bargain. Georgios finds it for you and writes a note in Yusuf's margin about couriers who do not read Greek.


### `ada17_act4`

> *Original `desc`:* Nicaea, Ottoman academic registry.

> *Revised `desc`:* The Ottoman academic registry in Nicaea records every manuscript that passes through the city's schools. The registrar wants the essay entered under Military Matters because of the weapon, which would keep it in Nicaea for review.
>
> *Revised `hint`:* Persuade the registrar to enter the essay under Ethics (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* You show him Georgios's note: the weapon was aimed at an eye by agreement. He decides that is an ethical question and enters it so. The essay leaves for Weimar the same day.
>
> *Revised `failText`:* He enters it under Military Matters, and it waits two weeks for review. It goes to Weimar with the registry's seal on it, which no one at Weimar has ever seen before.


### `ada17_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Yusuf's essay and then Georgios's note in its margin. A blade of grass thrown in anger, a weapon that could not be recalled, a crow with nowhere to go, and a bargain made in the time between the throw and the landing. He asks what the prince controlled, once the grass had left his hand.
>
> *Revised `hint`:* Tell Sweelinck what the prince still controlled (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Only where it landed." Sweelinck files the essay under The Arrow That Could Not Be Recalled, and Georgios's note with it, because the note is the answer.
>
> *Revised `failText`:* He files it under Retaliation. The bargain in the margin goes in with it, unindexed.


### `ada18_act1`

> *Original `desc`:* Ibrahim al-Dimashqi's study, Damascus.

> *Revised `desc`:* Ibrahim al-Dimashqi's copy of the Rama story has a gap. In it, the priest Javalin argues to the exiled prince that there is no world after this one, no debt to a dead father, and no reason not to take back the throne. In every other copy the prince rebukes him and Javalin retracts: he only said it, he explains, to turn the prince home. In Ibrahim's copy the retraction page is missing, and Ibrahim wants to know how it went missing before he sends the copy to Jerusalem.
>
> *Revised `hint`:* Find out how the retraction page left the binding (INT · Investigation, DC 12).
>
> *Revised `passText`:* A clean cut at the gutter, a knife's work, years old. "Someone wanted the argument without the apology," Ibrahim says, and seals the copy with a note saying exactly that.
>
> *Revised `failText`:* You decide the page simply fell out. Ibrahim seals the copy, and his note says the page was lost.


### `ada18_act2`

> *Original `desc`:* Mamluk checkpoint, Damascus–Jerusalem road.

> *Revised `desc`:* At the Mamluk checkpoint on the road from Damascus to Jerusalem, the officer reads the first page of anything going to the holy city. The first page of Ibrahim's copy is Javalin's argument that there is no world but this one.
>
> *Revised `hint`:* Persuade the officer the copy is going to Jerusalem to be answered (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "It's going to the scholars there so they can refute it," you say, which is close enough to true. The officer approves of refutation and lets you pass.
>
> *Revised `failText`:* He sends the copy ahead under seal to a teacher at the al-Aqsa school, with a note of his own. It will be waiting for you, and so will the teacher.


### `ada18_act3`

> *Original `desc`:* Salim al-Qudsawi's study, Jerusalem.

> *Revised `desc`:* Salim al-Qudsawi, a rationalist with a small study in Jerusalem's lower court, reads Javalin's argument without the retraction and smiles like a man meeting an old friend. He has made the same argument himself, he says, and he never retracted it. He would like to know whether you think Javalin meant his retraction.
>
> *Revised `hint`:* Judge whether Javalin's retraction was sincere (WIS · Insight, DC 12).
>
> *Revised `passText`:* "He retracted it the way you'd withdraw a move in chess, when the other player has already seen it." Salim laughs out loud. "Then the argument stands," he says, and signs the copy as read.
>
> *Revised `failText`:* You say Javalin meant it. Salim looks disappointed in you, signs the copy, and does not offer you tea.


### `ada18_act4`

> *Original `desc`:* Jerusalem, al-Aqsa school teacher.

> *Revised `desc`:* A teacher from the al-Aqsa school is waiting outside Salim's study. He has heard what the copy contains and what it lacks, and he objects: an argument against the next world, circulating without its retraction, is not a story any more. It is a tract. He wants it kept in Jerusalem until the page is replaced.
>
> *Revised `hint`:* Answer the teacher's objection without losing the copy (CHA · Persuasion, DC 13).
>
> *Revised `passText`:* "The page was cut out on purpose. Replacing it would hide that." The teacher considers the knife-cut, and agrees that a falsified book is worse than a dangerous one. The copy goes to Weimar.
>
> *Revised `failText`:* He keeps it a month and has a replacement page written in a different hand. The copy reaches Weimar complete, and less honest.


### `ada18_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Javalin's argument through to the cut edge where the retraction should be, then Ibrahim's note and Salim's signature. An argument made to bring a prince home, and withdrawn when it failed. He asks which of the two is the document: the argument, or the retraction.
>
> *Revised `hint`:* Tell Sweelinck which part the archive should keep (WIS · Insight, DC 12).
>
> *Revised `passText`:* "The argument. The retraction was tactics." Sweelinck files the copy under The Argument Without the Retraction, and notes the knife-cut as part of the record.
>
> *Revised `failText`:* He files it under Heresies, Retracted, a drawer it does not belong in, since this copy retracts nothing.


### `ada19_act1`

> *Original `desc`:* Farid al-Sultanawi's collection, Sultaniya.

> *Revised `desc`:* Farid al-Sultanawi's collection in Sultaniya holds a leaf that was pulled out of a fire. It is a Persian rendering of a scene from the Rama story: an old sage in the forest who had waited years to see the prince, saw him at last, and then built his own pyre and walked into it. The leaf is scorched at every edge, and the words that matter run right to the burn.
>
> *Revised `hint`:* Read what survives at the scorched edge (WIS · Perception, DC 12).
>
> *Revised `passText`:* The last surviving line is the sage's: I waited for this, and now I am finished. Farid nods. "Ahmad al-Amidi asked for it. He has a question about that line." He slips the leaf between two boards.
>
> *Revised `failText`:* The edge crumbles under your thumb before you can read it. Farid saves what is left, and you will carry the leaf to Amid one line shorter.


### `ada19_act2`

> *Original `desc`:* Jalayirid customs post, Azerbaijani highlands.

> *Revised `desc`:* At the Jalayirid customs post in the Azerbaijani highlands, on the road to the Jazira, the officer is suspicious of anything that has been in a fire. Burned papers, in his experience, are papers somebody wanted gone.
>
> *Revised `hint`:* Persuade the officer the leaf was saved, not hidden (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* You tell him who pulled it out of the fire and why. He looks at the scorched edge with something like respect and waves you on.
>
> *Revised `failText`:* He keeps it overnight in a box with other suspect papers. In the morning it smells of other people's smoke.


### `ada19_act3`

> *Original `desc`:* Ahmad al-Amidi's study, Amid.

> *Revised `desc`:* Ahmad al-Amidi is a mystic in Amid with a question he has been asking for twenty years: whether a man may choose the hour of his death once he has seen what he waited for. He reads the scorched leaf and asks you what you think the sage was doing in the fire.
>
> *Revised `hint`:* Answer Ahmad's question about the sage (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Spending what he'd saved. He kept his life until it had bought what he wanted." Ahmad closes his eyes. "That is the first answer in twenty years I can use," he says, and writes it beneath the leaf.
>
> *Revised `failText`:* You say the sage despaired. Ahmad thanks you politely and writes nothing down.


### `ada19_act4`

> *Original `desc`:* Amid, Ibrahim al-Amidi's challenge.

> *Revised `desc`:* Ibrahim al-Amidi, a second mystic and Ahmad's rival of many years, arrives before the ink is dry. He calls the sage's fire a sin dressed as a fulfilment, and he wants the leaf burned properly this time, so no one in Amid reads it as an example.
>
> *Revised `hint`:* Answer Ibrahim's challenge without inviting him to finish the burning (WIS · Insight, DC 11).
>
> *Revised `passText`:* You ask him what he is waiting for. He hesitates long enough that Ahmad has to look away, and then he leaves. The leaf goes to Weimar.
>
> *Revised `failText`:* He does not burn it, but he takes Ahmad's note from beneath it and keeps it. The leaf goes to Weimar without its answer.


### `ada19_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck sets the scorched leaf on a sheet of glass so that nothing more crumbles. A sage who kept his life for one meeting, then spent it, and a leaf that survived the fire meant to finish it. He asks how to file the sage's death.
>
> *Revised `hint`:* Tell Sweelinck what kind of act the sage's death was (WIS · Insight, DC 12).
>
> *Revised `passText`:* "An expenditure. He chose what to buy with it." Sweelinck files the leaf under The Voluntary Expenditure, glass and all.
>
> *Revised `failText`:* He files it under Deaths, Self-Inflicted. The leaf's burnt edge says otherwise, but nobody asks it.


### `ada20_act1`

> *Original `desc`:* Yusuf al-Tunisi's study, Tunis.

> *Revised `desc`:* Yusuf al-Tunisi's study in Tunis has a current case on the desk. In Fez, a court scribe has been ordered to wear a ceremonial sword when he attends the sultan's council, and he has refused. Yusuf's opinion cites a story the queen tells the prince in the Rama tale: a hermit who was lent a sword to keep, carried it everywhere so as not to lose it, and over the years became a man who used it.
>
> *Revised `hint`:* Work out what Yusuf's opinion argues (INT · Investigation, DC 12).
>
> *Revised `passText`:* "Not that the sword is evil. That carrying it changes the man." Yusuf nods and seals the opinion for Abdullah al-Fasi's court in Fez.
>
> *Revised `failText`:* You read it as an argument against swords. Yusuf corrects you shortly and seals it anyway.


### `ada20_act2`

> *Original `desc`:* Hafsid–Marinid border, Tlemcen region.

> *Revised `desc`:* On the border between the Hafsid and Marinid lands, near Tlemcen, every courier is a possible spy. The Marinid officer reads that the opinion concerns the sultan's council and a sword, and he would like to know who sent it.
>
> *Revised `hint`:* Persuade the Marinid officer the opinion is about a scribe, not the council (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "A scribe who doesn't want to carry a sword," you tell him. The officer, who carries one, finds this very funny, and stamps you through.
>
> *Revised `failText`:* He sends word ahead to Fez that a Hafsid opinion on the sultan's council is coming. The court will read it with that in mind.


### `ada20_act3`

> *Original `desc`:* Abdullah al-Fasi's court, Fez.

> *Revised `desc`:* In Abdullah al-Fasi's court in Fez, the council's advocate argues that a ceremonial sword is not a weapon at all. It has never been sharpened and never will be. Abdullah turns to the opinion from Tunis to see what it says to that.
>
> *Revised `hint`:* Find the answer to the ceremonial-sword argument in Yusuf's opinion (INT · Investigation, DC 11).
>
> *Revised `passText`:* The hermit's sword was not sharpened either, when he received it. It was the keeping that sharpened it. Abdullah reads the passage aloud and rules for the scribe.
>
> *Revised `failText`:* You cannot find the passage in time. Abdullah finds it himself after the court adjourns, and rules a week later than he would have.


### `ada20_act4`

> *Original `desc`:* Fez, second soldier's objection.

> *Revised `desc`:* A soldier of the sultan's guard objects in open court that the opinion insults every man who carries a sword: if a sword corrupts by being near, then every soldier in Fez is corrupted. Abdullah lets the objection stand, and looks to see who will answer it.
>
> *Revised `hint`:* Answer the soldier without insulting the guard (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "A soldier chose the sword. The hermit was only asked to look after one." The soldier thinks about it and sits down. Abdullah sends the opinion on to Weimar with the ruling attached.
>
> *Revised `failText`:* The soldier's objection is entered in the record next to the ruling. The opinion goes to Weimar with both.


### `ada20_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Yusuf's opinion and Abdullah's ruling. A hermit lent a sword in trust, who carried it so faithfully that it made him into someone else; a scribe in Fez who would not carry one at all. Sweelinck asks where the corruption was: in the sword or in the hermit.
>
> *Revised `hint`:* Tell Sweelinck where the corruption lay (WIS · Insight, DC 12).
>
> *Revised `passText`:* "In the nearness. Neither one alone." Sweelinck files the opinion under The Corrupting Object, and moves his own letter-knife to the far side of the desk.
>
> *Revised `failText`:* He files it under Weapons. The scribe's refusal is filed with the swords he would not carry.


### `ada21_act1`

> *Original `desc`:* Chrysoberges study, Sinop harbor district.

> *Revised `desc`:* Chrysoberges keeps a study above the harbor at Sinop, and in it a treatise on a trick from the Rama story. A demon turned his brother into a ram, cooked him, and fed him to holy men as guests, then called his brother's name, and the brother tore his way out of them. It worked every time until a sage ate the ram, digested it, and the call came too late. Chrysoberges has written about how the trick worked, and he wants to know if you see why the sage won.
>
> *Revised `hint`:* See how the sage defeated the trick (WIS · Insight, DC 11).
>
> *Revised `passText`:* "He finished first. Once the brother was digested, there was nothing left to call." Chrysoberges smiles and seals the treatise for a medrese in Ankara.
>
> *Revised `failText`:* You guess the sage was simply stronger. Chrysoberges seals the treatise with a sigh, and you understand you have missed the point of forty pages.


### `ada21_act2`

> *Original `desc`:* Ottoman checkpoint, Kastamonu garrison.

> *Revised `desc`:* At the Kastamonu garrison checkpoint, an officer of the local beylik asks to see your papers. A Greek treatise from Sinop going to an Ankara medrese is unusual, and its first page has the word 'mechanism' on it.
>
> *Revised `hint`:* Get the treatise past the garrison's check (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* You explain that the mechanism is a demon's dinner party. He reads a paragraph, decides it is a Greek joke, and lets you go.
>
> *Revised `failText`:* He keeps it a day for the garrison's imam, who reads it and returns it with a note that it is unsuitable for students.


### `ada21_act3`

> *Original `desc`:* Mehmed ibn Yusuf's medrese, Ankara.

> *Revised `desc`:* Mehmed ibn Yusuf's medrese in Ankara is having its own argument: whether something taken into a household, a servant or a hostage or a planted man, still belongs to whoever sent it. Mehmed reads the Greek treatise and finds his parallel in it, and he asks you whether it holds.
>
> *Revised `hint`:* Judge whether the parallel holds (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Only if the household finishes taking him in. Half-digested, he can still be called." Mehmed writes that in the margin in Arabic, under Chrysoberges's Greek.
>
> *Revised `failText`:* You say it holds without condition. Mehmed's students take you apart for twenty minutes, and the margin stays empty.


### `ada21_act4`

> *Original `desc`:* Ankara medrese courtyard.

> *Revised `desc`:* A manuscript dealer is waiting in the medrese courtyard. A Greek treatise with an Arabic commentary in its margin, on a trick involving demons, will sell to two different kinds of collector, and he would like to buy it before it leaves Ankara.
>
> *Revised `hint`:* Turn the dealer away (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "It belongs to the house it was sent into," you tell him. He sees that you mean the treatise and the argument both, and gives up. It goes to Weimar.
>
> *Revised `failText`:* He follows you to the caravanserai with better and better offers, and at the end tells the whole yard what you are carrying.


### `ada21_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads the Greek and the Arabic in its margin. A brother sent into a stranger's stomach, called home, and too late because the stranger had finished him. Sweelinck asks whose the ram was, once the sage had eaten it.
>
> *Revised `hint`:* Tell Sweelinck whose the ram was (WIS · Insight, DC 12).
>
> *Revised `passText`:* "The sage's. What you've finished taking in is yours." Sweelinck files the treatise under The Sovereign Interior, and Mehmed's margin with it.
>
> *Revised `failText`:* He files it under Demonology. The question of whose the ram was stays open.


### `ada22_act1`

> *Original `desc`:* Ali ibn Mahmud's study, Sultaniyya court district.

> *Revised `desc`:* Ali ibn Mahmud, a court scholar in Sultaniyya, has written two pages on a single observation. In the Rama story, the queen saw a golden deer with silver spots at the edge of the forest. The prince's brother warned that no such deer exists; the prince went after it anyway, and the deer was a demon. Ali's pages ask what, exactly, the queen got wrong.
>
> *Revised `hint`:* Find Ali's answer about the queen's mistake (INT · Investigation, DC 11).
>
> *Revised `passText`:* "Nothing she saw. She did see a golden deer. The mistake was in what came next." Ali seals the two pages for a colleague in Hamadan.
>
> *Revised `failText`:* You say she was deceived by her eyes. Ali seals the pages and says that is precisely the reading he wrote them to refute.


### `ada22_act2`

> *Original `desc`:* Merchant caravan, Persian highland road.

> *Revised `desc`:* You travel to Hamadan with a merchant caravan on the Persian highland road. The caravan master reads anything his passengers carry, as a matter of policy, and he has heard there is a deer in yours.
>
> *Revised `hint`:* Keep the caravan master's good will without letting him keep the pages (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* You tell him the story of the deer by the evening fire. By the end he has forgotten to ask for the pages, and the camel men want it told again.
>
> *Revised `failText`:* He reads the pages himself and tells the whole caravan that the scholar thinks golden deer are real. You are teased for the rest of the road.


### `ada22_act3`

> *Original `desc`:* Ibrahim al-Hamadani's study, Hamadan.

> *Revised `desc`:* Ibrahim al-Hamadani writes on the theory of knowledge, and he reads Ali's pages in his study with the impatience of a man who has made the same argument better. He asks you to say, in one sentence, where an observation ends and a mistake begins.
>
> *Revised `hint`:* Give Ibrahim the line between the seeing and the mistake (WIS · Insight, DC 12).
>
> *Revised `passText`:* "She saw it. She didn't ask why nothing like it had ever been seen before." Ibrahim is quiet for a moment, then writes your sentence under Ali's, and signs.
>
> *Revised `failText`:* Your sentence takes three sentences. Ibrahim writes his own instead and signs the pages with visible satisfaction.


### `ada22_act4`

> *Original `desc`:* Hamadan bazaar approach, manuscript dealer.

> *Revised `desc`:* On the approach to Hamadan's bazaar, a manuscript dealer has heard about the pages. A treatise on a golden deer would sell, he says, to anyone who collects the marvellous. He offers a fair price and then a foolish one.
>
> *Revised `hint`:* Turn the dealer down (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "It's about how not to chase golden deer," you tell him. He hears himself, laughs, and lets you pass. The pages go to Weimar.
>
> *Revised `failText`:* He follows you halfway across the bazaar, raising his price, and you lose an afternoon losing him.


### `ada22_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Ali's pages and Ibrahim's signature under them. A golden deer that was really seen and was really a demon. He has two drawers, Valid Observations and Errors, and he asks you which this goes in.
>
> *Revised `hint`:* Tell Sweelinck which drawer the deer belongs in (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Valid Observations. The seeing was sound. The chase was the error." Sweelinck files it there, and writes a cross-reference card for Errors that says only: see deer.
>
> *Revised `failText`:* He files it under Errors. Ali's whole argument was that it doesn't belong there.


### `ada23_act1`

> *Original `desc`:* Ahmad al-Iskandarani's study, Cairo.

> *Revised `desc`:* In his study in Cairo, Ahmad al-Iskandarani has done something to the Rama story that its tellers never did. He has cut out one speech, the one the demon king's sister gives him after she is wounded and humiliated in the forest, a hard, clear lecture on how a negligent king loses his kingdom, and he has copied it out alone. Without its speaker it reads like any learned mirror for princes. Ahmad wants it read in Jerusalem.
>
> *Revised `hint`:* See why Ahmad separated the speech from its speaker (INT · Investigation, DC 11).
>
> *Revised `passText`:* "So it gets judged on its merits. Nobody listens to a wounded woman with a grievance." Ahmad nods and seals it, unsigned.
>
> *Revised `failText`:* Ahmad seals the speech without explaining himself. You will have to work out on the road why it has no speaker.


### `ada23_act2`

> *Original `desc`:* Mamluk road checkpoint, Sinai crossing.

> *Revised `desc`:* At the Mamluk checkpoint on the Sinai crossing, criticism of kings is a sensitive category. The officer reads the first lines of the lecture, about a king who neglects his spies and his treasury, and wants to know which king.
>
> *Revised `hint`:* Persuade the officer the king in the lecture is not his (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "A demon king, on an island, a long way away." He reads more, decides the description fits no sultan he would admit to knowing, and waves you on.
>
> *Revised `failText`:* He keeps a copy for his commander, who will read it as a description of somebody. You go on with the original.


### `ada23_act3`

> *Original `desc`:* Yusuf al-Quds's study, Jerusalem.

> *Revised `desc`:* Yusuf al-Quds is writing a book of advice for princes in his study in Jerusalem's lower court, and he wants to cite the lecture as a precedent. He has already copied two paragraphs into his draft. He asks you who wrote it.
>
> *Revised `hint`:* Decide how much to tell Yusuf about the speaker (WIS · Insight, DC 12).
>
> *Revised `passText`:* You tell him all of it: the sister, the wound, the grievance. He sits back. "Then it's better than I thought," he says. "She was right, and he still didn't listen." He cites it, speaker and all.
>
> *Revised `failText`:* You tell him it is anonymous. He cites it as a learned tract, which is exactly the respectable disguise Ahmad gave it.


### `ada23_act4`

> *Original `desc`:* Jerusalem chancery official's office.

> *Revised `desc`:* A chancery official in Jerusalem has seen Yusuf's draft and wants a footnote: the lecture's speaker should be named, with what she was and why she was angry, so that readers know how much to discount her. Yusuf does not want the footnote. The official is waiting in his office for the original.
>
> *Revised `hint`:* Persuade the official the argument does not need his footnote (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "Name her if you like. The treasury figures will still be right." The official, who keeps a treasury himself, lets the original go to Weimar without his note.
>
> *Revised `failText`:* He keeps the original long enough to write the footnote on it in his own hand. It goes to Weimar annotated.


### `ada23_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads the lecture on a negligent king, unsigned, the way Ahmad cut it out, then Yusuf's draft, which cites it. A sound analysis from a speaker nobody would have listened to. He asks whether the archive should file it with her name or without.
>
> *Revised `hint`:* Tell Sweelinck how to file the speech (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Without, so it's judged. With a card that says who, so it's honest." Sweelinck files it under The Analysis Without the Speaker, and writes her name on the card in his own hand.
>
> *Revised `failText`:* He files it under Mirrors for Princes, anonymous. Her name is not on any card.

## Appendix O — twenty-first pass, ADA-24 to 30 written from their seeds

Seeds as in Appendix L: a place in `desc`, the two generic sentences, no `hint`.

### `ada24_act1`

> *Original `desc`:* Grigor Poghosyan's study, Erzincan.

> *Revised `desc`:* Grigor Poghosyan is writing about a demon who would not lie to his king. In the Rama story Maricha had once taken the prince's arrow, been thrown into the sea by it, and lived. When the demon king came to ask his help in taking the queen, Maricha refused, and he confessed why: since that arrow he has seen the prince in every tree. Grigor argues that Maricha is neither the prince's follower nor his enemy. He needs the line that proves it before the essay goes to Tbilisi.
>
> *Revised `hint`:* Find the line in the confession that proves Grigor's point (INT · Investigation, DC 12).
>
> *Revised `passText`:* It's the trees: Maricha is afraid of the prince and can't stop thinking about him. "Terror that turned into attention," Grigor says, and makes the line his epigraph.
>
> *Revised `failText`:* You offer the arrow and the sea. Grigor says that proves Maricha was hurt, not what he became. He sends the essay without an epigraph.


### `ada24_act2`

> *Original `desc`:* Jalayirid checkpoint, Armenian highlands east of Erzurum.

> *Revised `desc`:* At Tbilisi's south gate the Georgian guard asks for the pass the Jalayirid post stamped in the highlands east of Erzurum. The Jalayirid clerk described the essay in Persian, and the guard reads Persian badly. He has made out the word for demon and the word for king, and he is not happy about either.
>
> *Revised `hint`:* Work out what the Jalayirid clerk actually wrote on the pass (INT · Investigation, DC 12).
>
> *Revised `passText`:* "A book about a demon who was afraid of a king," you read aloud. The guard decides that is a sermon and lets you through.
>
> *Revised `failText`:* You guess, and guess wrong. The guard sends for a monk who reads Persian, and you spend the afternoon at the gate waiting for him.


### `ada24_act3`

> *Original `desc`:* Giorgi Metreveli's study, Tbilisi scholarly quarter.

> *Revised `desc`:* Giorgi Metreveli reads Grigor's essay in his study in the scholarly quarter and is delighted. He reads Maricha the way his teachers read Proclus: the wound turns the soul around, fear is the first step back to the source, and the demon who sees the prince in every tree is a soul already on its way home. He wants to send his commentary to Weimar with the essay, and he asks what you think of it.
>
> *Revised `hint`:* Tell Giorgi what his frame leaves out (WIS · Insight, DC 11).
>
> *Revised `passText`:* "Maricha still went with the demon king, and still played the golden deer." Giorgi is quiet for a while. "The wound turned him," he says at last, "but not all the way," and he writes that in.
>
> *Revised `failText`:* You praise the commentary. Giorgi sends it as it stands, and Maricha goes to Weimar halfway to salvation, which is further than the story takes him.


### `ada24_act4`

> *Original `desc`:* Tbilisi, Giorgi's study, copyist at work.

> *Revised `desc`:* Giorgi's copyist works in silence, and his rule is old: whoever breaks his line owes him a day's work. He is copying Grigor's essay and Giorgi's commentary into one quire for Weimar. Each sheet has to be lifted from his drying board as he finishes it.
>
> *Revised `hint`:* Take each sheet from the board without breaking the copyist's line (DEX · Stealth, DC 12).
>
> *Revised `passText`:* The last sheet comes off the board with the copyist's pen still moving. He never looks up. Giorgi seals the quire in front of him.
>
> *Revised `failText`:* Your sleeve catches the inkpot. The copyist puts down his pen and looks at you, and you spend the next day ruling his margins.


### `ada24_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Grigor's essay, with Giorgi's line in the margin: the wound turned him, but not all the way. A demon who refused his king, told him the truth about why, and then did as he was told. Sweelinck has a drawer for the prince's followers and a drawer for his enemies. He asks which one Maricha goes in.
>
> *Revised `hint`:* Tell Sweelinck where Maricha belongs (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Neither. He served the king he feared and believed in the prince who'd hurt him." Sweelinck files the essay under The Third Category, and starts a new drawer for it.
>
> *Revised `failText`:* He files it with the enemies, since Maricha did go. Giorgi's line goes with it, and does not belong there.


### `ada25_act1`

> *Original `desc`:* Tarchaneiotes's study, Thessaloniki.

> *Revised `desc`:* Theodoros Tarchaneiotes in Thessaloniki has written the river up as a witness. In the Rama story, when the queen had been taken, the prince ran to the river Godavari and asked it where she was. The river had seen the whole thing, and it said nothing, because it was afraid of the demon king. Theodoros has drafted the scene as a witness statement in court form, and he says it has a hole in it.
>
> *Revised `hint`:* Find what the river's witness statement is missing (INT · Investigation, DC 11).
>
> *Revised `passText`:* The statement records what the river saw, but not why it was silent. You find the fear in the text and Theodoros adds it, under the heading Reasons Given. "Now it's evidence," he says.
>
> *Revised `failText`:* You find nothing missing. Theodoros sends the statement with its hole, a river that saw everything and stayed silent for no recorded reason.


### `ada25_act2`

> *Original `desc`:* Ottoman frontier post, Via Egnatia.

> *Revised `desc`:* The Ottoman post at Adrianople's western gate checks everything that comes in off the Egnatia road from Thessaloniki. The officer reads Greek, and the statement before him is laid out like a court deposition, with a witness who refused to testify against a king.
>
> *Revised `hint`:* Persuade the officer the deposition is about a river (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "The witness is a river, and the king is a demon." The officer reads the heading again, then the Reasons Given, and lets you through with a look that says he knows a few rivers like that.
>
> *Revised `failText`:* He holds the statement for the garrison's Greek clerk, who reads it overnight and returns it with a single remark in the margin: sensible river.


### `ada25_act3`

> *Original `desc`:* Philanthropenos's study, Adrianople.

> *Revised `desc`:* Manuel Philanthropenos is a Greek scholar living in the Ottoman capital, and he keeps his study as quiet as his opinions. Theodoros wants him to sign the statement as second reader. Philanthropenos reads it through twice. He says he understands the river very well, and he does not pick up his pen.
>
> *Revised `hint`:* Persuade Philanthropenos to sign as second reader (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "The river stayed silent and the story still blamed no one for it. That's what you'd be signing." He signs, small, at the bottom.
>
> *Revised `failText`:* He does not sign. "I live on the river's bank," he says, and slides the statement back to you.


### `ada25_act4`

> *Original `desc`:* Adrianople Greek community, monk's study.

> *Revised `desc`:* A monk in Adrianople's Greek community has heard about the statement and comes to Philanthropenos's door with a competing citation. In the same story, when the river would not answer, the deer of the forest turned their heads south and showed the prince the way. The monk wants the deer cited in place of the river.
>
> *Revised `hint`:* Work out what the monk wants the deer citation for (WIS · Insight, DC 11).
>
> *Revised `passText`:* He wants the deer to shame the river. "Cite both," you say. "The river was afraid and the deer weren't. That's the evidence." The monk agrees, and writes out the deer passage himself.
>
> *Revised `failText`:* You let the deer replace the river. The statement goes on to Weimar with brave animals in it and no frightened witness.


### `ada25_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Theodoros's statement: a witness who saw it all and said nothing, with the reason entered, Philanthropenos's small signature, and the monk's deer clipped to the back. He asks what a silent witness's account is worth to an archive.
>
> *Revised `hint`:* Tell Sweelinck what the river's silence records (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Who it was afraid of. That's testimony too." Sweelinck files the statement under The River's Account, and the deer with it, as corroboration.
>
> *Revised `failText`:* He files it under Unreliable Witnesses. The deer are filed separately, as natural history.


### `ada26_act1`

> *Original `desc`:* Bahram al-Amasyawi's study, Amasya.

> *Revised `desc`:* Bahram al-Amasyawi keeps a record of every story he can find where a man owed something to an animal. In the Rama story the old vulture king Jatayu saw the demon king carrying the queen off and fought him in the air. He was cut down, and he lived just long enough to tell the prince which way they had gone. The prince buried him with the rites he would have given his own father. Bahram wants the scene added to his record before it goes to Trebizond.
>
> *Revised `hint`:* Find what the prince's rites show about the debt (INT · Investigation, DC 11).
>
> *Revised `passText`:* The rites are a son's rites, not a hunter's or a king's. "So the debt was family," Bahram says, and enters it under a heading of its own.
>
> *Revised `failText`:* You record the fight and the death and miss the rites. Bahram enters the scene as a battle.


### `ada26_act2`

> *Original `desc`:* Pontic highland road, descending to Trebizond.

> *Revised `desc`:* On the Pontic highland road, where it drops toward Trebizond, a herdsmen's toll stops you. The herdsmen lose sheep to vultures every spring, and one of them can read enough to make out that your record praises one.
>
> *Revised `hint`:* Persuade the herdsmen to let a book that praises a vulture pass (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "This one fought a king to save a woman. Your vultures haven't done that." They laugh, take the toll, and let you through.
>
> *Revised `failText`:* They double the toll for the vulture. The book goes on to Trebizond, and your purse is lighter.


### `ada26_act3`

> *Original `desc`:* Alexios Philanthropos's study, Trebizond.

> *Revised `desc`:* Alexios Philanthropos, a natural philosopher in Trebizond, has studied vultures for twenty years and thinks Bahram's record is sentimental. Birds do not have duties, he says, and a dying vulture does not give directions. He has a cage of live ones in his courtyard to prove it. He asks you whether the story is about the bird at all.
>
> *Revised `hint`:* Answer Alexios's question about who the story is for (WIS · Insight, DC 12).
>
> *Revised `passText`:* "It's about the prince. Whatever the bird owed, he decided he owed it back." Alexios looks at his cage. "Then it's ethics," he says, "and not my field," and signs the record as read.
>
> *Revised `failText`:* You defend the vulture's sense of duty. Alexios writes a dry note on the bird's actual habits and pins it to the record.


### `ada26_act4`

> *Original `desc`:* Trebizond court, Komnenian patron visit.

> *Revised `desc`:* Emperor Alexios Komnenos's court in Trebizond has heard about the record, and a Komnenian patron wants it copied for the palace. He would pay for the copy, but he wants the vulture changed to an eagle, which is a more fitting bird for an emperor to own a book about.
>
> *Revised `hint`:* Persuade the patron to keep the vulture (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "An eagle wouldn't be remarkable. The vulture's the point." The patron grumbles, pays for the copy, and lets the original go to Weimar with the vulture in it.
>
> *Revised `failText`:* The palace copy gets an eagle. The original reaches Weimar late, with a note from the patron's secretary apologising for the delay.


### `ada26_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Bahram's record, with Alexios's signature and the patron's receipt clipped to it. A vulture who fought a king, gave his last words to a stranger's son, and was buried by him as a father. He asks who owed whom.
>
> *Revised `hint`:* Tell Sweelinck how the debt ran (WIS · Insight, DC 12).
>
> *Revised `passText`:* "The prince owed the bird, and he paid what a son pays." Sweelinck files the record under The Debt Across Species.
>
> *Revised `failText`:* He files it under Animal Fables. Bahram's heading, the debt was family, is not on the card.


### `ada27_act1`

> *Original `desc`:* Umar ibn Khalil's study, Baghdad Sufi quarter.

> *Revised `desc`:* Umar ibn Khalil has a question for the Sufi quarter in Baghdad, and he has taken it from the Rama story. A heavenly being was cursed into a monster with no head and a mouth in its belly, and it seized everything that passed within reach of its arms. The princes cut off its arms and burned the body, and from the fire the being came out restored. Then, still in the smoke, it gave them the best advice they had on the whole journey. Umar wants to know whether the monster's crimes were the being's.
>
> *Revised `hint`:* Read what Umar's question is really asking (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Whether a man answers for what he did in a form he didn't choose." Umar nods. "The jurists in Basra will say yes or no. I want to know if there's a third answer." He sends the question south.
>
> *Revised `failText`:* You answer the question as he asked it, yes or no. Umar sends it south anyway, and the third answer goes unmentioned.


### `ada27_act2`

> *Original `desc`:* Baghdad south gate, judicial monitor.

> *Revised `desc`:* At Basra's north gate, the one Basra calls the Baghdad gate, a judicial monitor from the qadi's court reads anything that comes down from the capital with a legal question in it. Umar's question asks whether a creature's crimes can be excused.
>
> *Revised `hint`:* Persuade the monitor the question excuses no one in Basra (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "The creature was headless, armless and burned. No one here qualifies." The monitor laughs and stamps the question for Hassan ibn Yusuf.
>
> *Revised `failText`:* He stamps it and copies it for the qadi's own file, where it will be cited in a case Umar never intended.


### `ada27_act3`

> *Original `desc`:* Hassan ibn Yusuf's study, Basra.

> *Revised `desc`:* Hassan ibn Yusuf, a jurisprudent in Basra, reads Umar's question with the scene beside it. In law, he says, there is the sane man who answers for his acts and the madman who does not. A being cursed into a body that eats is neither. He asks you to make the case for a third status.
>
> *Revised `hint`:* Make the case to Hassan for a third status (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "The curse was laid by someone, for a reason, and lifted by the princes. The acts in between were the curse's. The advice afterwards was his own." Hassan writes this down as a draft opinion.
>
> *Revised `failText`:* Hassan hears you out and files the being under madness. The opinion he drafts has two categories, as it always did.


### `ada27_act4`

> *Original `desc`:* Basra, defendant's advocate intervention.

> *Revised `desc`:* An advocate in Basra has heard about Hassan's draft and arrives at his study with a client in mind: a man who robbed a caravan after he was drugged by his own partners. He wants the draft opinion for his defense, and he wants it today.
>
> *Revised `hint`:* Judge whether the advocate's client fits the third status (WIS · Insight, DC 11).
>
> *Revised `passText`:* His client was put into the state by others, as the creature was cursed by others, and the advocate isn't stretching it. Hassan lets him copy the draft with the scene attached.
>
> *Revised `failText`:* You turn the advocate away. He copies the opinion from memory outside the door, and gets the scene wrong in court.


### `ada27_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Umar's question, Hassan's draft opinion, and the advocate's note of thanks. A heavenly being turned into a monster by a curse, freed by fire, and wise the moment it was free. He asks whether the archive should file it as a crime, an excuse or a lesson.
>
> *Revised `hint`:* Tell Sweelinck what the cursed form was (WIS · Insight, DC 12).
>
> *Revised `passText`:* "A status. The curse did the acts, and he gave the advice." Sweelinck files the question and the opinion under The Third Status, between Liability and Insanity.
>
> *Revised `failText`:* He files it under Monsters. Hassan's draft goes in behind it, where no jurist will look.


### `ada28_act1`

> *Original `desc`:* Yusuf al-Bayruti's study, Beirut.

> *Revised `desc`:* Yusuf al-Bayruti in Beirut studies the speech of envoys. In the Rama story the monkey-envoy Hanuman went to the demon king's court and spoke as a messenger should: whose envoy he was, what message he carried, what would happen if it was refused. The king ordered him killed. His own brother stopped him, since an envoy may not be killed, and so the court set the monkey's tail on fire instead. Yusuf has written a register of the envoy's speech, and he needs it checked.
>
> *Revised `hint`:* Check Yusuf's register against the envoy's speech (INT · Investigation, DC 11).
>
> *Revised `passText`:* The register is right except in one place: Yusuf left out the threat, and an envoy's message is incomplete without it. He puts it back. "Courtesy, message, consequence," he says. "Three parts."
>
> *Revised `failText`:* You pass the register as it is. Yusuf sends it with two parts of three, and a diplomat in Antioch will notice.


### `ada28_act2`

> *Original `desc`:* Mamluk coast road checkpoint, near Tripoli.

> *Revised `desc`:* At Antioch's coast gate a Mamluk checkpoint stops everything that comes up the coast road from Tripoli. The officer reads the register and finds it is a manual for addressing hostile kings.
>
> *Revised `hint`:* Persuade the officer the manual is about a monkey (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "A monkey, a demon king and a tail on fire." The officer reads the tail passage, decides no envoy of his sultan's would stand for it, and waves you on.
>
> *Revised `failText`:* He confiscates the register for the governor's chancery, which copies it, and returns it a week later with a chancery seal.


### `ada28_act3`

> *Original `desc`:* Ibrahim al-Antaki's study, Antioch.

> *Revised `desc`:* Ibrahim al-Antaki has served as an envoy to three courts, and he reads Yusuf's register in his study with a professional's interest. He asks you a question he says every envoy asks once. The king kept the rule against killing an envoy, and set his tail on fire anyway. Did the king break the rule or not?
>
> *Revised `hint`:* Answer Ibrahim's question about the tail (WIS · Insight, DC 12).
>
> *Revised `passText`:* "He kept the letter and broke the reason. The rule is there so the message gets home." Ibrahim nods slowly. "Then you understand diplomacy," he says, and signs the register.
>
> *Revised `failText`:* You say the king kept the rule. Ibrahim signs the register, and remarks that you would make a convenient ambassador for a bad king.


### `ada28_act4`

> *Original `desc`:* Antioch, parallel cases handover.

> *Revised `desc`:* Ibrahim has a file of real cases, envoys harmed short of death at courts from Cairo to Tabriz, and he offers them to go with the register. The chancery clerk who keeps the file says it may not leave Antioch.
>
> *Revised `hint`:* Persuade the clerk to release the parallel cases (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "They'll be filed next to a monkey who burned a city in return. Your envoys would like the company." The clerk lets the cases go, sealed.
>
> *Revised `failText`:* The clerk keeps the file. The register goes to Weimar with the monkey and no other cases beside it.


### `ada28_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Yusuf's register, Ibrahim's signature and the parallel cases. An envoy spoken to correctly, spared correctly, and set on fire, who ran across the roofs with his burning tail and set the city alight. He asks where the violation was.
>
> *Revised `hint`:* Tell Sweelinck who broke protocol (WIS · Insight, DC 12).
>
> *Revised `passText`:* "The court did, when it set fire to the envoy. The city burned with the same fire." Sweelinck files the register under The Protocol Violation.
>
> *Revised `failText`:* He files it under Diplomatic Forms. The burning city is in the text, and not in the index.


### `ada29_act1`

> *Original `desc`:* Khalil ibn Suleiman's study, Antioch.

> *Revised `desc`:* Khalil ibn Suleiman in Antioch has a property case from the Rama story. As the demon king carried the queen through the air, she wrapped her jewellery in her shawl and dropped it among the monkeys on a mountain below. Their king kept the bundle. Months later he showed it to the prince, and the prince's brother knew only the anklets, because he had never looked higher than the queen's feet. Khalil wants to know what the monkey-king was, legally, while he held it.
>
> *Revised `hint`:* Work out the custody problem in Khalil's case (INT · Investigation, DC 11).
>
> *Revised `passText`:* She dropped the bundle on purpose, to people who could see her falling. "So he wasn't a finder," Khalil says. "He was a trustee." He writes it up for Aleppo.
>
> *Revised `failText`:* You treat the bundle as lost property. Khalil writes it up that way and the monkey-king becomes a finder, entitled to a reward.


### `ada29_act2`

> *Original `desc`:* Mamluk checkpoint, Orontes bridge.

> *Revised `desc`:* At Aleppo's Antioch gate, where the road from the Orontes bridge ends, the Mamluk post reads anything about jewellery with care, since jewellery is taxed. Khalil's case is all jewellery.
>
> *Revised `hint`:* Persuade the officer there's nothing in the case to tax (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "The jewels are in a story, and the story's in Antioch." The officer reads a line, finds no weights or values, and lets you through.
>
> *Revised `failText`:* He assesses a duty on the case, as a document concerning valuables. You pay it.


### `ada29_act3`

> *Original `desc`:* Ahmad ibn Dawud's office, Aleppo legal district.

> *Revised `desc`:* Ahmad ibn Dawud keeps an office in Aleppo's legal district and a cabinet of found-property cases. He says Khalil's trusteeship has a match in his files, a merchant who threw his strongbox to strangers on the bank as his boat went down. He asks you to find which one.
>
> *Revised `hint`:* Find the comparable case in Ahmad's cabinet (INT · Investigation, DC 12).
>
> *Revised `passText`:* The boatman's strongbox, eleven years ago. The strangers held it for his heirs and were paid a trustee's fee, not a finder's reward. Ahmad puts it next to Khalil's case.
>
> *Revised `failText`:* You find a different strongbox, one that was lost, not thrown. Ahmad puts it next to Khalil's case anyway, and it weakens it.


### `ada29_act4`

> *Original `desc`:* Aleppo, merchant's court representative.

> *Revised `desc`:* A jewellers' representative has heard about Ahmad's comparison and comes to his office to object. If dropped jewellery is held in trust, the finders' trade in the souk loses half its stock. He wants the comparison withdrawn before it goes anywhere.
>
> *Revised `hint`:* Persuade the jewellers' representative to let the comparison stand (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "Only what's dropped on purpose, to someone, as a message. How much of your stock was thrown?" He thinks about it, and agrees the souk has nothing to fear from the queen.
>
> *Revised `failText`:* He takes the comparison to the market court, and it goes to Weimar with an objection from the jewellers attached.


### `ada29_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Khalil's case, Ahmad's comparison and the boatman's strongbox. A queen who dropped her jewels among strangers on her way into captivity, a monkey-king who kept them, and a brother who knew only the anklets. Sweelinck has a drawer for lost property. He asks if this goes in it.
>
> *Revised `hint`:* Tell Sweelinck what the ornaments were (WIS · Insight, DC 12).
>
> *Revised `passText`:* "They were placed. She dropped them where the right people would find them." Sweelinck files the case under The Placed Objects, with the anklets noted on the card.
>
> *Revised `failText`:* He files it under Lost Property. The queen did not lose anything, and the card says she did.


### `ada30_act1`

> *Original `desc`:* Nikephoros Angelos's study, Constantinople.

> *Revised `desc`:* Nikephoros Angelos in Constantinople is writing about warnings that were correct and unheard. In the Rama story the monkey-king Vali was challenged by his exiled brother, beat him, and was challenged again the same day. His wife Tara warned him: a beaten brother does not come back so soon without an ally, and she knew which one. Vali went out anyway, and an arrow from the trees killed him. Nikephoros needs to show the warning was right in every detail.
>
> *Revised `hint`:* Check Tara's warning against what happened (INT · Investigation, DC 12).
>
> *Revised `passText`:* The ally, the reason, the danger: every part came true. "So it was accurate," Nikephoros says, "and it changed nothing." He calls the treatise The Accurate Warning.
>
> *Revised `failText`:* You find the warning right in general and miss the ally she named. Nikephoros calls it a premonition, which is less than it was.


### `ada30_act2`

> *Original `desc`:* Ottoman checkpoint, Constantinople western gate.

> *Revised `desc`:* At Adrianople's eastern gate, the one the garrison calls the Bosphorus gate because everything from Constantinople comes through it, the Ottoman officer reads anything about warnings to rulers. Nikephoros's treatise is about nothing else.
>
> *Revised `hint`:* Persuade the officer the treatise warns no one he serves (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "It's about a monkey-king who didn't listen to his wife." The officer says his sultan listens to everybody, and lets you through laughing.
>
> *Revised `failText`:* He holds the treatise for the garrison's scholar, who reads it in a night and returns it with Hm in the margin.


### `ada30_act3`

> *Original `desc`:* Mehmed ibn Ahmad's study, Adrianople.

> *Revised `desc`:* Mehmed ibn Ahmad in Adrianople reads Nikephoros's treatise and says the Greek has missed the point. It is a story about brothers, he says, and the warning is a detail. He will add his commentary only if the treatise is renamed. He waits to hear why he should not.
>
> *Revised `hint`:* Persuade Mehmed the warning is the point (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "The brothers fought twice. Only one of those days had a warning, and that's the day Vali died." Mehmed concedes, keeps the title, and writes a page on brothers anyway.
>
> *Revised `failText`:* He renames it The Brothers. Nikephoros's title survives as a subtitle in smaller script.


### `ada30_act4`

> *Original `desc`:* Adrianople, military historian's parallel offer.

> *Revised `desc`:* A military historian in Adrianople hears the treatise discussed and offers a parallel: a Byzantine emperor at Manzikert, three hundred years ago, who was warned about his flanks and rode out anyway. He wants it added as an appendix. He also wants it understood that his emperor was braver than any monkey.
>
> *Revised `hint`:* Judge whether the historian's parallel fits (WIS · Insight, DC 11).
>
> *Revised `passText`:* It fits, and not for the reason he thinks. "Both men heard the warning and decided it didn't apply to them." The historian decides he can live with that, and writes the appendix.
>
> *Revised `failText`:* You accept the parallel as offered, bravery and all. The appendix praises the emperor and forgets the warning.


### `ada30_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Nikephoros's treatise, Mehmed's page on brothers, and the historian's Manzikert. A wife who told her king exactly what was waiting for him, and a king who went out to meet it. Sweelinck asks whether Vali failed to hear, or heard and chose.
>
> *Revised `hint`:* Tell Sweelinck what Vali did with the warning (WIS · Insight, DC 12).
>
> *Revised `passText`:* "He heard every word, and decided the challenge mattered more." Sweelinck files the treatise under The Decision Not to Hear.
>
> *Revised `failText`:* He files it under Ignored Counsel. The word ignored lets Vali off, and the card keeps it.

## Appendix P — twenty-second pass, ADA-31 to 37 written from their seeds

Seeds as in Appendix L: a place in `desc`, the two generic sentences, no `hint`.

### `ada31_act1`

> *Original `desc`:* Masud al-Halabi's study, Aleppo.

> *Revised `desc`:* Masud al-Halabi in Aleppo is writing about a dying man's questions. In the Rama story the monkey-king Vali was fighting his brother when an arrow came out of the trees and dropped him. Before he died he asked the prince who shot it why he had done it from hiding, while Vali was fighting someone else, over a quarrel that wasn't his. The prince answered him at length. Masud has both speeches copied out, and he asks you to find the question the prince never answered.
>
> *Revised `hint`:* Find the question in Vali's speech that the prince's answer leaves out (INT · Investigation, DC 12).
>
> *Revised `passText`:* The prince answers why Vali deserved to die. He never answers why from the trees. "So the method stands unanswered," Masud says, and heads his copy The Dying Interrogation.
>
> *Revised `failText`:* You find the prince's answer complete. Masud sends the copy south without the note he would have written.


### `ada31_act2`

> *Original `desc`:* Mamluk military caravan, road south.

> *Revised `desc`:* A Mamluk military caravan comes into Damascus with you in its dust, and at the gate its commander asks to see what a traveller from Aleppo is carrying to the city's lawyers. He reads the heading, then the dying king's complaint about an arrow from cover, and asks whether this is a book against ambush.
>
> *Revised `hint`:* Persuade the commander the book takes no side on ambush (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "It asks the question. It doesn't answer it." The commander, who has laid a few ambushes, says that is the right way round, and sends you on to the lawyers' quarter.
>
> *Revised `failText`:* He keeps the copy for his officers to read, and they argue over it for two days. It comes back with a cavalry captain's notes in the margin.


### `ada31_act3`

> *Original `desc`:* Khalid ibn Umar's office, Damascus.

> *Revised `desc`:* Khalid ibn Umar keeps an office in Damascus for questions of treaty law. He reads Masud's copy and says the prince had an alliance with Vali's brother, sworn before the fight. An ally's duty can justify a great deal. He asks you whether it justifies the trees.
>
> *Revised `hint`:* Persuade Khalid to keep the question open (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "The alliance tells you why he shot. It doesn't tell you why he hid." Khalid writes his opinion on the alliance and adds a line saying the method is outside it.
>
> *Revised `failText`:* Khalid writes that the alliance covers it all. Masud's question goes on to the academy with an answer bolted to it.


### `ada31_act4`

> *Original `desc`:* Damascus, military academy dissent offer.

> *Revised `desc`:* A teacher from the Damascus military academy has read Khalid's opinion and wants to add a dissent. Fair combat has rules, he says, and the prince broke them, whatever his reasons. He offers his dissent for the record and asks what you think of it.
>
> *Revised `hint`:* Judge whether the teacher's dissent belongs in the record (WIS · Insight, DC 11).
>
> *Revised `passText`:* It does. It's the question Vali asked, argued by someone who teaches soldiers. Khalid lets it go in after his own opinion.
>
> *Revised `failText`:* You turn it down as a soldier's grievance. The record reaches Weimar with one side argued.


### `ada31_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Masud's copy, Khalid's opinion on the alliance and the academy's dissent. A king shot from cover while he fought someone else, a dying question about the method, and a long answer that doesn't cover it. He asks whether the archive should file it as answered.
>
> *Revised `hint`:* Tell Sweelinck whether Vali's question was answered (WIS · Insight, DC 12).
>
> *Revised `passText`:* "The answer's on record, and the question still stands. File both." Sweelinck files it under The Standing Question and the Record, and leaves the folder open.
>
> *Revised `failText`:* He files it under Justified Killings. The dissent goes in behind the opinion, where nobody will read it.


### `ada32_act1`

> *Original `desc`:* Vardan Grigoryan's study, Erzincan.

> *Revised `desc`:* Vardan Grigoryan in Erzincan collects stories in which telling the truth heals the teller. In the Rama story the old vulture Sampati had no wings. They burned off when he flew between his younger brother and the sun. He was told they would grow back on the day he helped the prince's search. When the searchers came, he told them where the queen was held, and as he spoke, his feathers came back. He was also the brother of the vulture who had died fighting for her.
>
> *Revised `hint`:* Find what Vardan's account of the healing leaves unsaid (WIS · Insight, DC 11).
>
> *Revised `passText`:* The searchers told him first that his brother was dead. He gave his testimony grieving. Vardan adds the line, and says it is the better story for it.
>
> *Revised `failText`:* You find nothing missing. Vardan's account has the wings and not the grief.


### `ada32_act2`

> *Original `desc`:* Zigana pass checkpoint, eastern approach.

> *Revised `desc`:* The checkpoint at the foot of the Zigana road, where it comes down to Trebizond's landward gate, belongs to the empire's customs. The officer reads the first page of Vardan's account and asks why an Armenian is sending stories about birds to a monastery.
>
> *Revised `hint`:* Persuade the officer the account is meant for the monks (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "Father Nikolaos collects miracles. This one's a vulture's." The officer crosses himself in case and lets you through.
>
> *Revised `failText`:* He holds it until a monk from the monastery comes down to vouch for you, which takes a day.


### `ada32_act3`

> *Original `desc`:* Father Nikolaos's study, Trebizond monastery.

> *Revised `desc`:* Father Nikolaos keeps the saints' lives in the monastery's library in Trebizond. He reads Vardan's account and says he has its twin: a monk who was struck dumb for a lie, and whose voice came back on the day he told the truth. He asks whether you see the parallel or only the feathers.
>
> *Revised `hint`:* Show Father Nikolaos how the two stories match (WIS · Insight, DC 12).
>
> *Revised `passText`:* "In both of them the loss was a debt, and speaking paid it." Nikolaos copies his monk's life to go with the vulture's, and writes Parallel across the top.
>
> *Revised `failText`:* You see the feathers. Nikolaos sends the account on without his monk, saying the likeness would only confuse a Latin.


### `ada32_act4`

> *Original `desc`:* Trebizond monastery, deacon's verification.

> *Revised `desc`:* Nothing leaves the monastery library without the bishop's deacon checking it. The deacon has read the two stories side by side and objects. One is a saint and the other is a bird out of a pagan book, and he will not let them leave Trebizond in the same parcel.
>
> *Revised `hint`:* Persuade the deacon to let the two stories go together (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "Father Nikolaos put them together, not me. The bird is the one being compared." The deacon allows a comparison, signs the parcel, and sends it to Weimar.
>
> *Revised `failText`:* The deacon separates them. The vulture goes to Weimar alone, and the saint stays in Trebizond.


### `ada32_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Vardan's account of a vulture who lost his wings saving his brother and grew them back telling the truth, with Father Nikolaos's monk beside it. He asks what grew the wings back.
>
> *Revised `hint`:* Tell Sweelinck what paid for Sampati's wings (WIS · Insight, DC 12).
>
> *Revised `passText`:* "The telling. The debt was paid when he spoke." Sweelinck files both stories under The Cost Discharged.
>
> *Revised `failText`:* He files the vulture under Miracles and the monk under Saints, and the parallel between them is gone.


### `ada33_act1`

> *Original `desc`:* Yusuf ibn Ibrahim's study, Amid.

> *Revised `desc`:* Yusuf ibn Ibrahim in Amid is writing about a building that cannot stand. In the Rama story the searchers went into a cave looking for water and found a palace under the mountain, made of gold, with light and no sun, and trees in fruit. An old woman who lived there fed them and told them a demon architect had built it. To leave, they had to shut their eyes, and when they opened them they were outside. Yusuf wants the impossibilities listed before his treatise goes to Basra.
>
> *Revised `hint`:* List what makes the cave impossible (INT · Investigation, DC 11).
>
> *Revised `passText`:* The light with no source, the fruit with no season, and the way out that needs no door. Yusuf numbers them and writes The Structural Impossibility at the top.
>
> *Revised `failText`:* You list the gold and the fruit and miss the way out. Yusuf's treatise has two impossibilities and should have three.


### `ada33_act2`

> *Original `desc`:* Jalayirid customs post, near Mosul.

> *Revised `desc`:* The Jalayirid customs post on Basra's Tigris quay takes the boats that come down from Mosul. The clerk reads Yusuf's treatise and sees gold, palaces and a hidden mountain, and asks you where the mountain is.
>
> *Revised `hint`:* Persuade the clerk the gold in the treatise is not taxable (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "In a story. You can only leave it with your eyes shut." The clerk laughs, says that describes most of what comes down the river, and stamps your pass.
>
> *Revised `failText`:* He records the treatise as a report of mineral deposits, and sends a copy to the governor's mines office.


### `ada33_act3`

> *Original `desc`:* Hasan ibn Dawud's engineering office, Basra.

> *Revised `desc`:* Hasan ibn Dawud runs an engineering office in Basra: dikes, canals and the roofs of the big warehouses. Yusuf wants him to say whether the cave could be built. Hasan says engineers don't read fables, but he hasn't yet told you to leave.
>
> *Revised `hint`:* Persuade Hasan to read the cave as an engineer (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "Tell Yusuf which part is hardest, and he'll know which part is the miracle." Hasan reads it. He says the roof and the light he could fake with light-wells. The door, he says, nobody could build.
>
> *Revised `failText`:* Hasan won't read it. The treatise goes on without an engineer's opinion on it.


### `ada33_act4`

> *Original `desc`:* Basra, natural philosopher's competing framework.

> *Revised `desc`:* A natural philosopher in Basra has heard Hasan's verdict and calls on him with a competing analysis. The cave was never a building, he says. The searchers were starving, and starving men see palaces. He wants his analysis to replace Hasan's.
>
> *Revised `hint`:* Weigh the philosopher's analysis against Hasan's (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Both go. One says what's impossible, the other says why they might have seen it anyway." The philosopher accepts second place in the parcel.
>
> *Revised `failText`:* You let the hunger replace the engineering. The treatise reaches Weimar with the cave explained away.


### `ada33_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Yusuf's three impossibilities, Hasan's note on the door and the philosopher's hunger. A golden palace under a mountain, which the searchers left with their eyes shut. He asks how the archive files a record of something that cannot exist.
>
> *Revised `hint`:* Tell Sweelinck how to file the cave (WIS · Insight, DC 12).
>
> *Revised `passText`:* "As a record. What they reported is a fact, and whether the cave was one is another drawer." Sweelinck files it under The Impossible Record.
>
> *Revised `failText`:* He files it under Fables. The engineer's opinion is filed with it and will not be found by engineers.


### `ada34_act1`

> *Original `desc`:* Mahmud ibn Rashid's madrasa study, Cairo.

> *Revised `desc`:* Mahmud ibn Rashid teaches in a Cairo madrasa, and he is writing about prophets who have nothing to gain. In the Rama story the demon women guarding the captive queen were threatening her when the oldest of them, Trijata, woke from a dream. She had seen the demon king's ruin and the prince's victory, and she told the others to stop threatening the queen while they still could. Mahmud calls her the disinterested prophet, and asks you whether the name is right.
>
> *Revised `hint`:* Judge whether Trijata gains anything from her dream (WIS · Insight, DC 12).
>
> *Revised `passText`:* "She loses by it. Her king falls in it." Mahmud nods. "Then she's not disinterested," he says. "She's against her interest. That's better," and he renames the chapter.
>
> *Revised `failText`:* You agree the name is right. Mahmud sends it to Jerusalem as written, and a reader there will find what he missed.


### `ada34_act2`

> *Original `desc`:* Mamluk checkpoint, Sinai road.

> *Revised `desc`:* At the checkpoint at Cairo's eastern gate, where the Sinai road starts, the Mamluk officer reads anything going to Jerusalem's scholars. Mahmud's chapter is about a prophecy of a king's fall.
>
> *Revised `hint`:* Persuade the officer the prophecy is about a demon king (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "An island king with ten heads." The officer counts the heads in the text and decides none of them are the sultan's.
>
> *Revised `failText`:* He sends the chapter to the citadel to be read by someone with more authority, and you wait a day at the gate.


### `ada34_act3`

> *Original `desc`:* Baraka ibn Yusuf's study, Jerusalem.

> *Revised `desc`:* Baraka ibn Yusuf in Jerusalem's lower court has written the standard for when a dream counts as evidence: the dreamer must be sound, the dream must be clear, and it must be confirmed by what happens. He reads Mahmud's chapter and asks you which of his three tests Trijata passes.
>
> *Revised `hint`:* Test Trijata's dream against Baraka's standard (WIS · Insight, DC 12).
>
> *Revised `passText`:* "All three, and a fourth you haven't written. She had every reason to dream otherwise." Baraka adds the fourth test to his standard in the margin.
>
> *Revised `failText`:* You give him the three. Baraka signs the chapter as meeting his standard, which it does, and no more.


### `ada34_act4`

> *Original `desc`:* Jerusalem, theologian's source objection.

> *Revised `desc`:* A theologian in Jerusalem objects to the chapter before it leaves. A prophecy, he says, cannot come from a demon. If Trijata dreamed true, it was an accident, and an accident is not evidence. He wants the chapter withdrawn.
>
> *Revised `hint`:* Answer the theologian's objection about the dreamer (WIS · Insight, DC 11).
>
> *Revised `passText`:* "Then call it testimony, not prophecy. A guard who tells you her own side will lose is a witness worth hearing." The theologian allows testimony, and the chapter goes to Weimar.
>
> *Revised `failText`:* The theologian's objection is attached to the chapter. It reaches Weimar with a note calling its subject a demon's accident.


### `ada34_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Mahmud's chapter, Baraka's fourth test and the theologian's word, testimony. A demon guard who dreamed her own king's ruin and warned the others to be kind to his prisoner. He asks why anyone should believe her.
>
> *Revised `hint`:* Tell Sweelinck why Trijata is credible (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Because she's on the other side. She had every reason to dream otherwise." Sweelinck files it under The Credible Enemy.
>
> *Revised `failText`:* He files it under Dreams and Omens. The other side is not mentioned on the card.


### `ada35_act1`

> *Original `desc`:* Mariam bint Khaled's study, Beirut.

> *Revised `desc`:* Mariam bint Khaled in Beirut is writing about a rescue that was refused. In the Rama story the envoy Hanuman found the captive queen in the demon king's grove and offered to carry her home on his back that night. She refused. She would not leave by stealth, she said, or in another's arms. The prince must come for her himself. Instead she gave Hanuman the jewel from her hair to take to him. Mariam asks you why she refused.
>
> *Revised `hint`:* Work out what the queen's refusal was about (WIS · Insight, DC 12).
>
> *Revised `passText`:* "It was about how she came back, not whether. A rescue by stealth would have been a theft." Mariam writes The Form of the Act at the head of her pages.
>
> *Revised `failText`:* You call it fear of the leap. Mariam writes that down and crosses it out after you have gone.


### `ada35_act2`

> *Original `desc`:* Mamluk coast road checkpoint, near Tripoli.

> *Revised `desc`:* At Antioch's coast gate the Mamluk checkpoint reads what comes up from Tripoli. The officer finds that Mariam's pages are about a woman who refused to be rescued and wants to know what her family thought.
>
> *Revised `hint`:* Persuade the officer the pages raise no family question (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "Her husband came for her with an army. The family was satisfied." The officer thinks that is the right ending and waves you through.
>
> *Revised `failText`:* He sends for a clerk to read it, who spends the afternoon on it and approves it with a sigh.


### `ada35_act3`

> *Original `desc`:* Theodoros al-Antaki's study, Antioch.

> *Revised `desc`:* Theodoros al-Antaki in Antioch argues that some things are done right only one way. A marriage made by fraud is no marriage, and a rescue made by stealth is no rescue. He has read Mariam's pages and wants to add his argument to them, but only if you can tell him why the queen sent the jewel.
>
> *Revised `hint`:* Persuade Theodoros the jewel belongs in his argument (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "It's the summons. She couldn't go, so she sent the jewel to say come properly." Theodoros adds a page, The Intrinsic Procedure, and puts the jewel at the centre of it.
>
> *Revised `failText`:* Theodoros adds his argument and leaves the jewel out. His page explains the refusal and not what came after.


### `ada35_act4`

> *Original `desc`:* Antioch, second philosopher's pride objection.

> *Revised `desc`:* A second philosopher in Antioch has read both papers and calls the refusal pride. Hanuman could have carried her home that night, he says, and instead there was a war, and thousands died for the form of the thing. He wants his objection filed with the rest.
>
> *Revised `hint`:* Judge the philosopher's objection about the war (WIS · Insight, DC 11).
>
> *Revised `passText`:* "Then file it. He's asking what the form was worth, and that's the right question." Mariam accepts his page into the parcel.
>
> *Revised `failText`:* You dismiss it as cynicism. The parcel goes to Weimar without the cost of the war in it.


### `ada35_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Mariam's pages, Theodoros's argument and the objection about the dead. A queen who wouldn't be carried home by stealth, and a jewel sent in her place. He asks what the jewel did.
>
> *Revised `hint`:* Tell Sweelinck what the jewel did (WIS · Insight, DC 12).
>
> *Revised `passText`:* "It proved she was alive and would wait. That made it a war instead of a theft." Sweelinck files the parcel under The Token That Creates the War.
>
> *Revised `failText`:* He files it under Love Tokens. The war is not on the card.


### `ada36_act1`

> *Original `desc`:* Basilios al-Antaki's study, Antioch.

> *Revised `desc`:* Basilios al-Antaki keeps what survived of the old principality's records in Antioch, a conquered city's archive in a conquered city. He is writing about the demon king's queen, Mandodari. In the Rama story the envoy, searching the palace at night, found her asleep in splendour and took her for the captive queen until he saw she slept content. Later she was the one who warned the king to give the captive back, and she mourned him when he fell. Basilios asks you to find where the story first misreads her.
>
> *Revised `hint`:* Find the first time the story mistakes Mandodari (INT · Investigation, DC 11).
>
> *Revised `passText`:* In the bedchamber, where she is taken for another woman. "So the story mistakes her before anyone else does," Basilios says, and heads his paper The Conquered Archive.
>
> *Revised `failText`:* You find the lament and miss the bedchamber. Basilios's paper starts where her story ends.


### `ada36_act2`

> *Original `desc`:* Mamluk road checkpoint, northern Syria.

> *Revised `desc`:* At Aleppo's north road gate the Mamluk post reads anything that comes from Antioch's old records. The officer sees that Basilios's paper speaks well of a queen whose city fell.
>
> *Revised `hint`:* Persuade the officer the paper praises no fallen house he knows (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "A demon queen, on an island, whose city fell to monkeys." The officer grants that he has no orders about monkeys, and lets you in.
>
> *Revised `failText`:* He holds the paper for the citadel's reader, who returns it with Antioch underlined wherever it appears.


### `ada36_act3`

> *Original `desc`:* Ibrahim ibn Suleiman's archive office, Aleppo.

> *Revised `desc`:* Ibrahim ibn Suleiman runs an archive office in Aleppo with a collection of laments by the wives of defeated kings. He reads Basilios's paper and says he would take Mandodari's lament into the collection, but only the lament, without the warning that came before it.
>
> *Revised `hint`:* Persuade Ibrahim to take the warning with the lament (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "She mourns him the way she does because she told him so first." Ibrahim takes both and files the warning in front.
>
> *Revised `failText`:* Ibrahim takes the lament only. The warning goes on to Weimar alone, without the grief that follows it.


### `ada36_act4`

> *Original `desc`:* Aleppo, Vibhishana-release angle.

> *Revised `desc`:* A scholar in Aleppo offers a better copy of the lament, from a version in which the defector brother, who became king after the war, released the queen's words himself. The copy is fuller and handsomer. It also comes through the winner's hands.
>
> *Revised `hint`:* Judge whether to take the winner's copy (WIS · Insight, DC 11).
>
> *Revised `passText`:* Take it, and write down whose hands it passed through. Ibrahim notes on the copy: released by the new king.
>
> *Revised `failText`:* You take it without noting the release. The copy reaches Weimar looking like her own words.


### `ada36_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Basilios's paper, Ibrahim's warning and lament, and the copy from the new king's hands. A queen mistaken for another woman, who warned her husband and mourned him, and whose words survive through the brother who won. He asks who keeps a loser's warning.
>
> *Revised `hint`:* Tell Sweelinck who kept Mandodari's warning (WIS · Insight, DC 12).
>
> *Revised `passText`:* "The winners did, and that's why you note it and keep it." Sweelinck files the papers under The Record of the Warning.
>
> *Revised `failText`:* He files it under Laments. The warning is in the folder and not in the index.


### `ada37_act1`

> *Original `desc`:* Ahmad al-Iskandarani's study, Alexandria.

> *Revised `desc`:* Ahmad al-Iskandarani in Alexandria is writing about intelligence given out of pity. In the Rama story the demon king showed the captive queen a severed head made to look like her husband's. One of the demon women, Sarama, came to her afterward and told her the truth. It was a trick, her husband was alive, and Sarama would tell her what the king's council said. Ahmad asks you to find what Sarama got for it.
>
> *Revised `hint`:* Find what Sarama gained by telling the queen the truth (INT · Investigation, DC 12).
>
> *Revised `passText`:* Nothing. No pay, no promise, no revenge. Ahmad heads his paper The Compassion Intelligence and underlines nothing.
>
> *Revised `failText`:* You find a motive that isn't in the text. Ahmad writes it down as a possibility, and it weakens his paper.


### `ada37_act2`

> *Original `desc`:* Mamluk delta checkpoint, Nile road.

> *Revised `desc`:* At Cairo's river gate, where the boats come up the Nile from the delta, the Mamluk post reads anything about informants. Ahmad's paper is about a woman who passed her king's council to his prisoner.
>
> *Revised `hint`:* Persuade the officer the paper teaches no one to inform (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "She did it for nothing. Nobody in Cairo could copy that." The officer says that is true of Cairo and lets you through.
>
> *Revised `failText`:* He keeps a copy for the city's chief of police, who will read it closely.


### `ada37_act3`

> *Original `desc`:* Rashid ibn Ahmad's madrasa, Cairo.

> *Revised `desc`:* Rashid ibn Ahmad teaches at a madrasa in Cairo and has a taxonomy of informants in four kinds: the paid, the forced, the believer and the vengeful. He reads Ahmad's paper and wants to put Sarama in one of the four.
>
> *Revised `hint`:* Persuade Rashid that Sarama fits none of his four (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "She wasn't paid, forced, converted or wronged. She was sorry for the prisoner." Rashid reads his four headings again and leaves a space under them.
>
> *Revised `failText`:* Rashid files her as a believer. His taxonomy keeps four kinds.


### `ada37_act4`

> *Original `desc`:* Cairo madrasa, fifth-category dispute.

> *Revised `desc`:* Rashid's students argue over the space under the four headings. One says pity is a weakness, not a motive. Another says it is the most dangerous kind, since no one can buy it back. Rashid asks you to settle it.
>
> *Revised `hint`:* Settle whether pity is a fifth kind of informant (WIS · Insight, DC 11).
>
> *Revised `passText`:* "It's a fifth kind, and the hardest to stop, since there's nothing to offer it instead." Rashid writes The Fifth Category in the space.
>
> *Revised `failText`:* You call it weakness. The students go on arguing, and the space stays empty.


### `ada37_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Ahmad's paper and Rashid's taxonomy with the fifth heading written in. A demon woman who saw a prisoner shown her husband's false head and told her the truth for nothing. He asks where the archive keeps that.
>
> *Revised `hint`:* Tell Sweelinck where Sarama belongs (WIS · Insight, DC 12).
>
> *Revised `passText`:* "With the intelligence, under its own heading. She was the best source in the city." Sweelinck files it under The Compassion Archive.
>
> *Revised `failText`:* He files it under Kind Deeds. No one who reads intelligence will find it there.

## Appendix Q — twenty-third pass, ADA-38 to 48 written from their seeds

Seeds as in Appendix L: a place in `desc`, the two generic sentences, no `hint`.

### `ada38_act1`

> *Original `desc`:* Yusuf ibn Ahmad's study, Bursa.

> *Revised `desc`:* Yusuf ibn Ahmad in Bursa is writing about a promise without conditions. In the Rama story the demon king's own brother crossed over to the prince's camp and asked for shelter. The prince's allies said he was surely a spy and should be killed or sent back. The prince said he would shelter anyone who came asking, even the demon king himself if he came. Yusuf asks you whether the prince believed the brother.
>
> *Revised `hint`:* Work out what the prince's promise rested on (WIS · Insight, DC 12).
>
> *Revised `passText`:* "It didn't rest on believing him. It rested on him asking." Yusuf heads his treatise The Absolute Obligation and sends it to Nicaea.
>
> *Revised `failText`:* You say the prince trusted the brother's face. Yusuf writes that down, and the treatise goes to Nicaea arguing for good judgement instead of a promise.


### `ada38_act2`

> *Original `desc`:* Ottoman checkpoint, Bithynian plain.

> *Revised `desc`:* At Nicaea's gate, where the Bithynian road comes in, the Ottoman post questions travellers about who they have sheltered on the way. Yusuf's treatise argues that a prince should shelter his enemy's brother without asking any questions.
>
> *Revised `hint`:* Persuade the officer the treatise shelters no one he is looking for (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "A demon's brother, and the demon's still on his island." The officer, who has a list of real names, finds none of them in it and lets you through.
>
> *Revised `failText`:* He holds the treatise while he checks it against his list, which takes a day, and returns it with no names found.


### `ada38_act3`

> *Original `desc`:* Georgios Palaiologos's study, Nicaea.

> *Revised `desc`:* Georgios Palaiologos in Nicaea knows the church canons on sanctuary, which give the altar's protection to anyone who reaches it, murderer or not. He reads Yusuf's treatise and says the canons and the prince agree. But he will only add the canons if you can tell him where the two part.
>
> *Revised `hint`:* Persuade Georgios that the prince went further than the canons (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "The altar shelters whoever reaches it. The prince said he'd shelter the king who started the war." Georgios adds the canons, and a line saying the prince's promise is the larger one.
>
> *Revised `failText`:* You tell him they are the same. Georgios adds the canons without comment, and the treatise loses its sharpest point.


### `ada38_act4`

> *Original `desc`:* Nicaea, military law edge-case objection.

> *Revised `desc`:* A teacher of military law in Nicaea objects before the treatise leaves. A commander who shelters every deserter will shelter spies, he says. The prince was lucky the brother was honest. He wants his objection attached.
>
> *Revised `hint`:* Weigh the military teacher's objection (WIS · Insight, DC 11).
>
> *Revised `passText`:* "Attach it. He's right about the risk, and the prince took it knowing." The teacher's objection goes in, and it makes the promise look braver.
>
> *Revised `failText`:* You refuse the objection. The treatise goes to Weimar with no cost on record, as if the promise were safe.


### `ada38_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Yusuf's treatise, Georgios's canons and the military teacher's objection. A prince who said he would shelter anyone who asked, even the enemy king, while his allies called the man at the gate a spy. He asks whether the promise had a condition.
>
> *Revised `hint`:* Tell Sweelinck whether the shelter was conditional (WIS · Insight, DC 12).
>
> *Revised `passText`:* "None. A condition would have had to be checked at the gate, and then it would have been a test." Sweelinck files the treatise under The Unconditional.
>
> *Revised `failText`:* He files it under Asylum, with the canons. The enemy king is not on the card.


### `ada39_act1`

> *Original `desc`:* Nikephoros Bryennios's study, Constantinople.

> *Revised `desc`:* Nikephoros Bryennios in Constantinople is writing about a causeway that should not have stood. In the Rama story the army reached the sea with the demon king's island on the far side. The builder Nala laid a causeway across the strait out of boulders, trees and mountains, and the stones floated. In five days the army walked over. Nikephoros has worked out how long it would have taken without the miracle, and asks you to check his sums.
>
> *Revised `hint`:* Check Nikephoros's sums for the causeway (INT · Investigation, DC 11).
>
> *Revised `passText`:* His sums are right, and the answer is never: no foundation could reach the seabed. "So everything depends on the floating," Nikephoros says, and calls his paper The Impossible Causeway.
>
> *Revised `failText`:* You find an error that is not there. Nikephoros corrects it, and his sums now say the causeway was merely difficult.


### `ada39_act2`

> *Original `desc`:* Ottoman checkpoint, Via Egnatia.

> *Revised `desc`:* On the Egnatia road a mile outside Thessaloniki's eastern gate, an Ottoman post checks what goes into the Greek city. The officer reads Nikephoros's paper and finds plans for crossing a strait with an army.
>
> *Revised `hint`:* Persuade the officer the paper is about a strait no army of his needs (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "The stones float in it. Do yours?" The officer laughs and lets you through to the city.
>
> *Revised `failText`:* He keeps the paper overnight for an engineer at the garrison, who returns it with a note: impossible, but interesting.


### `ada39_act3`

> *Original `desc`:* Tarchaneiotes's study, Thessaloniki.

> *Revised `desc`:* Theodoros Tarchaneiotes in Thessaloniki builds harbour walls when he isn't reading. He goes through Nikephoros's paper as if it were a contract. He says every part of it is buildable except one, and asks you which.
>
> *Revised `hint`:* Find the one part of the causeway no builder could make (INT · Investigation, DC 12).
>
> *Revised `passText`:* The floating. The rest, the stone-chains, the timber and the labour, any harbour master could plan. Theodoros writes Structural Review on the paper and marks the one gap.
>
> *Revised `failText`:* You choose the length. Theodoros shows you his own harbour mole, longer per man than Nala's, and marks the floating himself.


### `ada39_act4`

> *Original `desc`:* Thessaloniki, official's political use attempt.

> *Revised `desc`:* An official of Thessaloniki's council has heard about Tarchaneiotes's review. He wants the paper cited in a petition to the emperor, as proof that a causeway could join the city to its lost lands if the money were found. He would like you to leave the paper with him.
>
> *Revised `hint`:* Persuade the official not to use the paper for his petition (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "Tarchaneiotes marked the one part that can't be built. Your petition would need that part." The official reads the mark and lets the paper go.
>
> *Revised `failText`:* He cites it anyway. The petition reaches the emperor, and the paper reaches Weimar a month late.


### `ada39_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Nikephoros's sums and Tarchaneiotes's review, with its single mark. A causeway across a strait, every part of it buildable but one, and that part was floating stone. He asks where the story puts its miracle.
>
> *Revised `hint`:* Tell Sweelinck where the causeway's miracle is (WIS · Insight, DC 12).
>
> *Revised `passText`:* "In one place, and only there. Everything else is builders' work, and the story knows it." Sweelinck files the papers under The Gap in the Engineering.
>
> *Revised `failText`:* He files it under Wonders. The builders' work goes in with it and nobody will look there.


### `ada40_act1`

> *Original `desc`:* Argyropoulos's brother's military medical study, Trebizond.

> *Revised `desc`:* A military physician in Trebizond, brother of the scholar Argyropoulos, has written a report on a weapon from the Rama story. The demon king's son shot arrows that turned into serpents in the air and bound both princes where they stood, until they lay as if dead. Then the great eagle Garuda came down, the serpents fled from their old enemy, and the princes stood up whole. He asks you what kind of weapon his report is about.
>
> *Revised `hint`:* Tell the physician what kind of weapon the serpents were (WIS · Insight, DC 12).
>
> *Revised `passText`:* "A living one. It could be scared off." He likes that, and heads the report The Biological Weapon Report, with a note on the eagle.
>
> *Revised `failText`:* You call it poison. The physician writes a section on antidotes that the story does not need.


### `ada40_act2`

> *Original `desc`:* Eretna principality checkpoint, Pontic highland road.

> *Revised `desc`:* At Sivas's northern gate, where the Pontic highland road comes in, the Eretna principality's post reads what comes from Trebizond. The officer finds a physician's report on a weapon that binds men with snakes.
>
> *Revised `hint`:* Persuade the officer the report describes no weapon he needs to fear (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "An eagle ends it. Do you have eagles?" The officer looks at the mountains, says they have plenty, and stamps your pass.
>
> *Revised `failText`:* He sends the report to the emir's physician, who reads it overnight and asks to keep a copy.


### `ada40_act3`

> *Original `desc`:* Muhsin al-Sivasi's study, Sivas.

> *Revised `desc`:* Muhsin al-Sivasi practises medicine in Sivas and writes about it. He reads the Trebizond report and says it is good medicine and bad soldiering, since nobody stops a weapon by summoning a bird. He would add his analysis only if you can show him the eagle is medicine.
>
> *Revised `hint`:* Persuade Muhsin the eagle belongs in a medical analysis (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "The serpents didn't lose to the princes. They fled what eats them. That's a cure by an enemy, like a fever burned out." Muhsin writes The Medical Analysis and keeps the eagle in it.
>
> *Revised `failText`:* Muhsin cuts the eagle and writes about binding wounds. His analysis treats the symptoms and not the cure.


### `ada40_act4`

> *Original `desc`:* Sivas, biological vulnerability classification dispute.

> *Revised `desc`:* Muhsin's students are arguing about a classification. One says the princes were vulnerable to snakes, like any man. Another says they were vulnerable only to these snakes, while no eagle was near. Muhsin asks you to settle it.
>
> *Revised `hint`:* Settle the vulnerability classification (WIS · Insight, DC 11).
>
> *Revised `passText`:* "Only while nothing hunted the weapon. Their weakness was the eagle's absence." Muhsin writes this as his classification.
>
> *Revised `failText`:* You side with the first student. The classification calls the princes merely mortal.


### `ada40_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads the Trebizond report and Muhsin's analysis. Serpent-arrows that bound two princes until a great eagle came down and the serpents ran from it. He asks what makes a weapon living.
>
> *Revised `hint`:* Tell Sweelinck what makes a living weapon (WIS · Insight, DC 12).
>
> *Revised `passText`:* "It has an enemy of its own. Kill the archer and the serpents keep biting. Bring the eagle and they flee." Sweelinck files the papers under The Living Weapon.
>
> *Revised `failText`:* He files it under Sorcery. The eagle is not on the card.


### `ada41_act1`

> *Original `desc`:* Umar ibn Khalil's study, Baghdad.

> *Revised `desc`:* Umar ibn Khalil in Baghdad has another question from the Rama story. On the first day the prince and the demon king met in battle, the prince broke the king's chariot, his bow and his crown, and the king stood disarmed in front of him. The prince told him to go home, rest, and come back the next day with his weapons. Umar asks you whether the prince was being kind.
>
> *Revised `hint`:* Find what the prince's dismissal was for (INT · Investigation, DC 11).
>
> *Revised `passText`:* The prince's words say it: he would not kill a tired, unarmed man. He wanted him beaten at his best. Umar writes The Ethics of Restraint and sends the question north.
>
> *Revised `failText`:* You call it kindness. Umar writes it down, and the question goes north with its hardest part left out.


### `ada41_act2`

> *Original `desc`:* Jalayirid checkpoint, Tigris road north.

> *Revised `desc`:* At Mosul's south gate, where the Tigris road from Baghdad comes in, the Jalayirid checkpoint reads what passes between the two cities' scholars. The officer reads Umar's question about a prince who let his enemy go.
>
> *Revised `hint`:* Persuade the officer the question frees no prisoner of his (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "The enemy was a demon king, and he came back the next day." The officer says that is more honour than his prisoners show, and lets you in.
>
> *Revised `failText`:* He reports the question to the garrison commander, who reads it as advice on prisoners and keeps a copy.


### `ada41_act3`

> *Original `desc`:* Ahmad ibn Qasim's study, Mosul.

> *Revised `desc`:* Ahmad ibn Qasim in Mosul is a jurist of the law of war. He says the dismissal was required: a disarmed man is not a combatant, and the prince could not lawfully have killed him. He asks you to argue that it was more than required.
>
> *Revised `hint`:* Persuade Ahmad the dismissal went past what the law required (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "The law forbade killing him. It didn't require sending him home to re-arm." Ahmad concedes the difference and writes The Required Restraint, with a section on what was not required.
>
> *Revised `failText`:* Ahmad writes that the law required all of it. His paper makes the prince merely lawful.


### `ada41_act4`

> *Original `desc`:* Mosul, military jurist's counter-argument.

> *Revised `desc`:* A military jurist in Mosul answers Ahmad. Sending the king home cost a second day of war, he says, and the second day killed thousands of soldiers on both sides who did not need to die. He wants his counter-argument filed with the rest.
>
> *Revised `hint`:* Weigh the military jurist's counter-argument (WIS · Insight, DC 11).
>
> *Revised `passText`:* "File it. The restraint had a price, and he's the only one who counted it." Ahmad lets the counter-argument in.
>
> *Revised `failText`:* You dismiss it. The papers reach Weimar with the prince's restraint costing nothing.


### `ada41_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Umar's question, Ahmad's restraint and the military jurist's dead. A prince who broke the demon king's bow and crown and sent him home to rest, and fought him again the next day. He asks what the battle meant to the prince.
>
> *Revised `hint`:* Tell Sweelinck what the dismissal shows about the battle (WIS · Insight, DC 12).
>
> *Revised `passText`:* "He wanted it decided, not just won. He'd only accept beating the king at his best." Sweelinck files the papers under The Meaning of the Battle.
>
> *Revised `failText`:* He files it under Chivalry. The dead the jurist counted are not on the card.


### `ada42_act1`

> *Original `desc`:* Ahmad ibn Qasim's study, Mosul.

> *Revised `desc`:* Ahmad ibn Qasim in Mosul has written a clinical account of a death from the Rama story. The demon king's giant brother slept for months at a time. Woken for the war, he told the king plainly that taking the queen had been wrong. Then he went out and fought for him anyway, and swallowed soldiers by the dozen. The prince cut him down limb by limb, in order, the way a surgeon would. Ahmad wants his account of the order checked.
>
> *Revised `hint`:* Check the order of the wounds in Ahmad's account (INT · Investigation, DC 12).
>
> *Revised `passText`:* Arms first, so he could not seize, then legs, so he could not advance, then the head. Ahmad's account had it right. "A planned kill," he says, "of a man who'd planned nothing," and sends it north.
>
> *Revised `failText`:* You swap the arms and legs. Ahmad's account goes north with the order wrong, which is the one thing a clinical account must get right.


### `ada42_act2`

> *Original `desc`:* Jalayirid checkpoint, upper Tigris headwaters.

> *Revised `desc`:* At Erzincan's south gate, where the road from the Tigris headwaters comes in, the post reads anything from Mosul. The officer reads the account of a giant cut apart limb by limb and asks if it is a manual.
>
> *Revised `hint`:* Persuade the officer the account is a story, not a manual (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "The giant was asleep for six months of the year. Your enemies aren't." The officer laughs and lets you through.
>
> *Revised `failText`:* He holds the account for the garrison surgeon, who finds it accurate and keeps it for a day.


### `ada42_act3`

> *Original `desc`:* Hassan ibn Dawud's study, Erzincan.

> *Revised `desc`:* Hassan ibn Dawud in Erzincan is a jurist, and he reads Ahmad's account for the question Ahmad did not ask. The giant told the king he was wrong, then fought for him. Hassan wants to know whether the giant's killings were his own crimes or the king's. He will write on it only if you can say why it matters.
>
> *Revised `hint`:* Persuade Hassan the giant's question matters (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "He knew the war was wrong, and he said so to the king's face. Every soldier who fights a war he thinks is wrong has his question." Hassan agrees and starts writing.
>
> *Revised `failText`:* Hassan decides the giant was simply obedient and writes a paragraph saying so.


### `ada42_act4`

> *Original `desc`:* Erzincan, Neoplatonic will-act separation.

> *Revised `desc`:* A Neoplatonist in Erzincan offers Hassan a distinction. The giant's will disagreed with the king and his acts obeyed him, so the will was innocent and the acts were the king's. Hassan asks you whether that holds.
>
> *Revised `hint`:* Judge whether the giant's will and his acts can be split (WIS · Insight, DC 11).
>
> *Revised `passText`:* "No. Choosing to obey was an act of the will too. He decided his loyalty mattered more." Hassan writes The Obedience Question, and rejects the split.
>
> *Revised `failText`:* You accept the split. Hassan's paper lets the giant off, which he never asked for.


### `ada42_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Ahmad's clinical account and Hassan's paper. A giant who told his brother the war was wrong and then fought it, and a prince who took him apart in order. Sweelinck asks whose act the giant's war was.
>
> *Revised `hint`:* Tell Sweelinck whose act the giant's war was (WIS · Insight, DC 12).
>
> *Revised `passText`:* "His. He disagreed out loud and then decided to go. The obedience was his own decision." Sweelinck files the papers under The Organized Act.
>
> *Revised `failText`:* He files it under Loyal Servants. The disagreement is not on the card.


### `ada43_act1`

> *Original `desc`:* Grigor Poghosyan's study, Erzincan.

> *Revised `desc`:* Grigor Poghosyan in Erzincan has turned from Maricha to another trick. In the Rama story the demon king's son made a copy of the captive queen out of illusion, dragged her out in front of the envoy Hanuman, and killed her. Hanuman carried the news back, and the prince collapsed in grief until the demon king's brother told him it had been a trick. Grigor asks you who was harmed.
>
> *Revised `hint`:* Work out who the false queen's death harmed (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Everyone who saw it or heard it. The woman was false and the grief was real." Grigor writes The Simulated Atrocity and sends it to Tabriz.
>
> *Revised `failText`:* You say no one, since no one died. Grigor writes it down, and doubts it before the ink is dry.


### `ada43_act2`

> *Original `desc`:* Jalayirid checkpoint, Armenian–Tabriz road.

> *Revised `desc`:* At Tabriz's western gate, where the road from Armenia comes in, the Jalayirid checkpoint reads what scholars send to the court. The officer reads Grigor's paper about a woman killed in public and asks which city it happened in.
>
> *Revised `hint`:* Persuade the officer the killing was never real (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "Nowhere. She was made of illusion, on an island, by a demon's son." The officer looks relieved, and lets you through.
>
> *Revised `failText`:* He sends it to the court's master of police, who reads it as a report until he reaches the word illusion.


### `ada43_act3`

> *Original `desc`:* Mahmud al-Tabrizi's court study, Tabriz.

> *Revised `desc`:* Mahmud al-Tabrizi studies the law of ruses in war in his court study in Tabriz. He says ruses are lawful: false camps, false flags and false retreats. He asks you to show him that this one crossed a line, or he will file it as a lawful trick.
>
> *Revised `hint`:* Persuade Mahmud the false queen crossed the line (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "A false camp fools the general. This was made to break a husband." Mahmud writes The Deception Jurist's Limit: a ruse aimed at grief is not a ruse of war.
>
> *Revised `failText`:* Mahmud files it as a lawful ruse. His opinion calls the false queen a stratagem.


### `ada43_act4`

> *Original `desc`:* Tabriz, Sufi scholar's identical-harm objection.

> *Revised `desc`:* A Sufi scholar in Tabriz says Mahmud and Grigor both miss it. The prince's grief was identical to the grief of a real death, he says, so the harm was identical. He wants the paper to say that the false killing was a killing.
>
> *Revised `hint`:* Weigh the Sufi scholar's claim of identical harm (WIS · Insight, DC 11).
>
> *Revised `passText`:* "The grief was identical. The queen wasn't, and the prince got her back. Both are true." The Sufi accepts a paragraph saying both.
>
> *Revised `failText`:* You let his claim stand alone. The paper reaches Weimar saying the queen was killed.


### `ada43_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Grigor's paper, Mahmud's limit and the Sufi's paragraph. A queen made of illusion, killed in front of a witness, mourned by a husband who did not know. He asks what in the scene was false.
>
> *Revised `hint`:* Tell Sweelinck what was false in the scene (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Only the woman. The cruelty was real." Sweelinck files the papers under The Perfect Counterfeit.
>
> *Revised `failText`:* He files it under Illusions. The grief is not on the card.


### `ada44_act1`

> *Original `desc`:* Fatima bint Ahmad's study, Tabriz.

> *Revised `desc`:* Fatima bint Ahmad in Tabriz is writing about public proof. In the Rama story, when the war was won, the prince would not take the queen back without proof, in front of everyone, that she had been faithful in the demon king's house. She walked into a fire. The fire god brought her out unburned and gave her back to him. Fatima asks you who the proof was for.
>
> *Revised `hint`:* Work out who the queen's proof was for (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Not for him. He said himself he never doubted her. It was for everyone watching." Fatima writes The Ethics of Public Proof and sends it to Sultaniya.
>
> *Revised `failText`:* You say it was for the prince. Fatima writes it that way, and her chapter accuses the wrong man of the wrong thing.


### `ada44_act2`

> *Original `desc`:* Jalayirid checkpoint, Azerbaijan plateau.

> *Revised `desc`:* At Sultaniya's gate, where the road comes in across the Azerbaijan plateau, the Jalayirid post reads what is brought to the court city. The officer reads Fatima's chapter and finds a king who made his wife walk into a fire.
>
> *Revised `hint`:* Persuade the officer the chapter accuses no king of his (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "The fire didn't burn her, and it was a long time ago and far away." The officer says that is the only kind of story about kings he lets through, and lets it through.
>
> *Revised `failText`:* He sends it to the court's censor, who reads it overnight and returns it without comment.


### `ada44_act3`

> *Original `desc`:* Ibrahim al-Sultani's study, Sultaniyya.

> *Revised `desc`:* Ibrahim al-Sultani in Sultaniya writes about how courts keep the trust of the people they rule. He reads Fatima's chapter and says the prince was right: a king's household must be beyond rumour, or the kingdom is. He asks you to answer him, or he will add his defence as it stands.
>
> *Revised `hint`:* Persuade Ibrahim to state what his defence costs (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "Then say that the kingdom's trust was bought with her. Your argument is only honest with the price in it." Ibrahim writes The Institutional Trust, and names the price.
>
> *Revised `failText`:* Ibrahim adds his defence without the price. The kingdom's trust comes free in his chapter.


### `ada44_act4`

> *Original `desc`:* Sultaniyya, protective-demand counter-argument.

> *Revised `desc`:* A scholar in Sultaniya offers a structural defence of the prince. By demanding the proof once, in public, he says, the prince protected the queen from rumour for ever. He wants it added as the last word.
>
> *Revised `hint`:* Weigh the scholar's structural defence (WIS · Insight, DC 11).
>
> *Revised `passText`:* "Add it, and add what the story does next. The rumour came back anyway, and the second time she didn't walk into the fire." The scholar accepts the addition, unhappily.
>
> *Revised `failText`:* You let it stand as the last word. The chapter ends with the prince protecting her, which is not where the story ends.


### `ada44_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Fatima's chapter, Ibrahim's price and the scholar's defence. A queen who walked into a fire to prove what her husband said he never doubted, in front of an army. He glances at the first drawer he opened for this collection, The First Distinction, and asks what the prince put first.
>
> *Revised `hint`:* Tell Sweelinck what the prince put first (WIS · Insight, DC 12).
>
> *Revised `passText`:* "The kingdom's trust, ahead of hers. The fire answered the kingdom. It couldn't answer her." Sweelinck files the chapter under The Priority Question, in the drawer next to the first one.
>
> *Revised `failText`:* He files it under Ordeals. Her side of it is not on the card.


### `ada45_act1`

> *Original `desc`:* Ibrahim al-Sultani's study, Sultaniyya.

> *Revised `desc`:* Ibrahim al-Sultani in Sultaniya has turned from the prince to his enemy. In the Rama story the demon king was not born a monster. He was a sage's grandson, learned in the sacred texts, a great king and a devoted worshipper. His hymns to his god were still being sung long after him. Ibrahim has drawn up the king's genealogy and his learning as a list of credentials, and he asks you to check it against the story.
>
> *Revised `hint`:* Check Ibrahim's list of the demon king's credentials (INT · Investigation, DC 12).
>
> *Revised `passText`:* Every line holds: the sage grandfather, the learning, the devotion, the hymns. "So the villain had a better education than the hero's allies," Ibrahim says, and heads the list The Villain's Credentials.
>
> *Revised `failText`:* You strike the hymns as legend. Ibrahim's list goes to Tabriz one credential short, and it was the one that mattered most.


### `ada45_act2`

> *Original `desc`:* Jalayirid checkpoint, Azerbaijan plateau road.

> *Revised `desc`:* At Tabriz's eastern gate, where the road from Sultaniya comes across the plateau, the Jalayirid post reads what passes between the two court cities. The officer finds a list praising a king's learning and piety and asks which king.
>
> *Revised `hint`:* Persuade the officer the praised king is no one he serves (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "A demon king with ten heads, who lost." The officer says the sultan has only one head and lets you through.
>
> *Revised `failText`:* He sends the list to the court chamberlain, who reads it twice to be sure it is not flattery of a rival, and returns it a day later.


### `ada45_act3`

> *Original `desc`:* Aisha bint Suleiman's archive study, Tabriz.

> *Revised `desc`:* Aisha bint Suleiman keeps the court's histories in an archive study in Tabriz. She reads Ibrahim's list and says she would never put it in a chronicle. Chronicles record what a king did, not where he studied. She asks you why a villain's credentials belong in any record at all.
>
> *Revised `hint`:* Persuade Aisha the credentials belong in the record (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "Without them he's just a monster, and nobody will recognise the next one. The next one will be learned too." Aisha takes the list into her own notes, under Court Historian's Reserve.
>
> *Revised `failText`:* Aisha files the deeds and leaves the credentials out. The demon king in her notes is a monster and nothing else.


### `ada45_act4`

> *Original `desc`:* Tabriz, incomplete-record counter-argument.

> *Revised `desc`:* A scholar at the Tabriz court argues against Aisha's notes. A record of a villain's learning without his crimes is incomplete, he says, and an incomplete record is a flattering one. He wants the crimes written in beside the credentials, or neither.
>
> *Revised `hint`:* Weigh the scholar's argument about the incomplete record (WIS · Insight, DC 11).
>
> *Revised `passText`:* "He's right. Put the crimes beside the learning, and the record says what it should: both, in one man." Aisha writes the crimes in beside the credentials.
>
> *Revised `failText`:* You defend the list as it is. The papers go to Weimar with the king's learning and none of what he did with it.


### `ada45_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Ibrahim's list, Aisha's notes and the scholar's crimes written beside it. A demon king who was a sage's grandson, a scholar and a devotee, and who took another man's wife and started a war. Sweelinck asks whether the archive needs his credentials at all.
>
> *Revised `hint`:* Tell Sweelinck why the record needs both halves (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Leave out the learning and he's easy to beat in a story and hard to recognise in life." Sweelinck files the papers under The Complete Record.
>
> *Revised `failText`:* He files the crimes under Tyrants and the credentials under Scholars. The man is in two drawers, and neither one holds him.


### `ada46_act1`

> *Original `desc`:* Hassan ibn Yusuf's study, Basra.

> *Revised `desc`:* Hassan ibn Yusuf in Basra has an old story that the Rama story tells as a precedent. A dove fleeing a hawk took shelter with King Shibi. The hawk demanded its meal back, and the king offered his own flesh, weight for weight. He cut from his thigh and the scale did not move. He cut more and it still did not move, until he climbed onto the scale himself. Hassan has written it up as a law of graduated cost and asks you what he has got wrong.
>
> *Revised `hint`:* Find what Hassan's graduated cost gets wrong (WIS · Insight, DC 12).
>
> *Revised `passText`:* "The cost wasn't graduated. Nothing he cut ever balanced it. It was all of him or none." Hassan crosses out half a page and sends the rest to Baghdad.
>
> *Revised `failText`:* You find the law sound. Hassan sends it as written, a cost that rises step by step, which the story never shows.


### `ada46_act2`

> *Original `desc`:* Jalayirid checkpoint, Tigris river road.

> *Revised `desc`:* At Baghdad's south gate, where the Tigris river road comes up from Basra, the Jalayirid checkpoint reads what Basra's jurists send to the capital. The officer reads about a king cutting his own flesh for a bird and asks whether this is a Basra custom.
>
> *Revised `hint`:* Persuade the officer it is not a Basra custom (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "An old king, far east, a long time ago. Basra only writes about him." The officer is relieved for Basra and lets you through.
>
> *Revised `failText`:* He keeps the paper for a qadi's clerk, who reads it overnight and returns it with the word excessive in the margin.


### `ada46_act3`

> *Original `desc`:* Umar ibn Khalil's study, Baghdad.

> *Revised `desc`:* Umar ibn Khalil in Baghdad reads Hassan's paper and recognises the logic. A promise of shelter, once made, cannot be paid off in parts. He wants to add a section, but only if you can tell him why the dove's weight kept growing.
>
> *Revised `hint`:* Persuade Umar of the reason the scale never levelled (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "It didn't grow. The duty was never a weight, so no amount of flesh could match it." Umar writes The Obligation's Logic, and puts the scale at the centre.
>
> *Revised `failText`:* Umar decides the scale was enchanted and says so. His section explains the trick and loses the point.


### `ada46_act4`

> *Original `desc`:* Baghdad, Sufi theologian's cosmic reading.

> *Revised `desc`:* A Sufi theologian in Baghdad reads Umar's section and goes further. The dove that outweighs a king is the soul, he says, and the scale is the world, and there is no outer limit to what is owed to one who asks. He wants his reading put in as the last word.
>
> *Revised `hint`:* Weigh the theologian's reading against the story (WIS · Insight, DC 11).
>
> *Revised `passText`:* "Put it in, but not last. The story ends with a king on a scale, not with the world." The theologian accepts the middle of the parcel.
>
> *Revised `failText`:* You let him have the last word. The papers reach Weimar as a parable, and the king's actual flesh goes missing from them.


### `ada46_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Hassan's paper with half a page crossed out, Umar's logic and the theologian's soul. A king who cut his own flesh for a bird and found the scale would not level until he stood on it himself. He asks why it would not level.
>
> *Revised `hint`:* Tell Sweelinck why the scale would not level (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Because shelter isn't a weight. It took all of him or none of him." Sweelinck files the papers under The Scale That Did Not Level, next to The Unconditional.
>
> *Revised `failText`:* He files it under Self-Sacrifice. The dove's request is not on the card.


### `ada47_act1`

> *Original `desc`:* Umar ibn Khalil's study, Baghdad.

> *Revised `desc`:* Umar ibn Khalil has one more text from the Rama story, a short one. On the last day of the war the prince stood exhausted, facing the demon king. An old sage came down to the field and taught him a hymn to the Sun, name after name, and told him to say it before he fought. Umar has the names copied out in order and asks you what kind of list it is.
>
> *Revised `hint`:* Tell Umar what kind of list the hymn's names make (WIS · Insight, DC 11).
>
> *Revised `passText`:* "A sky. Each name is the sun doing something different." Umar calls the copy The Names, and sends it to Tabriz, where there are people who measure the sky.
>
> *Revised `failText`:* You call it a litany. Umar sends it to Tabriz labelled as prayer, and the astronomers there will not read it.


### `ada47_act2`

> *Original `desc`:* Jalayirid checkpoint, Kurdistan road to Tabriz.

> *Revised `desc`:* At Tabriz's southern gate, where the Kurdistan road comes in, the Jalayirid checkpoint reads anything that names a god. The officer reads Umar's copy, a hymn of a great many names to a god who is the sun.
>
> *Revised `hint`:* Persuade the officer the copy is for the astronomers (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "It's going to the observatory, not the mosque. They'll count the names as stars." The officer finds that dull enough to be harmless and lets you through.
>
> *Revised `failText`:* He sends it to the court's religious officer, who keeps it a day and returns it with a note that it is not to be recited.


### `ada47_act3`

> *Original `desc`:* Ali ibn Mahmud's astronomical study, Tabriz.

> *Revised `desc`:* Ali ibn Mahmud keeps an astronomical study in Tabriz, with instruments that came up from the old observatory at Maragha. He reads Umar's copy name by name against his own tables. He says some of the names are positions, some are motions and some are effects, and he asks you to sort them.
>
> *Revised `hint`:* Sort the hymn's names into Ali's classes (INT · Investigation, DC 12).
>
> *Revised `passText`:* Positions, motions, effects, and a fourth class Ali hadn't named: the sun as witness. He writes The Celestial Taxonomy with four columns.
>
> *Revised `failText`:* You sort them into Ali's three. The fourth class goes unnoticed and its names are filed as effects.


### `ada47_act4`

> *Original `desc`:* Tabriz, Sufi scholar's form-as-content argument.

> *Revised `desc`:* A Sufi scholar in Tabriz reads Ali's columns and objects. Sorting the names misses why the sage taught them to a tired soldier before a fight, he says. The saying is the teaching. A man who has said the whole sky once stands differently.
>
> *Revised `hint`:* Weigh the Sufi scholar's argument (WIS · Insight, DC 11).
>
> *Revised `passText`:* "Keep the columns, and keep his note. One says what the names mean, the other says what saying them did." Ali lets the note go in beside his table.
>
> *Revised `failText`:* You side with the table. The papers reach Weimar as astronomy, and the tired soldier is not in them.


### `ada47_act5`

> *Original `desc`:* Weimar archive intake.

> *Revised `desc`:* Sweelinck reads Umar's copy, Ali's four columns and the Sufi's note. A sage on a battlefield teaching an exhausted prince the whole sky as a hymn, in the time before the last fight. He asks whether it is a prayer or a cosmology.
>
> *Revised `hint`:* Tell Sweelinck what the hymn is (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Both. He was given the whole sky in the time it takes to say it, and then he went and fought." Sweelinck files the papers under The Complete Cosmology.
>
> *Revised `failText`:* He files it under Prayers. Ali's columns go in behind it, where astronomers will not look.


### `ada48_act1`

> *Original `desc`:* Aisha bint Suleiman's study, Tabriz.

> *Revised `desc`:* Aisha bint Suleiman in Tabriz has written the last brief Sweelinck asked for. It concerns the demon king's brother, Vibhishana. He told the king to give the captive queen back, was thrown out for it, crossed the sea, and asked the prince for shelter. He told the prince every secret of his brother's city, and was crowned its king when the war was done. Aisha has written it as a defection brief and asks you to find what is missing.
>
> *Revised `hint`:* Find what Aisha's defection brief leaves out (INT · Investigation, DC 12).
>
> *Revised `passText`:* The warning. He told his brother first, to his face, and was thrown out for it. "Then he didn't desert," Aisha says. "He was sent away." She adds a page and sends the brief to Sultaniya.
>
> *Revised `failText`:* You find the brief complete. Aisha sends it without the warning, and the brother reads as a man who ran.


### `ada48_act2`

> *Original `desc`:* Jalayirid checkpoint, final road.

> *Revised `desc`:* At Sultaniya's gate the Jalayirid post reads the last papers of a long collection that has come through it before. The officer has seen this courier's face, and his reading of Aisha's brief is short: it is about a man who went over to the enemy.
>
> *Revised `hint`:* Persuade the officer the brief praises no deserter of his (CHA · Persuasion, DC 11).
>
> *Revised `passText`:* "He warned his own king first, and the king threw him out." The officer, who has warned a few commanders himself, lets you through without another word.
>
> *Revised `failText`:* He holds the brief for the court's chamberlain, who reads it and returns it, saying it is an old story and no one here would do such a thing.


### `ada48_act3`

> *Original `desc`:* Ibrahim al-Sultani's study, Sultaniyya.

> *Revised `desc`:* Ibrahim al-Sultani in Sultaniya says the prince was right to take the brother in, as the prince's promise of shelter required. But he also says the brother broke his own alliance, the oldest kind, to his brother and his city. He asks you which obligation came first.
>
> *Revised `hint`:* Persuade Ibrahim which of the brother's obligations came first (CHA · Persuasion, DC 12).
>
> *Revised `passText`:* "His brother broke it first, when he wouldn't hear him. The alliance was already over when he crossed the sea." Ibrahim writes The Alliance Obligation, and puts the warning at the start of it.
>
> *Revised `failText`:* Ibrahim decides the blood tie came first and writes that the brother broke it. His paper calls him a traitor.


### `ada48_act4`

> *Original `desc`:* Sultaniyya, theological betrayal counter-reading.

> *Revised `desc`:* A theologian in Sultaniya reads Ibrahim's paper and offers the other reading, the one the brother's city gave. He crossed over to a foreign prince, gave him the secrets of his own people's walls, and took a crown from the war that killed them. He wants it filed as betrayal.
>
> *Revised `hint`:* Weigh the theologian's reading of the brother (WIS · Insight, DC 11).
>
> *Revised `passText`:* "File it. His city's reading belongs in the record, and so does the fact that he warned it first." The theologian accepts a place in the brief, beside the warning.
>
> *Revised `failText`:* You reject it outright. The brief reaches Weimar with only the winners' account of him.


### `ada48_act5`

> *Original `desc`:* Weimar archive intake, final entry.

> *Revised `desc`:* Sweelinck reads Aisha's brief, Ibrahim's paper and the theologian's betrayal. A brother who warned his king, was thrown out, asked his enemy for shelter, and was crowned in the ruins. It is the last paper in the collection. Sweelinck asks why he left it for the end.
>
> *Revised `hint`:* Tell Sweelinck why the brother's brief is the last paper (WIS · Insight, DC 12).
>
> *Revised `passText`:* "Every other paper is about what someone was. This one's about a man who chose, and paid for it on both sides." Sweelinck files it under The Final Document, and closes the cabinet.
>
> *Revised `failText`:* He files it under Defectors. The collection ends with a man being called a name.

## Appendix R — twenty-fourth pass, Shah-Nameh `kya_c1` to `kya_c6`

Every changed field, original then revised. A `hint` had no original.

### `kya_c1a1`

> *Original `desc`:* Trebizond harbor district, 1367. Genoese trader Bartolomeo has five folios from the dispersed Great Mongol Shah-Nameh — the section depicting Feridún's defeat of the serpent-king Zohák and the raising of the blacksmith's leather apron as the emblem of Persian kingship. He paid the cost of a good horse. Two Jalayirid merchants have been asking about the folios since he acquired them. They are watching the warehouse. He needs a scholarly buyer who will take them cleanly before the Jalayirid agents press their claim.

> *Revised `desc`:* Bartolomeo the Genoese keeps a warehouse on Trebizond's harbour, and in it five folios from the dispersed Great Mongol Shah-Nameh. They show Feridún's defeat of the serpent-king Zohák, and the blacksmith's leather apron raised as the banner of Persian kingship. He paid the price of a good horse for them. Two Jalayirid merchants have been asking about them ever since, and now they watch the warehouse. He needs a scholarly buyer who will take the folios cleanly before the Jalayirids press their claim.

> *Revised `hint`:* Convince Bartolomeo you are the buyer the folios need (CHA · Persuasion, DC 12).

> *Original `failText`:* He hesitates, citing the Jalayirid offer price. A second argument about the document's political sensitivity — a craftsman's apron as the symbol of legitimate rule — convinces him. The folios are handed over under scrutiny.

> *Revised `failText`:* He hesitates over the Jalayirid price, and only parts with the folios once you point out what a craftsman's apron raised against a king would mean in a Jalayirid court. He hands them over watching every fold of the leather.


### `kya_c1a2`

> *Original `desc`:* Black Sea coastal road. One of the Jalayirid merchants has sent a fast rider after you with two armed companions. The rider overtakes them on the coastal road and demands the pages be shown — claiming they are property of the Sultan. He is not violent but has two armed companions backing the claim. The question is whether this is a state seizure or a private commercial dispute.

> *Revised `desc`:* On the coast road out of Trebizond a fast rider overtakes you with two armed companions. He was sent by one of the Jalayirid merchants, and he demands to see the pages, which he says belong to the Sultan. He is not violent, but the two men behind him are armed. Whether this is a state seizure or a private quarrel decides what you owe him.

> *Revised `hint`:* Tell a state seizure from a private claim (WIS · Insight, DC 12).

> *Original `failText`:* The men do not accept the argument. Two armed companions move to enforce. They yield when the cost of the road fight becomes clear.

> *Revised `failText`:* The men will not accept the argument, and the two companions move to take the pages. They back off once a fight on the road starts to look expensive.


### `kya_c1a3`

> *Original `desc`:* Constantinople, Byzantine scholar quarter. Nikephoros Gregoras's student — a young paleographer — examines the five pages. He recognizes the Great Mongol Shah-Nameh's distinctive style immediately and is astounded. He explains what the images mean: the blacksmith's apron as the emblem of just rule, raised against a serpent-king. A Genoese merchant guild representative is watching his house. Word has spread that the pages are in Constantinople. The guild wants a finder's fee before the pages leave the city.

> *Revised `desc`:* In the Galata quarter of Constantinople, a young paleographer who studied under Nikephoros Gregoras turns the five pages over. He knows the Great Mongol Shah-Nameh's style at once, and he is astounded. He explains the images to you: the blacksmith's apron as the emblem of just rule, raised against a serpent-king. Word has spread that the pages are in the city, and a Genoese guild representative is watching his house. The guild wants a finder's fee before the pages leave Constantinople.

> *Revised `hint`:* Get the pages past the guild representative as ordinary correspondence (CHA · Deception, DC 12).

> *Original `failText`:* The guild representative spots the leather wrapping. He demands a finder's fee of forty silver pieces or a formal delay. The fee is paid and the pages leave Constantinople with a guild receipt attached.

> *Revised `failText`:* The representative spots the leather wrapping and demands forty silver pieces or a formal delay. You pay, and the pages leave Constantinople with a guild receipt tied to them.


### `kya_c1a4`

> *Original `desc`:* Balkan mountain road. A local lord has imposed a checkpoint — plague-related road closures in 1367 have given him grounds for document inspection. Religious manuscripts are exempt from his toll; commercial goods are taxed. The five folios from the Shah-Nameh could be classified either way: Persian religious epic or commercial manuscript trade goods.

> *Revised `desc`:* On the road north out of Constantinople, a local lord has set up a checkpoint. The plague closures of 1367 give him grounds to inspect documents. Religious manuscripts pass free and trade goods pay toll. The five folios could be either: a Persian sacred epic, or merchandise.

> *Revised `hint`:* Show the lord the religious content of the folios (INT · Religion, DC 12).

> *Original `failText`:* He classifies them as commercial goods. Toll: thirty gold pieces. Paid under protest, the receipt noting the religious content disputed.

> *Revised `failText`:* He classifies the folios as trade goods and charges thirty gold pieces. You pay under protest, and the receipt records that the religious content was disputed.


### `kya_c1a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck receives the five folios. He examines the lapis lazuli and gold work, the depictions: Kavah tearing the blood-register before Zohák's court; the apron raised on the javelin-point; crowds rallying to the banner; Feridún binding the serpent-king in the mountain cave. He asks: this banner — raised by a blacksmith against a serpent-king — what do you think it means?

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck lays out the five folios and studies the lapis and gold. They show Kavah tearing up the register of blood before Zohák's court, the apron raised on a javelin point, the crowds rallying to it, and Feridún chaining the serpent-king in a mountain cave. He asks what you think it means, a banner raised by a blacksmith against a serpent-king.

> *Revised `hint`:* Tell Sweelinck what the blacksmith's banner means (INT · History, DC 10).

> *Original `failText`:* Sweelinck receives the folios without the framing. He files them under Persian manuscript trade, Ilkhanid period. The political charge is noted as a secondary observation.

> *Revised `failText`:* Sweelinck takes the folios without your reading of them and files them under Persian manuscript trade, Ilkhanid period. The political charge goes in as a secondary note.


### `kya_c2a1`

> *Original `desc`:* Nishapur, the legal scholar Hassan ibn Mansur's study. He has kept a Pahlavi legal commentary on single combat for eleven years — fourteen folios with two contradictory annotations on the same page. The older annotation confirms the two-falls custom predates Firdusi; the newer annotation denies it can be verified and calls the first annotation false. The text itself does not say when the custom originated. He wants to know if you understand what is being carried.

> *Revised `desc`:* In his study in Nishapur, the legal scholar Hassan ibn Mansur has kept a Pahlavi commentary on single combat for eleven years. It is fourteen folios with two annotations on the same page that contradict each other. The older one says the custom of the two falls is older than Firdusi. The newer one says nobody can know that, and calls the older note false. The text itself never says when the custom began. Hassan wants to know whether you understand what you would be carrying.

> *Revised `hint`:* Show Hassan you understand what the folio holds (WIS · Insight, DC 12).


### `kya_c2a2`

> *Original `desc`:* A Jalayirid customs inspector at a caravanserai checkpoint on the road west from Nishapur. He is thorough and not hostile — he taxes commercial manuscripts at three percent of value. Scholarly documents travel free. He wants to open the folio to verify its nature. The Combat Custom Folio contains a legal commentary on Persian single combat customs.

> *Revised `desc`:* At a caravanserai on the road west from Nishapur, a Jalayirid customs inspector asks to open your pack. He is thorough but not hostile. Commercial manuscripts pay three parts in a hundred of their value, and scholarly documents travel free. He wants to open the folio to see which it is. Inside is a legal commentary on Persian customs of single combat.

> *Revised `hint`:* Persuade the inspector the folio is scholarship, not merchandise (CHA · Persuasion, DC 12).


### `kya_c2a3`

> *Original `desc`:* Tabriz, Jalayirid scholar quarter. Mahmud al-Kashani has been waiting for this folio since he heard it was in Nishapur. He opens it to the disputed page and adds a note in red ink beneath the older annotation: 'The custom is here — line 47. See Arsacid ref. M.K. 1367.' He turns to hand the folio back, satisfied. His colleague Yusuf raises his voice: 'You are annotating the question as though you have answered it. You have not.' They begin arguing. The folio is still in al-Kashani's hand.

> *Revised `desc`:* In Tabriz's scholar quarter, Mahmud al-Kashani has been waiting for this folio since he heard it was in Nishapur. He opens it to the disputed page and writes in red ink under the older note: 'The custom is here — line 47. See Arsacid ref. M.K. 1367.' His colleague Yusuf raises his voice: 'You are annotating the question as though you had answered it.' They start arguing, and the folio is still in al-Kashani's hand.

> *Revised `hint`:* Get the folio back before the argument turns physical (DEX · Sleight of Hand, DC 13).


### `kya_c2a4`

> *Original `desc`:* Jalayirid-Byzantine borderland. Three men stop you on the road. They are hired — working for a Persian courtier who would prefer the folio destroyed. He is not interested in the scholarly question. He is interested in the Shah-Nameh's reputation: if Rustem invented the law, the poem's greatest hero committed a procedural fraud against a dying son, and that answer is worse than no answer. One of the men carries a letter authorizing payment for 'the return of a certain folio to its rightful owners.'

> *Revised `desc`:* Outside Tabriz on the western road, three hired men stop you. Their employer is a Persian courtier who wants the folio destroyed. He has no interest in the scholarly question, only in the poem's good name. If Rustem invented the law, then the Shah-Nameh's greatest hero cheated his dying son, and that answer is worse than none. One of the three carries a letter authorising payment for 'the return of a certain folio to its rightful owners.'

> *Revised `hint`:* Keep the folio from the three men (STR · Athletics, DC 12).

> *Original `failText`:* The men get the pack briefly before you recover it. The folio is intact. The destruction-order letter still found on one man.

> *Revised `failText`:* The men get the pack away from you for a moment before you take it back. The folio is unharmed, and the letter is still on one of them.


### `kya_c2a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck opens the folio. He reads both original annotations, the customs clearance, and al-Kashani's red-ink ruling. He reads the folio's text carefully for several minutes. Then he reads it again. The text describes the two-falls custom but does not date it. The Arsacid reference the older note cites does not appear in any concordance he has.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck opens the folio and reads both of the old annotations, the customs clearance, and al-Kashani's red-ink ruling. Then he reads the text itself, twice. It describes the two-falls custom without dating it. The Arsacid reference the older note cites is in no concordance he owns.

> *Revised `hint`:* Help Sweelinck decide what the folio can and cannot prove (INT · History, DC 11).

> *Original `failText`:* Filed under Persian legal manuscripts, single combat, provenance uncertain. The contradictory annotations noted but without the methodological framing.

> *Revised `failText`:* He files it under Persian legal manuscripts, single combat, provenance uncertain. The contradictory annotations are noted without saying why they matter.


### `kya_c3a1`

> *Original `desc`:* Yazd, Azar Yazdan fire temple. Bahram Yazdi, head fire-keeper, is seventy. He made the 88th entry in the Fire Chain Scroll this morning — his own name, in his own hand — and tied the leather cord. A seven-foot parchment listing every keeper of the flame from Húsheng's first night to 1367: names, dates, one-line transmission note. A waqf property dispute has been escalating for two years; if court agents find the scroll, it becomes evidence in a property case. 'The fire in that room cannot tell you it is Húsheng's fire. But these names are from the first night. Take it where it will not be used as a deed of ownership.'

> *Revised `desc`:* At the fire temple of Azar Yazdan in Yazd, the head fire-keeper Bahram Yazdi, seventy years old, wrote the eighty-eighth entry in the Fire Chain Scroll this morning: his own name, in his own hand. The scroll is seven feet of parchment naming every keeper of the flame from Húsheng's first night to 1367, with a date and a line on each handing-on. A dispute over the temple's endowment has been growing for two years, and if the court's agents find the scroll it becomes evidence in a property case. 'The fire in that room cannot tell you it is Húsheng's fire,' Bahram says. 'But these names are from the first night. Take it where it will not be used as a deed of ownership.'

> *Revised `hint`:* Show Bahram you know what the scroll is, and what it is not (INT · History, DC 12).


### `kya_c3a2`

> *Original `desc`:* A Muzaffarid customs inspector at a permanent checkpoint three hours out of Yazd. He examines the scroll's outer leather, reads the Zoroastrian three-color cord — red, white, black — and asks what is inside. 'Religious documents of non-Muslim cults require a clerical review permit before transport. I will need to hold this three days for review.' The Fire Chain Scroll lists names and dates: the function of a genealogy, not a liturgy.

> *Revised `desc`:* Three hours out of Yazd, a Muzaffarid customs inspector at a permanent checkpoint turns the scroll over and reads the Zoroastrian cord, red, white and black. 'Religious documents of non-Muslim cults need a clerical permit before transport. I will hold this three days for review.' But the scroll is a list of names and dates. It works as a genealogy, not a liturgy.

> *Revised `hint`:* Persuade the inspector the scroll is a genealogy (CHA · Persuasion, DC 12).

> *Original `failText`:* Three-day hold. During the delay, a waqf official's courier leaves Yazd for the scroll's location.

> *Revised `failText`:* He holds it for three days. While you wait, a courier from the endowment's court leaves Yazd to find it.


### `kya_c3a3`

> *Original `desc`:* Tabriz, Jalayirid Persian scholar quarter. Ahmad al-Farghani unrolls the scroll partway and reads the first few entries: Kaiúmers, Húsheng. He looks up. 'No forger would have written it this way. A forger would have invented more impressive witnesses.' Problem: a Zoroastrian exile named Rustam the jeweler has heard through the Yazd community that the scroll is in Tabriz. He arrives at al-Farghani's door wanting a copy for a legal case. The waqf official's courier is two days behind.

> *Revised `desc`:* In Tabriz, Ahmad al-Farghani unrolls the scroll partway and reads the first entries: Kaiúmers, Húsheng. He looks up. 'No forger would have written it this way. A forger would have chosen more impressive witnesses.' Then Rustam, a Zoroastrian jeweller in exile, arrives at the door. He has heard through the Yazd community that the scroll is here and wants a copy for a lawsuit. The court's courier is two days behind you.

> *Revised `hint`:* Judge what to do about Rustam's request (WIS · Insight, DC 12).


### `kya_c3a4`

> *Original `desc`:* Road north from Tabriz, four hours from the Jalayirid-Byzantine boundary. A well-dressed rider overtakes you. He carries a sealed document case and the Muzaffarid court's travel seal. He is a legal process server from Yazd with a writ claiming the scroll as temple property under court custody. He is correct about the law. He is also correct that his authority does not extend past the boundary, which is four hours ahead on this road.

> *Revised `desc`:* On the road north from Tabriz, four hours short of the Byzantine border, a well-dressed rider catches up with you. He carries a sealed document case with the Muzaffarid court's travel seal. He is a process server from Yazd with a writ claiming the scroll as temple property held by the court. He is right about the law. He is also right that his authority ends at the border, four hours up this road.

> *Revised `hint`:* Keep ahead of the process server to the border (STR · Athletics, DC 12).

> *Original `failText`:* The writ is served. The writ is unenforceable in Byzantine territory and Sweelinck will note it in the chain-of-custody record. The scroll continues.

> *Revised `failText`:* He serves the writ. It has no force past the border, and Sweelinck will record it in the scroll's chain of custody. The scroll goes on.


### `kya_c3a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck unrolls the scroll on the longest table in the archive room. Seven feet of Persian calligraphy. He reads the names from the beginning, taking his time. The room is quiet.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck unrolls the scroll along the longest table in the room, seven feet of Persian calligraphy. He reads the names from the beginning and takes his time. The room is quiet.

> *Revised `hint`:* Tell Sweelinck why the list of names is evidence (INT · History, DC 10).

> *Original `failText`:* Filed under Zoroastrian religious records, transmission chain. The 88 entries noted, provenance accepted.

> *Revised `failText`:* He files it under Zoroastrian religious records, transmission chain. The eighty-eight entries are noted and the provenance accepted.


### `kya_c4a1`

> *Original `desc`:* Nishapur madrasa library. Yaqub ibn Ibrahim is packing books — dispersing twenty items to an Ottoman scholarly network, not as a sale but as a diplomatic gift. The First Lesson Parchment is in the donation queue. Three folios of Pahlavi: left column in proto-Pahlavi demonic script, right column in readable Pahlavi transliteration. A bottom note in Arabic, his own hand: 'If authentic, this is the oldest writing lesson in the world. If not, it demonstrates how a 9th-century scholar imagined what authentic would look like. Both descriptions are precisely correct.'

> *Revised `desc`:* In the madrasa library at Nishapur, Yaqub ibn Ibrahim is packing twenty books as a diplomatic gift to an Ottoman scholarly network. The First Lesson Parchment is in the pile. It is three folios of Pahlavi: the left column in the old demon script, the right column a readable Pahlavi transcription. At the bottom is a note in Arabic, in his own hand: 'If authentic, this is the oldest writing lesson in the world. If not, it shows how a 9th-century scholar imagined authentic would look. Both descriptions are precisely correct.'

> *Revised `hint`:* Persuade Yaqub to take the parchment out of the gift (CHA · Persuasion, DC 13).

> *Original `failText`:* He is unconvinced by general principle. A second argument naming the Weimar archive specifically succeeds. On failure of both: four-day window before the Ottoman caravan departs.

> *Revised `failText`:* General principles do not move him. Only when you name the Weimar archive does he agree, and by then the Ottoman caravan leaves in four days.


### `kya_c4a2`

> *Original `desc`:* Road west from Nishapur. A Turkish scholar-merchant is traveling the same road, connected to the Ottoman donation network. He recognized the madrasa seal on Yaqub's travel documentation and deduced that a notable item was redirected. He is polite and states his concern accurately: 'The parchment was in the queue. Redirecting it requires written authorization from the madrasa board.'

> *Revised `desc`:* On the road west from Nishapur, a Turkish scholar-merchant from the Ottoman network falls in beside you. He has recognised the madrasa seal on your travel papers and worked out that something notable was taken out of the gift. He is polite, and he states his concern exactly: 'The parchment was in the queue. Taking it out needs written authority from the madrasa board.'

> *Revised `hint`:* Persuade the scholar-merchant the parchment was Yaqub's to give (CHA · Persuasion, DC 12).


### `kya_c4a3`

> *Original `desc`:* Constantinople, Nikephoros Katakalon's paleography study. The best Pahlavi paleographer in Constantinople examines the two-column parchment for two hours, then another hour, then reads his own notes. 'The demonic script column is consistent with early Pahlavi syllabary ancestors. It is also consistent with what a very skilled 9th-century scholar would produce if he had studied those ancestors and extrapolated backwards. I cannot distinguish between these two descriptions. Both are precisely accurate.' He puts his notes down. 'What is the right question to ask about this?'

> *Revised `desc`:* In Constantinople, Nikephoros Katakalon, the city's best reader of Pahlavi hands, studies the two columns for three hours and then reads his own notes. 'The demon column fits the ancestors of the Pahlavi syllabary. It also fits what a very good 9th-century scholar would produce if he had studied those ancestors and worked backwards. I cannot tell the two apart.' He puts the notes down. 'What is the right question to ask about this?'

> *Revised `hint`:* Give Katakalon the right question (INT · Investigation, DC 12).

> *Original `failText`:* He writes only: 'Authenticity undetermined. N. Katakalon, Constantinople.' Less useful framing but still truthful.

> *Revised `failText`:* He writes only: 'Authenticity undetermined. N. Katakalon, Constantinople.' It is less useful, and still true.


### `kya_c4a4`

> *Original `desc`:* Balkan road. Two scholars traveling north — connected to the Ottoman network's Constantinople chapter. They carry a copy of the prior-intention letter from Nishapur stating that the madrasa board's original intention was to include the parchment in the Ottoman donation. A prior intention is not a legal transfer: Yaqub was authorized to remove the parchment from the queue and did so.

> *Revised `desc`:* On the road north out of Constantinople, two scholars from the Ottoman network's chapter in the city stop you. They carry a copy of a letter from Nishapur saying the madrasa board had meant to include the parchment in the gift. But an intention is not a transfer. Yaqub had the authority to take the parchment out of the queue, and he did.

> *Revised `hint`:* Show the scholars why an intention is not a transfer (CHA · Persuasion, DC 12).

> *Original `failText`:* They take the dispute to a Dominican legal review house on the road. Two-day delay. The Dominican reviewer sides with you on the authorization question.

> *Revised `failText`:* They take the dispute to a Dominican house on the road, which costs two days. The Dominican reviewer agrees with you about Yaqub's authority.


### `kya_c4a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck reads both columns of the parchment. He reads Katakalon's notation on the back. He reads the Arabic bottom note that Yaqub identified as his own. He puts the parchment flat on the table and looks at it from arm's length.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads both columns of the parchment, then Katakalon's note on the back, then the Arabic note Yaqub claimed as his own. He lays the parchment flat and looks at it from arm's length.

> *Revised `hint`:* Tell Sweelinck what the parchment teaches either way (INT · History, DC 10).

> *Original `failText`:* Filed under Pahlavi manuscript records, demonic script tradition. Yaqub's note acknowledged as curatorial framing.

> *Revised `failText`:* He files it under Pahlavi manuscript records, demon-script tradition. Yaqub's note is recorded as a curator's framing.


### `kya_c5a1`

> *Original `desc`:* Kabul, Malikshah al-Sultani's private library. He has held the Zábulistán Chronicle for forty years — four folios of a 10th-century court history giving Jemshíd's queen the name the Shah-Nameh omits. The text: 'He stopped asking for counsel and began demanding confirmation.' She chose poison when the capital fell; the chronicle names the day and who was present. Timurid advance forces are moving through Khorasan. He does not trust any local institution. He wants the chronicle somewhere that does not depend on one family's survival.

> *Revised `desc`:* In his private library in Kabul, Malikshah al-Sultani has kept the Zábulistán Chronicle for forty years. It is four folios of a 10th-century court history that names Jemshíd's queen, whom the Shah-Nameh leaves unnamed. It says of the king: 'He stopped asking for counsel and began demanding confirmation.' She chose poison when the capital fell, and the chronicle gives the day and who was there. Timurid forces are moving through Khorasan. Malikshah trusts no local institution, and he wants the chronicle somewhere that does not depend on one family surviving.

> *Revised `hint`:* Persuade Malikshah that Weimar will keep the chronicle as it is (CHA · Persuasion, DC 12).

> *Original `failText`:* He wants more detail on the archive's classification practices before releasing the document. Investigation DC 11 to describe the category system in credible detail.

> *Revised `failText`:* He wants to hear how the archive classifies its holdings before he lets the folios go, and he listens to all of it before he wraps them.


### `kya_c5a2`

> *Original `desc`:* Mountain pass caravanserai, three days out of Kabul. The hired translator is examining the chronicle's carved boards too carefully — studying the binding's decoration, not reading the text. Someone at a table arrived after you but took a position within earshot.

> *Revised `desc`:* At a caravanserai in the mountain pass, three days out of Kabul, the translator you hired is looking at the chronicle's carved boards too closely, studying the binding and not the text. A man who came in after you has taken a seat within earshot.

> *Revised `hint`:* Notice who the translator is working for (WIS · Perception, DC 12).

> *Original `failText`:* The switch is made that night — a blank folio substituted for the chronicle. One additional day plus Athletics DC 11 to recover the real chronicle from the translator's contact.

> *Revised `failText`:* That night the folios are swapped for blank ones. It costs a day on the road to find the translator's contact and take the real chronicle back.


### `kya_c5a3`

> *Original `desc`:* Tabriz, Ahmad al-Farghani's study. He reads the chronicle's account of Jemshíd's final years twice. 'She says: he stopped asking for counsel and began demanding confirmation. Ferdowsi says: God withdrew his blessing. These are the same thing, but from different distances. She was in the room.' Problem: a Khorasani copyist working in Tabriz has heard the chronicle arrived and is requesting access through the scholarly network. He harmonizes discrepancies between texts as a professional practice.

> *Revised `desc`:* In Tabriz, Ahmad al-Farghani reads the chronicle's account of Jemshíd's last years twice. 'She says he stopped asking for counsel and began demanding confirmation. Ferdowsi says God withdrew his blessing. These are the same thing seen from different distances. She was in the room.' A Khorasani copyist working in Tabriz has heard the chronicle arrived and asks to see it. His trade is reconciling texts that disagree.

> *Revised `hint`:* Persuade the network to refuse the copyist (CHA · Persuasion, DC 12).


### `kya_c5a4`

> *Original `desc`:* Road from Tabriz north. A professional manuscript dealer traveling the same direction makes a formal offer. His client is a collector of Sassanian-era court histories and has authorized a purchase price that is genuinely fair — not an insult, not a trap. The dealer has a Venetian commercial letter of authentication. He is not a thug. He is simply excellent at his job.

> *Revised `desc`:* On the road north from Tabriz, a professional manuscript dealer going the same way makes a formal offer. His client collects Sassanian court histories and has authorised a price that is genuinely fair, not an insult and not a trap. The dealer carries a Venetian letter of authentication. He is no thug, just very good at his job.

> *Revised `hint`:* Decline the dealer's offer for good (CHA · Persuasion, DC 13).


### `kya_c5a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck reads the four folios slowly. When he reaches Sháhdokht's account of Jemshíd's deterioration, he sets the folio down and reads it again. 'She says: he stopped asking for counsel and began demanding confirmation. This is a precise account of how a king loses the gift of just rule. Ferdowsi describes the result. She describes the process.' He looks at the carved wooden boards. 'She was in the room.'

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the four folios slowly. At Sháhdokht's account of Jemshíd's decline he sets the folio down and reads it again. 'He stopped asking for counsel and began demanding confirmation. That is exactly how a king loses the gift of just rule. Ferdowsi describes the result, and she describes the process.' He looks at the carved boards. 'She was in the room.'

> *Revised `hint`:* Tell Sweelinck how the chronicle stands to the epic (INT · History, DC 10).


### `kya_c6a1`

> *Original `desc`:* Tabriz, Anjuman-i Zargar guild house. Khalid ibn Ahmad al-Zargar, guild master, is dying steadily and he knows it. He places the Guild Ledger on the worktable — seventeen folios recording each Sassanian king's addition to the Derafsh Kaviani, 6th to 10th century, in a professional craft hand. Six dynasties. Each king's entry opens with the same phrase: 'added in acknowledgment of the banner's origin.' 'Every king who added to Kavah's apron acknowledged in the entry that it was Kavah's apron. That phrase is in there six times, from six different kings who could not have copied each other directly.'

> *Revised `desc`:* At the guild house of the Anjuman-i Zargar in Tabriz, the guild master Khalid ibn Ahmad al-Zargar is dying, and he knows it. He puts the Guild Ledger on the worktable: seventeen folios recording what each Sassanian king added to the Derafsh Kaviani, from the 6th century to the 10th, in a craftsman's hand. There are six dynasties, and every king's entry opens with the same phrase: 'added in acknowledgment of the banner's origin.' 'Every king who added to Kavah's apron wrote that it was Kavah's apron,' Khalid says. 'Six times, from six kings who could not have copied each other.'

> *Revised `hint`:* Work out what the repeated phrase proves (INT · Investigation, DC 12).


### `kya_c6a2`

> *Original `desc`:* Caravanserai on the road west from Tabriz. A Turkish merchant prince traveling west collects Sassanian historical materials and has heard through the Tabriz trade network that the Anjuman-i Zargar released its primary historical document. He introduces himself correctly and makes an offer that is neither insulting nor coercive.

> *Revised `desc`:* At a caravanserai on the road west from Tabriz, a Turkish merchant prince who collects Sassanian history introduces himself. He has heard through the Tabriz trade that the Anjuman-i Zargar has let its oldest record go, and he makes an offer that is neither insulting nor a threat.

> *Revised `hint`:* Turn the merchant prince down without naming the destination (CHA · Persuasion, DC 12).


### `kya_c6a3`

> *Original `desc`:* Ragusa waystation inn. The Ragusa inns serve as the last Mediterranean waystation before the northern road. A Genoese manuscript dealer at the main inn has a consignment going to Florence — twelve items, a courier leaving in two days. He spots the guild leather binding and asks: 'That's a professional binding. How old is it?' He has not identified the ledger yet, but he is excellent at his job.

> *Revised `desc`:* Ragusa's inns are the last stop on the sea before the northern road. At the main inn by the harbour, a Genoese manuscript dealer is putting together twelve items for a courier to Florence who leaves in two days. He notices the guild leather on your ledger. 'That's a professional binding. How old is it?' He has not identified it yet, but he is very good at his job.

> *Revised `hint`:* Judge how much the dealer really knows (WIS · Insight, DC 12).


### `kya_c6a4`

> *Original `desc`:* Northern road through Hungary. A well-dressed agent presents a letter claiming the ledger is property of a Tabriz family — the Rashidi household, descendants of a Persian court official — seeking return through commercial channels. The letter names the family. The Anjuman-i Zargar's own ledger entries document custody since 651 AD. The family name appears nowhere in the ledger's chain of custody.

> *Revised `desc`:* At Ragusa's land gate, as you set out on the northern road, a well-dressed agent presents a letter. It says the ledger belongs to the Rashidi household of Tabriz, descendants of a Persian court official, who want it back through commercial channels. But the guild's own entries record its custody from 651, and the Rashidi name appears nowhere in seven centuries of them.

> *Revised `hint`:* Find the gap in the agent's claim (INT · Investigation, DC 12).

> *Original `failText`:* He produces a secondary document — a 13th-century notation of uncertain authenticity. The dispute goes to a local roadside magistrate. Persuasion DC 12 at the magistrate's table; you prevail.

> *Revised `failText`:* He produces a second document, a 13th-century notation of doubtful age, and the dispute goes before a magistrate at the gate. It costs you an afternoon, and the magistrate finds for the guild.


### `kya_c6a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck reads the ledger entry by entry. He spends a long time on the formulaic phrase. He reads it in six different hands, from six different centuries.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the ledger entry by entry. He spends a long time on the repeated phrase, reading it in six hands from six centuries.

> *Revised `hint`:* Tell Sweelinck what the kings were paying for (INT · History, DC 10).

> *Original `failText`:* Filed under Persian guild records, Sassanian period, royal decorative arts. The repeated phrase noted as formulaic opening.

> *Revised `failText`:* He files it under Persian guild records, Sassanian period, royal decorative arts. The repeated phrase is noted as a formula.

## Appendix S — twenty-fifth pass, Shah-Nameh `kya_26` to `kya_30` and `kya_c7`

Every changed field, original then revised. A `hint` had no original.

### `kya_c7a1`

> *Original `desc`:* Yazd, Azar Yazdan fire temple inventory room. Ardeshir, junior fire-keeper and inventory officer, has known about the sealed ivory case since his first audit twenty years ago and has never opened it. The inventory text is painted on the outside in small red script: 'one feather, origin: Alberz mountain, provenance: Zál son of Sám, given to the second keeper by the first keeper's son.' Not opened since the 11th century. 'Opening it would answer the question and end it. Whatever is inside, we would assign the wrong meaning. Take it to someone who can hold the question without answering it.'

> *Revised `desc`:* In the inventory room of the Azar Yazdan fire temple at Yazd, Ardeshir, a junior fire-keeper and the temple's inventory officer, has known about the sealed ivory case since his first audit twenty years ago. He has never opened it. The inventory is painted on the outside in small red script: 'one feather, origin: Alberz mountain, provenance: Zál son of Sám, given to the second keeper by the first keeper's son.' Nobody has opened it since the 11th century. 'Opening it would answer the question and end it,' he says. 'Whatever is inside, we would give it the wrong meaning. Take it to someone who can hold the question without answering it.'

> *Revised `hint`:* Show Ardeshir you understand why the case stays sealed (INT · Religion, DC 11).

> *Original `passText`:* The Símúrgh feather in the Shah-Nameh tradition and the value of an intact chain of custody — regardless of whether the feather is supernatural — are understood. Ardeshir seals the bronze pin with fresh wax and writes a transfer note: 'Chain of custody: Yazd fire temple, 11th century to 1367. Transferred to bearer for permanent archive custody.'

> *Revised `passText`:* You tell him what the Símúrgh's feather means in the Shah-Nameh, and why an unbroken chain of keepers is worth more than knowing what is inside. Ardeshir seals the bronze pin with fresh wax and writes a transfer note: 'Chain of custody: Yazd fire temple, 11th century to 1367. Transferred to bearer for permanent archive custody.'

> *Original `failText`:* He hands the case without the transfer note. The case is received but without formal chain-of-custody documentation.

> *Revised `failText`:* He hands over the case without a transfer note. It travels, but with no formal record of who kept it.


### `kya_c7a2`

> *Original `desc`:* Isfahan road junction, heading west. A Greek physician from Constantinople is on the same road heading south for medical work in Isfahan. He has heard about the case through the Yazd community — he is part of a natural history circle in Constantinople and genuinely believes scientific examination serves scholarship better than continued ignorance. He makes a polite request to examine what might be a rare bird specimen.

> *Revised `desc`:* On the road out of Yazd, where it branches for Isfahan, a Greek physician from Constantinople falls in with you. He is heading south to work in Isfahan, and he has heard about the case from the Yazd community. He belongs to a natural history circle in Constantinople and sincerely believes that examining things serves scholarship better than not knowing. He asks politely to look at what might be a rare bird.

> *Revised `hint`:* Persuade the physician to leave the case sealed (CHA · Persuasion, DC 12).

> *Original `passText`:* The case's value to the archive is precisely its sealed, unexamined state; scientific examination would resolve one question by eliminating another. He is gracious and asks only whether you will allow him to report the case's existence to the Constantinople scholarly circle. Agreed.

> *Revised `passText`:* You tell him the case is valuable to the archive because it is sealed: examining it would settle one question by destroying another. He takes it graciously, and asks only to tell his circle in Constantinople that the case exists. You agree.


### `kya_c7a3`

> *Original `desc`:* Constantinople, Nikephoros Katakalon's study. He has assembled three colleagues from the natural history circle. Two want to open the case. Katakalon does not — he has prepared a position: the scholarly value of an unopened case lies precisely in the question it contains; examining the contents resolves the inventory claim but destroys the archival interest. His two colleagues disagree, not unreasonably.

> *Revised `desc`:* In Constantinople, Nikephoros Katakalon has gathered three colleagues from the natural history circle in his study. Two want to open the case. Katakalon does not, and he has his argument ready: the case's value to scholars is the question it holds, and examining the contents would settle the inventory's claim but destroy the reason to keep it. His two colleagues disagree, and not unreasonably.

> *Revised `hint`:* Win the argument for keeping the case sealed (CHA · Persuasion, DC 13).

> *Original `passText`:* The archive that receives a sealed case with a credible inventory record holds two things — the inventory claim and the unexamined reality; both are preserved; opening the case reduces the archive's holdings by one. Katakalon wins the debate. He adds a notation: 'Received sealed, 1367, inventory verified without opening. The sealed state is the primary archival condition. N. Katakalon, Constantinople.'

> *Revised `passText`:* You put it plainly: an archive that receives a sealed case with a believable inventory holds two things, the claim and the unexamined contents, and opening it leaves one. Katakalon carries the room. He adds a note: 'Received sealed, 1367, inventory verified without opening. The sealed state is the primary archival condition. N. Katakalon, Constantinople.'


### `kya_c7a4`

> *Original `desc`:* Northern road junction. Word has traveled faster than you. A Venetian natural history collector has a representative at the junction with a substantial offer. The offer is polite. Behind the representative at a discreet distance are four hired riders who will help if polite fails. The secondary track south turns before reaching the junction — adding half a day but avoiding the interception point.

> *Revised `desc`:* On the road north out of Constantinople, word has gone ahead of you. A Venetian collector of natural history has a representative waiting at the junction with a large offer. The offer is polite. At a discreet distance behind him wait four hired riders, for if politeness fails. A smaller track turns off before the junction. It costs half a day, but it goes round the place where they are waiting.

> *Revised `hint`:* Take the side track before the riders close in (STR · Athletics, DC 11).


### `kya_c7a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck receives the sealed case — or the opened-and-resealed case, if the Constantinople debate was lost. He reads the inventory text on the exterior, the transfer note inside the pin-hole, and Katakalon's notation. He does not open it.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck receives the ivory case. He reads the inventory painted on the outside, the transfer note at the pin, and whatever Katakalon wrote on it. He does not open it.

> *Revised `hint`:* Tell Sweelinck why he should not open it either (INT · History, DC 10).


### `kya_26_act1`

> *Original `desc`:* A minor Timurid official, Mahmud ibn Yusuf al-Haravi, keeps the Zábulistán Gallery Portrait in a locked cabinet behind his writing desk. He acquired it from an estate dispersal in Herat and has not shown it to anyone. He is not certain what it is. He places it on the table without comment and watches your face. The painted face is a man in a blue robe, crown, the eyes direct and sad. On the verso, in a later hand: 'This is the face she compared.'

> *Revised `desc`:* In Herat, a minor Timurid official, Mahmud ibn Yusuf al-Haravi, keeps the Zábulistán Gallery Portrait locked in a cabinet behind his writing desk. He bought it at an estate sale and has shown it to no one, and he is not sure what it is. He lays it on the table without a word and watches your face. It shows a man in a blue robe and a crown, his eyes direct and sad. On the back, in a later hand: 'This is the face she compared.'

> *Revised `hint`:* Persuade Mahmud the portrait should travel (CHA · Persuasion, DC 12).

> *Original `failText`:* He is uncertain. He wants a written appraisal of the Zábulistán provenance before releasing it. You must return in two days.

> *Revised `failText`:* He is not sure. He wants a written appraisal of the Zábulistán provenance first, and the portrait stays in his cabinet two more days.


### `kya_26_act2`

> *Revised `hint`:* Talk the patrol commander out of confiscating the portrait (CHA · Persuasion, DC 12).


### `kya_26_act3`

> *Revised `hint`:* Tell al-Ansari where the notation came from (INT · History, DC 13).


### `kya_26_act4`

> *Original `desc`:* At the Trebizond waterfront a Genoese collector named Bartolomeo Spinola has been waiting for you. His agent traced the portrait from Herat through Nishapur. He wants it for a set of four legendary king portraits he is assembling for a Venetian patron. He has two armed porters with him. He is not interested in negotiation. The porters move to flank you.

> *Revised `desc`:* In Tabriz, by the caravanserai gate, a Genoese collector named Bartolomeo Spinola has been waiting for you. His agent traced the portrait from Herat through Nishapur, and he wants it for a set of four legendary kings he is assembling for a Venetian patron. He has two armed porters with him and no interest in bargaining. The porters move to flank you.

> *Revised `hint`:* Keep the portrait from Spinola's porters (STR · Athletics, DC 14).

> *Original `failText`:* You lose the portrait for three days while Spinola holds it as leverage. He eventually releases it when an Ottoman harbor official intervenes — not on your behalf, but because Spinola has no bill of sale.

> *Revised `failText`:* Spinola holds the portrait for three days as leverage. He gives it up when a Jalayirid market official steps in, not for your sake, but because Spinola has no bill of sale.


### `kya_26_act5`

> *Original `desc`:* Archivus Sweelinck unwraps the felt. He reads the Pahlavi border. He reads the verso notation. He holds the portrait at arm's length, then closer. He sets it down. 'The notation says: this is the face she compared. Not: this is a portrait of Jemshíd. Not: this is the king. She compared this face to the face at the garden gate, and the man at the gate denied being himself. The portrait is evidence of an identification act that produced no confession and ended in betrayal and flight and death by poison.' He writes in the master ledger: Identification Records — Images Used in Acts of Recognition That Did Not Resolve; the Zábulistán Gallery Portrait, face of Jemshíd, used in a comparison that the subject refused to confirm. First entry.

> *Revised `desc`:* In the scholars' quarter at Weimar, Archivus Sweelinck unwraps the felt. He reads the Pahlavi border, then the note on the back. He holds the portrait at arm's length, then closer, and sets it down. 'The notation says: this is the face she compared. Not: this is a portrait of Jemshíd. She compared this face to the face at the garden gate, and the man at the gate denied being himself. This is evidence of a recognition that produced no confession, and ended in betrayal, flight and death by poison.' He writes in the master ledger: Identification Records — Images Used in Acts of Recognition That Did Not Resolve; the Zábulistán Gallery Portrait, face of Jemshíd, used in a comparison that the subject refused to confirm. First entry.

> *Revised `hint`:* Tell Sweelinck what the comparison recorded (CHA · Persuasion, DC 12).


### `kya_27_act1`

> *Original `desc`:* The Sistan military archive occupies two rooms in a disused caravanserai. The archivist, Yaqub al-Sistani, a retired Khorasani cavalry officer, has kept the garrison records of the Barrier Fort for twenty years. The Lance Remnant sits in a corner, wrapped in oilcloth. He does not treat it as important. 'It is from the fort. From the time of the Sohráb invasion. That is all I know.' Outside, a dry October wind pushes grit under the door.

> *Revised `desc`:* In Sistan the military archive fills two rooms of a disused caravanserai. Its keeper, Yaqub al-Sistani, a retired Khorasani cavalry officer, has kept the records of the Barrier Fort for twenty years. The Lance Remnant sits in a corner wrapped in oilcloth, and he does not treat it as important. 'It is from the fort, from the time of the Sohráb invasion. That is all I know.' Outside, a dry October wind pushes grit under the door.

> *Revised `hint`:* Work out what the lance remnant is (INT · Investigation, DC 12).

> *Original `failText`:* He shrugs. He will give it to you if you want it — it is just wood. But without the identification, the archive intake record will be incomplete.

> *Revised `failText`:* He shrugs. You can have it if you want it, he says; it is just wood. Without knowing whose it was, though, the archive's record of it will be incomplete.


### `kya_27_act2`

> *Revised `hint`:* Answer the mother truthfully about the lance (CHA · Persuasion, DC 12).


### `kya_27_act3`

> *Original `desc`:* The Nishapur madrasa scholar Farid al-Din Khorasani has spent years arguing that Gúrd-afríd is a poetic invention — no historical Persian military record names a warrior-woman at the Barrier Fort. He sees the lance fragment and the garrison record and immediately identifies both as likely forgeries produced to support a mythological tradition. He is not hostile. He is rigorous. His argument is: the garrison record is too clean, the lance too whole.

> *Revised `desc`:* At the Nishapur madrasa, Farid al-Din Khorasani has spent years arguing that Gúrd-afríd is a poet's invention, since no Persian military record names a warrior-woman at the Barrier Fort. He sees the lance and the garrison record and calls both likely forgeries, made to support a legend. He is not hostile, only rigorous. The garrison record is too clean, he says, and the lance too whole.

> *Revised `hint`:* Answer Farid's charge of forgery (INT · History, DC 13).

> *Original `failText`:* He annotates the garrison record with his objections. The annotation is added to the TOKEN's chain of custody file. Sweelinck will note it.

> *Revised `failText`:* He writes his objections on the garrison record, and they go into its chain of custody. Sweelinck will note them.


### `kya_27_act4`

> *Revised `hint`:* Keep the lance from the three riders (STR · Athletics, DC 14).


### `kya_27_act5`

> *Original `desc`:* Archivus Sweelinck holds the lance remnant horizontally, reads the break. He reads the garrison record. He sets the lance across two brackets on the shelf. He reads the break again. 'She cut it free from her own body. In the middle of the combat, with Sohráb watching, she cut the spear that had gone through her belt and pulled the piece out of her own side and rode away.' He is quiet. 'The weapons we receive in this archive have mostly been instruments of documents. This is a weapon that ended a combat without killing anyone. She bargained her way free and laughed when she got inside.' He writes in the master ledger: Combat Records — Weapons Recovered After Inconclusive Engagements. The broken lance of Gúrd-afríd, cut free from her own body. The combat ended without a death. She laughed.

> *Revised `desc`:* In the scholars' quarter at Weimar, Archivus Sweelinck holds the lance remnant level and reads the break. He reads the garrison record, sets the lance across two brackets on the shelf, and reads the break again. 'She cut it free from her own body. In the middle of the fight, with Sohráb watching, she cut the spear that had gone through her belt, pulled the piece out of her own side and rode away.' He is quiet. 'Most of the weapons this archive receives have been instruments of documents. This one ended a fight without killing anyone. She bargained her way free and laughed when she got inside.' He writes in the master ledger: Combat Records — Weapons Recovered After Inconclusive Engagements. The broken lance of Gúrd-afríd, cut free from her own body. The combat ended without a death. She laughed.

> *Revised `hint`:* Give Sweelinck the detail from Yazd (CHA · Persuasion, DC 12).


### `kya_28_act1`

> *Original `desc`:* A Timurid cultural official named Khwaja Ahmad Samarqandi oversees the redistribution of objects from the Ilkhanid treasury dispersal records. He has a list. The collar appears as Item 47: 'gold torque, dragon terminals, inscription claims Rustem trophy, condition excellent.' He does not believe the inscription. He is about to assign it to a metalworker for remelting as raw bullion — the gold is valuable; the object is not, to him. The office smells of dust and old paper. He has forty items to process before evening.

> *Revised `desc`:* In Samarkand, a Timurid cultural official, Khwaja Ahmad Samarqandi, is working through the lists of the old Ilkhanid treasury and deciding where each object goes. The collar is Item 47: 'gold torque, dragon terminals, inscription claims Rustem trophy, condition excellent.' He does not believe the inscription. He is about to send it to a metalworker to be melted down, since the gold is worth something and the object, to him, is not. The office smells of dust and old paper, and he has forty items to get through before evening.

> *Revised `hint`:* Persuade Khwaja Ahmad to release Item 47 (CHA · Persuasion, DC 12).

> *Original `failText`:* He is unpersuaded. He issues a three-day review stay while you document the provenance claim. The metalworker is already scheduled.

> *Revised `failText`:* He is not persuaded. He grants a three-day stay while you document the inscription's claim, and the metalworker stays booked.


### `kya_28_act2`

> *Original `desc`:* The Merv checkpoint on the Khurasan road collects a gold-weight tax on all metal objects leaving the eastern provinces. The torque is heavy — the inspector places it on a scale. His assistant is writing numbers. The dragon terminals gleam in the afternoon sun. Outside, camels move in a slow column toward Nishapur. The torque bears a Mongolian inscription added in the 14th century: 'Taken from the treasury of the Khakán of Chín by the champion Rustem of Sistan — this is recorded in the Book of Kings.'

> *Revised `desc`:* At Merv, the checkpoint on the Khorasan road taxes all metal leaving the eastern provinces by weight of gold. The torque is heavy, and the inspector puts it on a scale while his assistant writes down numbers. The dragon terminals catch the afternoon sun. Outside, camels move in a slow column toward Nishapur. A Mongol inscription added in the 14th century runs round the collar: 'Taken from the treasury of the Khakán of Chín by the champion Rustem of Sistan — this is recorded in the Book of Kings.'

> *Revised `hint`:* Persuade the inspector the torque is history, not bullion (CHA · Persuasion, DC 12).

> *Original `failText`:* He taxes it at four percent of gold weight. You pay. The receipt is now part of the TOKEN's documentation — evidence that even a famous trophy can be treated as commodity.

> *Revised `failText`:* He taxes it at four parts in a hundred of its gold weight, and you pay. The receipt joins the collar's papers, as proof that even a famous trophy can be weighed as metal.


### `kya_28_act3`

> *Original `desc`:* At the Constantinople Byzantine court, a visiting scholar from the Mongol court at Dadu — Zhao Wenru, on a cultural exchange visit — examines the collar. He is a specialist in Sino-Mongolian goldwork. He identifies the alloy as consistent with Tang dynasty production, not Seleucid or Achaemenid. The dragon terminals are Chinese, not Persian. His conclusion: the inscription and the Ilkhanid attribution are secondary — someone attached the Rustem-story to a genuine Chinese collar, probably in the 11th century. 'This torque was never near Rustem,' he says.

> *Revised `desc`:* At the Byzantine court in Constantinople, a visiting scholar from the Mongol court at Dadu, Zhao Wenru, examines the collar. He knows Chinese and Mongol goldwork. He says the alloy is consistent with Tang work, not Seleucid or Achaemenid, and the dragon terminals are Chinese, not Persian. His conclusion is that someone attached the Rustem story to a genuine Chinese collar, probably in the 11th century. 'This torque was never near Rustem,' he says.

> *Revised `hint`:* Answer Zhao Wenru's objection (INT · History, DC 13).


### `kya_28_act4`

> *Original `desc`:* At the Trebizond harbor market a Genoese gold dealer has heard about the collar. He offers twice what the Samarkand official would have charged the metalworker. He is polite, well-dressed, and his offer is genuinely fair. He sits across from you at a harbor-side table with a glass of wine. 'I will have it melted and the inscription recorded before the melt. The record will be kept.' He slides the contract across the table.

> *Revised `desc`:* In Tabriz's market by the caravanserai gate, a Genoese gold dealer has heard about the collar. He offers twice what the Samarkand official's metalworker would have paid. He is polite and well dressed, and his offer is genuinely fair. He sits across a table from you with a glass of wine. 'I will have it melted, and the inscription copied before the melt. The record will be kept.' He slides the contract across.

> *Revised `hint`:* Turn down the gold dealer's contract (CHA · Persuasion, DC 13).

> *Original `failText`:* He is frustrated but not hostile. He follows you to the harbor exit and makes one more offer. You decline again. He raises his glass as you board.

> *Revised `failText`:* He is frustrated but not hostile. He follows you to the gate and makes one more offer, which you decline. He raises his glass as you ride out.


### `kya_28_act5`

> *Original `desc`:* Archivus Sweelinck lifts the collar with both hands. He reads the Mongolian inscription. He reads Zhao Wenru's note. He reads the Ilkhanid seal. He sets it down on the table and looks at it from a distance. 'A Chinese torque. Made in Chín. Then someone attached the Rustem story to it, and the Ilkhanid treasury sealed it as authentic in 1320. And now it is here.' He writes: Tribute Records and Their Displacements — Objects Claimed by Epic Tradition That Predate the Claim; the Khakán's Golden Collar, Tang dynasty Sino-Persian alloy, dragon terminals, inscription claiming it as the tribute-trophy taken by Rustem from the Khakán of Chín. The archive holds the collar, the claim, the doubt, and the documentation of the incorporation.

> *Revised `desc`:* In the scholars' quarter at Weimar, Archivus Sweelinck lifts the collar with both hands. He reads the Mongol inscription, then Zhao Wenru's note, then the Ilkhanid seal. He sets it down and looks at it from across the table. 'A Chinese torque, made in Chín. Then someone attached the Rustem story to it, the Ilkhanid treasury sealed it as genuine in 1320, and now it is here.' He writes: Tribute Records and Their Displacements — Objects Claimed by Epic Tradition That Predate the Claim; the Khakán's Golden Collar, Tang dynasty Sino-Persian alloy, dragon terminals, inscription claiming it as the tribute-trophy taken by Rustem from the Khakán of Chín. The archive holds the collar, the claim, the doubt, and the record of how the claim was attached.

> *Revised `hint`:* Tell Sweelinck what the poem demanded of the collar (CHA · Persuasion, DC 12).


### `kya_29_act1`

> *Original `desc`:* The Herat manuscript room holds the tablet in a cedar box with the notation on the lid. The current custodian, Ahmad ibn Jafar al-Haravi — knows what it is and is proud of it. He is not certain it should leave Herat. 'This is part of our history,' he says. 'The gate-keeper who kept this was from this region. His family kept it for two hundred years.' The afternoon light through the latticed window marks the wall in a grid of gold and shadow. The tablet: a small clay tablet impressed with a merchant's seal — scales and double-fish — and the name 'Kherád of Persia, trader in embroideries and gems.' The gate-seal of Arjásp's fortress compound is at the lower left.

> *Revised `desc`:* In Herat's manuscript room the tablet lies in a cedar box with a note on the lid. Its keeper, Ahmad ibn Jafar al-Haravi, knows what it is and is proud of it, and he is not sure it should leave Herat. 'This is part of our history,' he says. 'The gate-keeper who kept it was from this region, and his family kept it for two hundred years.' Light through the lattice marks the wall in a grid of gold and shadow. The tablet is small clay, pressed with a merchant's seal, scales and a double fish, and the name 'Kherád of Persia, trader in embroideries and gems.' The gate-seal of Arjásp's fortress is at the lower left.

> *Revised `hint`:* Persuade Ahmad ibn Jafar to let the tablet leave Herat (CHA · Persuasion, DC 13).

> *Original `failText`:* He is unconvinced by the argument of completeness. He will release the tablet only if the scholar Ahmad al-Farghani in Tabriz writes a letter of authentication. You must travel to Tabriz and return.

> *Revised `failText`:* He is not moved by the argument that the record should be complete. He will release the tablet only on condition that Ahmad al-Farghani in Tabriz authenticates it, which is where you are going anyway.


### `kya_29_act2`

> *Revised `hint`:* Judge what the scribe's rubbing would do to the record (WIS · Insight, DC 12).


### `kya_29_act3`

> *Original `desc`:* Ahmad al-Farghani appears for the last time in the KYA cycle. He reads the Pahlavi on the tablet with his loupe. He reads the gate-seal. He reads the gate-keeper's name on the slip. He sets the tablet down and is quiet for a long time. 'Kherád means wisdom in Persian,' he says. 'Isfendiyár chose the name. The seal device is a fabrication — plausible, but not in any Persian guild register I have seen. He made a plausible lie.' He pauses. 'The gate-keeper kept it. That is what I cannot stop thinking about. The man who was deceived kept the evidence of his deception.'

> *Revised `desc`:* In Tabriz, Ahmad al-Farghani reads the Pahlavi on the tablet with his loupe, then the gate-seal, then the gate-keeper's name on the slip. He sets the tablet down and is quiet a long time. 'Kherád means wisdom,' he says. 'Isfendiyár chose the name. The seal device is invented, plausible but in no Persian guild register I have seen. He made a plausible lie.' He pauses. 'The gate-keeper kept it. That is what I cannot stop thinking about. The man who was deceived kept the evidence of his deception.'

> *Revised `hint`:* Draw out what al-Farghani cannot stop thinking about (CHA · Persuasion, DC 11).

> *Original `passText`:* He writes it: 'Barzin the gate-keeper preserved the evidence of his own deception. This is the most honest thing in the document.' He dates the authentication. It is his last act in the KYA cycle.

> *Revised `passText`:* He writes it down: 'Barzin the gate-keeper preserved the evidence of his own deception. This is the most honest thing in the document.' He dates the authentication. It is the last thing he will write for the archive.


### `kya_29_act4`

> *Original `desc`:* At the Trebizond harbor-side customs station the official opens the cedar box and reads the notation. He knows enough Persian to recognize 'merchant' and 'fortress.' He wants to understand what it is. He is not trying to confiscate it — he is simply curious in the way of a man who spends his days looking at what passes through the world. 'A false merchant's permit,' you say. He looks at it again. 'And it worked?' 'Yes.' He holds it for another moment.

> *Revised `desc`:* At the customs house by Tabriz's caravanserai gate, the official opens the cedar box and reads the note. He knows enough Persian to make out 'merchant' and 'fortress,' and he wants to know what it is. He is not trying to confiscate it. He is curious, the way a man is who spends his days watching what passes through the world. 'A false merchant's permit,' you say. He looks at it again. 'And it worked?' 'Yes.' He holds it a moment longer.

> *Revised `hint`:* Explain the false permit to the official (INT · History, DC 11).


### `kya_29_act5`

> *Original `desc`:* Archivus Sweelinck reads the Pahlavi. He reads the gate-seal. He reads al-Farghani's authentication with its final note. He reads Barzin's name on the slip. He sets the tablet down and taps the scales-and-fish motif with one finger. 'Kherád means wisdom,' he says. 'He named himself the merchant who is wise, and then he killed his host.' He is quiet. 'The gate-keeper kept the permit. The man who was deceived kept the evidence. That is not recorded in any text — it is in the authentication.' He writes: False Documents That Enabled Entry — Forgeries Preserved by Their Victims; the Kherád Trade Permit, clay tablet, gate-seal of the Brazen Fortress, name of Barzin the gate-keeper who preserved it. The archive opens a new category for documents that worked by being false.

> *Revised `desc`:* In the scholars' quarter at Weimar, Archivus Sweelinck reads the Pahlavi, the gate-seal, al-Farghani's authentication with its last note, and Barzin's name on the slip. He sets the tablet down and taps the scales-and-fish seal with one finger. 'Kherád means wisdom,' he says. 'He named himself the wise merchant, and then he killed his host.' He is quiet. 'The gate-keeper kept the permit. The man who was deceived kept the evidence. That is in no text. It is in the authentication.' He writes: False Documents That Enabled Entry — Forgeries Preserved by Their Victims; the Kherád Trade Permit, clay tablet, gate-seal of the Brazen Fortress, name of Barzin the gate-keeper who preserved it. The archive opens a new category for documents that worked by being false.

> *Revised `hint`:* Tell Sweelinck who kept the permit, and why it matters (CHA · Persuasion, DC 12).


### `kya_30_act1`

> *Original `desc`:* Nasir al-Din Kashani is seventy years old and knows he is dying. He has been a scholar in the Tabriz Jalayirid court his entire life — compiler of anthologies, corrector of manuscripts. His study is warm. The folio is on his desk, face-up. He has been looking at it. 'I wrote this two months ago,' he says. 'I was reading the new KYA volume — the Shah-Nameh and the Hafiz together in one binding — and I saw the chain. I do not think anyone has written it down before.' The recto: the Hafiz ghazal verse about Sikander's mirror, with Kashani's annotation tracing it back to the Cup of Jemshíd and then to Sikander's four goblets. The verso: 'There are three cups in Persian literature that see everything... The man who pours the wine is the archivist. He does not drink; he shows.'

> *Revised `desc`:* In Tabriz, Nasir al-Din Kashani is seventy and knows he is dying. He has spent his life at the Jalayirid court compiling anthologies and correcting manuscripts. His study is warm, and the folio lies face up on his desk. 'I wrote this two months ago,' he says. 'I was reading the new volume, the Shah-Nameh and Hafiz bound together, and I saw the chain. I do not think anyone has written it down before.' On the front is Hafiz's verse about Sikander's mirror, with Kashani's note tracing it back to the Cup of Jemshíd and then to Sikander's four goblets. On the back: 'There are three cups in Persian literature that see everything... The man who pours the wine is the archivist. He does not drink; he shows.'

> *Revised `hint`:* Persuade Kashani to send the folio to Weimar (CHA · Persuasion, DC 11).


### `kya_30_act2`

> *Revised `hint`:* Show Yaqub the chain in his own manuscript (INT · Investigation, DC 12).


### `kya_30_act3`

> *Revised `hint`:* Persuade the sheikh to release the folio without a copy (CHA · Persuasion, DC 13).


### `kya_30_act4`

> *Original `desc`:* Constantinople. The last checkpoint before Weimar. You have carried the Three-Cup Folio from Tabriz through Nishapur and Baghdad. Nikephoros Katakalon's door is open when you pass; he sees you through the window and calls out. He is working on his Byzantine Alexander-cycle commentary. He wants one look at the folio — he has heard about it through the scholars' network. He reads Kashani's note standing up, folio in hand. He wants to add a note connecting the Byzantine Alexander tradition to the Persian cup-chain.

> *Revised `desc`:* In Constantinople, the last city before Weimar, you have carried the Three-Cup Folio from Tabriz through Nishapur and Baghdad. Nikephoros Katakalon's door is open as you pass, and he sees you through the window and calls out. He is writing a commentary on the Byzantine Alexander romances, and he has heard about the folio from other scholars. He reads Kashani's note standing up, folio in hand, and wants to add a note linking the Byzantine Alexander to the Persian chain of cups.

> *Revised `hint`:* Keep Katakalon's pen off the margins (CHA · Persuasion, DC 12).


### `kya_30_act5`

> *Original `desc`:* Archivus Sweelinck reads the Three-Cup Folio recto and verso. He reads Yaqub ibn Ibrahim's margin note. He sets it down and looks at it for a long time. The archive is quiet. Outside, snow has begun — the first of the season. He says: 'Kashani saw that all three cups in the Persian tradition are one cup. The Cup of Jemshíd sees the seven climes. Sikander's mirror sees Dárá's realm. Hafiz's wine-cup holds both. And the man who pours does not drink.' He is quiet. 'The Shah-Nameh cycle opened with Kavah the blacksmith raising his apron. It closes with a scholar in Tabriz who read the whole volume and saw the cup that runs through it.' He writes: Acts of Reading That Produced the Archive — Connections Made by a Single Reader Across Multiple Works; the Three-Cup Folio of Nasir al-Din Kashani, Tabriz, c. 1367. The Shah-Nameh cycle — thirty vignettes, from the first fire to the last cup — is complete.

> *Revised `desc`:* In the scholars' quarter at Weimar, Archivus Sweelinck reads the Three-Cup Folio front and back, then Yaqub ibn Ibrahim's margin note. He sets it down and looks at it a long time. The archive is quiet, and outside the first snow of the season has begun. 'Kashani saw that the three cups of the Persian tradition are one cup. The Cup of Jemshíd sees the seven climes. Sikander's mirror sees Dárá's realm. Hafiz's wine-cup holds both. And the man who pours does not drink.' He is quiet. 'The Shah-Nameh opened in this archive with Kavah the blacksmith raising his apron. It closes with a scholar in Tabriz who read the whole volume and saw the cup that runs through it.' He writes: Acts of Reading That Produced the Archive — Connections Made by a Single Reader Across Multiple Works; the Three-Cup Folio of Nasir al-Din Kashani, Tabriz, c. 1367. The Shah-Nameh collection, from the first fire to the last cup, is complete.

> *Revised `hint`:* Tell Sweelinck what Kashani saw (CHA · Persuasion, DC 12).

> *Original `passText`:* Sweelinck places the Three-Cup Folio in the archive's west case, at the end of the Shah-Nameh sequence. He writes a final note: 'The KYA cycle: thirty documents. The fire and the anger, the first night and the last cup. The man who pours the wine does not drink. The archive is the man who pours.' He closes the ledger. You receive the Archive Receipt for the Three-Cup Folio — KYA Complete.

> *Revised `passText`:* Sweelinck places the Three-Cup Folio in the west case, at the end of the Shah-Nameh shelf, and writes a last note: 'The Shah-Nameh: thirty documents. The fire and the anger, the first night and the last cup. The man who pours the wine does not drink. The archive is the man who pours.' He closes the ledger. You receive the Archive Receipt for the Three-Cup Folio.

## Appendix T — twenty-sixth pass, Frithiof's Saga `hft_01` to `hft_06`

Every changed field, original then revised. A `hint` had no original.

### `hft_01_act1`

> *Original `desc`:* The temple at Alrekstaðir is warm with decades of careful fire-keeping. The old priest holds the altar flame out. He explains once: the flame must not go out before it reaches the altar; if it goes out it is common fire and cannot serve. He does not light the lamp for you — the transfer is the carrier's act. Take the sacred flame from the altar lamp into the clay carrier with the steadiness and attention this requires.

> *Revised `desc`:* The temple at Alrekstaðir is warm with decades of careful fire-keeping. The old priest holds out the altar flame and explains once: if it goes out before it reaches the altar it is common fire, and it cannot serve. He will not light the clay carrier for you. Carrying the flame over is the carrier's act.

> *Revised `hint`:* Take the flame into the clay carrier without letting it gutter (CON, DC 12).


### `hft_01_act2`

> *Original `desc`:* The mountain road rises in switchbacks through a rocky valley. The wind is steady from the north — not a storm but a channeling cold that has been extinguishing flames since before roads were cut here. At the road's highest point, a gap between two rock faces focuses the wind into the worst angle for a carried flame. Both hands on the lamp. Your body as the windbreak. The gap is twenty feet wide.

> *Revised `desc`:* The mountain road climbs in switchbacks through a rocky valley. The wind comes steady from the north, not a storm but a cold that has been putting out flames since before there was a road here. At the top, a gap twenty feet wide between two rock faces funnels it straight at anything carried through. You have both hands on the lamp and only your body for a windbreak.

> *Revised `hint`:* Carry the lamp through the wind-gap in your own shelter (STR · Athletics, DC 14).


### `hft_01_act3`

> *Original `desc`:* The harbor ferry is flat-bottomed and the fjord is moving. The boatman offers his stern-box — a small wooden enclosure he uses for deliveries — to protect the lamp from salt spray. He has carried lit lamps before. He may be right about common fire. This is not common fire. The boat rocks as a wave catches the bow. Keep the flame in your hands and shelter it from the spray through the crossing.

> *Revised `desc`:* The harbour ferry is flat-bottomed and the fjord is running. The boatman offers you his stern-box, a small wooden enclosure he uses for deliveries, to keep the salt spray off the lamp. He has carried lit lamps before, he says. Perhaps he has, but this is not common fire. A wave lifts the bow.

> *Revised `hint`:* Keep the flame in your hands and out of the spray (STR · Athletics, DC 14).


### `hft_01_act4`

> *Original `desc`:* The coastal track runs to Balder's grove. Frithiof is ahead, not looking back. Two workmen at the grove's edge have been building in the dark since dawn and one of them moves toward the lamp — he needs light, not maliciously, just the ordinary need for a working flame. He holds out his torch stub. The flame is not for torches. The flame is for the altar. Decline without extinguishing the lamp in the encounter.

> *Revised `desc`:* The coast track runs to Balder's grove, and Frithiof is ahead, not looking back. At the edge of the grove two workmen have been building since before dawn, and one of them comes toward your lamp with a torch stub held out. He means no harm; he just needs light to work by. But this flame is for the altar, and it cannot be divided on the way.

> *Revised `hint`:* Turn the workman away without risking the flame (CHA · Persuasion, DC 14).

> *Original `passText`:* He steps back. He looks at the lamp again — at the quality of its light, which is perhaps different from common fire — and nods. He goes back to the shadows. You receive the Workman's Torch-Stub — the unlit stub, given afterward by Frithiof as the last obstacle's token.

> *Revised `passText`:* He steps back and looks at the lamp again, at its light, which may not be quite like common fire, and nods. He goes back to his work. Afterward Frithiof gives you the workman's unlit stub. You receive the Workman's Torch-Stub.


### `hft_01_act5`

> *Original `desc`:* Frithiof kneels at the altar foundation, the bronze altar lamp in his hands, waiting. He hears you approach and turns. He sees the clay lamp still lit. His face does something you cannot quite name — not relief exactly, but the expression of a man who has been carrying the possibility of this moment for years and is now inside it. He holds the bronze lamp out. Transfer the flame from the clay carrier to the altar lamp.

> *Revised `desc`:* Frithiof kneels at the altar foundation with the bronze altar lamp in his hands, waiting. He hears you and turns, and sees the clay lamp still lit. His face does something you cannot name. It is not quite relief. It is the look of a man who has carried the hope of this moment for years and is now standing in it. He holds out the bronze lamp.

> *Revised `hint`:* Pass the flame from the clay carrier to the altar lamp (CON, DC 12).


### `hft_02_act1`

> *Original `desc`:* Ring has sent for you specifically — not a herald, not a court witness, not Frithiof. He is propped on pillows, entirely lucid, clearly dying. 'I always knew who he was,' he says. 'The first week. There is a way a man holds his hands when he has been trained in a different fighting style than the one he is pretending to use. I chose to say nothing. I want her to know that the welcome was genuine.' Understand that the words are the thing — not the emotion, the specific words, in the order he will specify, no paraphrase.

> *Revised `desc`:* Ring has sent for you himself. He did not send a herald or a court witness, and he did not send for Frithiof. He is propped on pillows, entirely lucid and clearly dying. 'I always knew who he was,' he says. 'From the first week. A man holds his hands a certain way when he was trained in a different way of fighting from the one he is pretending to use. I chose to say nothing. I want her to know that the welcome was genuine.' He is not asking you to carry a feeling. He is going to give you words, in an order, and he will want them back exactly.

> *Revised `hint`:* Understand that the words themselves are the message (WIS · Insight, DC 12).

> *Original `passText`:* The recognition is four specific sentences about a specific choice at a specific moment. The words are the commission, not the sentiment. You nod. He begins.

> *Revised `passText`:* It is four sentences about one choice at one moment, and the words are the commission, not the feeling behind them. You nod, and he begins.

> *Original `failText`:* You understand the emotion but not the mechanism — you hear 'go tell her he loved her' when what he said is precisely different from that and the difference matters.

> *Revised `failText`:* You take in the feeling and miss the point. You hear 'tell her he loved her', and what he said is something else, and the difference matters.


### `hft_02_act2`

> *Original `desc`:* Four sentences. He speaks them slowly and has you repeat them back. Once incorrect — the order of the second and third clause — and he corrects you. Again. Correctly. He works the ring off his forefinger — it costs him something, his hands are failing — and presses it into your palm. The ring is warm from his finger. Outside the door: the chamberlain's footstep. Perhaps thirty seconds before he enters. Hold the four sentences in exact order and leave before the chamberlain enters.

> *Revised `desc`:* Four sentences. He speaks them slowly and has you say them back. Once you get the order of the second and third clauses wrong, and he corrects you, and you say them again, correctly. He works the ring off his forefinger, which costs him something, since his hands are failing, and presses it into your palm. It is warm from his finger. Outside the door is the chamberlain's step, perhaps thirty seconds away.

> *Revised `hint`:* Hold the four sentences in order and be gone before the chamberlain comes in (CON, DC 12).


### `hft_02_act3`

> *Original `desc`:* The chamberlain has been outside Ring's door for an hour. He looks at you. At your closed hand. 'The king is resting. What business did you have?' He is the man whose function is to manage the flow of information through this court. He would like to know what you are carrying and where it is going so he can decide whether it needs to pass through him first. It does not pass through him. A small personal commission; not court business; entirely ordinary.

> *Revised `desc`:* The chamberlain has been outside Ring's door for an hour. He looks at you, and at your closed hand. 'The king is resting. What business did you have?' Managing what passes through this court is his whole office. He would like to know what you carry and where it is going, so he can decide whether it must go through him first. It must not.

> *Revised `hint`:* Pass it off as a small personal errand (CHA · Deception, DC 13).

> *Original `failText`:* He insists on knowing the nature of the commission. You lose time. He is now watching Ingeborg's corridor specifically.

> *Revised `failText`:* He insists on knowing what the errand is, and you lose time. From now on he is watching Ingeborg's corridor.


### `hft_02_act4`

> *Original `desc`:* The passage to Ingeborg's rooms is attended by a household guard — one of Helge's old people, loyal to the court's structural interests. He knows the correct procedure for delivering messages to the queen is through the chamberlain's office. He is not going to let you through on your own authority. Fight through to Ingeborg's door before the corridor fills.

> *Revised `desc`:* The passage to Ingeborg's rooms is kept by a household guard, one of Helge's old people, loyal to the court's way of doing things. He knows messages to the queen go through the chamberlain's office, and he is not letting you past on your own word. The corridor will fill soon.

> *Revised `hint`:* Get past the guard to Ingeborg's door (STR · Athletics, DC 13).


### `hft_02_act5`

> *Original `desc`:* She turns when you enter. She reads your face before you speak. She has been sitting at her writing board since early morning, knowing something was happening outside Ring's chamber. You open your hand. The ring is there. She looks at it. She does not take it yet. She is waiting for the four sentences. Below, in the court, the chamberlain is beginning to organize the formal announcement of the king's condition. Say the four sentences in the exact order Ring specified. No context. No softening.

> *Revised `desc`:* She turns as you come in and reads your face before you speak. She has sat at her writing board since early morning, knowing something was happening outside Ring's chamber. You open your hand. The ring is there. She looks at it and does not take it yet. She is waiting for the words. Below, the chamberlain is beginning to arrange the formal announcement of the king's condition.

> *Revised `hint`:* Say Ring's four sentences exactly, with nothing added (CON, DC 11).


### `hft_03_act1`

> *Original `desc`:* Helge's watchers are at the harbor gate: a tall man in a grey cloak keeping a tally of who passes and what they carry, and a shorter one near the customs post watching faces. Helge wants to know if anyone passes anything to Frithiof before the ship departs. Ingeborg has given the ring to you — pressed it into the hand closest to her, at a moment when the watchers' attention was on Frithiof. She said nothing. The ring is warm from her wrist. Understand what she has done: the commission is concealment, not escort.

> *Revised `desc`:* Helge's watchers are at the harbour gate. A tall man in a grey cloak keeps a tally of who passes and what they carry, and a shorter one by the customs post watches faces. Helge wants to know whether anyone gives Frithiof anything before his ship sails. While the watchers' eyes were on Frithiof, Ingeborg pressed the arm-ring into the nearest hand, which was yours, and said nothing. It is warm from her wrist.

> *Revised `hint`:* Work out what Ingeborg is asking of you (WIS · Insight, DC 11).

> *Original `passText`:* She gave it through an intermediary because direct transfer was watched. The ring must arrive at Frithiof's ship as if it never passed through the harbor gate at all. You close your fingers around the ring.

> *Revised `passText`:* She gave it to you because handing it to him was watched. It has to reach Frithiof's ship as if it had never passed the harbour gate at all. You close your fingers round it.

> *Original `failText`:* You understand the emotion but not the mechanism. She did not give it to you for safekeeping; she gave it to you to carry unseen past the men who are watching for it.

> *Revised `failText`:* You take it for safekeeping, and only later see what she meant: not to keep it, but to carry it unseen past the men watching for it.


### `hft_03_act2`

> *Original `desc`:* The tall watcher checks everyone passing through the harbor gate. He has a description of the arm-ring — heavy silver, interlaced knotwork — and is noting objects that match. The ring is inside your coat. Pass through the harbor gate as someone carrying personal goods, not as someone carrying a commission from Ingeborg.

> *Revised `desc`:* The tall watcher checks everyone through the harbour gate. He has a description of the arm-ring, heavy silver with interlaced knotwork, and he notes anything that might match. The ring is inside your coat.

> *Revised `hint`:* Pass the gate as someone carrying nothing of note (CHA · Deception, DC 13).


### `hft_03_act3`

> *Original `desc`:* The shorter watcher has the dock in sight. He has noted that you passed through the gate and are heading for the ship, and he is watching with the specific attention of a man told to watch for anything that was not cargo. Frithiof is supervising the loading. He cannot be approached directly without the watcher seeing a transfer. Reach Frithiof through the activity of the loading process, not as a separate encounter.

> *Revised `desc`:* The shorter watcher has the dock in sight. He saw you come through the gate toward the ship, and he is watching the way a man does when he has been told to look for anything that is not cargo. Frithiof is overseeing the loading. You cannot walk up to him without the watcher seeing something change hands.

> *Revised `hint`:* Pass the ring to Frithiof inside the work of the loading (CHA · Deception, DC 12).


### `hft_03_act4`

> *Original `desc`:* The ring is in Frithiof's possession. The shorter watcher has moved down the dock — he did not see the transfer directly but he suspects it and is noting your position. Frithiof's hand is closed around the arm-ring. The ship must be moving before the question can be answered. Create the distance between the watcher and Frithiof's departure moment.

> *Revised `desc`:* The ring is in Frithiof's hand. The shorter watcher has started down the dock. He did not see the hand-off, but he suspects it, and he is marking where you stand. The ship has to be moving before he can ask his question.

> *Revised `hint`:* Keep the watcher from the ship until it clears the dock (STR · Athletics, DC 12).


### `hft_03_act5`

> *Original `desc`:* The arm-ring went with Frithiof on the Orkney voyage and eventually came to rest on Ingeborg's arm in Ring's hall, placed there by Ring himself. The account of how it reached the ship — through the watchers' eyes — was recorded by one of Helge's watchers who thought the tally would be used against Frithiof. It was not. Sweelinck receives the watcher's tally: the harbor record with you noted as 'unknown carrier, suspected transfer.' The watcher wrote it to name a crime. It names a kindness instead.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck receives a watcher's tally from the Sognefjord harbour, with you noted on it as 'unknown carrier, suspected transfer.' The arm-ring went with Frithiof to Orkney and came to rest at last on Ingeborg's arm in Ring's hall, put there by Ring himself. One of Helge's watchers wrote this tally expecting it to be used against Frithiof. It never was. He wrote it to name a crime, and it names a kindness instead.

> *Revised `hint`:* Tell Sweelinck what the tally actually records (WIS · Insight, DC 11).


### `hft_04_act1`

> *Original `desc`:* Angantyr's hall on the Orkney main island. He received Frithiof with the formal courtesy due a genuine warrior. The tribute question is complicated — he has the goods but did not pay because payment would endorse a contested political claim he had not made. Give Angantyr a reason to seal the partial payment that does not require him to endorse the political claim he has been avoiding for twenty years. Frame it as a personal transaction between warriors, not a political submission.

> *Revised `desc`:* In his hall on the main island of Orkney, Angantyr has received Frithiof with the courtesy owed to a real warrior. The tribute is another matter. He has the goods, but he never paid, because paying would endorse a claim to his lands that he has refused for twenty years.

> *Revised `hint`:* Offer Angantyr a way to pay as one warrior to another, not as a subject (CHA · Persuasion, DC 13).

> *Original `failText`:* He shakes his head at the framing. You find a different approach — a personal acknowledgment of debt, not a formal submission to a disputed crown.

> *Revised `failText`:* He shakes his head at that. You try another way, a personal acknowledgment of a debt rather than submission to a crown he disputes, and he listens.


### `hft_04_act2`

> *Original `desc`:* The tribute goods are being counted. The shortfall is significant. Angantyr says: 'The seal can cover what is here. But the receipt will name the shortfall.' A receipt naming the shortfall is technically a record of partial failure. The alternative: a receipt naming only what was paid, not what was owed. Understand what Angantyr is offering and what the decision means.

> *Revised `desc`:* The tribute goods are counted, and the shortfall is large. 'The seal can cover what is here,' Angantyr says, 'but the receipt will name the shortfall.' A receipt that names it is a record of partial failure. He also offers the other way: a receipt that names only what was paid, and not what was owed.

> *Revised `hint`:* Weigh what each kind of receipt would do for Frithiof (WIS · Insight, DC 12).

> *Original `passText`:* The distinction is clear: the political value of a receipt naming only delivery versus the accuracy cost of erasing the shortfall. The delivered sum is what the Sognefjord court needs. The original obligation is secondary.

> *Revised `passText`:* You see it clearly. What the court at Sognefjord needs is proof of what arrived, and what was owed matters less. You tell Angantyr to name the delivery.

> *Original `failText`:* The distinction blurs. Angantyr makes the decision himself: delivery only, shortfall unstated. The receipt will name what arrived.

> *Revised `failText`:* You cannot decide, so Angantyr decides for you: the delivery only, the shortfall left unsaid. The receipt will name what arrived.


### `hft_04_act3`

> *Original `desc`:* The receipt is being prepared. One of Angantyr's household members objects: sealing the receipt gives the Helge faction legal standing in a territorial dispute — the partial payment will be cited. He wants the transaction recharacterized as a gift, not tribute. Maintain the tribute characterization. A gift has no political weight; a tribute receipt carries the acknowledgment that mattered.

> *Revised `desc`:* As the receipt is prepared, one of Angantyr's household objects. Sealing it as tribute gives Helge's side standing in a quarrel over land, because the payment will be cited. He wants it written as a gift. But a gift carries no weight, and the acknowledgment in a tribute receipt is the whole point of the voyage.

> *Revised `hint`:* Keep the receipt written as tribute (CHA · Persuasion, DC 12).

> *Original `passText`:* The household member is overruled. The receipt is sealed as tribute. Angantyr's notch-mark and the thrall's impression confirm: the transaction occurred in the correct political register. You receive Angantyr's Sealed Receipt — birchwood, notch-mark at top, impression at bottom.

> *Revised `passText`:* The objection is overruled and the receipt is sealed as tribute, with Angantyr's notch-mark at the top and the thrall's impression at the bottom. You receive Angantyr's Sealed Receipt.


### `hft_04_act4`

> *Original `desc`:* The receipt is sealed. The household member who objected has gone to the harbor ahead of you and told the harbor watch that the departure carries documents needing review before leaving. The harbor watch has authority to hold the ship. Reach the ship before the hold can be formally implemented.

> *Revised `desc`:* The receipt is sealed, but the man who objected has gone ahead to the harbour and told the watch that your ship carries documents that must be reviewed before it sails. The watch has the right to hold the ship.

> *Revised `hint`:* Get aboard before the hold can be served (STR · Athletics, DC 13).


### `hft_04_act5`

> *Original `desc`:* The receipt was used at the Sognefjord court to establish the validity of Frithiof's mission. It worked. Sweelinck receives it: the partial payment acknowledged as complete by the right authority. A category the archive had not yet received.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck receives Angantyr's receipt. It was used at the Sognefjord court to prove that Frithiof's voyage had succeeded, and it did. It is a partial payment, acknowledged as complete by the one man with the authority to say so.

> *Revised `hint`:* Tell Sweelinck why the seal mattered more than the sum (WIS · Insight, DC 11).

> *Original `failText`:* The receipt is accepted. Sweelinck notes the unusual category and files it. The category was empty before this.

> *Revised `failText`:* He accepts the receipt, notes the unusual category, and files it. The category was empty until now.


### `hft_05_act1`

> *Original `desc`:* Frithiof knows the chamberlain is asking questions about 'Thief Eriksson.' He cannot respond directly without revealing who he is. He needs a document that will hold the inquiry long enough to become irrelevant. He gives you two instructions: the origin story (a fictional coastal chieftain, three years of service, nothing easily disproved) and the recipient (the chamberlain, before the archive inquiry returns nothing). Persuade the court scribe to produce the sealed letter, framed as a personal commission for a guest needing credentials for a border guard inquiry.

> *Revised `desc`:* At Ring's court the chamberlain is asking questions about a guest who calls himself Thief Eriksson. Frithiof cannot answer without giving himself away. He needs a document that will hold the inquiry off until it no longer matters, and he gives you two things: a story, a coastal chieftain he served for three years, nothing easily disproved, and a deadline, the chamberlain's desk before his archive inquiry comes back empty. The court scribe can write and seal the letter, if he can be brought to do it.

> *Revised `hint`:* Persuade the scribe to write and seal the letter (CHA · Persuasion, DC 12).

> *Original `passText`:* The scribe produces the sealed letter. The coastal chieftain's name is correct in form. The origin story is internally consistent. The seal is unfamiliar — which is the weakness, but also unavoidable.

> *Revised `passText`:* The scribe writes and seals it. The chieftain's name is right in form and the story holds together. The seal is unfamiliar, which is its weakness, and that could not be helped.

> *Original `failText`:* The scribe hesitates at the commission's unusual character. You find a different framing — a traveler's attestation for a minor border crossing, not an unusual commission at all.

> *Revised `failText`:* The scribe balks at so odd a commission. You call it something smaller, a traveller's attestation for a border crossing, and he writes it.


### `hft_05_act2`

> *Original `desc`:* The sealed letter is in your hand. The chamberlain is at the end of the corridor, about to enter his office where the archive inquiry waits on his desk. If he enters before you reach him, the inquiry goes forward. Reach the chamberlain before he enters his office and opens the inquiry.

> *Revised `desc`:* The sealed letter is in your hand. The chamberlain is at the end of the corridor, about to go into his office, where the archive inquiry waits on his desk. If he opens it first, the inquiry goes ahead.

> *Revised `hint`:* Reach the chamberlain before he opens his door (STR · Athletics, DC 12).


### `hft_05_act3`

> *Original `desc`:* The chamberlain receives the letter. He is a careful man. He looks at the seal. 'This is a coastal chieftain's mark I don't recognize.' An unfamiliar seal is a verification gap. Satisfy his concern without adding details that can be disproved. The seal is correct in form; the chieftain's name is one he would not know from the northern coastal districts.

> *Revised `desc`:* The chamberlain takes the letter. He is a careful man, and he looks at the seal. 'This is a coastal chieftain's mark I don't know.' An unfamiliar seal is a gap in the proof. But it is right in form, and the chieftain's name is one he would not know from the northern coast.

> *Revised `hint`:* Close the gap without adding anything he could check (CHA · Deception, DC 13).

> *Original `failText`:* He presses for the chieftain's name's provenance. You give him the northern coastal district explanation and he accepts it with visible reluctance.

> *Revised `failText`:* He presses on where the chieftain's name comes from. You give him the northern coast, and he accepts it, visibly reluctant.


### `hft_05_act4`

> *Original `desc`:* The chamberlain accepted the letter but also forwarded the archive inquiry in case the letter proved insufficient. The inquiry has reached the archive assistant's desk. A search for 'Thief Eriksson, coastal Norwegian' will return nothing. Reach the archive assistant before the search is completed and redirect the inquiry to the incomplete northern coastal district category, which is filed separately and notoriously incomplete.

> *Revised `desc`:* The chamberlain accepted the letter, but he sent the archive inquiry on as well, in case the letter fell short. It has reached the archive assistant's desk. A search for 'Thief Eriksson, coastal Norwegian' will find nothing, and nothing found would be a result. The northern coastal records are filed apart and known to be incomplete, and there an empty search proves nothing.

> *Revised `hint`:* Persuade the assistant to search the northern coastal records instead (CHA · Persuasion, DC 11).

> *Original `passText`:* The assistant redirects the inquiry to the northern coastal category. Incomplete records. Expected absence. No result is a result in this category.

> *Revised `passText`:* The assistant sends the inquiry to the northern coastal records. They are incomplete, so an absence there is expected, and in that drawer no result is not a finding.


### `hft_05_act5`

> *Original `desc`:* Ring's court dissolved, Ring died, Frithiof's identity became known. The false origin document was found in the chamberlain's files and sent to the Weimar archive as a curiosity. The chamberlain attached his own note: 'Thief Eriksson — alias determined to be Frithiof Thorstenson of Sognefjord. Origin document forged. Inquiry successfully delayed.' Sweelinck reads both documents together.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads two documents side by side. Ring's court is gone, Ring is dead, and Frithiof's name is known. The forged letter was found in the chamberlain's files and sent to Weimar as a curiosity, with the chamberlain's own note pinned to it: 'Thief Eriksson — alias determined to be Frithiof Thorstenson of Sognefjord. Origin document forged. Inquiry successfully delayed.'

> *Revised `hint`:* Tell Sweelinck how the two documents belong together (WIS · Insight, DC 11).


### `hft_06_act1`

> *Original `desc`:* Ring's estate is being dissolved. Everything is being counted. The arm-ring on Ingeborg's wrist has been noted by the estate clerk as 'silver arm-ring, quality work, inventory item pending status determination.' It is not an inventory item — it was a personal gift that traveled a specific documented journey. Ingeborg hands you a note in her own hand: the chain of custody. Understand what documentation the clerk needs to transfer the ring as personal property rather than estate asset.

> *Revised `desc`:* Ring's estate is being broken up, and everything is being counted. The estate clerk has listed the arm-ring on Ingeborg's wrist as 'silver arm-ring, quality work, inventory item pending status determination.' It is not estate property. It was a personal gift, and its journey is on record. Ingeborg gives you a note in her own hand setting out who held it, and when.

> *Revised `hint`:* Work out what the clerk needs to release the ring as hers (WIS · Insight, DC 11).

> *Original `passText`:* The clerk needs a formal chain of custody statement covering the transfer moments: Ingeborg to Frithiof at the harbor, Frithiof to Ring as tribute, Ring to Ingeborg at table in the formal gesture of gift. The re-gifting moment is the operative act.

> *Revised `passText`:* He needs the chain of custody: Ingeborg to Frithiof at the harbour, Frithiof to Ring as tribute, and Ring to Ingeborg at table, placed on her arm as a gift. The last hand-over is the one that counts.

> *Original `failText`:* The clerk's requirements are not immediately clear from his category system. You find the form he uses for disputed personal property and work from there.

> *Revised `failText`:* His categories do not make it clear what he wants. You find the form he uses for disputed personal property and work from that.


### `hft_06_act2`

> *Original `desc`:* One of Ring's distant nephews has filed a claim on the ring as a high-value estate asset. His argument: the ring was offered to Ring as tribute — tribute offered to a king becomes crown property, not personal gift. Counter: Ring placed the ring on Ingeborg's arm himself, which is the formal gesture of gift, not retention. Establish the re-gifting gesture as the operative act that removed the ring from the tribute-retention category.

> *Revised `desc`:* One of Ring's distant nephews has claimed the ring as a valuable estate asset. It came to Ring as tribute, he argues, and tribute paid to a king becomes crown property, not a personal gift. But Ring put the ring on Ingeborg's arm with his own hands, which is the formal gesture of a gift, not of keeping.

> *Revised `hint`:* Show that Ring's gesture made the ring a gift (CHA · Persuasion, DC 13).

> *Original `passText`:* The crown-property doctrine applies to tribute retained, not tribute re-gifted. Ring's gesture at table terminates the tributary character. The clerk accepts the distinction.

> *Revised `passText`:* Crown property is tribute the king keeps, not tribute he gives away. Ring's gesture at table ended the ring's life as tribute, and the clerk accepts it.


### `hft_06_act3`

> *Original `desc`:* The clerk requires a witness statement that Ring placed the ring on Ingeborg's arm at a specific meal, in front of witnesses. Two of Ring's household members who were present are in the guest quarter on the far side of the hall. The nephew's representative is also heading toward the guest quarter. Reach the witnesses before he can instruct them not to provide the statement.

> *Revised `desc`:* The clerk wants a statement from witnesses that Ring put the ring on Ingeborg's arm at a particular meal, before the household. Two of Ring's people who were there are in the guest quarter across the hall, and the nephew's representative is heading the same way.

> *Revised `hint`:* Reach the witnesses before the representative does (STR · Athletics, DC 12).


### `hft_06_act4`

> *Original `desc`:* The witnesses have provided the statement. The clerk is preparing the transfer document. The nephew's representative files a final procedural objection: the chain of custody includes Frithiof's tribute offer, a crown transaction, therefore subject to crown-property rules regardless of subsequent re-gifting. He argues the transfer must go through the chamberlain's review. Distinguish tribute transaction from subsequent re-gift: crown-property attaches at retention, not at offer.

> *Revised `desc`:* The witnesses have given their statement, and the clerk is drawing up the transfer. The nephew's representative makes one last objection. The ring's chain includes Frithiof's tribute to Ring, a crown matter, so crown rules apply whatever happened afterward, and the transfer must go through the chamberlain. But the crown's claim begins when tribute is kept, not when it is offered.

> *Revised `hint`:* Separate the tribute from the gift that followed (CHA · Persuasion, DC 12).


### `hft_06_act5`

> *Original `desc`:* The estate transfer receipt was filed with the dissolution proceedings. A copy was sent to the Weimar archive by a Sognefjord legal scholar using the case to illustrate the distinction between tributary retention and subsequent gift. Sweelinck reads the chain of custody aloud: Ingeborg gave it, Frithiof carried it, he offered it to Ring as tribute, Ring put it on her arm himself.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads a copy of the estate transfer, sent by a Sognefjord lawyer who uses the case to teach the difference between tribute kept and tribute given away. He reads the chain aloud: Ingeborg gave it, Frithiof carried it, Frithiof offered it to Ring as tribute, and Ring put it on her arm himself.

> *Revised `hint`:* Tell Sweelinck what the chain of custody shows (WIS · Insight, DC 11).

## Appendix U — twenty-seventh pass, Frithiof's Saga `hft_07` to `hft_11`

Every changed field, original then revised. A `hint` had no original.

### `hft_07_act1`

> *Original `desc`:* After Helge drowns in the confrontation at the shore, the smith comes to you. He made what he was paid to make and kept his own record as he always does: tool and trade records for his own protection. He hands a folded note: the commission, the date, the specifications. 'He commissioned a weapon with a specific design — one that would break under examination to suggest it was carried in good faith, not made for killing under a truce. He paid me to keep no record. I kept one. I don't know what you do with it. I know I shouldn't hold it.' Receive the account.

> *Revised `desc`:* After Helge drowns in the fight at the shore, the smith comes to find you. He made what he was paid to make, and he kept his own record, as he always does, for his own protection. He holds out a folded note with the commission, the date and the design. 'He ordered a weapon made to break under examination, so it would look like a blade carried in good faith and not one made for killing under a truce. He paid me to keep no record. I kept one. I don't know what you do with it. I only know I shouldn't hold it.'

> *Revised `hint`:* Take the smith's account, and understand what he is giving up (WIS · Insight, DC 10).


### `hft_07_act2`

> *Original `desc`:* Helge is dead. Multiple accounts are already being composed. The account naming the truce-violating weapon makes Helge's drowning an ironic accident rather than a divine judgment on a man who came armed in violation of the peace. Reach Halfdan directly before the chamberlain's version hardens, and present the smith's account without accusing Helge's memory of cowardice.

> *Revised `desc`:* Helge is dead, and accounts of his death are already being written. The chamberlain's will make his drowning a judgment of the gods. The smith's makes it something smaller and worse: a man who came armed to a truce and drowned with the weapon on him. Halfdan, Helge's brother and king, will believe whichever reaches him first and does not insult his brother's memory.

> *Revised `hint`:* Bring Halfdan the smith's account without calling Helge a coward (CHA · Persuasion, DC 13).


### `hft_07_act3`

> *Original `desc`:* Halfdan says: 'My brother went to the shore with a weapon. He went because of me, in a way — because I was king and he was not, and the loss of everything he expected was mine to have caused.' He looks at the account. 'What do you want for this document?' He is not offering a bribe. He is asking what you need the document to do: archive, court proceeding, or Frithiof? Understand what Halfdan is asking and answer correctly.

> *Revised `desc`:* Halfdan says: 'My brother went to the shore with a weapon. He went because of me, in a way, because I was king and he was not, and everything he expected to have was mine.' He looks at the account. 'What do you want this document for?' It is not a bribe. He wants to know what you mean it to do: go to a court, go to Frithiof, or go to the archive.

> *Revised `hint`:* Give Halfdan the true answer (WIS · Insight, DC 12).

> *Original `passText`:* The account is for the archive. Not against Helge. For the record of what the truce required and what was done with it. Halfdan nods. 'Take it where it belongs.'

> *Revised `passText`:* 'For the archive. Not against Helge, but for the record of what the truce asked and what was done with it.' Halfdan nods. 'Take it where it belongs.'

> *Original `failText`:* The question requires a moment. You give the wrong answer first — 'for Frithiof' — and correct it: for the archive, the permanent record, the one that outlasts the court's version.

> *Revised `failText`:* You hesitate and say 'for Frithiof' first, then correct yourself: for the archive, the permanent record that will outlast the court's version.


### `hft_07_act4`

> *Original `desc`:* Two men from Helge's household are on the road from Sognefjord to the northern harbor. They do not know what you carry but they know the smith gave something to someone. They are not organized; they are grief-blind and looking for something to protect on behalf of a dead master. Pass them on the road.

> *Revised `desc`:* On the road from Sognefjord to the northern harbour, two men from Helge's household are watching travellers. They do not know what you carry, only that the smith gave something to someone. They are not organised. They are blind with grief, looking for something to protect for a master who is dead.

> *Revised `hint`:* Get past Helge's men on the road (STR · Athletics, DC 12).


### `hft_07_act5`

> *Original `desc`:* The smith's account has reached the archive. The official court record notes that Helge was armed; it does not specify the weapon's character. The archive holds the specification. Sweelinck reads the commission: a weapon designed to appear to be a self-defense blade under examination, commissioned during the truce, client requested no record.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the smith's account. The court record says only that Helge was armed, not what with. The account gives the design: a weapon made to pass for a defensive blade under examination, ordered during the truce, with no record requested.

> *Revised `hint`:* Tell Sweelinck why the smith kept the record (WIS · Insight, DC 11).


### `hft_08_act1`

> *Revised `hint`:* Hear Frithiof's words for what they are (WIS · Insight, DC 13).


### `hft_08_act2`

> *Revised `hint`:* Understand what the priests' judgment really is (WIS · Insight, DC 13).

> *Original `passText`:* The judgment is clear. Frithiof must leave immediately or face greater ruin.

> *Revised `passText`:* You see it: the exile is not their punishment but the only road the oath has left him. Frithiof has to go now.

> *Original `failText`:* Frithiof refuses to leave. The priests' power grows darker.

> *Revised `failText`:* You take the judgment for a punishment, and miss that it is the only way his oath can be kept.


### `hft_08_act3`

> *Revised `hint`:* See both things the arm-ring marks him as (WIS · Insight, DC 12).


### `hft_08_act4`

> *Revised `hint`:* Follow how the story of the oath travels ahead of him (INT · History, DC 12).

> *Original `failText`:* The oath is forgotten in the rumor of his travels.

> *Revised `failText`:* You lose the oath in the noise of rumours about his travels.


### `hft_08_act5`

> *Original `desc`:* Sweelinck receives the transcript of Frithiof's oath-words, spoken before witnesses at Balder's temple. 'This is the moment a man bound himself to his fate,' Sweelinck says. 'Not by magic. By his own will. The arm-ring is the proof.' He files it. Romance and Obligation Records opens.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck receives the transcript of Frithiof's oath, spoken before witnesses at Balder's temple. 'This is the moment a man bound himself to his fate,' he says. 'Not by magic. By his own will. The arm-ring is the proof.' He files it, and a new shelf opens: Romance and Obligation Records.

> *Revised `hint`:* Give Sweelinck the oath's weight (CHA · Persuasion, DC 12).

> *Original `failText`:* The oath is filed without understanding its weight.

> *Revised `failText`:* He files the oath without its weight.


### `hft_09_act1`

> *Revised `hint`:* Understand why Ingeborg writes letters she will not send (WIS · Insight, DC 13).

> *Original `failText`:* You think the letters should be sent. You do not understand Ingeborg's choice.

> *Revised `failText`:* You think the letters should be sent, and you do not understand her choice.


### `hft_09_act2`

> *Revised `hint`:* Read the year of waiting in her letters (INT · Investigation, DC 13).

> *Original `failText`:* The letters seem like despair. You miss the strength in them.

> *Revised `failText`:* The letters read to you like despair, and you miss the strength in them.


### `hft_09_act3`

> *Revised `hint`:* Understand who the letters are for (WIS · Insight, DC 12).


### `hft_09_act4`

> *Revised `hint`:* Feel what it means that the letters stop (WIS · Insight, DC 11).

> *Original `failText`:* You do not feel the weight of what it means for the letters to stop.

> *Revised `failText`:* You miss what it means for the letters to stop.


### `hft_09_act5`

> *Original `desc`:* Sweelinck reads Ingeborg's letters one by one. 'These are the longest wait in the archive,' he says. 'A woman who wrote what she could never send, month after month, because the act of writing was the only way to stay present during an absence.' He shelves them together. Women's Vigil Records — The Letters That Bound the Waiting.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads Ingeborg's letters one by one. 'This is the longest wait in the archive,' he says. 'A woman who wrote what she could never send, month after month, because writing was her only way to stay present through an absence.' He shelves them together under Women's Vigil Records — The Letters That Bound the Waiting.

> *Revised `hint`:* Give Sweelinck what the letters cost her (CHA · Persuasion, DC 12).

> *Original `failText`:* The letters are filed without recognition of their cost.

> *Revised `failText`:* He files the letters without what they cost her.


### `hft_10_act1`

> *Original `desc`:* Frithiof's ship—Elliðagrímr, the dragon-ship—is at sea. The sky darkens. The waves rise like mountains. This is not a natural storm. This is the gods' judgment made visible in water and wind. Frithiof knows: the gods are testing the oath he swore. He does not try to hide. He stands at the helm and cries out to them.

> *Revised `desc`:* Frithiof's dragon-ship, Elliðagrímr, is at sea, and you are aboard. The sky darkens and the waves rise like mountains. This is no natural storm. It is the gods' judgment made visible in water and wind, and Frithiof knows they are testing the oath he swore. He does not try to hide. He stands at the helm and shouts to them.

> *Revised `hint`:* Understand what Frithiof is doing at the helm (WIS · Insight, DC 13).

> *Original `failText`:* You see the storm as meaningless danger. You miss the trial beneath it.

> *Revised `failText`:* To you the storm is only danger, and you miss the trial in it.


### `hft_10_act2`

> *Original `desc`:* The storm throws the ship like a toy. Men are washed overboard. The mast cracks. The sail tears. Frithiof holds the wheel and shouts into the wind: 'I swore by the ring and by Balder! Take me or let me pass, but know that I do not yield!' The storm seems to respond—not with mercy, but with acknowledgment. It continues, but it does not yet break the ship.

> *Revised `desc`:* The storm throws the ship like a toy. Men go overboard, the mast cracks and the sail tears. Frithiof holds the helm and shouts into the wind: 'I swore by the ring and by Balder! Take me or let me pass, but know that I do not yield!' The storm seems to answer, not with mercy but with acknowledgment. It goes on, but the ship does not break yet.

> *Revised `hint`:* Hear what is under Frithiof's defiance (WIS · Insight, DC 14).

> *Original `failText`:* Frithiof's words seem defiant. You do not see the submission within them.

> *Revised `failText`:* His words sound only defiant to you, and you miss the submission in them.


### `hft_10_act3`

> *Original `desc`:* One wave rises higher than the others. It will break the ship. Frithiof grabs the mast with both hands and plants his feet. He will not let the ship go under. The wave hits him with the force of the gods' full judgment. He stays. The ship stays. The wave passes. And then, as suddenly as it came, the storm breaks. The sky clears. Frithiof is still alive, still holding the mast, still on the ship.

> *Revised `desc`:* One wave rises higher than the rest, high enough to break the ship. Frithiof seizes the mast with both hands and plants his feet, and you take the line beside him. The wave hits with the full force of the gods' judgment. You hold, he holds, and the ship holds. The wave passes, and as suddenly as it came the storm breaks and the sky clears.

> *Revised `hint`:* Hold the mast with Frithiof through the last wave (STR · Athletics, DC 15).

> *Original `failText`:* The wave seems to be the end. You do not see Frithiof's strength until the ship survives.

> *Revised `failText`:* The wave tears the line out of your hands and throws you against the rail. Frithiof holds alone, and the ship lives.


### `hft_10_act4`

> *Revised `hint`:* Understand what the crew's testimony proves (WIS · Insight, DC 12).

> *Original `failText`:* The crew's account is confused. You cannot tell if Frithiof was brave or lucky.

> *Revised `failText`:* Their account is confused, and you cannot tell whether Frithiof was brave or lucky.


### `hft_10_act5`

> *Original `desc`:* Sweelinck reads the crew's testimony of the storm. 'The gods tested him with fury, not mercy,' Sweelinck says. 'And he answered not with tears but with oath-words.' He files it. Divine Trial Records — The Storm That Proved the Oath.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the crew's testimony of the storm. 'The gods tested him with fury, not mercy,' he says. 'And he answered not with tears but with the words of his oath.' He files it under Divine Trial Records — The Storm That Proved the Oath.

> *Revised `hint`:* Give Sweelinck the storm's purpose (CHA · Persuasion, DC 12).

> *Original `failText`:* The storm is filed without the understanding of its purpose.

> *Revised `failText`:* He files the storm without its purpose.


### `hft_11_act1`

> *Revised `hint`:* Understand why Frithiof has come back (WIS · Insight, DC 13).

> *Original `failText`:* You think Frithiof will keep the ring. You do not see the redemption he has already undergone.

> *Revised `failText`:* You think Frithiof means to keep the ring, and you do not see the change in him.


### `hft_11_act2`

> *Revised `hint`:* Read the high priest as he reads Frithiof (WIS · Insight, DC 13).

> *Original `failText`:* You think the priest will refuse the ring. You do not see the acceptance already forming.

> *Revised `failText`:* You expect the priest to refuse the ring, and you miss the acceptance already forming.


### `hft_11_act3`

> *Revised `hint`:* See what giving back the ring means (WIS · Insight, DC 12).

> *Original `failText`:* The return of the ring seems like a loss. You do not see the honor in it.

> *Revised `failText`:* Giving back the ring looks like a loss to you, and you miss the honour in it.


### `hft_11_act4`

> *Original `desc`:* Frithiof goes to Ingeborg's chamber. She is waiting. He speaks: 'I swore I would win you or not return. I have returned. The oath has been kept.' Ingeborg's letters end here. The vigil ends here. The story turns from waiting to presence. The reunion is not celebrated in the archive—it is simply noted as the moment the oath was fulfilled.

> *Revised `desc`:* Frithiof goes to Ingeborg's chamber, where she is waiting. 'I swore I would win you or not return,' he says. 'I have returned. The oath has been kept.' Her letters end here, and so does the vigil. The story turns from waiting to being together. There is no celebration in the record. It is noted simply as the moment the oath was fulfilled.

> *Revised `hint`:* Decide what the record should say of the reunion (INT · History, DC 12).

> *Original `failText`:* You feel the moment should be more dramatic. You miss the peace in its simplicity.

> *Revised `failText`:* You think the moment should be grander, and you miss the peace in how plain it is.


### `hft_11_act5`

> *Original `desc`:* Sweelinck receives the final document: the temple record of Frithiof's restitution, his name entered as restorer, the oath marked as fulfilled. 'This is how a man comes home,' Sweelinck says. 'Not erased of his failures, but entered into the record as one who made good on his promise. The archive holds the complete arc: the oath, the exile, the storm, and the return.'

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck receives the last document: the temple's record of Frithiof's restitution, his name entered as a restorer and the oath marked as fulfilled. 'This is how a man comes home,' he says. 'Not with his failures erased, but entered in the record as one who kept his promise. The archive holds the whole of it: the oath, the exile, the storm and the return.'

> *Revised `hint`:* Give Sweelinck the end of the saga (CHA · Persuasion, DC 12).

> *Original `passText`:* The record is sealed. Frithiof's Saga is complete. The quest is done.

> *Revised `passText`:* He seals the record. The archive holds Frithiof's saga whole, from the oath on the ring to its return.

> *Original `failText`:* The record is filed and forgotten.

> *Revised `failText`:* He files the record, and it sits there unread.

## Appendix V — twenty-eighth pass, the Poetic Edda `rkv_01` to `rkv_06`

Every changed field, original then revised. A `hint` had no original.

### `rkv_01_act1`

> *Original `desc`:* The heath is empty. The grass is pressed flat in a rough circle — the shape of where they stood. In the center: two rings, gold, lying in the bent grass. You did not see the encounter. By the time you reached the heath they were gone. The rings were there. They are cold and have been warm recently. Understand what the rings are and pick them up.

> *Revised `desc`:* The heath is empty. The grass is pressed flat in a rough circle, the shape of where they stood. In the middle lie two gold rings in the bent grass. You did not see the meeting; by the time you reached the heath they were gone, and the rings were here. They are cold, and they were warm not long ago.

> *Revised `hint`:* Work out what the rings are before you touch them (WIS · Insight, DC 12).

> *Original `failText`:* The rings are two plain gold rings. Then you feel the weight of them — not physical weight but the specific gravity of objects that have changed hands in a significant transaction. You try again.

> *Revised `failText`:* At first they are two plain gold rings. Then you feel their weight, not in the hand but the kind objects carry when they have paid for something great. You look again.


### `rkv_01_act2`

> *Original `desc`:* The village market is assembling in the morning's flat light. An old man at the corner is watching travelers from the direction of the heath. He can see the rings through your coat somehow — or feel the weight of them — and he is one of the people who knows what kind of rings these are. He steps toward you. Answer the old man's questions without giving the rings away or letting him decide where they should go. He may be right about what he knows. But he is not the destination.

> *Revised `desc`:* The village market is setting up in the flat morning light. An old man on the corner is watching travellers come in from the heath. Somehow he sees the rings through your coat, or feels them, and he is one of the few who knows what such rings are. He steps toward you. He may be right about everything he knows, but he is not where the rings are going.

> *Revised `hint`:* Answer the old man without giving up the rings or their road (CHA · Persuasion, DC 14).

> *Original `failText`:* He reaches for the rings. He is not violent; he is certain. You find the argument that acknowledges what he knows and names where you are going. He steps back.

> *Revised `failText`:* He reaches for the rings, not violently, only certain. You grant what he knows and tell him where you are going, and he steps back.


### `rkv_01_act3`

> *Original `desc`:* The ford is higher than usual — upstream runoff has brought the water up. The current is fast and the bottom is uneven stone. The field's edge is visible on the far side: a standing stone in the morning grey. The rings are small and the current would take them instantly. Cross the ford without dropping the rings.

> *Revised `desc`:* The ford is higher than usual with water from upstream. The current is fast and the bottom is uneven stone. On the far side, at the field's edge, a standing stone shows in the grey morning. The rings are small, and the current would take them in an instant.

> *Revised `hint`:* Cross the ford with the rings closed in your fist (STR · Athletics, DC 14).

> *Original `failText`:* The current pulls at your feet. One ring shifts in your grip. You close your hand tighter and find your footing on the uneven bottom and start again from the bank.

> *Revised `failText`:* The current pulls at your feet and one ring shifts in your grip. You close your hand tighter, go back to the bank, and start again.


### `rkv_01_act4`

> *Original `desc`:* The standing stone at the field's edge is carved with marks older than the current rune-system — a prior notation for transactions of this kind. At its base is a natural hollow between the stone and the ground. Other things have been placed there before. The old man from the village is already here, standing back, watching. He is a witness. Find the correct placement in the hollow and determine the form for placing the rings.

> *Revised `desc`:* The standing stone at the field's edge is carved with marks older than the runes, an earlier way of recording payments like this one. At its base is a natural hollow between stone and earth, and things have been laid there before. The old man from the village is already here, standing back, a witness.

> *Revised `hint`:* Read the hollow for where and how the rings belong (WIS · Perception, DC 14).

> *Original `passText`:* You see it: the two rings belong at the back of the hollow, facing east — how all such payments in this system are oriented. The old man's stillness changes slightly. You receive the Stone-Carver's Mark-Chip — a fragment of the stone's carved surface that came away when you examined it.

> *Revised `passText`:* You see it in how the older offerings lie: the rings go at the back of the hollow, facing east. The old man's stillness changes slightly. A chip of the carved face comes away as you study it. You receive the Stone-Carver's Mark-Chip.

> *Original `failText`:* The hollow has two possible positions. One is correct. You look at the other objects placed there before — at how they were oriented — and try the correct one.

> *Revised `failText`:* The hollow has two places the rings could go. You study how the older offerings lie, and choose again.


### `rkv_01_act5`

> *Original `desc`:* The field is quiet. The old man stands back. The dawn light is beginning to color the eastern edge. You are holding the rings over the hollow — the last inch between the payment and the record. It is a simple physical act, but it closes a transaction that was opened when the seeress first said: I remember the giants born of old. Place the rings in the hollow. Be present for the moment when the payment is recorded.

> *Revised `desc`:* The field is quiet and the old man stands back. Dawn is colouring the eastern edge. You hold the rings over the hollow, the last inch between the payment and the record. It is a simple act, but it closes a transaction opened when the seeress first said: I remember the giants born of old.

> *Revised `hint`:* Lay the rings in the hollow with a steady hand (CON, DC 12).

> *Original `failText`:* Your hand hesitates — not from doubt but from the weight of what the rings represent. You breathe. You try again.

> *Revised `failText`:* Your hand hesitates, not from doubt but from the weight of what the rings are. You breathe, and try again.


### `rkv_02_act1`

> *Original `desc`:* The feast at Ægir's is ending in the specific way Loki intended. He came in, sat down, said everything he had been saving about every god in the room, and walked out when Thor's threats became credible. On the floor near the threshold, half under a bench, is a small piece of alder-wood — thumb-sized. It was in Loki's hand at some point during the feast and now it is on the floor and he is gone. Understand before you look at it that you are not supposed to look at it. The commission is the carrying, not the knowing.

> *Revised `desc`:* The feast at Ægir's hall is ending the way Loki meant it to. He came in, sat down, said everything he had been saving about every god in the room, and walked out once Thor's threats became real. On the floor by the threshold, half under a bench, lies a thumb-sized piece of alder-wood carved on its faces. It was in Loki's hand at some point in the feast. Now he is gone, and it is not something you are meant to read. Your errand is to carry it, not to know it.

> *Revised `hint`:* Take the chip without looking at its faces (WIS · Insight, DC 12).

> *Original `passText`:* You close your hand around the chip with the carved faces inward. You do not look. The closed hand is the beginning of the commission. You are through the threshold before the first god turns. You receive Loki's Rune-Chip — alder-wood, closed, faces inward; dangerous; to be deposited not read.

> *Revised `passText`:* You close your hand round the chip with the carved faces inward and do not look. You are over the threshold before the first god turns. You receive Loki's Rune-Chip — alder-wood, faces inward, to be laid down and never read.


### `rkv_02_act2`

> *Original `desc`:* The hall's corridor is full of movement. Odin's ravens are circling near the ceiling. Several lesser gods are debating loudly. A figure with a spear is coming down the corridor from the wrong direction, looking at everything in reach. You are a person holding something in a closed hand in a divine corridor at the worst possible moment. Be the person who belongs in this corridor. The hand is just a hand. You have business outside.

> *Revised `desc`:* The corridor outside the hall is full of movement. Odin's ravens circle near the roof, lesser gods argue loudly, and a figure with a spear is coming the wrong way down the corridor, looking at everything within reach. You are someone with a closed hand in a gods' corridor at the worst possible moment, and you need to look like someone with business outside.

> *Revised `hint`:* Walk the corridor as if you belong in it (CON, DC 12).


### `rkv_02_act3`

> *Original `desc`:* Heimdall's warden is at the gate, noting everyone who leaves in the hour after Loki. He looks at you. He looks at your right hand. He looks at your face. Your right hand is closed. Your left hand is empty and at your side. You are going out through the gate. You have a reason. The reason does not include what you are carrying. Leave through the gate as the least interesting person who attended this feast.

> *Revised `desc`:* Heimdall's warden stands at the gate of Ásgarðr, noting everyone who leaves in the hour after Loki. He looks at you, at your right hand, at your face. The right hand is closed. The left hangs empty at your side. You have a reason for leaving, and it does not include what you are carrying.

> *Revised `hint`:* Pass the warden as the least interesting guest at the feast (DEX · Stealth, DC 13).


### `rkv_02_act4`

> *Original `desc`:* Two of the gods' pursuit party have doubled back from losing Loki's trail. They are checking everyone who left in the last hour. One has seen you and is pointing. The standing stone is one hundred feet ahead. The chip is still closed in your right hand. Fight through to the standing stone.

> *Revised `desc`:* Two of the gods' search party have lost Loki's trail and doubled back. They are stopping everyone who left in the last hour, and one has seen you and is pointing. The standing stone is a hundred feet ahead, and the chip is still closed in your right hand.

> *Revised `hint`:* Get through the two searchers to the stone (STR · Athletics, DC 13).


### `rkv_02_act5`

> *Original `desc`:* The standing stone is old. At its base: a carved rib-bone from something large, a piece of vellum whose ink has run, two smaller chips of various materials. Things too dangerous to keep. Things too true to destroy. You crouch at the stone's base. You place the chip in the grass at the stone's foot with the carved faces still inward. The deposit converts active accusation to archived truth. Location is everything. Place the chip at the stone without opening it.

> *Revised `desc`:* The standing stone is old. At its foot lie a carved rib-bone from something large, a piece of vellum whose ink has run, and two smaller chips of other materials: things too dangerous to keep and too true to destroy. You crouch at the base. Left here, Loki's accusation stops being a weapon and becomes a record.

> *Revised `hint`:* Lay the chip at the stone without opening your hand to look (CON, DC 11).


### `rkv_03_act1`

> *Original `desc`:* Loki gives the pin with no explanation — a small bronze pin, the kind used to secure a veil. The plan at Þrymr's hall required Thor to hold still while the veil held. At the feast's worst moment — Þrymr reaching up to lift the veil — the pin was what kept the plan alive long enough for the hammer to appear. Understand why a veil-pin is an archive object: the plan required exact timing; the pin is the evidence that the timing was met. Accept the commission with that frame.

> *Revised `desc`:* Loki gives you the pin without explaining it: a small bronze pin of the kind that holds a veil. The plan at Þrymr's hall needed Thor to keep still while the veil held. At the worst moment of the feast, when Þrymr reached up to lift it, this pin kept the plan alive long enough for the hammer to be brought in.

> *Revised `hint`:* Understand why a veil-pin belongs in an archive (WIS · Insight, DC 11).

> *Original `passText`:* The pin is small. It held a plan together. Without it at the right position at the right moment, Þrymr sees the beard, and the hammer stays in Jötunheim. You receive the Bridal Veil Pin — evidence that the comedy was not improvised.

> *Revised `passText`:* It is small, and it held a plan together. Without it in place at that moment, Þrymr sees the beard and the hammer stays in Jötunheim. You receive the Bridal Veil Pin — evidence that the comedy was not improvised.

> *Original `failText`:* It is a veil-pin. Then you understand what it secured and when. The plan's timing required it. You nod.

> *Revised `failText`:* It looks like any veil-pin, until you think about what it held and when. You nod.


### `rkv_03_act2`

> *Original `desc`:* A giant's kinsman is on the road, looking for someone from Þrymr's hall to take his anger on. He is not subtle about it and he is blocking the road. He did not attend the feast but his cousin's hall is ashes. Get past him before the Birka authentication window closes.

> *Revised `desc`:* On the road from Ægir's hall a giant's kinsman stands in the way, looking for anyone from Þrymr's feast to take his anger out on. He was not at the feast, but his cousin's hall is ashes, and he is not subtle. The Birka scholar will seal his account soon.

> *Revised `hint`:* Get past the giant's kinsman (STR · Athletics, DC 12).


### `rkv_03_act3`

> *Original `desc`:* A scholar at Birka is countersigning an official account of the Þrymskviða events that does not mention the veil-pin. His account will be the filed version unless the pin's presence is established first. He is not hostile — he simply did not have the pin as evidence when he wrote. Establish the pin's role before his agent presses the countersignature seal.

> *Revised `desc`:* At Birka a scholar is about to countersign the official account of the events at Þrymr's hall, and it does not mention the veil-pin. Unless the pin's part is shown first, his account will be the one filed. He is not hostile. He simply never had the pin in front of him.

> *Revised `hint`:* Show the scholar what the pin did before the seal goes on (CHA · Persuasion, DC 13).

> *Original `failText`:* The agent moves to press the seal. You interpose the pin and the argument simultaneously. The scholar reads it. He is persuaded but the delay cost something — the countersignature is provisional pending your archive deposit.

> *Revised `failText`:* His agent is pressing the seal as you put the pin and your argument in front of him together. The scholar is persuaded, but late: the countersignature stands only until the pin reaches the archive.


### `rkv_03_act4`

> *Original `desc`:* Someone on the road retells Þrymskviða as pure comedy — Thor in the dress, Thor eating an ox, the beard under the veil. The pin is not in his account. The pin is not a punchline; it is what made the comedy work. Hold the distinction without correcting him. The archive has the record.

> *Revised `desc`:* Someone on the road is telling the story of Þrymr's hall as pure comedy: Thor in the dress, Thor eating an ox, the beard under the veil. There is no pin in his telling. But the pin is not a joke. It is what let the joke work.

> *Revised `hint`:* Let him tell it without correcting him (CON, DC 11).


### `rkv_03_act5`

> *Original `desc`:* Sweelinck holds the pin between two fingers. He turns it. He sets it down. The plan required this to be in a specific position at a specific moment. It was. Without it, Þrymr sees the beard. The hammer stays in Jötunheim. The myth of Thor retrieving Mjölnir by force requires the comedy to have worked.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck holds the pin between two fingers, turns it, and sets it down. The plan needed it in one place at one moment, and it was there. Without it Þrymr sees the beard and the hammer stays in Jötunheim. The tale of Thor taking back Mjölnir by force depends on a comedy that worked.

> *Revised `hint`:* Tell Sweelinck what the pin did (WIS · Insight, DC 11).


### `rkv_04_act1`

> *Original `desc`:* In Vafþrúðnismál, Odin won the wisdom contest with the one question only Odin could ask: what did he whisper in Baldr's ear before the funeral pyre? The giant knew he had been speaking to Odin himself and the contest ended. But before the match, Vafþrúðnir was careful enough to carve his best guess and seal it in a stone box. The bone is in the ruin. The archive will receive it sealed. Understand that the bone is not Odin's answer — it is a giant's guess at Odin's answer. The difference determines how it is filed.

> *Revised `desc`:* Odin won the contest of wisdom with Vafþrúðnir by asking the one question only Odin could ask: what did he whisper in Baldr's ear before the pyre? The giant knew then whom he was speaking to, and the contest ended. But before the match, Vafþrúðnir had carved his best guess at the answer on a bone and sealed it in a stone box. The box is here in the ruin, and the archive is to receive it sealed. It is not Odin's answer. It is a giant's guess at it.

> *Revised `hint`:* Understand what the sealed bone is, and what it is not (WIS · Insight, DC 12).

> *Original `passText`:* The distinction is clear: the sealed guess is evidence that the question was not unknowable to everyone, only unanswerable by anyone other than Odin. Filed as Secret Knowledge Records, not as Revealed Truth. The ravens are watching the box.

> *Revised `passText`:* You see it. The guess proves the question was not beyond everyone's thinking, only beyond anyone's answering but Odin's. It belongs with secret knowledge, not revealed truth. Overhead, the ravens are watching the box.

> *Original `failText`:* The ravens are near the ruin before the distinction is clear. You understand it before they can determine the box's destination on your behalf.

> *Revised `failText`:* The ravens are at the ruin before you have it straight. You work it out just before they can decide where the box goes for you.


### `rkv_04_act2`

> *Original `desc`:* Odin's ravens have been following the box since the ruin was opened. They are noting, not attacking. Carry the box without the ravens' attention registering it as significant. A closed box on an ordinary cart is not interesting. A closed box being watched by a carrier who knows what it contains is very interesting.

> *Revised `desc`:* Odin's ravens have followed the box since the ruin was opened. They are watching, not attacking. A closed box on an ordinary cart is dull. A closed box watched over by a carrier who knows what is in it is not.

> *Revised `hint`:* Carry the box like any other cargo (DEX · Stealth, DC 12).


### `rkv_04_act3`

> *Original `desc`:* A Venetian theologian wants to open the box before it is filed. He is writing a treatise on divine secrets. The bone's condition — sealed, unread — is part of its archive value. If he reads it and the guess is close to right, he will carry a dangerous fact for the rest of his life. Explain this without insulting his scholarship. He can read the bone at the archive with appropriate documentation.

> *Revised `desc`:* In Venice a theologian writing a treatise on divine secrets wants to open the box before it is filed, and his agents wait outside. But the bone's sealed, unread state is part of its value, and if he reads it and the guess is close, he will carry a dangerous fact for the rest of his life. He could read it at the archive, properly recorded.

> *Revised `hint`:* Persuade the theologian to read it at the archive instead (CHA · Persuasion, DC 13).

> *Original `passText`:* He considers. The arrangement is actually better for his treatise: he will be documented as the first scholar to read the guess at the archive, with the sealed condition confirmed. His agents stand down. The box continues sealed.

> *Revised `passText`:* He thinks it over and sees it is better for his treatise: he will be on record as the first scholar to read the guess, with its seal confirmed unbroken. His agents stand down, and the box goes on sealed.

> *Original `failText`:* The agents move to take the box. You hold the argument open long enough for the scholar to see the better arrangement. He accepts it, the agents stand down, and the box continues sealed.

> *Revised `failText`:* His agents move for the box. You keep the argument going long enough for him to see the better bargain, and he calls them off.


### `rkv_04_act4`

> *Original `desc`:* On the road, you begin to wonder what the answer is. What did Odin whisper in Baldr's ear? The bone is in the box. The box is sealed. Hold the question without opening the box. The curiosity is part of the commission's difficulty.

> *Revised `desc`:* On the road north from Venice, you start to wonder. What did Odin whisper in Baldr's ear? The answer, or a giant's guess at it, is in the box in your hands, and the box is sealed with wax over a cord.

> *Revised `hint`:* Leave the seal alone (WIS · Insight, DC 11).

> *Original `passText`:* The question is interesting. The box is sealed. These are two separate facts. The archive will receive the box sealed, and the answer — if the giant guessed right — will be there when the world is ready for it. You continue north.

> *Revised `passText`:* The question is interesting, and the box is sealed. Those are two separate facts. The archive will receive it sealed, and if the giant guessed right, the answer will be there when the world is ready.

> *Original `failText`:* The box is in your hands. The seal is a wax impression over a cord. You set the box on the road surface and pick it up again. The cord is still tied. You continue.

> *Revised `failText`:* You set the box down on the road and pick it up again. The cord is still tied. You go on.


### `rkv_04_act5`

> *Original `desc`:* Sweelinck takes the box and does not open it. He turns it once and reads the outside of the seal. He sets it down. Vafþrúðnir guessed before the match. Whether he guessed right, the archive does not determine. The question is the record: Odin asked what he whispered in Baldr's ear; only Odin could ask this; only Odin knows the answer; a giant guessed and sealed the guess.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck takes the box and does not open it. He turns it once, reads the outside of the seal, and sets it down. Vafþrúðnir guessed before the match, and whether he guessed right is not for the archive to find out. Odin asked what he whispered in Baldr's ear, only Odin could ask it, only Odin knows, and a giant guessed and sealed his guess.

> *Revised `hint`:* Tell Sweelinck why the box stays sealed (WIS · Insight, DC 11).

> *Original `failText`:* The box is received. Sweelinck files it without comment. The category is new: Secret Knowledge Records. He opens it with the box still sealed.

> *Revised `failText`:* He takes the box and files it without comment, opening a new category, Secret Knowledge Records, with the box still sealed.


### `rkv_05_act1`

> *Original `desc`:* Odin hung on Yggdrasil for nine days and nine nights, wounded by a spear, looking down into the void, until the runes revealed themselves and he took them up screaming. What the world received was the runes in mind and mouth. What was left on the tree was the bark he cut when he inscribed the first runes. A section of Yggdrasil's bark with those first cuttings — dull silver-grey, thicker than ordinary bark, the cuts shallow and exact — was preserved by the well-keeper at Mimir's well. The bark is fragile and the inscriptions are on the inner surface. Understand this before the sea route.

> *Revised `desc`:* Odin hung on Yggdrasil nine days and nine nights, wounded by a spear, looking down into the void, until the runes showed themselves and he took them up screaming. The world received the runes in mind and mouth. What stayed on the tree was the bark he cut when he carved the first of them. The keeper of Mimir's well kept a piece of it: dull silver-grey, thicker than ordinary bark, the cuts shallow and exact on the inner surface. It is fragile, and a sea crossing lies ahead.

> *Revised `hint`:* Understand what you are being trusted with (WIS · Insight, DC 11).

> *Original `passText`:* The bark is not the knowledge. The bark is the physical evidence that the knowledge was acquired at a specific moment on a specific tree by a specific act. The inner surface must be protected. The commission is physical care as much as delivery.

> *Revised `passText`:* The bark is not the knowledge. It is the evidence that the knowledge was won on one tree, at one moment, by one act. Its inner surface has to be protected the whole way, and the care is as much the errand as the delivery.

> *Original `failText`:* The bark is a piece of tree. Then you look at the cuts — the specific depth and angle, the substrate — and understand what it is. The inner surface must not be exposed.

> *Revised `failText`:* At first it is a piece of bark. Then you look at the cuts, their depth and angle, and understand. The inner surface must never be exposed.


### `rkv_05_act2`

> *Original `desc`:* The bark requires specific packing and physical care over sea and overland routes. The inscriptions are shallow and the bark is drier than it should be. Get it to Constantinople without the inner surface being exposed to salt air. Both the physical substrate and its content must arrive intact.

> *Revised `desc`:* The bark has to cross the sea and then go overland, and it is drier than it should be, its inscriptions shallow. Salt air on the inner surface would ruin it. The route runs from Ægir's hall to Constantinople.

> *Revised `hint`:* Get the bark across the sea with its inner surface untouched (STR · Athletics, DC 13).


### `rkv_05_act3`

> *Original `desc`:* A Byzantine scholar of ancient inscription systems can authenticate the difference between a direct bark inscription and a copy. Another collector has a competing fragment he claims is also an original Yggdrasil inscription. His fragment is a copy — the grain direction and tool marks are wrong. Demonstrate the physical difference before his agents can prevent the authentication from completing.

> *Revised `desc`:* In Constantinople a Byzantine scholar of ancient scripts can tell a bark carved directly from a copy. Another collector claims his own fragment is also an original from Yggdrasil, and his agents are waiting to stop the test. His piece is a copy: the grain and the tool marks are wrong.

> *Revised `hint`:* Show the scholar the difference in the grain (CHA · Persuasion, DC 13).


### `rkv_05_act4`

> *Original `desc`:* A travelling Norse scholar at a road inn wants to borrow the bark to verify his translation. He means to make a copy without asking — you can see the vellum already open on his table. Recognize the intent before handing it over.

> *Revised `desc`:* At an inn on the road out of Constantinople, a travelling Norse scholar asks to borrow the bark to check his translation. His vellum is already open on the table. He means to copy it without asking.

> *Revised `hint`:* See what the scholar means to do before you hand it over (WIS · Insight, DC 11).


### `rkv_05_act5`

> *Original `desc`:* Sweelinck handles the bark with linen cloth. He does not touch the inner surface. He examines the cuts once, slowly, and sets it down. The nine days on the tree produced the runes. The bark is the nine days. Everything else is the world knowing the runes.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck handles the bark through linen and never touches the inner surface. He studies the cuts once, slowly, and sets it down. The nine days on the tree made the runes. This bark is the nine days. Everything after is the world knowing the runes.

> *Revised `hint`:* Tell Sweelinck what the bark is (WIS · Insight, DC 11).


### `rkv_06_act1`

> *Original `desc`:* At Þrymr's hall, the priest carried Mjölnir to the 'bride's' lap to consecrate the marriage — standard Norse wedding ceremony. The specific formula he spoke while the hammer was in the air between his hands and the bride's reception was recorded by Loki on a clay tablet immediately after. Loki noticed the gap in the record-keeping. The tablet is the straight account inside the comedy: what the priest said and did in the gap between two sets of hands. Understand the frame before the Alpine crossing.

> *Revised `desc`:* At Þrymr's hall the priest laid Mjölnir in the 'bride's' lap to hallow the marriage, as a Norse wedding requires. Loki wrote down on a clay tablet, straight afterward, the formula the priest spoke while the hammer was in the air between his hands and the bride's. Nobody else thought to record it. The tablet is the plain account inside the comedy: what was said in the gap between two pairs of hands.

> *Revised `hint`:* Understand what the tablet records (WIS · Insight, DC 11).

> *Original `passText`:* The tablet records the blessing formula — the ritual procedure — not the theft. What is being preserved is the liturgical words spoken at the exact moment the plan's timing required them. The commission is the straight account inside the comedy.

> *Revised `passText`:* It records the blessing, not the theft: the ritual words spoken at the very moment the plan needed them. You are carrying the serious part of a comic story.

> *Original `failText`:* The tablet is a clay tablet with writing. Then you read the opening line — the formula spoken while the hammer was in the air — and understand that the straight record is inside the comedy. The archive frame is clear.

> *Revised `failText`:* At first it is a clay tablet with writing on it. Then you read the first line, the words spoken while the hammer was in the air, and understand.


### `rkv_06_act2`

> *Original `desc`:* At the Alpine border a customs officer classifies the clay tablet as a religious instrument in active use and moves to impound it for ecclesiastical review. It is not in active use. It is a historical record of a specific event. Name the distinction before the impound order is written.

> *Revised `desc`:* At the Alpine border a customs officer decides the clay tablet is a religious instrument in active use, and moves to impound it for church review. It is not in use. It is a record of something that happened once.

> *Revised `hint`:* Persuade the officer the tablet is a record, not a relic (CHA · Persuasion, DC 12).

> *Original `passText`:* A historical record of a completed event is not a liturgical instrument in active use. The customs officer accepts the distinction with reluctance and lets the tablet through as a document, not a relic.

> *Revised `passText`:* A record of a finished event is not a liturgical instrument. The officer accepts it reluctantly and passes the tablet as a document.


### `rkv_06_act3`

> *Original `desc`:* A Roman scholar of pre-Christian blessing rites wants the tablet for three days. Three days misses the archive intake window. He can read it at the archive — offer this arrangement before the collector's agents make the alternative worse.

> *Revised `desc`:* In Rome a scholar of pre-Christian blessing rites wants the tablet for three days, which would miss the archive's intake. A collector's agents are waiting to make him a worse offer. He could read it at the archive instead.

> *Revised `hint`:* See what the scholar really needs for his treatise (WIS · Insight, DC 13).

> *Original `passText`:* The scholar sees the advantage: documented first-reader status at the archive, the sealed condition of the intake confirmed, a better position for his treatise than a private three-day loan. The agents stand down. The tablet continues to Weimar.

> *Revised `passText`:* He sees the advantage: he will be on record at the archive as its first reader, with its condition confirmed, which serves his treatise better than a private loan. The agents stand down, and the tablet goes on to Weimar.

> *Original `failText`:* The agents move. You hold the arrangement open — three days versus archive access with documentation — long enough for the scholar to recognize the better option. He accepts. The tablet continues.

> *Revised `failText`:* The agents move. You keep the offer in front of him, three days against recorded access at the archive, until he sees which is better. He accepts.


### `rkv_06_act4`

> *Original `desc`:* Someone on the road retells Þrymskviða as pure comedy. The blessing formula is not in his account. The formula was spoken while the hammer was genuinely in the air between two sets of hands — the moment when it was neither safely delivered nor safely gone. The tablet is the straight account of that moment. Hold the distinction without lecturing.

> *Revised `desc`:* On the road north from Rome someone is telling the story of Þrymr's hall as pure comedy, and the blessing is not in it. But the words were spoken while the hammer was truly in the air between two pairs of hands, neither safely given nor safely gone. The tablet is the account of that moment.

> *Revised `hint`:* Let him tell it without lecturing him (CON, DC 11).

> *Original `passText`:* The comedy is accurate about what was visible. The blessing was the invisible thing at the center. The tablet is the center's account. You continue north.

> *Revised `passText`:* His comedy is right about everything anyone could see. The blessing was the unseen thing at the centre, and the tablet is its account. You go on north.


### `rkv_06_act5`

> *Original `desc`:* Sweelinck reads the formula. He reads it twice. He looks up. The blessing was spoken while the hammer was in the air between two sets of hands. The priest spoke the words. Thor received the hammer. The words are what made the moment a moment — not comedy, not violence, but the ritual that held both.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the formula twice and looks up. It was spoken while the hammer was in the air between two pairs of hands. The priest said the words, and Thor took the hammer. The words made that moment what it was: not comedy, not violence, but the ritual that held both.

> *Revised `hint`:* Tell Sweelinck what the words did (WIS · Insight, DC 11).

## Appendix W — twenty-ninth pass, the Poetic Edda `rkv_07` to `rkv_11`

Every changed field, original then revised. A `hint` had no original.

### `rkv_07_act1`

> *Original `desc`:* Gudrun could not weep after Sigurd was killed. Other women showed her their grief and she remained dry-eyed. Then Gullrönd lifted the cloth from Sigurd's body and Gudrun looked at his face — and she wept until the tears turned the grass gold. A woman in the hall had parchment in her sewing bag and wrote as she listened. The transcription error in the third stanza — a word written twice because the scribe's hand trembled — is the evidence the poem was not composed later. A London scholar is about to publish a framing that argues it was. Understand why the doubled word is the argument.

> *Revised `desc`:* Gudrun could not weep after Sigurd was killed. Other women showed her their own griefs and she stayed dry-eyed. Then Gullrönd lifted the cloth from Sigurd's body, and Gudrun looked at his face and wept until her tears turned the grass gold. A woman in the hall had parchment in her sewing bag and wrote as she listened. In the third stanza one word is written twice, where the writer's hand shook. A London scholar is about to publish an argument that the poem was composed long afterward.

> *Revised `hint`:* Understand why the doubled word answers the London scholar (WIS · Insight, DC 11).

> *Original `passText`:* A scribe composing a poem does not write the same word twice. A scribe listening to a woman begin to weep for the first time and writing as fast as she can does. The physical detail of the transcription error is the entire argument against the London scholar's framing. This is why the vellum must reach London before his publication closes the question.

> *Revised `passText`:* A poet composing does not write the same word twice. A woman listening to another begin to weep, writing as fast as she can, does. The slip of the hand is the whole case against the London scholar, and the vellum has to reach London before his publication closes the question.


### `rkv_07_act2`

> *Original `desc`:* The London scholar has agents intercepting copies of the poem en route. The transcript is personal correspondence, not a literary document. Hold that description through the Channel crossing.

> *Revised `desc`:* From Ægir's hall the road runs to the Channel ports, and the London scholar has agents at them, stopping copies of the poem on the way. But the transcript is a letter from one woman to another with the poem enclosed, not a literary work in transit.

> *Revised `hint`:* Carry it across the Channel as the private letter it is (CHA · Persuasion, DC 12).

> *Original `passText`:* The transcript is a letter from one woman scholar to another. It contains a poem as an enclosure. It is not literary material being transported to a scholar for professional reasons. It passes the Channel without being flagged.

> *Revised `passText`:* It is a letter from one woman scholar to another, with a poem folded inside it, and it crosses the Channel without being flagged.


### `rkv_07_act3`

> *Original `desc`:* The scholar has published a preliminary statement claiming the lament was composed after the fact. His agents know the transcript is coming and want to acquire it before it can contradict the preliminary statement. The doubled word in the third stanza disproves his framing. Make the physical argument before the agents acquire the transcript.

> *Revised `desc`:* In London the scholar has already published a preliminary statement that the lament was composed after the fact. His agents know the transcript is coming and want it before it can contradict him. The doubled word in the third stanza does exactly that.

> *Revised `hint`:* Show the agents the doubled word before they take the vellum (CHA · Persuasion, DC 13).


### `rkv_07_act4`

> *Original `desc`:* Someone on the road asks about the scholar's framing question — whether the lament was composed in grief or after grief. The answer is the doubled word. Say it once, concisely, and continue north.

> *Revised `desc`:* On the road north out of London, a traveller has heard about the scholar's question: was the lament composed in grief, or afterward? The answer is the doubled word, and it needs saying only once.

> *Revised `hint`:* Say it once, plainly, and go on (CON, DC 11).

> *Original `failText`:* You explain the third stanza twice. The second time is unnecessary but he needed it. You continue north.

> *Revised `failText`:* You explain the third stanza twice. He needed the second time. You go on north.


### `rkv_07_act5`

> *Original `desc`:* Sweelinck reads the transcript. He reads the third stanza. He reads it again. He sets the vellum down. The transcription error in the third stanza is the document. A scribe composing a poem does not write the same word twice. A scribe listening to a woman begin to weep for the first time and writing as fast as she can does.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the transcript, reads the third stanza, reads it again, and sets the vellum down. The slip in the third stanza is the document. A poet composing does not write the same word twice. A woman listening to grief begin, writing as fast as she can, does.

> *Revised `hint`:* Tell Sweelinck what the doubled word proves (WIS · Insight, DC 11).

> *Original `passText`:* Sweelinck writes: 'Unmediated Grief Records — The Lament Written as It Was Spoken. First entry. That is the archive's note on the framing question. The doubled word is the document.' He files the transcript. The Poetic Edda series is complete.

> *Revised `passText`:* Sweelinck writes: 'Unmediated Grief Records — The Lament Written as It Was Spoken. First entry. That is the archive's note on the framing question. The doubled word is the document.' He files the transcript.


### `rkv_08_act1`

> *Revised `hint`:* Hear what kind of prophecy the seeress speaks (WIS · Insight, DC 13).

> *Original `passText`:* You understand: the seeress is not prophecying hope. She is recording what cannot be changed.

> *Revised `passText`:* You understand: the seeress is not prophesying hope. She is recording what cannot be changed.

> *Original `failText`:* You turn away from the vision. The darkness is too much.

> *Revised `failText`:* You turn away from the vision. Its darkness is too much.


### `rkv_08_act2`

> *Revised `hint`:* Write down the breaking in its order (INT · Investigation, DC 14).


### `rkv_08_act3`

> *Revised `hint`:* Keep your attention through the moment before the end (WIS · Insight, DC 14).

> *Original `failText`:* The overwhelming nature of the vision breaks your concentration.

> *Revised `failText`:* The vision is too large, and your attention breaks.


### `rkv_08_act4`

> *Revised `hint`:* Keep writing through to the renewal (INT · History, DC 13).


### `rkv_08_act5`

> *Revised `hint`:* Give Sweelinck both halves of the vision (CHA · Persuasion, DC 12).


### `rkv_09_act1`

> *Revised `hint`:* Understand what is being wagered (WIS · Insight, DC 12).


### `rkv_09_act2`

> *Revised `hint`:* Follow the questions for the one that is a trap (INT · Investigation, DC 13).


### `rkv_09_act3`

> *Revised `hint`:* Read the giant's face at the last question (WIS · Insight, DC 13).


### `rkv_09_act4`

> *Revised `hint`:* Understand what the giant is paying for (WIS · Insight, DC 12).

> *Original `failText`:* The moment feels incomplete. You need the giant to speak.

> *Revised `failText`:* The moment feels unfinished to you. You are still waiting for the giant to speak.


### `rkv_09_act5`

> *Revised `hint`:* Give Sweelinck the question and the silence together (CHA · Persuasion, DC 12).


### `rkv_10_act1`

> *Revised `hint`:* See what Thor's disguise costs him (WIS · Insight, DC 12).


### `rkv_10_act2`

> *Revised `hint`:* Judge how far the scribe's account can be trusted (WIS · Insight, DC 13).


### `rkv_10_act3`

> *Original `desc`:* Thrym brings out Mjolnir to sanctify the marriage. The moment he places it in the 'bride's' lap, Thor is himself again. He draws the hammer and kills Thrym and all the giant's household in that moment. The revenge is swift. The bride's veil does not even fall before the thunder.

> *Revised `desc`:* Thrym has Mjolnir brought in to hallow the marriage. You are at the back of the hall beside the scribe. The moment the hammer is laid in the 'bride's' lap, Thor is himself again. He takes it up and kills Thrym and the whole of the giant's household. The bride's veil has not fallen before the thunder.

> *Revised `hint`:* Keep your feet in the hall as the hammer falls (STR · Athletics, DC 14).

> *Original `failText`:* The battle is confused. You cannot follow the movements.

> *Revised `failText`:* The fleeing household throws you down, and you see the end of it only in pieces.


### `rkv_10_act4`

> *Revised `hint`:* Understand why the scribe's account matters (WIS · Insight, DC 12).


### `rkv_10_act5`

> *Revised `hint`:* Give Sweelinck what the account proves (CHA · Persuasion, DC 12).


### `rkv_11_act1`

> *Revised `hint`:* Hear how Sigurd speaks at the end (WIS · Insight, DC 13).


### `rkv_11_act2`

> *Revised `hint`:* Follow each doom to the person it is meant for (INT · Investigation, DC 14).


### `rkv_11_act3`

> *Revised `hint`:* See the strength in Sigurd's acceptance (WIS · Insight, DC 13).


### `rkv_11_act4`

> *Revised `hint`:* Understand what the writing woman is saving (WIS · Insight, DC 12).


### `rkv_11_act5`

> *Revised `hint`:* Give Sweelinck Sigurd's last words (CHA · Persuasion, DC 12).

## Appendix X — thirtieth pass, the Song of Roland `ost_01` to `ost_06`

Every changed field, original then revised. A `hint` had no original.

### `ost_01_act1`

> *Revised `hint`:* Understand why Charlemagne gives you the horn (WIS · Insight, DC 12).


### `ost_01_act2`

> *Original `desc`:* Three men on the high road. They are Ganelon's kinsmen — two of the thirty who took the oath at the trial, who survived the executions by being absent at the wrong moment. A horn in the royal chapel at Aix is a permanent accusation in ivory. They would prefer it lost on the Pyrenean road.

> *Revised `desc`:* On the high road three men are waiting: Ganelon's kinsmen, two of the thirty who swore for him at the trial and lived through the executions by being elsewhere. A horn on the altar at Aix would be a permanent accusation in ivory. They would rather it were lost in the Pyrenees.

> *Revised `hint`:* Fight off Ganelon's kinsmen (STR · Athletics, DC 12).


### `ost_01_act3`

> *Revised `hint`:* Persuade Lord Bertrand to let the horn go to Aix (CHA · Persuasion, DC 14).


### `ost_01_act4`

> *Revised `hint`:* Tell the cleric the whole truth about the crack (CHA · Persuasion, DC 14).


### `ost_01_act5`

> *Revised `hint`:* See what the crack and the ivory say together (WIS · Insight, DC 12).

> *Original `failText`:* The horn is on the altar. The mission is done. What it means in twenty years when pilgrims touch it is not something you were hired to consider.

> *Revised `failText`:* The horn is on the altar, and you go. What pilgrims will make of it in twenty years is not your errand.


### `ost_02_act1`

> *Revised `hint`:* Understand what the deadline is (WIS · Insight, DC 12).


### `ost_02_act2`

> *Original `desc`:* Two men at the road-post below the first descent. Ganelon's kin watching for documents from the pass — some names on a complete blessing list extend the conspiracy's documentation beyond the trial record. They are not looking for a blessing list specifically. They are looking for documents from the pass. A narrow sheep-track to the left bypasses the post but adds an hour.

> *Revised `desc`:* Below the first descent two of Ganelon's kin are watching the road-post for documents coming down from the pass. A full list of the dead would name men whose part in the plot the trial never recorded. They are not looking for a list of names, only for anything from the pass. A narrow sheep-track to the left goes round the post, at the cost of an hour.

> *Revised `hint`:* Take the sheep-track past the road-post unseen (DEX · Stealth, DC 12).


### `ost_02_act3`

> *Original `desc`:* A crown official on a fast horse, with the official count in his courier-wallet, instructed to collect unofficial rolls before distribution. He recognizes the type: someone traveling from the direction of the pass with a document-wallet. He rides alongside. His argument: the king's count supersedes any battlefield document. He is courteous. He believes in what he is doing. He has no right to your document.

> *Revised `desc`:* A crown official on a fast horse comes up beside you. He carries the official count in his wallet, with orders to gather up any unofficial rolls before it is read out. He knows the look of someone coming from the pass with a document case. The king's count supersedes any battlefield list, he says. He is courteous, he believes in his errand, and he has no right to your document.

> *Revised `hint`:* Keep the roll from the crown's official (CHA · Persuasion, DC 13).


### `ost_02_act4`

> *Original `desc`:* A hired man watching the northern road since morning. Private commission from the same general direction as Ganelon's kin. He has watched the crown official ride through and he is watching you now. He moves when you enter the square.

> *Revised `desc`:* A hired man has been watching the northern road since morning, on a private commission from the same quarter as Ganelon's kin. He watched the crown official ride through, and now he is watching you. As you come into the market square, he moves.

> *Revised `hint`:* Keep the wallet from the hired man (STR · Athletics, DC 12).


### `ost_02_act5`

> *Revised `hint`:* Read the first names into the silence (CON, DC 11).


### `ost_03_act1`

> *Revised `hint`:* Understand the declaration's two uses (WIS · Insight, DC 12).


### `ost_03_act2`

> *Revised `hint`:* Persuade the knight that burning it would serve Ganelon (CHA · Persuasion, DC 13).


### `ost_03_act3`

> *Revised `hint`:* Get the wallet past the legal agent (STR · Athletics, DC 12).


### `ost_03_act4`

> *Original `desc`:* A watcher at the road gate east of Birka. He has been told to watch for court documents heading east. The document-wallet looks like a merchant's letter packet. Keep it that way through the gate.

> *Revised `desc`:* At the road gate east of Birka a watcher has been told to look for court documents heading east. Your document case looks like a merchant's letter packet.

> *Revised `hint`:* Pass the gate as a merchant with his letters (DEX · Stealth, DC 11).


### `ost_03_act5`

> *Revised `hint`:* Tell Sweelinck what kind of document the declaration is (WIS · Insight, DC 10).


### `ost_04_act1`

> *Revised `hint`:* Understand why the ring belongs in the archive (WIS · Insight, DC 11).


### `ost_04_act2`

> *Revised `hint`:* Persuade the estate official that probate has no place for the ring (CHA · Persuasion, DC 12).

> *Original `failText`:* He is not satisfied by the distinction. He notes your route and continues north. You will see a second official south of the Alpine pass.

> *Revised `failText`:* The distinction does not satisfy him. He notes your route and rides on north to report it.


### `ost_04_act3`

> *Revised `hint`:* Decline the merchant's wife with the seriousness she deserves (CHA · Persuasion, DC 11).


### `ost_04_act4`

> *Original `desc`:* Road search outside the Alpine pass. The officer is checking for gold. The ring is in the document-wallet, wrapped in the estate classification papers. Keep it there while the search moves through the pack.

> *Revised `desc`:* On the road out of Venice toward the Alpine pass, an officer is searching packs for gold. The ring is in your document case, wrapped in the estate's classification papers.

> *Revised `hint`:* Keep the ring hidden in the papers through the search (DEX · Sleight of Hand, DC 12).


### `ost_04_act5`

> *Revised `hint`:* Tell Sweelinck what the ring is (WIS · Insight, DC 10).


### `ost_05_act1`

> *Revised `hint`:* Understand what the record is for in the appeal (WIS · Insight, DC 12).


### `ost_05_act2`

> *Revised `hint`:* Persuade the heirs' knight that a divine verdict is not reopened (CHA · Persuasion, DC 13).


### `ost_05_act3`

> *Revised `hint`:* Persuade the scholar to read it at the archive (CHA · Persuasion, DC 12).


### `ost_05_act4`

> *Revised `hint`:* Hold to the archive's exemption (CON, DC 11).


### `ost_05_act5`

> *Revised `hint`:* Tell Sweelinck what the archive is holding (WIS · Insight, DC 10).


### `ost_06_act1`

> *Revised `hint`:* Decide what Roland's note is (WIS · Insight, DC 12).


### `ost_06_act2`

> *Revised `hint`:* Persuade the pilgrim the list cannot find the sword (CHA · Persuasion, DC 12).


### `ost_06_act3`

> *Original `desc`:* A church official at Rome wants to open a formal authentication inquiry for all four relics named in the inventory. The inquiry would require the relics present. The sword is not present. The inventory names what was claimed at the moment of the sword's hiding. The archive holds claims, not authentication. Authentication requires the relics. The relics require finding the sword. Those are two different proceedings.

> *Revised `desc`:* In Rome a church official wants to open a formal inquiry into the four relics the inventory names. An inquiry needs the relics in front of it, and the relics are in a sword no one has found. The inventory records only what Roland said was in the hilt when he hid it. The archive keeps claims, not authentications.

> *Revised `hint`:* Separate the inventory from the inquiry (WIS · Insight, DC 13).


### `ost_06_act4`

> *Original `desc`:* A man on the northern road carrying what he says is a church authentication letter, wanting to attach it to the inventory before it reaches Weimar. He knows the inventory's contents in detail. He has not seen it. Read the hesitation before he gets closer.

> *Revised `desc`:* On the road north from Rome, a man carrying what he calls a church authentication letter wants to attach it to the inventory before it reaches Weimar. He knows the inventory's contents in detail, but he has never seen it.

> *Revised `hint`:* Catch the slip in what he knows (WIS · Insight, DC 12).


### `ost_06_act5`

> *Revised `hint`:* Tell Sweelinck what the inventory is, and is not (WIS · Insight, DC 10).

## Appendix Y — thirty-first pass, the Song of Roland `ost_07` to `ost_11`

Every changed field, original then revised. A `hint` had no original.

### `ost_07_act1`

> *Original `desc`:* The chaplain hands it over before the morning assembly. He has not opened it since sealing. Dictated before anyone else was in the room: the angel's appearance, the form of the command, the city named, the instruction to march. One line at the bottom in the emperor's own hand, added before the seal: Dieu, si penuse est ma vie. God, how hard is my life. Then the armor was buckled. The chaplain sealed it and brought it here.

> *Revised `desc`:* Before the morning assembly at Aix, the chaplain hands you a sealed tablet he has not opened since he sealed it. It was dictated before anyone else was in the room: the angel's appearance, the form of the command, the city named, the order to march. At the bottom is one line in the emperor's own hand, added before the seal: Dieu, si penuse est ma vie. God, how hard is my life. Then the armour was buckled on, and the chaplain sealed the tablet and brought it here.

> *Revised `hint`:* Understand why the archive wants the tablet whole (WIS · Insight, DC 12).


### `ost_07_act2`

> *Original `desc`:* An English emissary on the road west. He wants to read the tablet to understand if Charlemagne's next campaign will require permission for military passage through English border territories. His concern is legitimate. His authority to receive that information from this document is not.

> *Revised `desc`:* On the road west, an English emissary wants to read the tablet to learn whether Charlemagne's next campaign will need passage through English border lands. His concern is fair. His right to learn it from this document is not.

> *Revised `hint`:* Turn the emissary toward the proper office (CHA · Persuasion, DC 12).

> *Original `failText`:* He requests a brief inspection before continuing west. The seal holds him. He notes your route and continues. A second inquiry will meet you at the coast.

> *Revised `failText`:* He asks for a brief look before he goes on west. The seal holds him off, and he notes your route as he leaves.


### `ost_07_act3`

> *Original `desc`:* An English cleric collecting accounts of prophetic dreams wants to copy the Gabriel narrative for a manuscript on divine command. His collection is genuine scholarship. He has three other dream-command accounts already. This one is the most recent.

> *Revised `desc`:* In London an English cleric who collects accounts of prophetic dreams wants to copy the Gabriel narrative for a manuscript on divine command. His collection is real scholarship. He has three other such accounts, and this is the most recent.

> *Revised `hint`:* Persuade the cleric to wait for the archive's copy (CHA · Persuasion, DC 13).


### `ost_07_act4`

> *Original `desc`:* A toll official on the eastern road who has been told to inspect all sealed documents from Frankish court origins. He has seen the seal. He knows what it is. He is giving you time to think of a reason to deny him.

> *Revised `desc`:* On the eastern road out of London, a toll official has orders to inspect every sealed document of Frankish court origin. He has seen the seal and knows what it is. He is giving you time to find a reason to refuse him.

> *Revised `hint`:* Hold to the archive's exemption (CON, DC 11).


### `ost_07_act5`

> *Original `desc`:* Sweelinck takes the tablet. He breaks the outer seal. He reads the dictation text — the angel's appearance, the form of the command, the city named, the instruction to march. He reads the shakier line. He closes it and marks the category. He sets it in the archive space.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck breaks the outer seal and reads the dictation: the angel's appearance, the form of the command, the city named, the order to march. Then he reads the shakier line at the bottom. He closes the tablet and marks its category.

> *Revised `hint`:* Tell Sweelinck what the last line adds (WIS · Insight, DC 10).


### `ost_08_act1`

> *Revised `hint`:* Recognise what it means that these tablets came first (WIS · Insight, DC 13).


### `ost_08_act2`

> *Revised `hint`:* Read what the wax says against the songs (INT · Investigation, DC 14).

> *Original `failText`:* You see contradictions and conclude the tablets are wrong. You do not trust the simpler truth.

> *Revised `failText`:* You find the contradictions and decide the tablets must be wrong. Only on the road do you start to doubt the simpler version.


### `ost_08_act3`

> *Original `desc`:* The tablets are wanted. Someone at court has learned they exist. A man on horseback passes you on the Aix road — rides back toward the scribe's house. You do not know if you are being pursued or if the pursuit is behind you. All you know: tablets inscribed with what one man saw, and the official story cannot survive that witness.

> *Revised `desc`:* Someone at court has learned the tablets exist. On the Aix road a rider passes you going back toward the scribe's house. You cannot tell whether you are being followed or whether the pursuit is still behind you. You know only that you carry what one man saw, and that the official story cannot survive his witness.

> *Revised `hint`:* Get clear of the Aix road unseen (DEX · Stealth, DC 12).

> *Original `failText`:* You are caught. The courier takes the tablets. The official story remains.

> *Revised `failText`:* The rider turns and comes after you. You lose him in the end, but it costs you a day, and court knows the tablets have left Aix.


### `ost_08_act4`

> *Original `desc`:* You reach Weimar with the wax tablets and the scribe's letter. The archivist must decide: file this as a historical document (which unmakes the current legend) or file it as a personal record (which makes it opinion, not history). The question is: whose account counts as truth?

> *Revised `desc`:* In the Weimar archive you lay the wax tablets and the scribe's letter in front of Archivus Sweelinck. Filed as history, they unmake the legend. Filed as a private record, they become one man's opinion. He asks you which they are.

> *Revised `hint`:* Persuade Sweelinck to file the tablets as a witness account (CHA · Persuasion, DC 13).

> *Original `passText`:* The archivist files it as contemporary witness account — primary source for Roncesvaux event, contradicts subsequent canonical versions, dated to within months of the battle.

> *Revised `passText`:* Sweelinck files them as a contemporary witness account: a primary source for Roncevaux, dated within months of the battle, contradicting every later version.

> *Original `failText`:* The archivist files it as personal memoir — dated, local, unreliable. The legend is safe.

> *Revised `failText`:* He files them as a personal memoir, local and dated. The tablets are kept, but the legend is safe for now.


### `ost_08_act5`

> *Original `desc`:* Sweelinck takes the tablets and the letter. 'This is what destroys monuments,' he says. 'One person who was there. One person who saw what happened before the poets got to it. Not a contradiction of truth — a precursor to truth. The archive holds both: what was seen, and what was sung about it.' The tablets are shelved. Battle Records — Original Witnesses opens.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck takes the tablets and the letter. 'This is what destroys monuments,' he says. 'One man who was there and saw it before the poets got to it. Not a contradiction of the truth, a forerunner of it. The archive holds both, what was seen and what was sung about it.' He shelves the tablets and opens a new category: Battle Records — Original Witnesses.

> *Revised `hint`:* Give Sweelinck what the scribe saw (CHA · Persuasion, DC 12).


### `ost_09_act1`

> *Revised `hint`:* Follow the argument Ganelon makes (INT · Investigation, DC 14).


### `ost_09_act2`

> *Revised `hint`:* Understand why the widow gives up the letter now (WIS · Insight, DC 13).


### `ost_09_act3`

> *Revised `hint`:* Stop Baldwin before he reaches the letter (STR · Athletics, DC 15).

> *Original `failText`:* Baldwin catches you. The letter is destroyed. Ganelon remains a simple villain.

> *Revised `failText`:* Baldwin gets the letter into the fire before you pull it out. It is scorched along one edge and still legible.


### `ost_09_act4`

> *Original `desc`:* You arrive at Weimar with Ganelon's letter and the widow's testimony. The archivist must decide: this letter complicates the simple story of betrayal. It does not excuse what Ganelon did — it explains it. Is explanation the same as excuse?

> *Revised `desc`:* In the Weimar archive you put Ganelon's letter and the widow's testimony before Archivus Sweelinck. The letter does not excuse what Ganelon did. It explains it. He asks you whether an explanation is the same as an excuse.

> *Revised `hint`:* Persuade Sweelinck that explaining is not excusing (CHA · Persuasion, DC 14).

> *Original `passText`:* The archivist files it: correspondence of accused conspirator, written post-betrayal, arguing for his own reasoning. Preserved as witness to his own logic.

> *Revised `passText`:* Sweelinck files it as the correspondence of an accused conspirator, written after the betrayal, arguing his own reasons, kept as witness to his own logic.

> *Original `failText`:* The archivist refuses to file it. Simple stories do not survive complications.

> *Revised `failText`:* He hesitates over it a long while before he files it, and his note says it is kept as evidence against Ganelon, not as his account.


### `ost_09_act5`

> *Original `desc`:* Sweelinck shelves the letter between Charlemagne's victory reports and the martyrology of the fallen. 'This is what the archive requires,' he says. 'Not simplicity. Ganelon was a traitor. Ganelon was also a man with a reason. The archive holds both of these truths without reconciling them. That is its job.' Conspiracy Correspondence Records opens.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck shelves the letter between Charlemagne's victory reports and the list of the fallen. 'This is what the archive requires,' he says. 'Not simplicity. Ganelon was a traitor. Ganelon was also a man with a reason. The archive holds both without reconciling them. That is its job.' He opens a new category: Conspiracy Correspondence Records.

> *Revised `hint`:* Give Sweelinck both of Ganelon's truths (CHA · Persuasion, DC 12).


### `ost_10_act1`

> *Revised `hint`:* Read the changes in Marsil's terms (INT · Investigation, DC 13).


### `ost_10_act2`

> *Original `desc`:* The scribe who wrote and rewrote Marsil's terms is still alive — ancient, in a monastery in the Spanish foothills. He has confessed the forgery in the same breath he kept it secret: written it down in a sealed letter to be opened after his death. You must convince him to break his seal early. He is afraid that showing the forgery will dishonor Marsil's heirs.

> *Revised `desc`:* The scribe who wrote and rewrote Marsil's terms is still alive, very old, in a monastery in the Pyrenean foothills. He has confessed the forgery and kept it secret in the same act, in a sealed letter to be opened after his death. He is afraid that showing it now will dishonour Marsil's heirs.

> *Revised `hint`:* Persuade the old scribe to break his own seal (CHA · Persuasion, DC 14).

> *Original `failText`:* He refuses. The sealed letter dies with him. The terms remain ambiguous.

> *Revised `failText`:* He will not break the seal himself. He gives you the sealed letter instead and tells you to let the archive decide when it is opened.


### `ost_10_act3`

> *Original `desc`:* The monastery will not release the old scribe's confession. The abbot claims it is a sacred secret — the scribe sought absolution, not exposure. You must fight through the monastery guards (or convince them to stand aside) to bring the confession to the archive. The abbot's objection is not protection of treachery — it is protection of the seal of confession.

> *Revised `desc`:* The abbot will not release the scribe's confession. The scribe sought absolution, not exposure, the abbot says, and what is told under the seal of confession stays there. He is not protecting a treachery but the seal itself, and his guards stand at the cloister door.

> *Revised `hint`:* Get past the abbot's guards with the confession (STR · Athletics, DC 14).

> *Original `passText`:* You reach the confession. The abbot's objection is noted in the archive record, but the document stands.

> *Revised `passText`:* You get the confession out. The abbot's objection goes into the archive's record beside it, and the document stands.

> *Original `failText`:* The guards hold the monastery. The confession remains sealed.

> *Revised `failText`:* The guards turn you back at the cloister door. You leave by the lay brothers' gate that night, with the confession and with the abbot's protest following you.


### `ost_10_act4`

> *Original `desc`:* You bring the broken offer and the counterfeiter's confession to Weimar. The archivist must now file a document that says: Marsil's peace offer was fabricated by his own scribe. This unmakes the entire narrative of the negotiation. Ganelon's betrayal becomes something else: not a choice to break a genuine offer, but entrapment in a false one.

> *Revised `desc`:* In the Weimar archive you set the broken offer and the scribe's confession before Archivus Sweelinck. If he files them, the record will say that Marsil's peace offer was forged by his own scribe, and Ganelon's betrayal becomes something else: not breaking a real offer, but walking into a false one.

> *Revised `hint`:* Persuade Sweelinck to file what the documents prove (CHA · Persuasion, DC 15).

> *Original `passText`:* The archivist files it: negotiation terms, contradictory versions, scribal confession of counterfeiting, Marsil's deceit documented in his own court's records.

> *Revised `passText`:* Sweelinck files them: the terms in their contradictory versions, the scribe's confession, and Marsil's deceit documented in his own court's papers.

> *Original `failText`:* The archivist refuses. The fabrication would rewrite too much history.

> *Revised `failText`:* He will not file the forgery as proven. He shelves both documents as disputed, which keeps them but says less than they do.


### `ost_10_act5`

> *Original `desc`:* Sweelinck shelves the broken offer and the counterfeiter's confession facing each other across the page. 'This is treason committed by both sides,' he says. 'Marsil's fabrication made Ganelon's betrayal possible. Ganelon's acceptance of fabrication enabled Marsil's trap. The archive does not say which betrayal came first. It preserves the moment when both sides agreed to lie to each other.' Negotiation Corruption Records opens.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck shelves the broken offer and the confession side by side. 'Treason on both sides,' he says. 'Marsil's forgery made Ganelon's betrayal possible, and Ganelon's belief in it sprang Marsil's trap. The archive does not say which came first. It keeps the moment both sides agreed to lie to each other.' He opens a new category: Negotiation Corruption Records.

> *Revised `hint`:* Give Sweelinck the shape of the trap (CHA · Persuasion, DC 12).


### `ost_11_act1`

> *Original `desc`:* A stone marker at Roncesvaux was raised twenty years after the battle. The inscription lists the dead — 4,000 names. But historians have counted the dead from the accounts: there were perhaps 400. Someone carved false numbers into stone. You must determine: was this a mistake, or an intentional inflation to make the loss seem greater?

> *Revised `desc`:* A stone marker at Roncevaux was raised twenty years after the battle. Its inscription gives four thousand dead. The accounts that count the dead give perhaps four hundred. Someone cut a false number into stone, by mistake or on purpose.

> *Revised `hint`:* Work out whether the number is a mistake (INT · Investigation, DC 12).


### `ost_11_act2`

> *Revised `hint`:* Understand why the mason did it (WIS · Insight, DC 13).


### `ost_11_act3`

> *Revised `hint`:* Carry the mason's statement past the court's men (DEX · Stealth, DC 12).

> *Original `failText`:* The suppression order catches you. The mason's confession is burned.

> *Revised `failText`:* The suppression order catches up with you, and the courtiers take your copy of the statement. The mason's sworn original, sewn into your coat, gets through.


### `ost_11_act4`

> *Original `desc`:* You reach Weimar with the inflated count and the mason's confession. The archivist must decide: the monument at Roncesvaux is false. Should the archive say so, or preserve the monument's meaning as a document of what Charlemagne wanted to believe?

> *Revised `desc`:* In the Weimar archive you bring Archivus Sweelinck the inflated count and the mason's confession. The monument at Roncevaux is false. He asks whether the archive should say so, or keep the monument as a record of what Charlemagne needed to believe.

> *Revised `hint`:* Persuade Sweelinck to keep both numbers (CHA · Persuasion, DC 13).

> *Original `passText`:* The archivist files both: the actual death count (400) and the stone count (4,000), side by side, with the mason's testimony explaining the choice. The monument becomes a document of grief, not of history.

> *Revised `passText`:* Sweelinck files both, four hundred and four thousand side by side, with the mason's testimony explaining the choice. The monument becomes a record of grief, not of history.

> *Original `failText`:* The archivist says the monument's beauty should be preserved untouched. The false count remains stone.

> *Revised `failText`:* He keeps the confession but leaves the monument's count unchallenged in the index. The stone number still stands first.


### `ost_11_act5`

> *Original `desc`:* Sweelinck shelves the correction beside the first record of the monument. 'This is what monuments are made of,' he says. 'The true number and the remembered number, the body count and the grief count. Roncesvaux killed 400. Roncesvaux killed 4,000 in the story. Both numbers are true. The archive holds them both without choosing.' OST COMPLETE.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck shelves the correction beside the first record of the monument. 'This is what monuments are made of,' he says. 'The true number and the remembered number, the count of bodies and the count of grief. Roncevaux killed four hundred. In the story it killed four thousand. Both numbers are true, and the archive keeps both without choosing.'

> *Revised `hint`:* Give Sweelinck both counts (CHA · Persuasion, DC 12).

> *Original `passText`:* The records are shelved. The monument's inflation is documented. The full history is now visible.

> *Revised `passText`:* The records are shelved. The monument's inflation is documented, and the Song of Roland's shelf is complete.

## Appendix Z — thirty-second pass, Egil's Saga `rix_01` to `rix_06`

Every changed field, original then revised. A `hint` had no original.

### `rix_01_act1`

> *Revised `hint`:* Take the scroll and match Egil's calm (WIS · Insight, DC 14).


### `rix_01_act2`

> *Revised `hint`:* Walk the corridor as if you carry nothing worth asking about (CHA · Deception, DC 14).


### `rix_01_act3`

> *Revised `hint`:* Get past the man from the alcove (STR · Athletics, DC 12).


### `rix_01_act4`

> *Revised `hint`:* Reach Arinbjörn before the hall door is fully open (CON, DC 12).


### `rix_01_act5`

> *Revised `hint`:* Watch the agent at the back of the hall (WIS · Perception, DC 12).


### `rix_02_act1`

> *Revised `hint`:* Take what the raven brought before Egil turns round (WIS · Perception, DC 12).

> *Original `failText`:* You hold the token for a moment and then set it on the table beside the lamp, meaning to think about it. In the morning Egil finds it himself and is furious that you didn't wake him. You lost the window in which the token could do its work.

> *Revised `failText`:* You hesitate, and the raven shifts on the sill as if to go. You reach again before it does, and this time your hand is steady.


### `rix_02_act2`

> *Revised `hint`:* Work out what the seal itself can do (WIS · Insight, DC 13).


### `rix_02_act3`

> *Revised `hint`:* Cross the corridor as someone on a dull errand (DEX · Stealth, DC 13).


### `rix_02_act4`

> *Revised `hint`:* Persuade Egil to trust a message you cannot source (CHA · Persuasion, DC 12).

> *Original `failText`:* Egil is unconvinced. He goes to the recitation without the counter-move prepared. Arinbjörn has to improvise a counter-argument without the counter-evidence. The hearing is delayed one day instead of three.

> *Revised `failText`:* Egil is not convinced. He hands the strip back and goes to wait for dawn. If the seal is to be shown at the first bell, you will have to show it yourself.


### `rix_02_act5`

> *Revised `hint`:* Read the agent as he weighs the seal (WIS · Insight, DC 11).


### `rix_03_act1`

> *Revised `hint`:* Understand why a corrected draft is worth more than a fair copy (WIS · Insight, DC 12).


### `rix_03_act2`

> *Revised `hint`:* Persuade the skald to wait for the archive's copy (CHA · Persuasion, DC 12).


### `rix_03_act3`

> *Revised `hint`:* Keep the scroll case from Gunnhildr's agent (STR · Athletics, DC 12).


### `rix_03_act4`

> *Original `desc`:* Three days east of Birka, the road to Weimar. The scroll is in the case. The corrections are inside. Egil composed this for a man who was already at a distance that felt like permanent absence — Arinbjörn had sailed to Norway and could no longer be reached. The praise poem for a living man, written when the distance became what permanent absence would feel like. Keep moving.

> *Revised `desc`:* Three days east of Birka, on the road to Weimar, the scroll is in its case with the corrections inside. Egil made this poem for a man already so far away that the distance felt like death. Arinbjörn had sailed to Norway and could no longer be reached, and it is praise for a living friend, written when his absence began to feel permanent.

> *Revised `hint`:* Keep your mind on the road and the case sealed (WIS · Insight, DC 11).

> *Original `failText`:* You think about the corrections on the road — what he crossed out, what he rewrote at the bottom. The thinking is not part of the delivery.

> *Revised `failText`:* You spend the road turning the corrections over in your mind, what he struck through and what he wrote again, and lose half a day to it.


### `rix_03_act5`

> *Revised `hint`:* Tell Sweelinck what the corrections record (WIS · Insight, DC 10).


### `rix_04_act1`

> *Original `desc`:* Æthelstan's court clerk at Winchester hands over the compensation document. The silver chests have been moved, the compensation has been paid, the legal obligation has been settled. Two chests of silver — extraordinary for a battle death. The document names Þórólf's death at Vínheiðr, specifies the amount, and contains a settlement clause that acknowledges the king's responsibility. That acknowledgment is unusual. Standard compensation for a battle death does not require acknowledgment of fault.

> *Revised `desc`:* At York, Æthelstan's court clerk, up from Winchester, hands over the compensation document. The silver chests have gone and the debt is settled: two chests of silver, extraordinary for a death in battle. The document names Þórólf's death at Vínheiðr, states the sum, and carries a settlement clause in which the king accepts responsibility. That is unusual. A battle death does not ordinarily need any admission of fault.

> *Revised `hint`:* Understand what the archive wants from this document (WIS · Insight, DC 11).

> *Original `failText`:* You take the document. The distinction between a receipt and an acknowledgment settles on the road south when you read the settlement clause carefully.

> *Revised `failText`:* You take the document. Only on the road south, reading the clause properly, do you see the difference between a receipt and an admission.


### `rix_04_act2`

> *Original `desc`:* An English cleric on the southern road has read the document in passing and wants to understand why Æthelstan acknowledged responsibility for a death in battle. Standard compensation does not require it. His question is precise and partly correct — the language is unusual. He has a point. The document travels to the archive regardless.

> *Revised `desc`:* On the road south from York an English cleric who has glimpsed the document wants to know why Æthelstan admitted responsibility for a death in battle, when ordinary compensation asks for no such thing. His question is precise and half right: the language is unusual. The document goes to the archive all the same.

> *Revised `hint`:* Persuade the cleric the archive is where his question belongs (CHA · Persuasion, DC 12).


### `rix_04_act3`

> *Revised `hint`:* Decline the Venetian collector (CHA · Persuasion, DC 13).


### `rix_04_act4`

> *Original `desc`:* The Alpine road, north of Venice. Three days to Weimar. The document is in the sealed wallet. Æthelstan paid what was owed. Þórólf is still dead. The silver is buried somewhere in Iceland. The settlement clause acknowledged the king's responsibility and completed the legal obligation and left everything else exactly as it was. Keep moving.

> *Revised `desc`:* On the Alpine road north of Venice, three days from Weimar, the document is in its sealed wallet. Æthelstan paid what was owed, and Þórólf is still dead. The silver is buried somewhere in Iceland. The clause admitted the king's responsibility, settled the obligation, and left everything else exactly as it was.

> *Revised `hint`:* Keep your mind on the road and the wallet sealed (WIS · Insight, DC 11).

> *Original `failText`:* You think about the settlement clause on the road north — what it would cost a king to write that sentence, and what it cost to not write it differently. The thinking is not part of the delivery.

> *Revised `failText`:* You spend the road north on that clause, on what it cost a king to write that sentence and what it would have cost to write it otherwise, and lose half a day to it.


### `rix_04_act5`

> *Revised `hint`:* Tell Sweelinck why the clause is the document (WIS · Insight, DC 10).


### `rix_05_act1`

> *Revised `hint`:* Understand why the account of the poem matters (WIS · Insight, DC 12).


### `rix_05_act2`

> *Revised `hint`:* Persuade the scholar the two documents travel apart (CHA · Persuasion, DC 12).


### `rix_05_act3`

> *Revised `hint`:* Persuade the Byzantine scholar to wait until after deposit (CHA · Persuasion, DC 13).


### `rix_05_act4`

> *Original `desc`:* West from Constantinople, three weeks to Weimar. The account is in the wallet. Þorgerðr is at Borg farm. Egil is still alive, composing occasional verse, going blind. The poem he composed in three days in darkness because his daughter said she would live is in circulation. The conditions under which it was composed are in your wallet. Keep moving.

> *Revised `desc`:* West from Constantinople, three weeks from Weimar, the account is in your wallet. Þorgerðr is at Borg, and Egil is still alive there, making the odd verse and going blind. The poem he made in three days of darkness, because his daughter said she would live if he did, is known everywhere. How it came to be made is in your wallet.

> *Revised `hint`:* Keep your mind on the road and the account sealed (WIS · Insight, DC 11).

> *Original `failText`:* You think about the six stanzas on the road west — what Þorgerðr said when she arrived, what Egil said back, how it began. The thinking is not part of the delivery.

> *Revised `failText`:* You spend the road west on the six stanzas, on what Þorgerðr said when she came and what Egil said back, and lose half a day to it.


### `rix_05_act5`

> *Revised `hint`:* Tell Sweelinck how the poem began (WIS · Insight, DC 10).


### `rix_06_act1`

> *Revised `hint`:* Understand what the archive wants from the ruling (WIS · Insight, DC 12).


### `rix_06_act2`

> *Revised `hint`:* Persuade the Norwegian scholar to apply after deposit (CHA · Persuasion, DC 12).


### `rix_06_act3`

> *Revised `hint`:* Persuade the church official to let the ruling travel first (CHA · Persuasion, DC 13).


### `rix_06_act4`

> *Original `desc`:* North from Rome, five days to Weimar. The ruling is in the sealed wallet. Ásgerðr received her inheritance. Egil won it through legal argument, which is more characteristic of him than his reputation as a berserk skald suggests. The underlined passage created a precedent. Keep moving.

> *Revised `desc`:* North from Rome, five days from Weimar, the ruling is in your sealed wallet. Ásgerðr has her inheritance. Egil won it by argument, which is more like him than his name as a berserk poet suggests, and the underlined passage made a precedent.

> *Revised `hint`:* Keep your mind on the road and the wallet sealed (WIS · Insight, DC 11).

> *Original `failText`:* You think about the underlined passage on the road north — the three-step argument, how the logic assembled itself. The thinking is not part of the delivery.

> *Revised `failText`:* You spend the road north on the underlined passage, on the three steps and how they fit together, and lose half a day to it.


### `rix_06_act5`

> *Revised `hint`:* Tell Sweelinck why the case is still cited (WIS · Insight, DC 10).

## Appendix AA — thirty-third pass, Egil's Saga `rix_07` to `rix_11`

Every changed field, original then revised. A `hint` had no original.

### `rix_07_act1`

> *Revised `hint`:* Understand why the archive wants a poem no one heard (WIS · Insight, DC 11).

> *Original `passText`:* You understand before the road why the archive wants an unperformed poem: not because it is the best poem, but because the gap between composition and performance is itself a record — the poem exists, the audience never heard it, and the distance between those two facts is what happened to the strongest poet in Iceland at the end of his life.

> *Revised `passText`:* You see why the archive wants it. Not because it is his best poem, but because of the gap: the poem exists, no audience ever heard it, and the distance between those two facts is what became of the strongest poet in Iceland at the end of his life.

> *Original `failText`:* You take the tablet. The distinction settles on the road west: a performed poem enters the tradition; an unperformed one enters only the archive, which is the only place that holds the gap between composition and performance as a category worth preserving.

> *Revised `failText`:* You take the tablet, and only on the road west do you see it. A performed poem goes into the tradition. An unperformed one goes only into the archive, the one place that keeps the gap itself.


### `rix_07_act2`

> *Revised `hint`:* Persuade the skald to wait for an authenticated copy (CHA · Persuasion, DC 12).


### `rix_07_act3`

> *Revised `hint`:* Persuade the collector to wait for the archive's copy (CHA · Persuasion, DC 12).


### `rix_07_act4`

> *Original `desc`:* Three days east to Weimar. The wax tablet is in the case. The farm-hand's script is in the wax. Egil is alive at Borg, blind and quiet. The poem he wanted to scatter over a crowd at the Althing is in the case. Keep moving. The tablet has a destination.

> *Revised `desc`:* Three days east of London, on the road to Weimar, the wax tablet is in its case with the farm-hand's untrained hand in the wax. Egil is alive at Borg, blind and quiet. The poem he wanted to scatter over the Althing with his silver is in the case.

> *Revised `hint`:* Keep your mind on the road and the case closed (WIS · Insight, DC 11).

> *Original `failText`:* You think about the poem for most of the road east — what he would have said to the crowd while the silver scattered, whether the Althing would have understood what it was hearing. The thinking is not part of the delivery.

> *Revised `failText`:* You spend most of the road east on the poem, on what he would have said to the crowd as the silver fell and whether the Althing would have known what it was hearing, and lose half a day to it.


### `rix_07_act5`

> *Revised `hint`:* Tell Sweelinck what the silence around the poem records (WIS · Insight, DC 10).


### `rix_08_act1`

> *Revised `hint`:* See the trap in Bard's ale (WIS · Insight, DC 12).


### `rix_08_act2`

> *Revised `hint`:* Follow what Egil's runes are doing to the horn (INT · Arcana, DC 13).

> *Original `passText`:* You carve the runes. Your words snap the enchantment's spine. The horn belongs to neither Bard nor the king now. It belongs to the one who names it truly.

> *Revised `passText`:* You watch the runes take hold. Egil's words snap the spell's spine, and the horn answers to neither Bard nor the king now, but to the one who named it truly.

> *Original `failText`:* You try to scratch runes, but the magic resists. The horn holds Bard's will still.

> *Revised `failText`:* You cannot follow what Egil is carving, and for a long moment the horn still seems to hold Bard's will.


### `rix_08_act3`

> *Revised `hint`:* Get out of the dark hall behind Egil (DEX · Stealth, DC 14).

> *Original `passText`:* Your blade is faster than his anger. He falls. The darkness protects you. You run.

> *Revised `passText`:* Bard falls on the threshold. You are out into the dark behind Egil before the hall understands what happened.

> *Original `failText`:* Bard moves. You miss the first stroke. Steel rings on steel.

> *Revised `failText`:* One of Bard's men finds you at the door. Steel rings on steel before you break away into the dark after Egil.


### `rix_08_act4`

> *Revised `hint`:* Find the pieces of the horn on the shore (WIS · Perception, DC 12).

> *Original `failText`:* The pieces scatter. You cannot gather them all.

> *Revised `failText`:* The pieces are scattered along the tideline. You gather what you can, and some of it the sea keeps.


### `rix_08_act5`

> *Revised `hint`:* Give Sweelinck what the broken horn proves (CHA · Persuasion, DC 12).


### `rix_09_act1`

> *Revised `hint`:* Hear the apology inside the payment (WIS · Insight, DC 13).


### `rix_09_act2`

> *Revised `hint`:* Drive off the men who follow the silver (STR · Athletics, DC 14).

> *Original `failText`:* They catch you. The silver goes down the road.

> *Revised `failText`:* They catch the wagon on the road and get one chest off it before you drive them away. The silver reaches Iceland a chest lighter.


### `rix_09_act3`

> *Revised `hint`:* Feel what the silver stands for (WIS · Insight, DC 12).


### `rix_09_act4`

> *Revised `hint`:* Understand what the silver can and cannot do at Borg (INT · History, DC 12).


### `rix_09_act5`

> *Revised `hint`:* Give Sweelinck the difference between payment and acknowledgment (CHA · Persuasion, DC 12).


### `rix_10_act1`

> *Revised `hint`:* Find the words to tell Egil (WIS · Insight, DC 13).


### `rix_10_act2`

> *Revised `hint`:* Help open and close Skallagrim's mound before dark (STR · Athletics, DC 14).


### `rix_10_act3`

> *Revised `hint`:* Understand what Thorgerðr is doing in the bed-closet (WIS · Insight, DC 14).


### `rix_10_act4`

> *Revised `hint`:* See through Thorgerðr's trick (INT · Investigation, DC 13).


### `rix_10_act5`

> *Revised `hint`:* Give Sweelinck how Egil chose to live (CHA · Persuasion, DC 12).


### `rix_11_act1`

> *Revised `hint`:* Understand what Thorgerðr has given her father (INT · Investigation, DC 13).


### `rix_11_act2`

> *Original `desc`:* 'Much doth it task me, my tongue to move, through my throat to utter the breath of song.' Egil speaks. The farm-hand writes on wax. Line by line, the poet who is also a grief-stricken father, speaks the words that will become Sonatorrek. The poem is not about the sea. It is about why a man who has lost his line continues to open his mouth and let words come.

> *Revised `desc`:* Egil begins by saying how hard it is to move his tongue at all, to drag the breath of song up through his throat. The farm-hand writes on wax. Line by line, a poet who is also a father in grief speaks the words that will become Sonatorrek. The poem is not about the sea. It is about why a man who has lost his line still opens his mouth and lets words come.

> *Revised `hint`:* Hear where the poem has to begin (WIS · Insight, DC 14).


### `rix_11_act3`

> *Original `desc`:* Over days, the poem grows. 'He who so blameless bore him in life, o'erborne by billows with boat was whelmed.' Egil speaks of his son. He speaks to the gods. He argues with Odin. He challenges the sea. The poem is theological debate and personal lamentation at once. It is anger at the gods and acceptance of fate mixed together. The farm-hand's wax tablet fills. Stanza by stanza, Egil turns his son's death into language that will outlast both of them.

> *Revised `desc`:* Over days the poem grows. Egil speaks of his son, blameless in life, taken by the waves with his boat. He speaks to the gods, argues with Odin, and challenges the sea. The poem is a quarrel with heaven and a lament at once, anger at the gods and acceptance of fate together. The farm-hand's tablet fills, stanza by stanza, as Egil turns his son's death into language that will outlast them both.

> *Revised `hint`:* Keep pace with the poem as it grows (INT · Investigation, DC 15).


### `rix_11_act4`

> *Revised `hint`:* Understand why the finished poem stays unheard (WIS · Insight, DC 13).

> *Original `failText`:* The tablet is lost. The poem's existence becomes doubt.

> *Revised `failText`:* In the carrying, the wax is smudged at its edges. Three lines will have to come from the farm-hand's memory.


### `rix_11_act5`

> *Revised `hint`:* Give Sweelinck the poem as Egil's choice to live (CHA · Persuasion, DC 12).

## Appendix AB — thirty-fourth pass, *The Knights of the Cross* `arn_01` to `arn_05`

Every changed field, original then revised. A `hint` had no original.

### `arn_01_act1`

> *Revised `hint`:* Persuade the farmers to seal their account (CHA · Persuasion, DC 13).


### `arn_01_act2`

> *Revised `hint`:* Satisfy the officer about who authorised the seal (CHA · Persuasion, DC 14).


### `arn_01_act3`

> *Revised `hint`:* Shake off the factor's man (STR · Athletics, DC 12).


### `arn_01_act4`

> *Revised `hint`:* Get the counter-document into the session before it closes (CHA · Persuasion, DC 15).


### `arn_01_act5`

> *Revised `hint`:* Read the chancellor's pause (WIS · Insight, DC 12).

> *Original `failText`:* You cannot read him at all. You have done what you were sent to do. The document is in the record. Whether the truth survives the process of records is a question above your pay.

> *Revised `failText`:* You cannot read him at all. You have done what you were sent to do, and the document is in the record. Whether the truth survives the keeping of records is not yours to answer.


### `arn_02_act1`

> *Revised `hint`:* Show the brother you understand what he is asking of you (WIS · Insight, DC 12).


### `arn_02_act2`

> *Revised `hint`:* Slip past the patrol across the frozen marsh (DEX · Stealth, DC 12).


### `arn_02_act3`

> *Revised `hint`:* Cross the thin ice with the record dry (STR · Athletics, DC 13).


### `arn_02_act4`

> *Revised `hint`:* Persuade the sister to let you in to Jurand (CHA · Persuasion, DC 13).


### `arn_02_act5`

> *Revised `hint`:* Read Danusia's three sentences to Jurand without faltering (CON, DC 11).


### `arn_03_act1`

> *Revised `hint`:* Show the clerk you know the cloth is a legal instrument (WIS · Insight, DC 11).


### `arn_03_act2`

> *Revised `hint`:* Persuade Macko the cloth belongs in the archive (CHA · Persuasion, DC 12).


### `arn_03_act3`

> *Revised `hint`:* Get past the Order's hired man (STR · Athletics, DC 12).


### `arn_03_act4`

> *Revised `hint`:* Answer the traveller plainly and ride on (CON, DC 11).


### `arn_03_act5`

> *Revised `hint`:* Tell Sweelinck what the cloth records (WIS · Insight, DC 10).


### `arn_04_act1`

> *Original `desc`:* The royal herald who sealed Zbyszko's battle vow also made the completion notation when it was reported to the court. He did not know Danusia was dead when he added the date. He found out afterward. He cannot look at his own handwriting in the completion line. He wants the parchment to leave the chancery. The document is not a failure and not a tragedy — it is a completion with nowhere to arrive. Understand what the document is before the road.

> *Revised `desc`:* The royal herald who sealed Zbyszko's battle vow also wrote its completion when it was reported to the court. He did not know Danusia was dead when he added the date. He found out afterward, and he cannot look at his own handwriting on that line. He wants the parchment out of the chancery. It is not a failure and not a tragedy. It is a vow fulfilled, with no one left to receive it.

> *Revised `hint`:* Understand what kind of document the vow has become (WIS · Insight, DC 12).


### `arn_04_act2`

> *Revised `hint`:* Persuade the knight the archive keeps a vow, not an accusation (CHA · Persuasion, DC 12).


### `arn_04_act3`

> *Revised `hint`:* Decline the Venetian scholar's offer (CHA · Persuasion, DC 13).


### `arn_04_act4`

> *Original `desc`:* Alpine road north of Venice. Three days to Weimar. The parchment is in the sealed wallet. The completion notation is inside — the three names, the three dates, and the line in a different hand below them. Nothing requires looking at it between here and delivery. The road is cold and clear.

> *Revised `desc`:* On the Alpine road north of Venice, three days from Weimar, the parchment is in its sealed wallet with the completion inside: three names, three dates, and below them a line in a different hand. Nothing requires you to look at it before you deliver it. The road is cold and clear.

> *Revised `hint`:* Leave the wallet sealed all the way to Weimar (CON, DC 11).


### `arn_04_act5`

> *Revised `hint`:* Tell Sweelinck what the two dates mean together (WIS · Insight, DC 10).

> *Original `failText`:* Sweelinck receives the parchment. He will examine it fully when he can examine it without the date differential requiring immediate categorization.

> *Revised `failText`:* Sweelinck takes the parchment and sets it aside to examine later, the two dates still side by side, uncategorised for now.


### `arn_05_act1`

> *Revised `hint`:* Show the defector you know what the file records (WIS · Insight, DC 13).


### `arn_05_act2`

> *Revised `hint`:* Take the mountain route past the Order's watchers (DEX · Stealth, DC 13).


### `arn_05_act3`

> *Revised `hint`:* Get past the Order's agent in the harbour square (STR · Athletics, DC 12).


### `arn_05_act4`

> *Original `desc`:* Three days north to Weimar. The document is in German. You can read the word 'neutralization.' You understand what it describes. Deliver it without adding a gloss. The archive does not need your translation. The archive needs the document as the institution wrote it — the language the institution chose, intact and unedited, next to the language the witnesses chose.

> *Revised `desc`:* On the road north from Constantinople, three days from Weimar, the file is in its wallet. It is written in German, and you can read the word 'neutralization' and understand what it stands for. The archive does not need your translation. It needs the document as the institution wrote it, the language the Order chose, intact, to set beside the language the witnesses chose.

> *Revised `hint`:* Deliver the file without adding a word of your own (CON, DC 11).


### `arn_05_act5`

> *Revised `hint`:* Tell Sweelinck what the institution's word records (WIS · Insight, DC 10).

## Appendix AC — thirty-fifth pass, *The Knights of the Cross* `arn_06` to `arn_10`

Every changed field, original then revised. A `hint` had no original.

### `arn_06_act1`

> *Original `desc`:* The royal herald hands over the standard with transit papers from Jagiełło's chancery. The papers specify destination: the Papal court at Rome, attention of the Office of Holy Orders. The standard was captured at Grunwald, laid at the king's feet, and is being sent to the institution that gave the Order its crusading authority. The king wants the authority's source to hold the evidence of where that authority ended. Understand the institutional logic before you take the bundle.

> *Revised `desc`:* The royal herald hands over the standard with transit papers from Jagiełło's chancery, addressed to the papal court at Rome, for the Office of Holy Orders. The standard was taken at Grunwald and laid at the king's feet, and now it goes to the institution that gave the Order its crusading authority. The king wants the source of that authority to hold the proof of where it ended.

> *Revised `hint`:* Understand why the standard goes to Rome (WIS · Insight, DC 12).


### `arn_06_act2`

> *Revised `hint`:* Take the mountain route without drawing the Order's watchers (DEX · Stealth, DC 12).


### `arn_06_act3`

> *Original `desc`:* A Papal official at Rome wants to receive the standard in a formal ceremony with witnesses before routing it to the Office of Holy Orders. His logic: the receipt should be documented publicly so the Order cannot claim it was never delivered. Your instruction: delivered to the Office, transit papers as documentation. Both goals are the same goal. Resolve the procedural disagreement before the Office closes for the evening.

> *Revised `desc`:* In Rome a papal official wants to receive the standard at a formal ceremony before witnesses, then pass it to the Office of Holy Orders, so the Order can never claim it was not delivered. Your instruction is to deliver it to the Office, with the transit papers as the record. Both of you want the same thing, and the Office closes at evening.

> *Revised `hint`:* Make the official's ceremony and the Office's receipt one handover (CHA · Persuasion, DC 13).


### `arn_06_act4`

> *Revised `hint`:* Keep to the road north with the papers sealed (CON, DC 11).

> *Original `failText`:* You think about the standard for most of the road north — the blessing it received, the campaign it did not survive. The archive receives the transit papers. What you think about is not part of the record.

> *Revised `failText`:* You spend most of the road north on the standard, the blessing it was given and the campaign it did not survive, and lose half a day to it.


### `arn_06_act5`

> *Revised `hint`:* Tell Sweelinck what the transit record shows (WIS · Insight, DC 10).


### `arn_07_act1`

> *Original `desc`:* Zbyszko hands you the sealed parchment at Spychów. He says: take it to Weimar. He says nothing else. The seal is fresh — he made it this morning. The parchment records the formal completion of his battle vow: three knights named, three dates, three combats, three peacock crests. At the bottom, in different ink from the vow's terms: Danusia's name and her death date. He added them after the completion and before the sealing. Understand before the road why the completion record goes to the archive and not to the Polish court.

> *Revised `desc`:* At Spychów, Zbyszko hands you a sealed parchment and tells you to take it to Weimar. He says nothing else. He sealed it this morning. It records the completion of his battle vow: three knights named, three dates, three combats, three peacock crests. At the bottom, in a different ink from the vow's terms, are Danusia's name and the date of her death. He added them after the completion and before the seal.

> *Revised `hint`:* Understand why this goes to the archive and not the court (WIS · Insight, DC 11).


### `arn_07_act2`

> *Revised `hint`:* Persuade Macko the archive is where the parchment belongs (CHA · Persuasion, DC 12).


### `arn_07_act3`

> *Revised `hint`:* Persuade the herald to copy only what is already public (CHA · Persuasion, DC 12).


### `arn_07_act4`

> *Original `desc`:* Three days east to Weimar. The parchment is sealed. Zbyszko's signet is on it. You know what is at the bottom because he told you when he handed it over. Nothing requires doing anything with that knowledge between here and delivery. Keep moving. The archive is the right place for it. That is all the road requires.

> *Revised `desc`:* Three days east of London, on the road to Weimar, the parchment is sealed under Zbyszko's signet. You know what is written at the bottom, because he told you when he gave it to you. Nothing between here and Weimar asks you to do anything with that knowledge.

> *Revised `hint`:* Carry it to Weimar and leave the seal alone (CON, DC 11).

> *Original `failText`:* You think about what is at the bottom for most of the road to Weimar. The parchment stays sealed. The thinking is not part of the delivery.

> *Revised `failText`:* You spend most of the road thinking about what is at the bottom, and lose half a day to it. The seal stays whole.


### `arn_07_act5`

> *Original `desc`:* Sweelinck breaks the seal. He reads the vow's terms. He reads the three names and dates and the completion notation. He reads the bottom. He is quiet for a moment. Then he closes the parchment, opens the category, and files this record alongside the vow parchment from cycle 4 — the beginning and the end of the same obligation, in the same archive space.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck breaks the seal and reads the vow's terms, the three names and dates, and the completion. Then he reads the bottom, and is quiet for a moment. He closes the parchment, opens the category, and files it beside the vow the archive already holds: the beginning and the end of the same obligation, side by side.

> *Revised `hint`:* Tell Sweelinck what the last line is (WIS · Insight, DC 10).


### `arn_08_act1`

> *Revised `hint`:* Find the letter sewn into the cloth (WIS · Perception, DC 13).

> *Original `failText`:* You cannot find the letter in the bundle. You search but find nothing.

> *Revised `failText`:* Your fingers find only padding at first. It takes Jurand's steward, who knows how borderland women sew, to find the second seam.


### `arn_08_act2`

> *Revised `hint`:* Hear what Danusia is really saying (WIS · Insight, DC 13).


### `arn_08_act3`

> *Revised `hint`:* Understand what the letter is worth to the Order (WIS · Insight, DC 14).


### `arn_08_act4`

> *Revised `hint`:* Follow how the letter moves the court (INT · History, DC 12).


### `arn_08_act5`

> *Revised `hint`:* Give Sweelinck what the letter proves (CHA · Persuasion, DC 12).


### `arn_09_act1`

> *Revised `hint`:* Understand what Jurand is offering (WIS · Insight, DC 13).


### `arn_09_act2`

> *Revised `hint`:* Read the commander's true position (WIS · Insight, DC 14).


### `arn_09_act3`

> *Revised `hint`:* Help Jurand take in the refusal (WIS · Insight, DC 12).


### `arn_09_act4`

> *Revised `hint`:* Understand what the refused offer proves (INT · History, DC 13).


### `arn_09_act5`

> *Revised `hint`:* Give Sweelinck the refusal as the cause of what followed (CHA · Persuasion, DC 12).


### `arn_10_act1`

> *Revised `hint`:* Understand what kind of fight Zbyszko has called (WIS · Insight, DC 12).


### `arn_10_act2`

> *Original `desc`:* Zbyszko and the Teutonic knight meet on the field between the borders. Armor gleams. Horses charge. The fight is brutal and precise. Zbyszko is young and driven by the vow. The knight is older, skilled in the Order's tradition. The stakes are absolute—one of them will not leave the field alive. Zbyszko's sword finds the moment. The knight falls. Zbyszko stands.

> *Revised `desc`:* Zbyszko and the Teutonic knight meet on the field between the borders, and you hold Zbyszko's second horse at the field's edge. Armour gleams and the horses charge. The fight is brutal and exact: Zbyszko young and driven by the vow, the knight older and trained in the Order's ways. One of them will not leave the field. Zbyszko's sword finds its moment, the knight falls, and Zbyszko stands.

> *Revised `hint`:* Keep Zbyszko's second horse ready through the fight (STR · Athletics, DC 15).

> *Original `failText`:* The fight goes badly. You do not see how Zbyszko will survive to fight the next one.

> *Revised `failText`:* The horse breaks from you when the lances meet, and you chase it across the field. You do not see how the fight turns until it is over.


### `arn_10_act3`

> *Revised `hint`:* See what the first helmet changes in Zbyszko (WIS · Insight, DC 12).

> *Original `failText`:* Zbyszko is wounded too badly to continue. Doubt creeps in.

> *Revised `failText`:* Zbyszko is hurt worse than he lets the witnesses see, and for a night you doubt there will ever be a second helmet.


### `arn_10_act4`

> *Revised `hint`:* Follow how the court takes the news (INT · History, DC 12).


### `arn_10_act5`

> *Revised `hint`:* Give Sweelinck what the first helmet proves (CHA · Persuasion, DC 12).

## Appendix AD — thirty-sixth pass, Grettir's Saga `vby_01` to `vby_05`

Every changed field, original then revised. A `hint` had no original.

### `vby_01_act1`

> *Revised `hint`:* Persuade Aldis to give the fire to you, not to him (CHA · Persuasion, DC 14).


### `vby_01_act2`

> *Revised `hint`:* Tell the farmhands what lets them step back (CHA · Deception, DC 14).


### `vby_01_act3`

> *Revised `hint`:* Hold the road against the outrider (STR · Athletics, DC 12).


### `vby_01_act4`

> *Revised `hint`:* See the trap on the goat path in the dark (WIS · Perception, DC 14).


### `vby_01_act5`

> *Revised `hint`:* Stand easy at the waterline while the rider looks (CON, DC 12).


### `vby_02_act1`

> *Revised `hint`:* Step into the barrow without a pause (CON, DC 12).


### `vby_02_act2`

> *Revised `hint`:* Read the fight and keep the light where Grettir needs it (WIS · Insight, DC 12).


### `vby_02_act3`

> *Revised `hint`:* Pull the lamp clear of the wight's reach (DEX · Acrobatics, DC 13).


### `vby_02_act4`

> *Original `desc`:* The wight has retreated to the innermost chamber. The treasure-room is framed with old oak that has been standing for longer than the longship that carries most Norsemen's sense of time. At the far end: a chest, iron-banded, not locked. The old oak framing is rotting at the joint-points. Grettir's second exchange with the wight — necessary, final — will bring at least one beam down. Reach the chest before the beam falls, push it to the entrance side of the chamber, and hold the torch above the debris.

> *Revised `desc`:* The wight has fallen back to the innermost chamber. The treasure-room is framed in oak older than the longships that give most Norsemen their sense of time. At the far end is a chest, iron-banded and unlocked. The oak is rotting at the joints, and Grettir's last exchange with the wight, which has to happen, will bring at least one beam down.

> *Revised `hint`:* Drag the chest clear before the beam falls, and keep the light up (STR · Athletics, DC 13).


### `vby_02_act5`

> *Revised `hint`:* Know when the torch's work is done (WIS · Insight, DC 11).


### `vby_03_act1`

> *Revised `hint`:* Understand what the farmer wrote down (WIS · Insight, DC 12).


### `vby_03_act2`

> *Revised `hint`:* Persuade the priest the record is not the curse (CHA · Persuasion, DC 12).


### `vby_03_act3`

> *Revised `hint`:* Get past Þórir's kinsmen in the harbour square (STR · Athletics, DC 12).


### `vby_03_act4`

> *Original `desc`:* The road east to Weimar. The transcript is in the wallet. The curse is written out on the birch bark. You know the clauses by now — fear of darkness, strength turning to ill, perpetual outlawry, greatness withheld. You have carried them for three days. Keep moving. The words are a record. They do not do more than that at this distance.

> *Revised `desc`:* On the road east to Weimar the transcript is in your wallet, the curse written out on birch bark. You know its clauses by now: fear of the dark, strength turned to ill, outlawry for life, greatness withheld. You have carried them three days. At this distance they are only a record.

> *Revised `hint`:* Keep your mind on the road and the wallet shut (WIS · Insight, DC 11).

> *Original `failText`:* You spend time on the road thinking about the clauses in order — whether they were accurate, whether a dying man's words constitute a mechanism or a description. Neither question belongs to the delivery.

> *Revised `failText`:* You spend the road turning the clauses over in order, whether they were true and whether a dying man's words can bind anyone, and lose half a day to it.


### `vby_03_act5`

> *Revised `hint`:* Tell Sweelinck what the transcript is a record of (WIS · Insight, DC 10).


### `vby_04_act1`

> *Revised `hint`:* Understand which words of the sentence the archive wants (WIS · Insight, DC 11).


### `vby_04_act2`

> *Revised `hint`:* Persuade the merchant the archive keeps both the man and the law (CHA · Persuasion, DC 12).


### `vby_04_act3`

> *Revised `hint`:* Decline the Venetian scholar's offer (CHA · Persuasion, DC 13).


### `vby_04_act4`

> *Original `desc`:* Alpine road north of Venice. Three days to Weimar. The lawspeaker's seal is on the copy in the wallet. Grettir is alive and outlawed on an island somewhere off the Icelandic coast, and the document you are carrying is why helping him is illegal. Keep moving.

> *Revised `desc`:* On the Alpine road north of Venice, three days from Weimar, the copy is in your wallet under the lawspeaker's seal. Grettir is alive and outlawed on an island off Iceland, and the document you carry is the reason helping him is a crime.

> *Revised `hint`:* Keep your mind on the road and the wallet shut (WIS · Insight, DC 11).

> *Original `failText`:* You think about the clause on the road north — the one that made helping him illegal. You carried fire to Grettir at Reykjaness. The sentence is in your wallet. The contradiction is not your problem to resolve.

> *Revised `failText`:* You spend the road north on the clause that made helping him a crime. You carried fire to Grettir at Reykjaness, and his sentence is in your wallet. You lose half a day to it.


### `vby_04_act5`

> *Revised `hint`:* Tell Sweelinck what the sentence leaves out (WIS · Insight, DC 10).


### `vby_05_act1`

> *Revised `hint`:* Understand what the archive wants from the oath (WIS · Insight, DC 12).


### `vby_05_act2`

> *Revised `hint`:* Take the Baltic route past Þuríðr's watchers (DEX · Stealth, DC 12).


### `vby_05_act3`

> *Revised `hint`:* Persuade the official to file his account separately (CHA · Persuasion, DC 13).


### `vby_05_act4`

> *Original `desc`:* West from Constantinople, three weeks to Weimar. The oath is in the wallet. Þorsteinn has already fulfilled it and returned north with Spes. The document is the record of the commitment, not the act. It is a completed instrument. Keep moving.

> *Revised `desc`:* West from Constantinople, three weeks from Weimar, the oath is in your wallet. Þorsteinn has already fulfilled it and gone north with Spes. What you carry is the record of the commitment, not of the deed, an instrument already complete.

> *Revised `hint`:* Keep your mind on the road and the wallet shut (WIS · Insight, DC 11).

> *Original `failText`:* You think about the terms on the road west: 'wherever they go, for as long as it takes.' Iceland to Constantinople on a brother's behalf. The oath authorized it. The thinking is not part of the delivery.

> *Revised `failText`:* You spend the road west on its terms, 'wherever they go, for as long as it takes', Iceland to Constantinople for a brother, and lose half a day to it.


### `vby_05_act5`

> *Revised `hint`:* Tell Sweelinck what the oath authorised (WIS · Insight, DC 10).

## Appendix AE — thirty-seventh pass, Grettir's Saga `vby_06` to `vby_10`

Every changed field, original then revised. A `hint` had no original.

### `vby_06_act1`

> *Revised `hint`:* Understand what the archive wants from the runes (WIS · Insight, DC 13).


### `vby_06_act2`

> *Revised `hint`:* Take the long route past Þuríðr's watchers (DEX · Stealth, DC 12).


### `vby_06_act3`

> *Revised `hint`:* Find the ground between the official's authority and the archive's exemption (WIS · Insight, DC 13).


### `vby_06_act4`

> *Original `desc`:* North from Rome, five days to Weimar. The transcription is in the sealed wallet. The church official's letter of exemption is attached to the outside. The runes are on the vellum inside. They describe what was carved on a log in Iceland to kill a man on an island. Keep moving.

> *Revised `desc`:* North from Rome, five days from Weimar, the transcription is in your sealed wallet with the church official's letter of exemption tied to the outside. The runes on the vellum record what was carved on a log in Iceland to kill a man on an island.

> *Revised `hint`:* Keep your mind on the road and the wallet shut (WIS · Insight, DC 11).

> *Original `failText`:* You think about the rune sequence on the road north — the specific marks that turned an axe into a man's own thigh. The thinking is not part of the delivery. The transcription is evidence, not instruction.

> *Revised `failText`:* You spend the road north on the rune sequence, the marks that turned an axe into a man's own thigh, and lose half a day to it. The transcription is evidence, not instruction, and it stays sealed.


### `vby_06_act5`

> *Revised `hint`:* Tell Sweelinck what the runes are evidence of (WIS · Insight, DC 10).


### `vby_07_act1`

> *Revised `hint`:* Understand what makes this account different from a saga (WIS · Insight, DC 12).


### `vby_07_act2`

> *Revised `hint`:* Persuade the merchant the circulation is the archive's to decide (CHA · Persuasion, DC 12).


### `vby_07_act3`

> *Revised `hint`:* Persuade the chronicler to apply after deposit (CHA · Persuasion, DC 12).


### `vby_07_act4`

> *Original `desc`:* Three days east to Weimar. The sealed account is in the wallet. Þorsteinn is somewhere on the northern road with Spes, heading back toward Norway and eventually Rome. He has written down what happened to his brother. Keep moving. The account has a destination.

> *Revised `desc`:* Three days east of London, on the road to Weimar, the sealed account is in your wallet. Þorsteinn is somewhere on the northern road with Spes, going back toward Norway and in the end to Rome. He has written down what happened to his brother.

> *Revised `hint`:* Keep your mind on the road and the seal whole (WIS · Insight, DC 11).

> *Original `failText`:* You think about what is in the account for most of the road east — the scope of it, Iceland to Constantinople, what a brother was willing to become to complete the obligation. The thinking is not part of the delivery.

> *Revised `failText`:* You spend most of the road east thinking about what the account holds, Iceland to Constantinople and what a brother would become to finish an obligation, and lose half a day to it.


### `vby_07_act5`

> *Revised `hint`:* Tell Sweelinck where the account ends, and why (WIS · Insight, DC 10).


### `vby_08_act1`

> *Revised `hint`:* Hear what the farmer is really asking (WIS · Insight, DC 13).

> *Original `failText`:* You hesitate. The farmer's face closes. He leaves the sack on the bench. Someone else will be strong enough.

> *Revised `failText`:* You hesitate, and the farmer's face closes. He leaves the sack on the bench and waits. When at last you pick it up, he lets out a breath he has been holding for three winters.


### `vby_08_act2`

> *Original `desc`:* The waterfall is not a passage; it is a wall of stone and roaring water. The cave mouth is beneath the pool. You stand on the ledge in winter spray, breath steaming, rope coiled at your back. The rope was old when Grettir tied it. You are not the first. The water is black and moving fast. Take a long breath.

> *Revised `desc`:* The waterfall is no passage but a wall of stone and roaring water, and the cave mouth lies under the pool. You stand on the ledge in winter spray, breath steaming, rope coiled at your back. The rope was old when Grettir tied it; you are not the first. The water is black and moving fast.

> *Revised `hint`:* Go down through the falls on the rope (STR · Athletics, DC 14).

> *Original `failText`:* The cold stops you. You surface, gasping. The rope swings. You must try again or turn back.

> *Revised `failText`:* The cold stops you, and you come up gasping with the rope swinging. You fill your lungs and go under again.


### `vby_08_act3`

> *Revised `hint`:* Fight the cave-things in the dark water (STR · Athletics, DC 15).


### `vby_08_act4`

> *Revised `hint`:* Understand what the farm has been given back (WIS · Insight, DC 12).


### `vby_08_act5`

> *Revised `hint`:* Give Sweelinck what the descent cost and bought (CHA · Persuasion, DC 12).


### `vby_09_act1`

> *Revised `hint`:* Understand what the farmer is handing you (WIS · Insight, DC 13).

> *Original `failText`:* You hesitate. The farmer's eyes dim. She wraps the pot again. It will wait for the next strong one.

> *Revised `failText`:* You hesitate, and the farmer's eyes dim. She starts to wrap the pot again, and stops when you reach for it.


### `vby_09_act2`

> *Original `desc`:* The sea between the islands. The cold is a living thing. Your arm, raised, begins to burn. The pot is heavy. The water is darker than black. Something moves beneath — nothing you can see, only the knowledge that depth has intelligence. Keep the fire above. Keep moving.

> *Revised `desc`:* The sea between the islands is cold as a living thing. Your raised arm begins to burn and the pot is heavy. The water is darker than black, and something moves beneath it, nothing you can see, only the sense that the deep is paying attention.

> *Revised `hint`:* Keep the fire above the sea all the way across (CON, DC 14).

> *Original `failText`:* The cold reaches up. The pot dips. The fire sputters. You surface, gasping, must turn back.

> *Revised `failText`:* The cold reaches up and the pot dips. The fire sputters, and you go under once and come up with the pot still raised and the fire barely alive.


### `vby_09_act3`

> *Revised `hint`:* Climb out onto the rocks with the pot still sealed (STR · Athletics, DC 12).


### `vby_09_act4`

> *Revised `hint`:* Understand what the empty pot records (WIS · Insight, DC 12).


### `vby_09_act5`

> *Revised `hint`:* Give Sweelinck what the crossing was (CHA · Persuasion, DC 12).


### `vby_10_act1`

> *Revised `hint`:* Hear what Thurid is confessing (WIS · Insight, DC 13).

> *Original `failText`:* You turn away. Thurid walks into the dark alone.

> *Revised `failText`:* You hesitate, and she has to hold the fragment out a long time before you take it.


### `vby_10_act2`

> *Revised `hint`:* Read the wound for what it is (WIS · Medicine, DC 14).


### `vby_10_act3`

> *Revised `hint`:* Hold Grettir down through the worst of the fever (STR · Athletics, DC 14).


### `vby_10_act4`

> *Revised `hint`:* Read what the marks on the fragment did (INT · Arcana, DC 13).

> *Original `failText`:* The fragment slips from your hands. You do not understand it yet.

> *Revised `failText`:* The fragment slips from your hands. You pick it up and seal it, and do not yet understand it.


### `vby_10_act5`

> *Revised `hint`:* Give Sweelinck the question Thurid sent (CHA · Persuasion, DC 12).

## Appendix AF — thirty-eighth pass, Mandeville `bey_14`–`bey_16`, `bey_c1`–`bey_c2`

Every changed field, original then revised. A `hint` had no original.

### `bey_14_act1`

> *Revised `hint`:* Show Yusuf what the vial is for in your hands (WIS · Insight, DC 12).

> *Original `failText`:* Yusuf gives the vial to the Genoese merchant. You learn the test procedures from Yusuf's notes but leave without the specimen.

> *Revised `failText`:* Yusuf hesitates, and lets the Genoese merchant make a third offer before he gives you the vial after all. The merchant watches you leave and follows you as far as the harbour.


### `bey_14_act2`

> *Revised `hint`:* Talk Ser Giacomo out of his dock test (CHA · Persuasion, DC 13).


### `bey_14_act3`

> *Revised `hint`:* Meet Fra Domenico's claim on its own ground (INT · Religion, DC 12).


### `bey_14_act4`

> *Original `desc`:* The road to Famagusta, through the hills inland from the coast. Bedouin raiders — three men who have followed you from the Acre waystation — overtake you at a narrow pass. They are not after the vial specifically; they saw the pack and the Venetian escort and assumed merchants. You move to your left. The vial is in the inner pack, not the outer. Keep the outer pack between yourself and the raiders while you hold the pass.

> *Revised `desc`:* On the road to Famagusta, through the hills inland from the coast, three Bedouin raiders who have followed you from the Acre waystation catch up at a narrow pass. They are not after the vial; they saw a pack and a Venetian escort and took you for merchants. The vial is in the inner pack, not the outer.

> *Revised `hint`:* Hold the pass with the vial's pack against the rock (STR · Athletics, DC 14).


### `bey_14_act5`

> *Original `desc`:* Weimar archive, Archivus Sweelinck. He receives the proving vial and reads Yusuf's notes with the attention of a man who has received forty years of documents and knows immediately which ones matter. He uncorks the vial, passes it under his nose once, re-seals it. Then he looks at the four test procedures. 'This is a working instrument,' he says. 'Not a relic and not a curiosity.' He pauses. 'Classification matters here. If it goes in the relic section it will be reverenced and never used. If it goes in the material evidence section it can be tested against, but then every merchant who passes through will want a portion.' He looks at you.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck receives the proving vial and reads Yusuf's notes with the attention of a man who has received forty years of documents and knows at once which matter. He uncorks the vial, passes it once under his nose, and seals it again. Then he reads the four test procedures. 'This is a working instrument,' he says, 'not a relic and not a curiosity.' He pauses. 'Where it is filed matters. In the relic section it will be revered and never used. In material evidence it can be tested against, and every merchant who passes will want a portion.' He looks at you.

> *Revised `hint`:* Persuade Sweelinck where the vial belongs (CHA · Persuasion, DC 12).


### `bey_15_act1`

> *Revised `hint`:* Persuade Bartolomeo to part with what he copied (CHA · Persuasion, DC 13).

> *Original `failText`:* Bartolomeo sells it to a Venetian diplomatic agent for twelve ducats. You see it change hands on the Galata quay.

> *Revised `failText`:* Bartolomeo makes you wait on the Galata quay while a Venetian diplomatic agent offers him twelve ducats. Then he gives the transcription to you anyway, with the agent watching.


### `bey_15_act2`

> *Revised `hint`:* Show the clerk a transcription is not a claim (INT · History, DC 12).


### `bey_15_act3`

> *Revised `hint`:* Answer the friar's theological worry (INT · Religion, DC 12).


### `bey_15_act4`

> *Revised `hint`:* Get the pack out of the hold before the jettison (STR · Athletics, DC 13).


### `bey_15_act5`

> *Original `desc`:* Weimar archive, Sweelinck's intake desk. He reads the Khan's Seal Transcription alongside the Sultan's Commission, which he retrieves from the cedar section. Two great seals. One claims: In the name of God, the Compassionate, the Merciful — the Sultan's authority by divine right. The other: Deus in coelo, Chan super terram, ejus fortitudo — God in heaven, the Khan on earth, his strength; seal of the emperor of all the people of the world. Sweelinck looks up. 'No one has filed these together before.'

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the Khan's Seal Transcription beside the Sultan's Commission, which he fetches from the cedar section. Two great seals. One claims the Sultan's authority in the name of God, the Compassionate, the Merciful. The other reads Deus in coelo, Chan super terram, ejus fortitudo: God in heaven, the Khan on earth, his strength, seal of the emperor of all the people of the world. Sweelinck looks up. 'No one has filed these together before.'

> *Revised `hint`:* Persuade Sweelinck to file the two seals together (CHA · Persuasion, DC 12).


### `bey_16_act1`

> *Revised `hint`:* Identify the cup for the notary before the auction (INT · Investigation, DC 12).

> *Original `failText`:* The notary schedules the auction as planned. At auction, a Venetian curiosity dealer outbids you. The cup leaves Ragusa in a crate of oddities.

> *Revised `failText`:* The notary keeps the auction as planned, and you have to bid for the cup against a Venetian curiosity dealer. It costs you nine ducats instead of six.


### `bey_16_act2`

> *Revised `hint`:* Judge what the physician really needs from the cup (WIS · Insight, DC 12).


### `bey_16_act3`

> *Revised `hint`:* Ask Fatima for what her family remembers (CHA · Persuasion, DC 12).

> *Original `failText`:* Fatima nods and does not give you the family letter. She says she will keep it.

> *Revised `failText`:* Fatima nods and keeps the family letter. In the morning it is waiting at your lodging, sent on without a note.


### `bey_16_act4`

> *Original `desc`:* The road between Frankfurt and Erfurt, midwinter, two days from Weimar. A company of men-at-arms in the livery of a minor count has been following your party since the Thuringian gate. They are not bandits — they have a writ, apparently from a Cologne collector who believes the cup is a stolen relic from an Eastern monastery. The writ is false but it is a real writ with a real seal. They intend to take the pack. You engage the lead man-at-arms.

> *Revised `desc`:* On the road east from Cologne in midwinter, two days out, a company of men-at-arms in a minor count's livery has been following your party since the city gate. They are not bandits. They carry a writ, it seems from a Cologne collector who believes the cup is a relic stolen from an Eastern monastery. The writ is false, but it is a real writ with a real seal. They mean to take the pack, and their leader rides at you.

> *Revised `hint`:* Break past the men-at-arms with the pack (STR · Athletics, DC 14).


### `bey_16_act5`

> *Original `desc`:* Weimar archive, Archivus Sweelinck. He receives the skull cup. He holds it for a long time, turning it over. He reads Fatima's Family Letter. He reads the provenance notes. He sets it on the desk carefully. 'The archive has received administrative instruments. It has received calibration tools. It has received documents of sovereignty.' He pauses. 'This is a memorial.' He looks at you. 'The question is whether a memorial belongs in an archive. The question is whether what belongs in an archive is only what has institutional significance, or whether the archive can hold what is simply irreplaceable.'

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck receives the skull cup. He holds it a long time, turning it over, then reads Fatima's Family Letter and the provenance notes and sets the cup carefully on the desk. 'The archive has received administrative instruments. It has received calibration tools. It has received documents of sovereignty.' He pauses. 'This is a memorial.' He looks at you. 'The question is whether a memorial belongs in an archive at all, or whether an archive holds only what institutions need, and not what is simply irreplaceable.'

> *Revised `hint`:* Persuade Sweelinck that the archive can hold what is irreplaceable (CHA · Persuasion, DC 12).

> *Original `passText`:* Sweelinck is quiet for a long time. Then he writes: Memorial Object with Documentary Provenance: skull cup of Rybothe, fashioned by Dorje, son of Tenzin, c. 1340, in the tradition described by Mandeville in Chapter XXXIV; provenance chain complete from maker to archive through five hands across thirty years; filed not as curiosity but as primary memorial evidence of a specific human practice at the edge of the documented world; Dorje had no archive; this archive holds what he could not. He looks up. 'The archive can hold what is irreplaceable.' He closes the ledger. It is the last entry of the year. You receive the Rybothe Memorial Archive Record — BEY Complete.

> *Revised `passText`:* Sweelinck is quiet a long time. Then he writes: Memorial Object with Documentary Provenance: skull cup of Rybothe, fashioned by Dorje, son of Tenzin, c. 1340, in the tradition described by Mandeville in Chapter XXXIV; provenance chain complete from maker to archive through five hands across thirty years; filed not as curiosity but as primary memorial evidence of a specific human practice at the edge of the documented world; Dorje had no archive; this archive holds what he could not. He looks up. 'The archive can hold what is irreplaceable.' He closes the ledger on the last entry of the year. You receive the Rybothe Memorial Archive Record.


### `bey_c1a1`

> *Revised `hint`:* Show Brother Gilles you know what the stopping means (WIS · Insight, DC 12).


### `bey_c1a2`

> *Revised `hint`:* Persuade Jakob that the original comes before the copy (CHA · Persuasion, DC 12).


### `bey_c1a3`

> *Original `desc`:* The Ardennes road junction. Two Dominican escort riders are waiting with orders to return the manuscript to Saint-Laurent for chapter assessment. They have canonical authority over materials in a monastery under their supervision — but the manuscript is already in private transit. They believe their authority is clear. It isn't quite. Move into the hedgerow verge to negate their mounted advantage.

> *Revised `desc`:* At the Ardennes road junction two Dominican escort riders are waiting, with orders to take the manuscript back to Saint-Laurent for the chapter to assess. They have canonical authority over what is held in a monastery they supervise, but the manuscript is already in private transit. They believe their authority is clear. It is not quite. The hedgerow verge beside the road is no place for a horse.

> *Revised `hint`:* Read the ground and take the hedgerow verge against the riders (WIS · Survival, DC 10).


### `bey_c1a4`

> *Revised `hint`:* Answer the abbot's hospitality claim on its own terms (CHA · Persuasion, DC 13).


### `bey_c1a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck compares the Liège Manuscript to the standard Mandeville text. He reads the Malabar coast conclusion — the note that refuses to fill the gap with invention. He asks: is this a draft toward the embellished version, or is this the completed work the author intended before someone added two hundred pages of wonders?

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck compares the Liège Manuscript with the standard text of Mandeville. He reads the ending at the Malabar coast, the note that refuses to fill the gap with invention. He asks: is this a draft toward the embellished version, or the finished work the author meant before someone added two hundred pages of wonders?

> *Revised `hint`:* Tell Sweelinck whether it is a draft or the finished work (INT · History, DC 12).


### `bey_c2a1`

> *Revised `hint`:* Understand why the box must not be described (WIS · Insight, DC 12).


### `bey_c2a2`

> *Revised `hint`:* Persuade Fra Lorenzo the archive is the right assessor (CHA · Persuasion, DC 13).

> *Original `failText`:* He exercises the assessment hold. Two hours fabricating documentation with Benedetto's commercial seal. Ibrim's intermediary reaches the factor house during the delay. Fra Lorenzo accepts the documentation.

> *Revised `failText`:* He applies the assessment hold. You spend two hours drawing up documentation under Benedetto's commercial seal, and Ibrim's intermediary reaches the factor house while you do. Fra Lorenzo accepts the papers.


### `bey_c2a3`

> *Revised `hint`:* See what the Grand Prior's escort would really be (WIS · Insight, DC 13).

> *Original `passText`:* Name the confiscation structure directly: if Fra Gervais wants to ensure safe passage, he can write a letter of escort without any prior examination. He considers. He writes the letter, addressed to the Archivus, describing the box without examining it. 'Then I have given you what I can give without knowing what you have.'

> *Revised `passText`:* You name it plainly: if Fra Gervais wants the box to travel safely, he can write a letter of escort without examining it first. He considers. He writes the letter, addressed to the Archivus, describing the box without opening it. 'Then I have given you what I can give without knowing what you have.'


### `bey_c2a4`

> *Revised `hint`:* Show Ibrim what the archive's filing prevents (CHA · Persuasion, DC 12).


### `bey_c2a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck reads Arabic slowly, with white cotton gloves. He reads the honorific title sequence. He reads the commission text. He finds the name: 'Ibn al-Mandafiyl, al-Faras al-Inglizi.' He cross-references Chapter XI of Mandeville's Travels. He asks: which Sultan's seal?

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the Arabic slowly, in white cotton gloves: the sequence of honorific titles, then the commission. He finds the name, 'Ibn al-Mandafiyl, al-Faras al-Inglizi', and checks it against Chapter XI of Mandeville's Travels. He asks you which Sultan's seal it is.

> *Revised `hint`:* Identify the Sultan from the honorifics (INT · History, DC 12).

100
## Appendix AG — thirty-ninth pass, Mandeville `bey_c3`–`bey_c7`

Every changed field, original then revised. A `hint` had no original.

### `bey_c3a1`

> *Original `desc`:* Friuli, a Franciscan monastery near Pordenone. A copy of Friar Odoric's Relatio has 73 marginal annotations in a second hand — each citing the specific Mandeville chapter where Odoric's passage was borrowed. Someone spent weeks with both texts measuring every transfer. Four citations reference a Mandeville version no longer in circulation. The annotator had access to a text that has since been revised.

> *Revised `desc`:* In Venice, Brother Luca shows you a copy of Friar Odoric's Relatio brought down from a Franciscan house near Pordenone. Its margins carry seventy-three notes in a second hand, each naming the Mandeville chapter that borrowed Odoric's passage. Someone spent weeks with both texts open, measuring every transfer. Four of the notes cite a Mandeville text that no longer circulates; the annotator worked from a version since revised.

> *Revised `hint`:* Count and sort what the annotator measured (INT · Investigation, DC 11).

> *Original `passText`:* 73 notes. 67 with Mandeville chapter citations. 4 referencing an earlier edition. Brother Luca looks at the count. 'I knew it was thorough. I didn't know it was that thorough.'

> *Revised `passText`:* You count seventy-three notes. Sixty-seven cite a Mandeville chapter, and four point to an earlier edition. Brother Luca looks at the tally. 'I knew it was thorough. I did not know it was that thorough.'

> *Original `failText`:* Systematic and comprehensive; the full pattern only partially quantified. The 4 early-edition references noted as anomalous.

> *Revised `failText`:* The pattern is plain, but you lose count halfway through the second gathering. You note the four early-edition references as odd and leave the full tally for Weimar.


### `bey_c3a2`

> *Original `desc`:* Venice, near San Polo. Manuscript dealer Ser Giacomo Fabriano wants to publish a parallel-column comparison edition — Odoric, Mandeville, and the annotations side by side. Venice can print three hundred copies; Germany can't. He is right about printing; he is wrong that the copy has the same evidentiary value as the original at a verifiable location.

> *Revised `desc`:* Near San Polo, the manuscript dealer Ser Giacomo Fabriano wants to print a comparison edition: Odoric, Mandeville and the annotations in parallel columns. Venice can print three hundred copies and Germany cannot. He is right about printing. He is wrong that a copy carries the weight of the original kept where anyone can check it.

> *Revised `hint`:* Persuade Fabriano that the original's home makes his edition (CHA · Persuasion, DC 12).

> *Original `passText`:* The archive citation on the title page gives the edition permanent scholarly standing; the original at Weimar becomes the foundation text. Fabriano considers. 'The citation would go on the title page. That works.' He writes himself a note. 'I'll apply for copying access through proper channels.'

> *Revised `passText`:* You put it to him plainly: an archive citation on his title page gives the edition standing, and the original at Weimar becomes its foundation text. Fabriano considers. 'The citation goes on the title page. That works.' He writes himself a note. 'I will apply for copying access through the proper channels.'

> *Original `failText`:* He argues briefly about printing as preservation, then lets you go.

> *Revised `failText`:* He argues for a while that printing is preservation, then lets you go.


### `bey_c3a3`

> *Original `desc`:* Regensburg, Dominican house library. Brother Konrad has been working on a Mandeville refutation and wants the annotations as evidence for deliberate deception — borrowing without attribution proves fraud. He has the legal argument partly right and the historical practice completely wrong.

> *Revised `desc`:* In the Dominican house library at Regensburg, Brother Konrad is writing a refutation of Mandeville. He wants the annotations as proof of deliberate deception: borrowing without credit, he says, is fraud. He has the legal point half right and the practice of the age entirely wrong.

> *Revised `hint`:* Set the borrowing beside how books were made in its day (INT · History, DC 12).

> *Original `passText`:* Compilation without attribution was standard 14th-century practice — cite Vincent of Beauvais, Albert of Cologne, the Mappae Mundi makers. The annotations prove method, not fraud. Brother Konrad: 'The Beauvais comparison is sound. I was going to call it fraud. It's not fraud. It's practice.' He steps back.

> *Revised `passText`:* You name the compilers who worked the same way, Vincent of Beauvais and the makers of the great world maps. The annotations prove a method, not a fraud. Brother Konrad thinks it over. 'The Beauvais comparison is sound. I was going to call it fraud. It is not fraud. It is practice.' He steps back.

> *Original `failText`:* 48-hour scholarly access granted. He reads and revises his framing anyway. It releases.

> *Revised `failText`:* He holds the volume for two days of scholarly reading. In the end he revises his framing on his own and gives it back.


### `bey_c3a4`

> *Original `desc`:* A crossroads tavern west of Regensburg. Two men block the room's exit — following since Venice. One has a book-clasp tool; the other carries a letter in his coat. Fabriano decided the original was worth more than a printing arrangement.

> *Revised `desc`:* At a crossroads tavern west of Regensburg, two men who have followed you since Venice stand between you and the door. One carries a book-clasp tool; the other has a letter folded in his coat. Fabriano has decided the original is worth more than a printing arrangement.

> *Revised `hint`:* Hold the door against Fabriano's men (STR · Athletics, DC 12).

> *Original `passText`:* Both down or fled. The employment letter identifies Fabriano. It goes into the provenance file.

> *Revised `passText`:* One goes down and the other runs. The letter in the fallen man's coat is a hiring letter in Fabriano's name, and it goes into the provenance file.

> *Original `failText`:* They get the satchel. Recover in the stable when one more is down. The employment letter still identifies Fabriano.

> *Revised `failText`:* They get the satchel out to the stable before you catch the second man there. You take it back, along with the hiring letter in Fabriano's name.


### `bey_c3a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck reads through the annotations. 'The annotator is not criticizing Mandeville. He is documenting a tradition. He may have been Mandeville's source. Or his editor. Or both.' He looks at the four citations referencing the earlier edition.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads through the annotations. 'The annotator is not attacking Mandeville. He is documenting a tradition. He may have been Mandeville's source, or his editor, or both.' He turns to the four notes that cite the earlier edition.

> *Revised `hint`:* Tell Sweelinck what the four early citations are evidence of (INT · History, DC 11).

> *Original `passText`:* The 4 early-edition citations mean the annotator worked from a Mandeville text that predates all current versions — the Odoric volume is also a witness to a now-lost variant. Sweelinck writes: 'Compilation Source Records — Comparative Annotations. The method is the document. The 4 early-edition citations are a separate finding: evidence of a Mandeville recension that has since been revised. File accordingly.'

> *Revised `passText`:* You show him what the four notes mean: the annotator worked from a Mandeville older than every version now known, so the Odoric volume is also a witness to a lost text. Sweelinck writes: Compilation Source Records, Comparative Annotations. The method is the document. The four early-edition citations are a separate finding, evidence of a Mandeville recension since revised.

> *Original `failText`:* Filed under Odoric source records with Mandeville notation; early-edition citations noted but not developed.

> *Revised `failText`:* Sweelinck files it under Odoric source records with a Mandeville note. The early-edition citations are recorded but not followed up.


### `bey_c4a1`

> *Original `desc`:* Mainz, Cathedral Chapter Archive. Herr Dietrich Schreiber found a letter behind a false shelf panel during chapter house repairs twenty years ago. Fine vellum, formal diplomatic Latin, wax seal. Purportedly from Prester John to a European emperor. 'The letter is real,' Dietrich says. 'I know what real looks like. Whether the man who wrote it is real is a different question.'

> *Revised `desc`:* In the cathedral chapter archive at Mainz, Herr Dietrich Schreiber shows you a letter he found behind a false shelf panel during repairs twenty years ago: fine vellum, formal diplomatic Latin, a wax seal. It claims to come from Prester John to a European emperor. 'The letter is real,' Dietrich says. 'I know what real looks like. Whether the man who wrote it was real is another question.'

> *Revised `hint`:* Date the letter by the form of its parts (INT · History, DC 12).

> *Original `passText`:* The diplomatic structure — intitulatio, arenga, dispositio, corroboratio — all match the papal chancellery style of the 1160s-1180s. Dietrich: 'I knew what era it was. I wanted to know if you knew.'

> *Revised `passText`:* You take it apart clause by clause: the style of address, the preamble, the grants, the sealing clause. All of it matches the papal chancery of the 1160s to 1180s. Dietrich nods. 'I knew the era. I wanted to know if you did.'

> *Original `failText`:* Consistent with the claimed period; dating confirmed but diplomatic analysis incomplete. Enough to proceed.

> *Revised `failText`:* You can place it in the claimed period, but not much more. It is enough to go on.


### `bey_c4a2`

> *Original `desc`:* Two men from the Archbishop's household wait at the chapter house gate. A claim about Prester John's territories — a Christian king covering lands east of Persia — bears on current papal policy toward the Mongols, the Ethiopians, and Ottoman expansion. The Archbishop wants the letter retained as a political instrument. If persuasion fails, they enforce.

> *Revised `desc`:* Two officers of the Archbishop's household wait at the chapter house gate. The letter's claim, a Christian king ruling lands east of Persia, bears on what the Church says now about the Mongols and the Ethiopians. The Archbishop wants it kept here as a political instrument, and his officers have guards behind them.

> *Revised `hint`:* Persuade the officers a neutral archive serves the Archbishop better (CHA · Persuasion, DC 13).

> *Original `passText`:* Weimar's intake will explicitly note the disputed claims and decline to adjudicate — a neutral archive removes the letter from political instrumentalization more effectively than retention in a chapter archive. 'I will report that the destination explicitly disclaims adjudication of the letter's claims.' He steps aside.

> *Revised `passText`:* You explain that Weimar's intake will record the disputed claims and decline to judge them, which takes the letter out of anyone's politics more surely than a chapter archive can. The senior officer weighs it. 'I will report that the archive disclaims any judgement on what the letter says.' He steps aside.

> *Original `failText`:* He insists on retention. Two household guards enforce. They stop when the legal argument is clearly made.

> *Revised `failText`:* He insists on keeping it, and two household guards bar the way. You hold them off long enough to make the legal case again, and this time they stand down.


### `bey_c4a3`

> *Original `desc`:* Regensburg intake office. Fra Bernardo di Brescia has been waiting two days. His counter-claim: the letter is a forgery produced at the papal court in the 1160s to pressure Emperor Manuel Comnenus; the scholarly consensus since the 1240s holds it is fraudulent; a forged letter should be destroyed as a harmful deception. He is right about the consensus and wrong about what follows from it.

> *Revised `desc`:* At the Regensburg intake office Fra Bernardo di Brescia has been waiting two days. He says the letter is a forgery made at the papal court in the 1160s to pressure the Byzantine emperor Manuel, that learned men have called it false for over a century, and that a forged letter should be destroyed as a harmful deception. He is right about the verdict and wrong about what follows from it.

> *Revised `hint`:* Separate a letter false in its claims from a false document (INT · History, DC 12).

> *Original `passText`:* A letter about a nonexistent king is a different category of document — it is the original of itself; the archive receives it as a genuine 12th-century political document whose author and intended effect are matters of ongoing debate. Fra Bernardo: 'You are distinguishing between the letter being false about Prester John and the letter being false as a historical document.' He nods. 'Those are different things.' He steps back.

> *Revised `passText`:* You put it to him: a letter about a king who never lived is still the original of itself, a genuine twelfth-century political document whose author and purpose are open questions. Fra Bernardo is quiet a moment. 'You are saying it may be false about Prester John and still true as a document of its time.' He nods. 'Those are different things.' He steps back.

> *Original `failText`:* He files an authenticity challenge notation; senior review required; Sweelinck clears it in two hours.

> *Revised `failText`:* He enters a formal challenge to its authenticity, which needs a senior review. You wait two hours while Sweelinck's clerk clears it by letter.


### `bey_c4a4`

> *Original `desc`:* A Lithuanian fur trader named Mikolas walks alongside for a mile west of Regensburg, persistent and non-threatening. He has heard of Prester John from Vilnius merchants and wants to know what the letter says. He will not stop asking.

> *Revised `desc`:* On the forest road west of Regensburg a Lithuanian fur trader named Mikolas falls in beside you for a mile. He is friendly and will not be put off. He has heard of Prester John from merchants in Vilnius and wants to know what the letter says.

> *Revised `hint`:* Tell Mikolas what the letter says without vouching for it (CHA · Persuasion, DC 11).

> *Original `passText`:* Describe what the letter actually says — 72 kings, rivers of jewels, no snakes, no poor — as a 12th-century political document, without confirming or denying Prester John's existence. 'That is not a real place.' A pause. 'But that is a real letter.' He peels off at the next road junction, satisfied.

> *Revised `passText`:* You tell him what it says, seventy-two kings, rivers of jewels, no snakes and no poor, and that it is a twelfth-century political letter, without saying whether its king ever lived. Mikolas thinks about it. 'That is not a real place.' A pause. 'But that is a real letter.' He turns off at the next junction, satisfied.

> *Original `failText`:* Two hours of questions at a wayside inn. He asks good questions. He concludes the same thing eventually.

> *Revised `failText`:* He talks you into two hours at a wayside inn. His questions are good ones, and he reaches the same conclusion in the end.


### `bey_c4a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck reads the letter twice. Sets it down. 'Who wrote it?' And: 'Prester John?' He has his pen ready but no category written. The document is real. Its subject's existence is not adjudicated here.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the letter twice and sets it down. 'Who wrote it?' he asks, and then, 'And Prester John?' His pen is ready but he has written no category. The document is real. Whether its subject existed is not for this archive to decide.

> *Revised `hint`:* Tell Sweelinck what the letter is evidence of (INT · History, DC 11).

> *Original `passText`:* The letter is primary evidence for 12th-century political imagination — whoever wrote it recorded what a significant actor believed would be credible to a Byzantine emperor; that is evidence about the 1160s, not about Prester John. Sweelinck writes: 'Epistolary Records — Documents of Uncertain Attribution and Contested Referent. Its claims are not adjudicated here.' He looks at the seal. 'File it next to the Mandeville chapter. They were in correspondence about the same man.'

> *Revised `passText`:* You tell him the letter is evidence of what someone in the 1160s believed a Byzantine emperor would find credible: proof about its century, not about Prester John. Sweelinck writes: Epistolary Records, Documents of Uncertain Attribution and Contested Subject; its claims are not judged here. He looks at the seal. 'File it beside the Mandeville chapter. They were writing about the same man.'

> *Original `failText`:* Filed under Prester John correspondence, disputed authenticity. Accurate but without the methodological framing.

> *Revised `failText`:* He files it under Prester John correspondence, authenticity disputed. It is accurate, without the reasoning behind it.


### `bey_c5a1`

> *Original `desc`:* Caffa, Genoese colony record house. Notaio Francesco da Rapallo found a marginal note in a 1332 trade ledger while auditing wool prices: cotton wool is produced by a shrub, not cut from lamb-shaped vegetables; Tatar merchant Orkhon Tegshi confirms this; see folio 23. The Vegetable Lamb of Tartary — endorsed by Mandeville in 1357 — was disproved by a trade invoice. 'It's a footnote to an inventory. But it's the first time anyone wrote it down in a way that isn't disputable.'

> *Revised `desc`:* In the Genoese record house at Caffa, Notaio Francesco da Rapallo shows you a margin note he found in a 1332 trade ledger while auditing wool prices: cotton wool comes from a shrub, not from lambs grown on plants; the Tatar merchant Orkhon Tegshi confirms it; see folio 23. Mandeville told the tale of the Vegetable Lamb as fact, and here it is undone by an invoice. 'It is a footnote to an inventory,' Rapallo says. 'But it is the first time anyone wrote it down in a way no one can dispute.'

> *Revised `hint`:* Find folio 23 and read its date (INT · Investigation, DC 12).

> *Original `passText`:* Folio 23: Orkhon Tegshi's sworn deposition, dated 1335. Cotton is a standard crop, harvested by hand. No lamb has ever grown from a melon. Orkhon was debunking the wonder at its source twenty-two years before Mandeville repeated it as fact.

> *Revised `passText`:* Folio 23 holds Orkhon Tegshi's sworn statement, dated 1335. Cotton is an ordinary crop, picked by hand, and no lamb ever grew from a gourd. He was refuting the wonder at its source twenty-two years before Mandeville repeated it.

> *Original `failText`:* The deposition is found; the dating is partially legible. The temporal precedence is likely but not confirmed.

> *Revised `failText`:* You find the statement, but the date is half rubbed away. It is very likely earlier than Mandeville, though you cannot yet prove it.


### `bey_c5a2`

> *Original `desc`:* Caffa harbor loading area. Notary-general Ser Benedetto Savona has decided the ledger is colony property requiring a formal release order from Genoa — six months by sea. He is procedurally correct and not hostile. He has logged the request. If persuasion fails, he calls guards.

> *Revised `desc`:* At the Caffa harbour the notary-general, Ser Benedetto Savona, has ruled that the ledger is colony property and needs a release order from Genoa, six months away by sea. He is correct on procedure and not unfriendly. He has logged your request, and the colony guards are within call.

> *Revised `hint`:* Find the charter clause that releases the ledger (CHA · Persuasion, DC 12).

> *Original `passText`:* The colony's operating charter has a 25-year threshold for historical archive material. The ledger is 30 years old — covered by scholarly transfer protocols, not colony-property restrictions. 'The 25-year threshold applies.' He writes the transfer notation.

> *Revised `passText`:* You point him to the colony charter: archive material older than twenty-five years passes under the scholarly transfer rules, not the property rules, and the ledger is older than thirty. He reads the clause. 'The twenty-five-year rule applies.' He writes the transfer note.

> *Original `failText`:* He insists on Genoa release procedure. Two colony guards enforce. They stop when the legal argument is clearly made.

> *Revised `failText`:* He holds to the Genoa procedure and calls two guards. You keep them off the ledger long enough to show him the charter, and he waves them back.


### `bey_c5a3`

> *Original `desc`:* Constantinople, Genoese quarter records house. Ser Martino di Carmona has received a notice from Caffa for 'a bound ledger, commercial accounts, Caffa, 1332-37.' Your documentation describes 'a historical archive transfer, pre-25-year material, scholarly access protocol.' These are different categories.

> *Revised `desc`:* In the Genoese records house at Galata, Ser Martino di Carmona has a notice from Caffa asking him to hold 'a bound ledger, commercial accounts, Caffa, 1332-37'. Your papers describe a historical archive transfer of material past the twenty-five-year line. They are not the same category.

> *Revised `hint`:* Show Ser Martino the notice and the papers describe different things (CHA · Persuasion, DC 12).

> *Original `passText`:* The Caffa notice covers commercial accounts; the transfer documentation covers historical archive material; the categories don't match. Ser Martino: 'I'll notify Caffa that the requested material was not present here.' He logs the non-match.

> *Revised `passText`:* You lay the two descriptions side by side: commercial accounts on one, historical archive material on the other. Ser Martino reads them twice. 'Then I will tell Caffa that what they asked for is not here.' He logs the mismatch.

> *Original `failText`:* He holds the ledger for Caffa verification. Ten days. Caffa confirms the transfer. Ledger released.

> *Revised `failText`:* He holds the ledger while he writes to Caffa. Ten days later Caffa confirms the transfer, and he releases it.


### `bey_c5a4`

> *Original `desc`:* The Drava river road is flooded. The only passable route goes through a mountain monastery whose abbot charges a crossing fee in the form of something interesting from the East. He has been here since 1341 and finds intellectual isolation more tiring than he admits.

> *Revised `desc`:* The Drava river road is flooded. The only way through is past a mountain monastery whose abbot takes his crossing toll in news from the East. He has been there since 1341, and the isolation tires him more than he admits.

> *Revised `hint`:* Pay the abbot's toll with the story of the cotton lamb (INT · Nature, DC 11).

> *Original `passText`:* Describe the cotton-lamb debunking: what the Vegetable Lamb is supposed to look like, what Orkhon said about cotton plants, the 22-year gap between the deposition and Mandeville's wonder. The abbot laughs. 'God's most effective arguments are made by people who didn't know they were making them.' He leads the way along the mule track.

> *Revised `passText`:* You tell him the whole thing: what the Vegetable Lamb is supposed to look like, what Orkhon said about cotton bushes, and the twenty-two years between the statement and Mandeville's wonder. The abbot laughs. 'God's best arguments are made by people who never knew they were arguing.' He leads you along the mule track himself.

> *Original `failText`:* Two engaging hours about dog-headed men and diamond valleys. The track clears.

> *Revised `failText`:* He keeps you two pleasant hours on dog-headed men and valleys of diamonds before the track is clear.


### `bey_c5a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck reads the margin note. Reads it again. 'He was auditing wool prices. Not thinking about wonders. Thinking about whether he had paid the right amount for cotton. And then he wrote the correct sentence.'

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the margin note, then reads it again. 'He was auditing wool prices. Not thinking about wonders. Thinking about whether he had paid the right amount for cotton. And then he wrote the correct sentence.'

> *Revised `hint`:* Tell Sweelinck why an accountant is the best witness (INT · Investigation, DC 11).

> *Original `passText`:* The note's authority is its indifference: an accountant checking an invoice had no reason to argue about wonders and every reason to record correct trade information; this predates all known natural-historical treatments of the Vegetable Lamb. Sweelinck writes: 'Commercial Records — Inadvertent Natural Philosophy. He was an accountant who needed to record why the wool-price calculation differed. The debunking is a byproduct of doing his job. That makes it the most reliable record in this building on this question.'

> *Revised `passText`:* You tell him the note's authority is its indifference: a man checking an invoice had no stake in wonders and every reason to get the trade right, and his note is older than any learned treatment of the Vegetable Lamb. Sweelinck writes: Commercial Records, Natural Philosophy by Accident. He needed to record why the wool price differed; the refutation is a by-product of doing his job, which makes it the most reliable record in this building on the question.

> *Original `failText`:* Filed under trade records; margin note noted as historically relevant.

> *Revised `failText`:* He files it under trade records, with the margin note marked as of historical interest.


### `bey_c6a1`

> *Original `desc`:* Strasbourg, Dominican library. Brother Heinrich has been reading the original Boldensele manuscript and Mandeville in parallel since 1360, recognizing every borrowed passage. But no copy preserves the margin note at the Jerusalem chapter — in Boldensele's own hand: 'I heard from a Saracen custodian who said: it is the property of this temple that all who enter are faithful while they are within.' Not in any copy. Not one.

> *Revised `desc`:* In the Dominican library at Strasbourg, Brother Heinrich has been reading Wilhelm of Boldensele's own manuscript beside Mandeville since 1360, and he knows every passage Mandeville took. But one thing no copy kept: a margin note at the Jerusalem chapter in Boldensele's hand. He heard from a Saracen keeper that whoever enters the Temple is faithful while inside. It is in no copy at all.

> *Revised `hint`:* Read the hand of the margin note (INT · Investigation, DC 11).

> *Original `passText`:* The margin note is in a smaller, faster hand than the main text — written during the visit, not added in composition. This sentence never left Jerusalem on any other parchment.

> *Revised `passText`:* The note is in a smaller, quicker hand than the text: written during the visit, not added at the desk. That sentence never left Jerusalem on any other parchment.

> *Original `failText`:* Original to the manuscript; visit-time timing probable but not confirmed.

> *Revised `failText`:* The note is certainly original to the manuscript. Whether it was written on the visit, you cannot quite tell.


### `bey_c6a2`

> *Original `desc`:* Scriptorium owner Meister Hans Waldmann has a Basel buyer who wants Boldensele with original marginalia. He wants to produce a copy of the original with the margins intact.

> *Revised `desc`:* Meister Hans Waldmann, who keeps a scriptorium in Strasbourg, has a buyer in Basel who wants Boldensele with the original margins. He wants to make a copy of the original, margins and all, before it leaves.

> *Revised `hint`:* Persuade Waldmann his buyer wants the content, not the object (CHA · Persuasion, DC 12).

> *Original `passText`:* Offer first rights to the certified margin transcription once the original is accessioned at Weimar; the Basel buyer wants content, not the object; a Weimar-certified transcription is that content. 'First rights to the margin transcription. Send the certification to my Basel contact.' He writes himself a note.

> *Revised `passText`:* You offer him first rights to a certified transcription of the margins once Weimar has the original. His buyer wants the words, and a certified transcription is the words. Waldmann agrees. 'First rights to the margins. Send the certificate to my man in Basel.' He writes himself a note.

> *Original `failText`:* He argues briefly and concedes without pursuit.

> *Revised `failText`:* He argues for a while, then lets it go.


### `bey_c6a3`

> *Original `desc`:* Toll-lord Herr Bernhard Kempf at a Rhine tributary ford east of Strasbourg. He has a Frankfurt buyer who collects French travel manuscripts and asks what's in the satchel. His follow-up question about the Regensburg route, if answered carelessly, identifies an ambush ahead.

> *Revised `desc`:* At a ford on a Rhine tributary east of Strasbourg, the toll-lord Herr Bernhard Kempf asks what is in your satchel. He has a buyer in Frankfurt who collects French travel books. His next question is about which road you mean to take to Regensburg.

> *Revised `hint`:* Hear what the toll-lord is really asking (WIS · Insight, DC 11).

> *Original `passText`:* Bernhard's Frankfurt buyer is the same network as Waldmann's Basel buyer. Offer the archive intake address for copying access requests — Bernhard is satisfied with the information. 'I'll tell him the archive has it. He'll apply.' He doesn't seem disappointed — he has his information.

> *Revised `passText`:* You see that his Frankfurt buyer and Waldmann's Basel buyer are the same network. You give him the archive's intake address for copying requests and nothing about your road. Bernhard is content. 'I will tell him the archive has it. He will apply.' He does not seem disappointed; he has what he came for.

> *Original `failText`:* His follow-up question identifies an ambush on the Regensburg route. Take the alternate road. Add half a day.

> *Revised `failText`:* You answer his road question before you see what it is for. Someone will be waiting on the Regensburg road, so you take the long way round and lose half a day.


### `bey_c6a4`

> *Original `desc`:* A roadside inn south of Regensburg. Ser Gualterio di Fano's representative has a fair-market-value letter open on the table and two companions outside. They are book-trade men, not professionals. The manuscript goes to the archive.

> *Revised `desc`:* At a roadside inn south of Regensburg, Ser Gualterio di Fano's man sits with a letter valuing the manuscript laid open on the table, and two companions wait in the yard. They are book traders, not fighters. The manuscript is going to the archive.

> *Revised `hint`:* See off the companions in the yard (STR · Athletics, DC 12).

> *Original `passText`:* The representative closes the letter. 'The archive is the right place. I'll tell Ser Gualterio he can apply for access.' He leaves first.

> *Revised `passText`:* The two in the yard think better of it. Their man closes his letter. 'The archive is the right place. I will tell Ser Gualterio he can apply for access.' He leaves first.

> *Original `failText`:* They pursue briefly and give up outside.

> *Revised `failText`:* They come after you down the road for a while, and give up outside the town.


### `bey_c6a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck reads the margin note three times. 'He heard this from a Saracen custodian. The Temple makes everyone faithful who enters. No copy has this. Not one.' Boldensele was primary travel evidence before Mandeville used him. After Mandeville, he was only the source used. The archive can restore his priority.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the margin note three times. 'He heard it from a Saracen keeper. The Temple makes everyone who enters faithful. No copy has this.' Before Mandeville, Boldensele was a first-hand witness. After Mandeville, he became only a source that was used.

> *Revised `hint`:* Tell Sweelinck what the original gives back to Boldensele (INT · History, DC 12).

> *Original `passText`:* Receiving the original restores the author to the tradition that obscured him — not recovering something lost, but assigning priority. The margin note is its own primary source. Sweelinck writes: 'Manuscript Source Records — Pre-Derivative Originals. The original restores the author to the tradition that obscured him.'

> *Revised `passText`:* You tell him that taking in the original restores its author to the tradition that buried him: not recovering something lost, but setting priority right, and the margin note is a primary source of its own. Sweelinck writes: Manuscript Source Records, Originals Before Their Derivatives. The original restores its author to the tradition that obscured him.

> *Original `failText`:* Filed under Boldensele's Travels, original, with Mandeville derivative notation. Margins preserved.

> *Revised `failText`:* He files it under Boldensele's travels, original, with a note on the Mandeville derivative. The margins are preserved.


### `bey_c7a1`

> *Original `desc`:* Augsburg, Benedictine abbey scriptorium. Brother Christoph found an extra chapter while preparing a new Mandeville copy — appearing between the Jerusalem and Egypt sections, not in any of his three comparison copies. The chapter: a conversation with Jewish scholar Shimon ben Elazar, who explains that the four rivers of Genesis have been mapped by the rabbinical tradition — each corresponding to an overland route east. Mandeville concludes: 'the wise men of the Jews have mapped the ways I describe in this book, and have done so for longer than there have been Christian travelers to report them.'

> *Revised `desc`:* In the Benedictine scriptorium at Augsburg, Brother Christoph found an extra chapter while preparing a new copy of Mandeville. It sits between Jerusalem and Egypt and is in none of his three comparison copies. In it Mandeville talks with the Jewish scholar Shimon ben Elazar, who tells him the rabbis long ago mapped the four rivers of Genesis as four overland roads east. Mandeville ends by granting that the Jewish sages charted the ways his book describes before any Christian traveller came back to tell of them.

> *Revised `hint`:* Read how the extra chapter was written (INT · Investigation, DC 12).

> *Original `passText`:* The chapter uses Hebrew loanwords in transliteration and an Augustinian 'Paradise' form the rest of the text avoids — composed with a different source, drafted separately. Brother Christoph: 'Someone removed it. Someone deliberate.'

> *Revised `passText`:* The chapter uses Hebrew words in Latin letters and a form of 'Paradise' the rest of the book avoids. It was written from a different source and drafted on its own. Brother Christoph looks up. 'Someone took it out. Someone who meant to.'

> *Original `failText`:* Original to this manuscript; compositional details incomplete. The chapter is clearly authentic to this copy.

> *Revised `failText`:* It is plainly original to this copy, but how it was composed you cannot fully work out.


### `bey_c7a2`

> *Original `desc`:* Augsburg, abbey gate, Prior's receiving office. Father Ulrich has been told about the extra chapter. His concern: a Christian traveler acknowledging that Jewish scholars mapped Paradise longer than Christians have traveled there is theologically delicate. He requests review before the manuscript travels. He does not order suppression. The review he wants is precisely what the Weimar archive provides.

> *Revised `desc`:* At the abbey gate, in the Prior's receiving room, Father Ulrich has heard about the extra chapter. A Christian traveller granting that Jewish scholars mapped the way to Paradise before Christians travelled it is a delicate matter, and he asks for a review before the manuscript leaves. He does not order it suppressed. The review he wants is what Weimar does.

> *Revised `hint`:* Show Father Ulrich that the archive is the review he wants (CHA · Persuasion, DC 13).

> *Original `passText`:* The Weimar intake process is the review he is requesting: Sweelinck will document the chapter's content and theological implications; retaining the manuscript leaves the chapter unexamined and unaddressed. Father Ulrich writes a release letter. 'If there is a theological problem, the archive's record will be the evidence.'

> *Revised `passText`:* You explain that Weimar's intake will record the chapter and what it implies, while keeping the book here leaves the chapter unexamined. Father Ulrich writes a release letter. 'If there is a theological problem, the archive's record will be the evidence.'

> *Original `failText`:* He calls the abbot; a senior theologian reviews for four days; the chapter is unusual but not heretical; the manuscript releases with the theologian's notation.

> *Revised `failText`:* He refers it to the abbot, and a senior theologian spends four days on it. The chapter is unusual but not heretical, and the manuscript leaves with his note.


### `bey_c7a3`

> *Original `desc`:* Regensburg. Dominican inquisitor Frater Johannes Eckhard received a report from Augsburg. His concern is specific: a travel narrative acknowledging Jewish geographic priority over the Eastern routes is potentially subversive to active conversion missions in the East. He wants to examine the chapter before it leaves the diocese.

> *Revised `desc`:* At Regensburg the Dominican inquisitor Frater Johannes Eckhard has had word from Augsburg. His worry is precise: a travel book granting the Jews first knowledge of the eastern roads could undercut the missions working for conversions in the East. He wants to examine the chapter before it leaves the diocese.

> *Revised `hint`:* Persuade Eckhard to enter his concern in the record (CHA · Persuasion, DC 13).

> *Original `passText`:* A traveler's memoir is not a theological instrument; the archive files it as a record of a conversation, not a doctrinal position; he can submit a formal observation to the intake file. 'I will submit a formal observation to the archive.' He steps back. 'The record will reflect my concern.' He sounds satisfied.

> *Revised `passText`:* You tell him a traveller's memoir is not doctrine; the archive files it as the record of a conversation, and he may add a formal observation to the intake file. He considers. 'I will submit an observation to the archive. The record will show my concern.' He steps back, and he sounds content.

> *Original `failText`:* He exercises inquisitorial authority for a 24-hour examination; his three-paragraph note is precise and interesting; the manuscript releases with his note in the intake file.

> *Revised `failText`:* He uses his authority to keep it for a day's examination. His three paragraphs are exact and worth reading, and the manuscript goes on with his note in the intake file.


### `bey_c7a4`

> *Original `desc`:* Road north of Regensburg, evening. An eighty-year-old Benedictine copyist sits on a milestone waiting. He copied the extra chapter thirty years ago from an earlier copy — he has notes: the abbey, the librarian who showed it to him, the date. 'I didn't invent it. I copied it faithfully.' He wants his provenance documentation to accompany the manuscript.

> *Revised `desc`:* On the road north of Regensburg, at evening, an old Benedictine copyist of eighty sits on a milestone waiting for you. Thirty years ago he copied the extra chapter from an earlier copy, and he kept notes: the abbey, the librarian who showed it to him, the date. 'I did not invent it. I copied it faithfully.' He wants his notes to travel with the manuscript.

> *Revised `hint`:* Hear what the old copyist is asking for (WIS · Insight, DC 11).

> *Original `passText`:* He wants protection for his record, not a confrontation. Include his notes in the intake file as chain-of-custody documentation. 'Thank you.' He stands. He walks back toward his monastery. His notes are now part of the chain of custody.

> *Revised `passText`:* You see he wants his record protected, not a quarrel. You take his notes into the intake file as part of the chain of custody. 'Thank you.' He stands and walks back toward his monastery.

> *Original `failText`:* One more question about whether the inquisitor was going to cause trouble. Answered honestly. The notes are given.

> *Revised `failText`:* He asks one more question first, whether the inquisitor will make trouble for him. You answer honestly, and he gives you the notes.


### `bey_c7a5`

> *Original `desc`:* Weimar Archive. Archivus Sweelinck reads the chapter. Reads Mandeville's conclusion. Sets it down. 'Someone removed this from every other copy,' he says — not as accusation, as a measurable fact. 'That is itself a fact. I will record it.' On the desk: the prior's release letter, the inquisitor's observation, the copyist's provenance notes, the manuscript.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the chapter, then Mandeville's conclusion, and sets it down. 'Someone removed this from every other copy,' he says, not as an accusation but as a thing that can be measured. 'That is a fact in itself. I will record it.' On the desk lie the Prior's release letter, the inquisitor's observation, the copyist's notes and the manuscript.

> *Revised `hint`:* Tell Sweelinck what the absence itself records (INT · Investigation, DC 12).

> *Original `passText`:* The pattern of absence is itself a primary document: the archive receives both the chapter and the fact of its systematic removal from all other copies; no adjudication of why. Sweelinck writes: 'Textual Records — Variant Chapters Absent from Canonical Manuscripts. The archive records both the chapter and the pattern of its absence. The reason for the removal is not adjudicated here; the record of the removal is itself a primary document.' He stacks all four intake documents. 'The absence is the fact.'

> *Revised `passText`:* You put it to him that the pattern of absence is a primary document too: the archive takes both the chapter and the fact of its removal from every other copy, without judging why. Sweelinck writes: Textual Records, Variant Chapters Missing from the Common Manuscripts. The archive records the chapter and the pattern of its absence; the reason is not judged here, and the record of the removal is a primary document. He stacks the four intake papers. 'The absence is the fact.'

> *Original `failText`:* Filed under Mandeville Latin variants; chapter content noted; absence pattern mentioned.

> *Revised `failText`:* He files it under Mandeville Latin variants, with the chapter's content and its absence from other copies noted.

80
## Appendix AH — fortieth pass, Shakespeare `shk_04`–`shk_07`

Every changed field, original then revised. A `hint` had no original.

### `shk_04_act1`

> *Original `desc`:* Iachimo shows you the bracelet he stripped from Imogen's wrist while she slept. He claims it proves her adultery. You must look at it carefully: the metal, the clasp, the way it fits. The evidence of a lie is written in its weight.

> *Revised `desc`:* In London, in a back room off the Lord Chancellor's office, the Italian Iachimo lays a bracelet on the table. He took it from Imogen's wrist while she slept, and he says it proves she was unfaithful to her husband. He wants it on record as proof. The metal is warm from his pocket, and the clasp is bent.

> *Revised `hint`:* Read the clasp for how the bracelet came off (WIS · Perception, DC 13).

> *Original `passText`:* You understand: this bracelet was taken without consent. The accusation it 'proves' is fabricated.

> *Revised `passText`:* The clasp was forced open, not undone: it was taken from a sleeping wrist, not given. What it proves is the taking. The accusation it is meant to carry is his own invention.

> *Original `failText`:* You see only a bracelet. You miss the violation it represents.

> *Revised `failText`:* You see a bracelet and a bent clasp, and for a while you half believe him. Only later, on the stairs, does the bend in the clasp come back to you.


### `shk_04_act2`

> *Original `desc`:* On the road to the archive, a man on horseback intercepts you. He works for Posthumus (Imogen's husband, who believes the false accusation). He wants the bracelet back—he says it is his evidence, his proof of her infidelity. You carry the proof of his delusion.

> *Revised `desc`:* On the London road a man on horseback cuts across your path. He serves Posthumus, Imogen's husband, who believes Iachimo's story. He wants the bracelet back for his master: to Posthumus it is proof of her infidelity. To you it is proof of a lie.

> *Revised `hint`:* See what Posthumus's man needs the bracelet to mean (WIS · Insight, DC 13).

> *Original `passText`:* You understand: Posthumus needs this bracelet to remain a lie. The archive needs it to become a document of that lie.

> *Revised `passText`:* You see it plainly: Posthumus needs the bracelet to stay a proof, and the archive needs it to become the record of a lie. You keep it.

> *Original `failText`:* You consider giving it back. You do not see the larger crime.

> *Revised `failText`:* He is persuasive, and you almost hand it over before you see what you would be giving him: a lie with a clasp on it. You keep it, and he does not take the refusal well.


### `shk_04_act3`

> *Original `desc`:* Posthumus's agent does not ask politely. He draws a sword. The bracelet is not his property—he cannot legally claim it. But the sword says otherwise. You must stop him without surrendering the evidence.

> *Revised `desc`:* Posthumus's man stops asking and draws his sword. The bracelet is not his and he has no lawful claim to it, but the sword is not interested in law. You have to stop him and keep the bracelet.

> *Revised `hint`:* Stop the swordsman without losing the bracelet (STR · Athletics, DC 14).

> *Original `passText`:* The agent falls. The bracelet stays in your possession. The lie, tangible as metal, goes to the archive.

> *Revised `passText`:* He goes down in the road. The bracelet is still in your hand, a lie you can weigh, on its way to the archive.

> *Original `failText`:* You yield the bracelet. The accusation lives on.

> *Revised `failText`:* He gets the bracelet off you and rides a mile before his horse goes lame. You catch him at the ford and take it back, with a cut across your forearm to show for it.


### `shk_04_act4`

> *Original `desc`:* You reach Weimar with the bracelet. You must convince the archivist that this object is not evidence of Imogen's guilt, but evidence of Iachimo's fabrication. The bracelet itself is innocent—it is the story told about it that is the crime.

> *Revised `desc`:* At Weimar you set the bracelet in front of Sweelinck. He has to be shown that it is no evidence of Imogen's guilt but evidence of Iachimo's invention. The bracelet itself is innocent. The crime is the story told about it.

> *Revised `hint`:* Show Sweelinck the bracelet proves the lie, not the charge (CHA · Persuasion, DC 12).

> *Original `passText`:* The archivist understands: objects can be weaponized by false narratives. This bracelet is evidence of that weaponization.

> *Revised `passText`:* Sweelinck turns the bent clasp to the light. 'So the object is innocent and the story is armed.' He reaches for a different ledger.

> *Original `failText`:* The archivist sees only jewelry. The context is lost.

> *Revised `failText`:* Sweelinck sees jewellery, and starts to file it with the goods of a household. You have to begin again from the clasp.


### `shk_04_act5`

> *Original `desc`:* Sweelinck takes the bracelet and files it. 'This is what a false accusation looks like when made physical,' he says. 'A thing taken without consent, given a meaning it does not have, used as proof of something that never occurred. The archive holds it to remember: objects are innocent until the story we tell about them makes them guilty.'

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck takes the bracelet and files it. 'This is what a false accusation looks like when it is given a body,' he says. 'A thing taken without consent, given a meaning it does not have, offered as proof of something that never happened. The archive keeps it to remember that objects are innocent until the story told about them makes them guilty.'

> *Revised `hint`:* Give Sweelinck the bracelet with its whole story (CHA · Persuasion, DC 12).

> *Original `passText`:* The bracelet is shelved. The record of its misuse is written. Imogen's truth is documented.

> *Revised `passText`:* The bracelet is shelved and the record of its misuse written beside it. Imogen's truth is on file. Sweelinck opens a new heading: False Accusation Records.

> *Original `failText`:* The bracelet is filed without understanding.

> *Revised `failText`:* He files the bracelet among household goods, with a note that its story is disputed.


### `shk_05_act1`

> *Original `desc`:* You hold the letter Hamlet wrote to Ophelia. It was meant for her alone—a declaration of love written in private. Instead, Polonius (her father) read it aloud to Claudius. A private document became a weapon of court politics. Before you carry it to the archive, understand what it meant.

> *Revised `desc`:* At the Birka landing, off a ship from Elsinore, you are handed the letter Hamlet wrote to Ophelia. It was for her alone, a declaration of love written in private. Her father Polonius read it aloud to King Claudius instead, and a private letter became a move in court politics.

> *Revised `hint`:* Read what the letter was written for (INT · Investigation, DC 13).

> *Original `passText`:* You understand: this letter was betrayed. Its privacy was violated to serve a king's purposes.

> *Revised `passText`:* The folds are hers, worn soft; the crease across the middle is the court's, where it was opened flat to be read aloud. The letter has been betrayed, its privacy spent on a king's purposes.

> *Original `failText`:* You see only words on parchment. You miss the betrayal.

> *Revised `failText`:* It reads as verse and nothing more, until you notice the second crease, the one made for reading aloud.


### `shk_05_act2`

> *Original `desc`:* Polonius has agents watching for the letter. He does not want it reaching the archive—it would prove he violated his daughter's privacy and weaponized Hamlet's intimacy. You must move unseen, or at least uninterrupted.

> *Revised `desc`:* Polonius has men watching the landing. He does not want the letter in an archive, where it would show that he read his daughter's private letter to the king and used Hamlet's love as evidence.

> *Revised `hint`:* Get off the landing without Polonius's men seeing you (DEX · Stealth, DC 14).

> *Original `passText`:* You slip past the watchers. The letter stays in your hands.

> *Revised `passText`:* You go out with the fish carts while the watchers count passengers. The letter stays inside your coat.

> *Original `failText`:* You are discovered. The agents try to take it from you.

> *Revised `failText`:* One of them sees you and follows to the warehouse lane. You lose him among the barrels, but not before he has seen your face.


### `shk_05_act3`

> *Original `desc`:* You find Ophelia and show her the letter. She must let it go—must allow it to become a document of court cruelty rather than a keepsake of love. You must convince her that the archive's preservation of her pain is kinder than her keeping it alone.

> *Revised `desc`:* Ophelia came over on the same ship and waits by the boathouse. The letter is hers, and she has to choose to let it go: to let it become a record of what the court did with it, not a keepsake. You have to show her that the archive keeping her hurt is kinder than her carrying it alone.

> *Revised `hint`:* Persuade Ophelia to let the archive keep the letter (CHA · Persuasion, DC 13).

> *Original `passText`:* Ophelia releases the letter. She understands: the archive will witness what happened to it.

> *Revised `passText`:* She reads it once more and folds it along her own creases, not the court's. 'Then someone will know what was done with it.' She gives it to you.

> *Original `failText`:* Ophelia cannot let go. The letter remains a private wound.

> *Revised `failText`:* She cannot let it go yet, and holds it until the ship's bell rings for the tide. At the last moment she presses it into your hand without a word.


### `shk_05_act4`

> *Original `desc`:* Claudius wants all Hamlet's correspondence destroyed—the letter is evidence that Hamlet was sane and in love, not mad and dangerous. The court will pursue you for it. You must reach the archive before they catch you.

> *Revised `desc`:* Claudius wants every letter of Hamlet's destroyed. This one shows Hamlet sane and in love, not mad and dangerous, and the court's riders are on the road behind you. The archive has to have it before their claim reaches Weimar.

> *Revised `hint`:* Ride hard ahead of the court's riders (CON, DC 12).

> *Original `passText`:* You outrun the court's agents. The letter arrives ahead of their claims.

> *Revised `passText`:* You ride through the night and change horses twice. The letter reaches Weimar a day ahead of the court's claim.

> *Original `failText`:* The court catches you on the road. The letter becomes contested.

> *Revised `failText`:* They catch up with you at a post-house, and the letter arrives with the king's claim pinned to it. It will have to be argued for.


### `shk_05_act5`

> *Original `desc`:* Sweelinck takes the letter and reads it carefully. 'This was written for one person,' he says. 'It was read by three without permission. Now the archive will hold it so the fourth—whoever comes after—can know what privacy violated looks like, and what a love letter sounds like when it is only heard, never answered.' He files it. Private Correspondence Records opens.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the letter carefully. 'This was written for one reader,' he says. 'Three have read it without leave. Now the archive will keep it, so that the next reader, whoever comes after, can know what a privacy broken looks like, and what a love letter sounds like when it is overheard and never answered.'

> *Revised `hint`:* Give Sweelinck the letter and what was done with it (CHA · Persuasion, DC 12).

> *Original `passText`:* The letter is shelved. Hamlet's voice is preserved. Ophelia's pain is witnessed.

> *Revised `passText`:* He files it and opens a new heading: Private Correspondence Records. Hamlet's voice is kept, and Ophelia's hurt has a witness.

> *Original `failText`:* The letter is filed without ceremony.

> *Revised `failText`:* He files it with the court's correspondence, without comment.


### `shk_06_act1`

> *Original `desc`:* You carry Portia's bond document—the contract where Shylock agreed to lend money to Antonio on strange terms: if Antonio cannot repay, Shylock gets a pound of his flesh. The document is written in legal language. But the strange clause reveals something about what happens when law becomes a weapon.

> *Revised `desc`:* In Venice, on the Grand Canal, you are given the bond argued before the Duke's court: Shylock's loan to Antonio, on the condition that if Antonio cannot repay, Shylock may take a pound of his flesh. It is written in careful legal language, and one clause in it shows what law becomes when it is used as a weapon.

> *Revised `hint`:* Find the trap in the bond's terms (INT · Investigation, DC 13).

> *Original `passText`:* You understand: this bond was always meant to be called. The repayment terms were impossible from the start.

> *Revised `passText`:* You read the terms twice. The bond was written to be called: the repayment was never meant to be possible, and the penalty was the point.

> *Original `failText`:* You see only a contract. You miss the trap.

> *Revised `failText`:* It reads as a contract with an ugly forfeit and nothing worse, until a notary at the next table points out the dates.


### `shk_06_act2`

> *Original `desc`:* Antonio's friends are looking for the bond—they want to destroy it. If the document does not exist, the claim cannot be enforced. You must protect the bond because the archive needs the evidence of how law was weaponized.

> *Revised `desc`:* Antonio's friends are looking for the bond. If it does not exist, it cannot be enforced, and they mean to burn it. The archive needs it whole, as evidence of what was done with the law.

> *Revised `hint`:* Spot Antonio's friends before they spot you (WIS · Perception, DC 12).

> *Original `passText`:* You keep the bond safe. Antonio's friends cannot find it.

> *Revised `passText`:* You see them working along the quay, asking at every door, and you take the back way over the bridges. They never find you.

> *Original `failText`:* Antonio's agents catch you. You must fight for it.

> *Revised `failText`:* They find you at the traghetto stop, and there is no talking them out of it.


### `shk_06_act3`

> *Original `desc`:* Shylock's agent catches you on the road. He means to take the bond and enforce it literally—to cut the flesh from Antonio's body. The document has become a death warrant. You must stop him.

> *Revised `desc`:* Shylock's man catches you on the causeway. He wants the bond back to enforce it to the letter, and with it the bond becomes a death warrant. You have to stop him.

> *Revised `hint`:* Stop Shylock's man on the causeway (STR · Athletics, DC 14).

> *Original `passText`:* Shylock's agent falls. The bond travels onward.

> *Revised `passText`:* He goes down on the stones. The bond travels on, unenforced.

> *Original `failText`:* The agent wounds you. You barely escape.

> *Revised `failText`:* His knife opens your sleeve and your arm beneath it. You get away with the bond and bind the cut at the first inn on the mainland.


### `shk_06_act4`

> *Original `desc`:* You arrive at Weimar with the bond. The archivist must understand: this is not a simple contract. It is evidence of how written language can encode violence, how a legal document can be a trap, how the letter of the law can kill.

> *Revised `desc`:* At Weimar you lay the bond in front of Sweelinck. He has to see that it is not a simple contract: it shows how written language can carry violence, how a legal paper can be a trap, how the letter of the law can kill.

> *Revised `hint`:* Show Sweelinck the violence in the wording (CHA · Persuasion, DC 12).

> *Original `passText`:* The archivist reads it and sees the trap woven into every word.

> *Revised `passText`:* Sweelinck reads it slowly, and you watch him find the trap in every clause.

> *Original `failText`:* The archivist sees only commerce. The violence is hidden.

> *Revised `failText`:* He sees a commercial instrument and reaches for the trade ledger. You have to take him back to the forfeit clause.


### `shk_06_act5`

> *Original `desc`:* Sweelinck takes the bond and files it. 'This contract was written to fail,' he says. 'Every word was chosen so that the agreed-upon penalty would be impossible to pay and monstrous to enforce. This is what language looks like when it is weaponized through law.' Legal Entrapment Records opens.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck takes the bond and files it. 'This contract was written to fail,' he says. 'Every word chosen so that the penalty would be impossible to pay and monstrous to enforce. This is what language looks like when the law is its weapon.'

> *Revised `hint`:* Give Sweelinck the bond as a record of entrapment (CHA · Persuasion, DC 12).

> *Original `passText`:* The bond is shelved. The violence encoded in its words is documented.

> *Revised `passText`:* He opens a new heading: Legal Entrapment Records. The bond is shelved, and the violence in its words is on record.

> *Original `failText`:* The bond is filed without recognition of its nature.

> *Revised `failText`:* He files it among Venetian commercial bonds, its nature unrecorded.


### `shk_07_act1`

> *Original `desc`:* You carry the Agincourt muster roll—the list of soldiers Henry V sent to fight the French, recorded as they departed. Each name is a man. The roll is a document of thousands of lives risked and many lost. Before you carry it to the archive, understand what it counts.

> *Revised `desc`:* At the Lord Chancellor's office in London a clerk gives you the Agincourt muster roll: the soldiers Henry V sent to fight in France, written down as they sailed. Each name is a man. The roll holds thousands of lives risked and many lost.

> *Revised `hint`:* Understand what the roll is really counting (WIS · Insight, DC 13).

> *Original `passText`:* You understand: this is not a list of victories. It is a list of the men who went to war and did not all return.

> *Revised `passText`:* This is not a list of victories. It is a list of the men who went to war, and not all of them came back.

> *Original `failText`:* You see only names on parchment. You miss the weight.

> *Revised `failText`:* You see a long column of names, and it is a while before the weight of it reaches you.


### `shk_07_act2`

> *Original `desc`:* Henry V wants the muster roll kept—it proves his victories. But he also wants the death count hidden. He has agents trying to intercept the roll so they can amend it, removing the names of the dead. You must keep the document honest.

> *Revised `desc`:* Henry wants the roll kept, because it proves his victory, and he wants the count of the dead out of it. His men are trying to intercept it so they can amend it and strike out the names of those who died. The roll has to stay as it was written.

> *Revised `hint`:* Get the roll out of London past the king's men (DEX · Stealth, DC 12).

> *Original `passText`:* You protect the roll. The names stay recorded as they were.

> *Revised `passText`:* You leave by the river stairs at first light. The names stay as they were written.

> *Original `failText`:* The king's agents catch you. They demand the roll.

> *Revised `failText`:* The king's men catch you at the city gate and demand the roll. You talk your way through only by showing them the Chancellor's seal, and lose a morning to it.


### `shk_07_act3`

> *Original `desc`:* Families of soldiers line the road—mothers, wives, sisters—looking for their names on the roll. They want to know who came home and who did not. The roll becomes a record not of victory but of loss. Carry it carefully.

> *Revised `desc`:* On the road out of London, families line the verges, mothers and wives and sisters, asking to see the roll. They want to know who came home and who did not. The roll is no longer a record of victory but of loss.

> *Revised `hint`:* Let the families read the roll without losing it (CHA · Persuasion, DC 13).

> *Original `passText`:* You honor the grief. The roll is carried with witness.

> *Revised `passText`:* You stop and read the names aloud, one parish at a time, and nobody tries to take it. The roll goes on with witnesses.

> *Original `failText`:* You rush past the families. The document becomes invisible to those it affects.

> *Revised `failText`:* You hurry past them, and their questions follow you down the road. The people the roll is about never see it.


### `shk_07_act4`

> *Original `desc`:* The king's final agents block your path. They mean to burn the muster roll—destroy the evidence that the Agincourt victory cost lives. You must defend the document.

> *Revised `desc`:* The last of the king's men block the road at the Thames crossing. They mean to burn the roll and with it the evidence that Agincourt was paid for in lives. You have to defend it.

> *Revised `hint`:* Hold the crossing and keep the roll from the fire (STR · Athletics, DC 15).

> *Original `passText`:* The agents fall. The roll survives.

> *Revised `passText`:* They go down at the crossing. The roll survives, whole.

> *Original `failText`:* The agents set fire to it. You salvage what you can.

> *Revised `failText`:* They get a torch to it before you drive them off. You beat out the flames with your cloak; the outer leaf is scorched, but the names beneath it can still be read.


### `shk_07_act5`

> *Original `desc`:* Sweelinck takes the muster roll. 'This is what victory looks like when you count the cost,' he says. 'Henry's pride wanted to count only the French dead. But this roll counts everyone—the men who went and the men who came home changed, or did not come home. The archive holds both.' War and Loss Records opens. SHK COMPLETE.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck takes the muster roll. 'This is what victory looks like when someone counts the cost,' he says. 'The king wanted only the French dead counted. This roll counts everyone: the men who went, the men who came home changed, and the men who did not come home. The archive keeps all of them.'

> *Revised `hint`:* Give Sweelinck the roll and what it counts (CHA · Persuasion, DC 12).

> *Original `passText`:* The roll is shelved. The full cost of Agincourt is documented. SHK cycles are complete.

> *Revised `passText`:* He opens a new heading: War and Loss Records. The roll is shelved, and the full cost of Agincourt is on record.

> *Original `failText`:* The roll is filed.

> *Revised `failText`:* He files it with the royal muster records.

108
## Appendix AI — forty-first pass, Shakespeare `shk6`–`shk14`

Every changed field, original then revised. A `hint` had no original.

### `shk6_act1`

> *Original `desc`:* Egil Thorvaldsen, a Birka wool factor with Hanseatic connections, has a hand-copied list of English ecclesiastical goods in Latin from a Hamburg contact. He doesn't read Latin. He wants to know if it has resale value. He is suspicious of scholars.

> *Revised `desc`:* On the Birka landing, Egil Thorvaldsen, a wool factor with Hanseatic connections, has a hand-copied Latin list of English church plate, sent on by a contact in Hamburg. He cannot read Latin and wants to know whether it will sell. He does not trust scholars.

> *Revised `hint`:* Persuade Egil to let the list out of his sight (CHA · Persuasion, DC 14).

> *Original `passText`:* He lets you take the document to an archivist for the morning. You receive the Inventory Document. Return it by prime.

> *Revised `passText`:* He lets you take it to an archive for the morning, on condition it is back by prime. You receive the Inventory Document.

> *Original `failText`:* He won't let it leave the room. Examine it at his table while he watches — note the inventory format, cardinal's seal impression, English plate nomenclature. Ask if you can copy three lines.

> *Revised `failText`:* He will not let it leave the room, and watches you over his ledger while you look. You have the format, a cardinal's seal impression and the names of the plate in your head, but nothing in your hand. He may be easier tomorrow.


### `shk6_act2`

> *Original `desc`:* Marta, Flemish intake clerk at the Visby Hansa archive, cross-references the document against Continental copies of English ecclesiastical records. She finds a matching format class — English cardinal inventories, 1520s, three copies held in Hamburg and Bruges. She wants to know how you obtained it.

> *Revised `desc`:* At the Broken Tooth in Visby, Marta, the Flemish intake clerk of the Hansa archive, sets the list against continental copies of English church records. She finds its kind: a cardinal's household inventory, a form known from three copies held at Hamburg and Bruges. She wants to know how you came by it.

> *Revised `hint`:* Show Marta where the list sits among the known copies (INT · History, DC 13).

> *Original `passText`:* She logs it: English cardinal inventory, format class confirmed, seal impression consistent with 1527-1529 production. You receive Marta's Format Note.

> *Revised `passText`:* She logs it: English cardinal's inventory, format confirmed, seal impression consistent with the known copies. You receive Marta's Format Note.

> *Original `failText`:* She can confirm format, not authenticity. Request she note the format class match in her log — not as proof, but as a reference point for the Weimar archive to work from.

> *Revised `failText`:* She will confirm the format but not the authenticity, and she will not write even that until you can say how the list reached Hamburg.


### `shk6_act3`

> *Original `desc`:* Ulrich von Gessert reads the inventory and Marta's format note. The list is of a man who had everything. Then it went to the wrong address. He asks: what category does this belong in?

> *Revised `desc`:* In the scholars' quarter, Ulrich von Gessert reads the inventory and Marta's note. It is the list of a man who had everything, and it went to the wrong address, into the hands of the one reader who should never have seen it. He asks what category it belongs in.

> *Revised `hint`:* Give Ulrich the category for a ruin the victim wrote himself (INT · History, DC 12).

> *Original `passText`:* He stamps it. Logged: self-authored document, misdirected to unintended reader, fatal revelation. You receive Ulrich's Fifth Receipt. Quest complete.

> *Revised `passText`:* You call it the self-authored ruin: a document its own victim compiled, never meant as a weapon, made one by misdirection. He stamps it. You receive Ulrich's receipt.

> *Original `failText`:* Too broad — covers all intercepted letters. Narrow it: The Self-Authored Ruin — documents the victim compiled, never intending them as weapons, which became weapons by misdirection.

> *Revised `failText`:* 'Intercepted correspondence,' you say, and he shakes his head. That covers every opened letter in Christendom. What makes this one different is who wrote it.


### `shk7_act1`

> *Original `desc`:* Sigrid Ulfsdottir, a Birka archivist, has a sealed English property transfer recovered from a merchant ship — wax seal intact but stained dark red at the edge. She won't log it until she knows whether the stain is evidence of violence or a wax artifact.

> *Revised `desc`:* On the Birka landing, Egil brings you to Sigrid Ulfsdottir, who keeps the landing's papers. She has a sealed English property transfer taken off a merchant ship. The seal is whole, but its edge is stained dark red, and she will not log it until she knows whether the stain is blood or a fault in the wax.

> *Revised `hint`:* Read the stain at the seal's edge (INT · Investigation, DC 13).

> *Original `passText`:* Mark consistent with accidental contamination at sealing. The document was sealed by someone with a wound on their hand. You receive the Stained Warrant.

> *Revised `passText`:* The red is in the wax, not on it: it was there when the seal was pressed. Whoever sealed this had a wound on their hand. You receive the Stained Warrant.

> *Original `failText`:* Cannot determine from visual inspection alone. Propose a test: wax composition reveals sealing temperature — blood-sealing requires body-warm wax, not ambient-cooled wax.

> *Revised `failText`:* You cannot tell by looking. Sigrid puts it back in her chest; next time you will want to know whether the wax was body-warm when the stain went in.


### `shk7_act2`

> *Original `desc`:* Marta at the Visby Hansa archive: the warrant's chain of custody passes through a Scottish trading house, circa 1040s — the period of Macbeth's reign. If the house reappears under a new owner after 1057, the year of Macbeth's death, the document is from a period of violent transfer.

> *Revised `desc`:* At the Broken Tooth in Visby, Marta, the Flemish intake clerk of the Hansa archive, follows the warrant's chain of custody. It passes through a Scottish trading house in the 1040s, the years of King Macbeth. If the house reappears under a new owner after 1057, the year he died, the warrant came out of a violent change of hands.

> *Revised `hint`:* Trace the trading house across the year of the king's death (INT · History, DC 14).

> *Original `passText`:* The trading house reappears in 1058 under a different family. The document is from the interregnum. The stain is from the transition. You receive Marta's Chain Note.

> *Revised `passText`:* The house reappears in 1058 under another family. The warrant is from the interregnum, and the stain is from the transition. You receive Marta's Chain Note.

> *Original `failText`:* Records too sparse for that period. Ask Marta to date the parchment by ink composition — Scottish ink formulas of this period are distinctive.

> *Revised `failText`:* The records for those years are thin, and you find nothing. Marta suggests the ink itself might date the parchment, if you come back to it.


### `shk7_act3`

> *Original `desc`:* Ulrich von Gessert reads the warrant and Marta's chain note. The stain is not evidence of a crime — it is evidence of proximity to one. He asks how you classify an object that bears a mark from nearby violence without being itself the instrument or victim.

> *Revised `desc`:* In the scholars' quarter, Ulrich von Gessert reads the warrant and Marta's note. The stain is not evidence of a crime, he says, but of nearness to one. He asks how you file a thing that carries a mark from violence close by without being the weapon or the victim.

> *Revised `hint`:* Give Ulrich the category for guilt by nearness (INT · History, DC 12).

> *Original `passText`:* Stamped and logged: legitimate document, contaminated by proximity to a political killing, permanently ambiguous. You receive Ulrich's Sixth Receipt. Quest complete.

> *Revised `passText`:* You call it guilt by adjacency: a lawful document made at an unlawful hour and shadowed by it for good. He stamps it: legitimate, stained by nearness to a political killing, ambiguous for ever. You receive Ulrich's receipt.

> *Original `failText`:* Too passive — covers any bloodstained parchment. Narrow it: Guilt by Adjacency — objects whose authenticity is permanently shadowed by what was happening when they were made, even if the making was legitimate.

> *Revised `failText`:* 'Bloodstained parchment,' you say, and he sighs. Every butcher's bill is bloodstained. The point is what was happening in the next room.


### `shk8_act1`

> *Original `desc`:* Egil Thorvaldsen has found two letters in the correspondence archive — identical text, identical seal, different recipients, same hand, same week. The wool merchant who sent them never returned to Birka. He needs to know if this is a copying error, deliberate double-send, or forgery.

> *Revised `desc`:* On the Birka landing, Egil has found two letters in the correspondence chest: the same text, the same seal, the same hand, the same week, sent to two different women. The wool merchant who sent them never came back to Birka. Egil wants to know if this is a copying slip, a deliberate double sending, or a forgery.

> *Revised `hint`:* Compare the two letters' ink and hand (INT · Investigation, DC 13).

> *Original `passText`:* Deliberate double-send confirmed: same hand, second letter written first with fresher ink. Two letters, one message, two recipients who met. You receive the Identical Letter Pair.

> *Revised `passText`:* Deliberate: the same hand, and the second letter's ink is the fresher, so the copy was written first. One message, two recipients, and the recipients met. You receive the Identical Letter Pair.

> *Original `failText`:* Cannot confirm intent from ink alone. Ask Egil whether both recipients acknowledged the letters in their own correspondence — if so, the sender received two replies and thought the plan worked until it didn't.

> *Revised `failText`:* The ink will not tell you why. Egil wonders aloud whether either woman ever answered; if both did, the sender thought his plan was working right up until it wasn't.


### `shk8_act2`

> *Original `desc`:* Marta at the Visby archive has seen this form before — merchants sending identical letters of affection or promise to multiple recipients. The ruin came when recipients compared. She wants to know what harm category applies to documents whose harmlessness depended on recipients not knowing of each other.

> *Revised `desc`:* At the Broken Tooth in Visby, Marta, the Flemish intake clerk of the Hansa archive, has seen this before: merchants sending the same letter of affection or promise to several women, harmless until the women compared them. She wants to know what harm the archive records when a letter's harmlessness depended on its readers never meeting.

> *Revised `hint`:* Name the harm that comparison set loose (INT · History, DC 14).

> *Original `passText`:* Logged: deliberate identical correspondence, assumption of recipient isolation, harm activated by comparison. You receive Marta's Comparison Note.

> *Revised `passText`:* You put it to her that the injury is to uniqueness: each woman believed she alone was addressed. She logs it: deliberate identical correspondence, harm released by comparison. You receive Marta's Comparison Note.

> *Original `failText`:* Too broad — covers all private letters made public. The injury is specifically to uniqueness: both recipients believed they were singularly addressed.

> *Revised `failText`:* 'Private letters made public,' you offer, and she shakes her head. Nobody published anything. The women simply talked.


### `shk8_act3`

> *Original `desc`:* Ulrich von Gessert reads the letter pair and Marta's note. He asks: is the wrong in the sending, or in the words themselves — that language of uniqueness was used as a template? He wants an archivist's answer, not a philosopher's.

> *Revised `desc`:* In the scholars' quarter, Ulrich von Gessert reads the letters and Marta's note. Is the wrong in the sending, he asks, or in the words, the language of a single love used as a template? He wants an archivist's answer, not a philosopher's.

> *Revised `hint`:* Give Ulrich an archivist's category (INT · History, DC 12).

> *Original `passText`:* Stamped. Logged: Identical Singular Address — form letters using the language of personal uniqueness, harm released upon comparison. You receive Ulrich's Seventh Receipt. Quest complete.

> *Revised `passText`:* You give him one: Identical Singular Address, form letters written in the language of uniqueness, whose damage is released when they are compared. He stamps it. You receive Ulrich's receipt.

> *Original `failText`:* Too philosophical. Give him an archivist's category: Identical Singular Address — form letters in the language of uniqueness, whose damage is released upon comparison.

> *Revised `failText`:* You talk about sincerity for some time, and he stops you. 'That is a sermon. I need a shelf mark.'


### `shk9_act1`

> *Original `desc`:* Egil Thorvaldsen has a handkerchief — strawberry embroidery, Venetian silk — from a Genoese contact. The provenance note says: gift, evidence, prop, nothing. Four words, four different hands. He wants one word for what it is now.

> *Revised `desc`:* On the Birka landing, Egil has a handkerchief from a Genoese contact: Venetian silk, embroidered with strawberries. Its provenance note reads gift, evidence, prop, nothing, four words in four different hands. He wants one word for what it is now.

> *Revised `hint`:* Give Egil his one word and earn the chain (CHA · Persuasion, DC 13).

> *Original `passText`:* He lets you trace the chain. You receive the Strawberry Handkerchief and its provenance record.

> *Revised `passText`:* You tell him it is a record of what four people believed about the same cloth: a history of misreading. That satisfies him. He lets you trace the chain, and you receive the Strawberry Handkerchief and its provenance note.

> *Original `failText`:* Give him one word first: it is a record of what four people believed about the same object — a history of misreading. Then ask to trace it.

> *Revised `failText`:* You give him four words back, and he wanted one. He folds the handkerchief away until you can say it shorter.


### `shk9_act2`

> *Original `desc`:* Marta at the Visby archive: the object's provenance is not disputed, it is layered — each holder knew exactly how they acquired it, but the meaning changed at every transfer. She says that is not a provenance problem but a semiotic one. She wants to know if the archive can hold an object whose meaning is not fixed.

> *Revised `desc`:* At the Broken Tooth in Visby, Marta, the Flemish intake clerk of the Hansa archive, says the handkerchief's provenance is not disputed but layered: every holder knew exactly how they came by it, and its meaning changed at every hand. That is not a provenance problem, she says, but a problem of meaning. Can the archive hold an object whose meaning will not stay still?

> *Revised `hint`:* Show Marta the record is part of the object (INT · History, DC 14).

> *Original `passText`:* She logs it: object with layered semiotic history, each transfer redefining documentary significance. You receive Marta's Chain Interpretation.

> *Revised `passText`:* You ask her what the handkerchief is without its record: a square of silk. Every reading is part of its history. She logs it: object with a layered history, each transfer changing what it documents. You receive Marta's Chain Interpretation.

> *Original `failText`:* She says the record is a description, not an artifact. Argue back: without the record, what is the handkerchief? Each interpretation is part of the object's history. The record is inseparable from the cloth.

> *Revised `failText`:* She holds that the record is a description and the cloth is the artifact, and you cannot yet show her why they cannot be filed apart.


### `shk9_act3`

> *Original `desc`:* Ulrich von Gessert reads the provenance: gift, evidence, prop, nothing. He says these four words are not descriptions of the object — they are descriptions of what four people needed it to be. He wants one archival category that covers all four.

> *Revised `desc`:* In the scholars' quarter, Ulrich von Gessert reads the note: gift, evidence, prop, nothing. These four words, he says, do not describe the cloth. They describe what four people needed it to be. He wants one category that holds all four.

> *Revised `hint`:* Give Ulrich the category for a cloth that carried meaning (INT · History, DC 12).

> *Original `passText`:* Stamped. Logged: meaning-bearing vessel, meaning accumulated through chain of misreading, provenance record is primary artifact. You receive Ulrich's Eighth Receipt. Quest complete.

> *Revised `passText`:* You call it a meaning-bearing vessel: an object that gathered and passed on meaning through use, whose provenance is itself the archive. He stamps it. You receive Ulrich's receipt.

> *Original `failText`:* Too abstract. Name what the object did: The Meaning-Bearing Vessel — an object that accumulated and transmitted meaning through use, where the provenance chain is itself the archive.

> *Revised `failText`:* 'Contested object,' you say. He frowns. Nobody contested it; every one of them was certain. Try again from what the cloth did.


### `shk10_act1`

> *Original `desc`:* Egil Thorvaldsen has a restoration certificate: a ship lost at sea four years ago returned to Gotland harbor with cargo intact. His archive already holds the loss record, insurance settlement, and death declarations for the crew. He cannot file a return-of-the-lost without creating a legal impossibility.

> *Revised `desc`:* On the Birka landing, Egil has a restoration certificate: a ship lost at sea four years ago has come back into Gotland harbour with its cargo whole. His archive already holds the loss record, the insurance settlement and the crew's death declarations. He cannot file a return of the lost without filing an impossibility.

> *Revised `hint`:* Find a way to file both the loss and the return (INT · Investigation, DC 13).

> *Original `passText`:* Both records are logged, cross-referenced: the loss record accurate at time of filing, the restoration certificate superseding but not erasing it. You receive the Restoration Certificate.

> *Revised `passText`:* Both are logged and cross-referenced: the loss record true when it was filed, the certificate superseding it without erasing it. You receive the Restoration Certificate.

> *Original `failText`:* Propose a separate section for restored presumed losses — original record remains in the loss register, certificate files separately with a link between them.

> *Revised `failText`:* Every way you try it, one record makes the other false. Egil suggests a separate register for losses that came back, if you can make it hold.


### `shk10_act2`

> *Original `desc`:* Marta at the Visby archive: three crew members were declared dead, estates settled. One survived and has returned. The death declaration cannot simply be corrected — it was filed under oath. She needs to know how to restore a living man's legal status when his death was never confirmed by a body.

> *Revised `desc`:* At the Broken Tooth in Visby, Marta, the Flemish intake clerk of the Hansa archive, has a harder case. Three of the crew were declared dead and their estates settled. One has come home. The declaration was sworn on oath and cannot simply be corrected. How do you give a living man back his legal standing when his death was never proved by a body?

> *Revised `hint`:* Restore the man without unsaying the oath (INT · History, DC 14).

> *Original `passText`:* Filed as a supersession pair: Certificate of Confirmed Living Status filed against the death declaration. You receive Marta's Supersession Note.

> *Revised `passText`:* You propose a Certificate of Confirmed Living Status, filed against the death declaration and superseding it, noting that the death was presumed and never witnessed. She files the pair. You receive Marta's Supersession Note.

> *Original `failText`:* The declaration cannot be amended. File instead a Certificate of Confirmed Living Status that supersedes the presumed-death declaration, noting the presumption was never confirmed by body or witness.

> *Revised `failText`:* You try to amend the declaration, and she stops you: an oath cannot be amended. Something has to sit beside it instead.


### `shk10_act3`

> *Original `desc`:* Ulrich von Gessert reads the restoration certificate and Marta's supersession note. The archive now holds a ship as both lost and returned, and a man as both dead and living. He asks for the category: what do you call a record that is accurate and superseded at the same time?

> *Revised `desc`:* In the scholars' quarter, Ulrich von Gessert reads the certificate and Marta's note. The archive now holds a ship both lost and returned, and a man both dead and living. He asks what you call a record that is accurate and superseded at once.

> *Revised `hint`:* Give Ulrich the category for a true record overtaken (INT · History, DC 12).

> *Original `passText`:* Stamped. Logged: Superseded Accurate Record — document correct when filed, made obsolete by subsequent event without being made false, both states archived in sequence. You receive Ulrich's Tenth Receipt. Quest complete.

> *Revised `passText`:* You call it a superseded accurate record: correct when filed, made obsolete by later events without being made false, both states kept in order. He stamps it. You receive Ulrich's receipt.

> *Original `failText`:* Too broad. Narrow it to the specific restoration case: Restored Loss Record — original loss record preserved, authenticated return filed alongside it, both states real and sequential.

> *Revised `failText`:* 'Corrected record,' you say, and he will not have it. Nothing was wrong. Start again from the ship.


### `shk11_act1`

> *Original `desc`:* Egil Thorvaldsen has a quarantine hold notice from Visby, 1367. A letter was held for forty days under plague quarantine; the carrier died; the letter was never claimed. The hold notice is the only surviving document. He does not know how to file a record of a document that no longer exists.

> *Revised `desc`:* On the Birka landing, Egil has a quarantine hold notice from Visby, this year's. A letter was held forty days under plague quarantine; its carrier died; it was never claimed. The notice is all that survives. He does not know how to file a record of a document that no longer exists.

> *Revised `hint`:* Find how to file the notice in its own right (INT · Investigation, DC 13).

> *Original `passText`:* Logged as its own document: record of a letter's detention and non-delivery. The hold notice is primary; the detained letter is the absent referent. You receive the Quarantine Hold Notice.

> *Revised `passText`:* You log it as a document of its own: the record of a letter's detention and non-delivery. The notice is primary; the letter is what it points to. You receive the Quarantine Hold Notice.

> *Original `failText`:* File the hold notice in public health records with a cross-reference to an unresolved document inquiry — the archive holds what existed, not what was absent.

> *Revised `failText`:* You keep trying to file the missing letter, and there is no letter. Egil points out that the archive can only hold what was there.


### `shk11_act2`

> *Original `desc`:* Marta at the Visby archive issued this hold notice herself. The carrier was a Franciscan friar from Mantua with a physician-sealed letter. The quarantine was lawful per 1349 ordinances. She wants to know: is the archive responsible for consequences that followed from the hold?

> *Revised `desc`:* At the Broken Tooth in Visby, Marta, the Flemish intake clerk of the Hansa archive, issued the hold notice herself. The carrier was a Franciscan friar from Mantua with a letter under a physician's seal, and the quarantine was lawful under the ordinances of 1349. She wants to know whether the archive answers for what followed from the hold.

> *Revised `hint`:* Answer Marta on where the archive's duty ends (INT · Religion, DC 14).

> *Original `passText`:* She adds a note: quarantine held per ordinance, consequences unknown and outside archive scope. You receive Marta's Liability Note.

> *Revised `passText`:* You tell her the archive records the act, not its consequences. She adds a note: quarantine held by ordinance; what followed is unknown and outside the archive. You receive Marta's Liability Note.

> *Original `failText`:* The archive records the act, not its consequences. Consequences belong to the history of what was not received; the archive holds only what was present and processed.

> *Revised `failText`:* You hesitate, and she reads the hesitation as a yes. She will not write the note until you can tell her plainly what the archive holds and what it does not.


### `shk11_act3`

> *Original `desc`:* Ulrich von Gessert reads the hold notice and liability note. A document held under lawful temporary authority, whose detention outlasted the need for it through carrier death — not suppressed, not lost, not destroyed, simply stopped being needed while still under lawful hold. He wants the category.

> *Revised `desc`:* In the scholars' quarter, Ulrich von Gessert reads the notice and Marta's note. A letter held under lawful authority, whose holding outlasted its use when the carrier died: not suppressed, not lost, not destroyed. It simply stopped being needed while it was still held. He wants the category.

> *Revised `hint`:* Give Ulrich the category for a letter that came too late (INT · History, DC 12).

> *Original `passText`:* Stamped. Logged: document of obsolete urgency — detained under lawful quarantine, lapsed into irrelevance through carrier death and resolution of the original need. You receive Ulrich's Eleventh Receipt. Quest complete.

> *Revised `passText`:* You call it a document of obsolete urgency: held at the moment it was most needed, released into a world that no longer required it. He stamps it. You receive Ulrich's receipt.

> *Original `failText`:* The essential quality: not suppressed, not lost — simply stopped being needed while under lawful hold. Category: Document of Obsolete Urgency — detained at the moment of greatest need, released into a world that no longer required it.

> *Revised `failText`:* 'Suppressed correspondence,' you say. He shakes his head. Nobody suppressed it. The law worked, and that is the point.


### `shk12_act1`

> *Original `desc`:* Egil Thorvaldsen has a household instruction letter directing an officer to wear specific colors and present himself as a suitor. The officer complied, was ridiculed, and claims he was deceived. Egil has the letter and the defense. He needs to know: genuine eccentric instruction or forgery?

> *Revised `desc`:* On the Birka landing, Egil has a household letter instructing a steward to wear particular colours and present himself as a suitor to his mistress. The steward obeyed, was laughed at, and says he was deceived. Egil has the letter and the steward's defence, and wants to know whether it is a genuine, eccentric instruction or a forgery.

> *Revised `hint`:* Test the hand and the seal (INT · Investigation, DC 14).

> *Original `passText`:* Forgery confirmed: pen pressure inconsistent with the author's natural hand, wax seal shows double impression from reuse. You receive the Forged Instruction Letter.

> *Revised `passText`:* A forgery: the pen pressure is not the mistress's natural hand, and the seal shows a double impression where it was reused. You receive the Forged Instruction Letter.

> *Original `failText`:* Cannot confirm by handwriting alone without comparison. Request examples of the mistress's genuine correspondence from the same period for direct comparison.

> *Revised `failText`:* Without her real letters to compare, the hand proves nothing. Egil says he can ask the household for some.


### `shk12_act2`

> *Original `desc`:* Marta at the Visby archive holds forgeries for financial gain but not for social manipulation. The harm here was behavioral: the target did exactly what the letter said and was publicly humiliated. She needs a category for a forgery whose purpose was humiliation rather than property.

> *Revised `desc`:* At the Broken Tooth in Visby, Marta, the Flemish intake clerk of the Hansa archive, holds forgeries made for gain, but none made to manipulate. Here the harm was in behaviour: the steward did exactly what the letter said and was humiliated in public. She needs a category for a forgery whose purpose was humiliation, not property.

> *Revised `hint`:* Name what the forgery made the steward do (INT · History, DC 13).

> *Original `passText`:* Logged: forgery for behavioral compliance — impersonated authority to compel specific acts, harm is the performance of those acts in public. You receive Marta's Compliance Note.

> *Revised `passText`:* You call it a forgery for compliance: false authority used to compel certain acts, the harm being the acts performed in public. She logs it. You receive Marta's Compliance Note.

> *Original `failText`:* Behavioral harm is not archival on its own. Reframe: the document is the instrument of an assault on the officer's dignity conducted through paperwork — the assault is documented here.

> *Revised `failText`:* She says behaviour is not an archive's business, and you cannot yet show her that the paper itself was the assault.


### `shk12_act3`

> *Original `desc`:* Ulrich von Gessert: this forgery did not misrepresent a past fact — it generated a future compliance. The document created reality rather than falsifying it. The target's obedience was the weapon. He wants the category for a false document whose function is not to lie about the past but to manufacture acts in the present.

> *Revised `desc`:* In the scholars' quarter, Ulrich von Gessert says this forgery did not lie about the past. It produced obedience in the present: the document made something happen rather than falsifying something that had. The steward's obedience was the weapon. He wants the category.

> *Revised `hint`:* Give Ulrich the category for a forgery that compels (INT · History, DC 12).

> *Original `passText`:* Stamped. Logged: performative forgery — false document that generates compliance, target's obedience is the instrument of harm. You receive Ulrich's Twelfth Receipt. Quest complete.

> *Revised `passText`:* You call it a performative forgery: a false document that produces compliance, the target's obedience the instrument of harm. He stamps it. You receive Ulrich's receipt.

> *Original `failText`:* Too broad. Narrow it: the specific case where the target's compliance constitutes the harm. Category: Compelled Performance — forgery designed so that the target's obedience is itself the weapon.

> *Revised `failText`:* 'Malicious forgery,' you say, and he waves it off. They all are. This one worked by being obeyed.


### `shk13_act1`

> *Original `desc`:* Egil Thorvaldsen has a parchment fragment: a single sentence in a child's hand, unfinished, followed by the same sentence copied in an adult's hand, then nothing. No title, date, or name. He cannot file it as a letter, deed, or record. He needs a category.

> *Revised `desc`:* On the Birka landing, Egil has a scrap of parchment: one sentence in a child's hand, unfinished, then the same sentence copied in an adult's hand, then nothing. No title, no date, no name. It is not a letter, a deed or a record, and he needs a category.

> *Revised `hint`:* Find what kind of thing the fragment is (INT · Investigation, DC 12).

> *Original `passText`:* Logged as a curiosity: narrative fragment, single sentence preserved, ending unknown. You receive the Tale Fragment.

> *Revised `passText`:* You log it as a curiosity: a story's opening, one sentence kept, its ending unknown. You receive the Tale Fragment.

> *Original `failText`:* File it as a curiosity document — objects whose category is their incompleteness. The value is not the content but the cut-off at the opening.

> *Revised `failText`:* You look for what is missing, and that is the wrong question. The value is not in the content but in where it stops.


### `shk13_act2`

> *Original `desc`:* Marta at the Visby archive holds incomplete documents but those are damaged. This document is not damaged — it stops intentionally. The adult hand copied the child's opening deliberately and then stopped. She needs to distinguish an intentionally incomplete document from a damaged one.

> *Revised `desc`:* At the Broken Tooth in Visby, Marta, the Flemish intake clerk of the Hansa archive, holds incomplete documents, but they are damaged. This one is not damaged: it stops on purpose. The adult hand copied the child's opening with care and then stopped. She needs to tell a document left incomplete on purpose from a damaged one.

> *Revised `hint`:* Read the copying hand for why it stopped (INT · Investigation, DC 13).

> *Original `passText`:* Noted: intentionally preserved narrative fragment — adult hand clean, no evidence of interruption, curation not damage. You receive Marta's Fragment Note.

> *Revised `passText`:* The adult hand is clean and steady, with no sign of interruption. It was kept, not broken off. She notes it: an opening deliberately preserved. You receive Marta's Fragment Note.

> *Original `failText`:* Curation and damage look the same from the archive. Examine whether the copying hand shows trauma — shaking lines, irregular pressure — which would indicate inability rather than unwillingness to continue.

> *Revised `failText`:* You cannot tell from the page whether the copier would not go on or could not. A shaking line would say could not; you have not looked closely enough to know.


### `shk13_act3`

> *Original `desc`:* Ulrich von Gessert: this is the only document in his archive that is complete precisely because it is incomplete. The tale was never meant to have an ending here — the document's completeness is its opening. The double hand is evidence: someone made a clean copy of an unfinished sentence, committing to the incompleteness as the form.

> *Revised `desc`:* In the scholars' quarter, Ulrich von Gessert says this is the only thing in his archive that is complete because it is incomplete. The story was never meant to end here. Someone made a clean copy of an unfinished sentence, and so chose the incompleteness as its form.

> *Revised `hint`:* Show Ulrich how the double hand proves the choice (INT · History, DC 11).

> *Original `passText`:* Stamped. Logged: preserved opening — narrative fragment conserved in its incomplete state by a subsequent hand; incompleteness is the document's intentional form. You receive Ulrich's Thirteenth Receipt. Quest complete.

> *Revised `passText`:* You point to the double hand: no one makes a fair copy of a sentence by accident. He stamps it: a preserved opening, kept unfinished by a later hand. You receive Ulrich's receipt.

> *Original `failText`:* How do we know it was preserved rather than simply never finished? The double hand is the evidence — copying an unfinished sentence committed to the incompleteness as intentional form.

> *Revised `failText`:* He asks how you know it was kept rather than simply never finished, and you do not have the answer yet. It is on the page, in the second hand.


### `shk14_act1`

> *Original `desc`:* Egil Thorvaldsen has a pressed anemone found between the pages of a water-damaged register. The register is unreadable. Only one annotation beside the flower survives: 'gathered at the moment of identification.' He needs to know what category a pressed flower belongs in and whether it qualifies as a document.

> *Revised `desc`:* On the Birka landing, Egil has a pressed anemone found between the pages of a water-ruined register. The register cannot be read. Beside the flower one note survives: 'gathered at the moment of recognition.' He needs to know where a pressed flower belongs, and whether it is a document at all.

> *Revised `hint`:* Decide which part is the document (INT · Nature, DC 12).

> *Original `passText`:* Filed: annotation as document, flower as preserved material supplement. You receive the Pressed Anemone.

> *Revised `passText`:* You file the note as the document and the flower as its material supplement. You receive the Pressed Anemone.

> *Original `failText`:* He cannot file a flower. File the annotation alone as a record of an unknown grief event, with the flower preserved as material accompaniment in a physical envelope.

> *Revised `failText`:* He cannot file a flower, and you have not yet found a way to say what else it is. The note beside it may be the way in.


### `shk14_act2`

> *Original `desc`:* Marta at the Visby archive: this annotation survives without its primary document. She wants to know: is the annotation a primary document in its own right, or is it permanently incomplete? She distinguishes botanical supplements that accompany surviving documents from this orphaned one.

> *Revised `desc`:* At the Broken Tooth in Visby, Marta, the Flemish intake clerk of the Hansa archive, says the note has outlived the document it belonged to. Is it a document in its own right, or forever incomplete? She keeps botanical supplements that travel with surviving records, but this one is orphaned.

> *Revised `hint`:* Tell an orphaned supplement from a fragment (INT · History, DC 13).

> *Original `passText`:* Logged: orphaned botanical supplement — annotation complete, primary document absent, flower preserved as material evidence of unknown loss. You receive Marta's Orphan Note.

> *Revised `passText`:* You put it to her that a fragment is part of a larger whole, while an orphaned supplement is whole and has only lost its context. She logs it: orphaned botanical supplement, the note complete, the record gone. You receive Marta's Orphan Note.

> *Original `failText`:* An orphaned annotation is just a fragment. Distinguish: a fragment is part of a larger whole; an orphaned supplement is complete in itself, it simply lacks context. The context is lost; the supplement is whole.

> *Revised `failText`:* She calls it a fragment, and you cannot yet say why it is not.


### `shk14_act3`

> *Original `desc`:* Ulrich von Gessert holds the anemone. He says every archive has objects like this — things preserved because the person who kept them could not throw them away, surviving their context through the weight of grief alone. He wants to know what the archive owes an object like this.

> *Revised `desc`:* In the scholars' quarter, Ulrich von Gessert holds the anemone. Every archive has things like this, he says: kept because the person who kept them could not throw them away, outliving their context by the weight of grief alone. He wants to know what the archive owes such a thing.

> *Revised `hint`:* Tell Ulrich what the archive owes the flower (INT · History, DC 11).

> *Original `passText`:* Stamped gently. Logged: grief-preserved botanical object — orphaned supplement to an unknown mourning record, kept by deliberate act whose motivation was presence at loss rather than evidentiary value. You receive Ulrich's Fourteenth Receipt. The Shakespeare archive is complete.

> *Revised `passText`:* You tell him the keeping is the document: someone chose to keep it, not as evidence but to be present at a loss. He stamps it, gently: grief-kept botanical object, orphaned supplement to an unknown mourning. You receive Ulrich's last receipt.

> *Original `failText`:* Grief is not an archival category. Reframe: the object was kept deliberately — someone chose to keep it. That choice is the document. Category: Object of Deliberate Preservation — kept not for evidence but for presence at a significant moment.

> *Revised `failText`:* 'Grief is not a category,' he says, and he is right. But someone chose to keep the flower, and that choice can be filed.

### The four Dante deliveries

### `flr_08_act5`

> *Original `desc`:* Weimar Archive, late afternoon. The three documents are laid out left to right: the folio, Fra Simeone's two authentication notes, Giacomo's analysis. Sweelinck reads without speaking for four minutes. Then: 'Giusto.' He sets the folio down. 'One word. Someone — Giacomo says a Beatrician glossator — endorsed the crossing as just. Not permitted. Not documented. Just.' He is quiet for a moment. 'Phlegyas ran the ferry. He recorded what he saw. And someone else came back and wrote just in the margin. That person was making a theological claim in a ferryman's operational record.' He picks up his pen. 'The ferryman counted. The endorser judged. The archive holds both.'

> *Revised `desc`:* In the Weimar archive in the late afternoon, the three documents are laid out left to right: the folio, Fra Simeone's two authentication notes, Giacomo's analysis. Sweelinck reads without speaking for four minutes. Then: 'Giusto.' He sets the folio down. 'One word. Someone — Giacomo says a Beatrician glossator — endorsed the crossing as just. Not permitted. Not documented. Just.' He is quiet for a moment. 'Phlegyas ran the ferry. He recorded what he saw. And someone else came back and wrote just in the margin. That person was making a theological claim in a ferryman's operational record.' He picks up his pen. 'The ferryman counted. The endorser judged. The archive holds both.'

> *Original `hint`:* Account to Sweelinck for the folio and both hands (CHA, DC 12).

> *Revised `hint`:* Account to Sweelinck for the folio and both hands (CHA · Persuasion, DC 12).

> *Original `failText`:* N/A — delivery act.

> *Revised `failText`:* Sweelinck files the folio with the ferry's operating records and does not mention the margin. The word 'just' goes onto the shelf unread, until you can show him why it matters.


### `flr_09_act5`

> *Original `desc`:* Weimar Archive, late afternoon. Four documents in sequence. Sweelinck reads each one and turns it face-down when finished. When all four are face-down, he sits still for a moment before writing. 'The sword was iron mixed with plumbum caeleste.' He sets Caterina's pages down. 'She thinks the source had experiential knowledge. I think she is right.' He is quiet for a moment. 'The poem describes the gate. The folio describes the procedure the poem implies but does not state. Bartolo kept it sealed for twenty-three years because the pilgrim asked him to.' He picks up his pen. 'First entry. The Gate of Purgatory — Procedural Record of the 1301 Intake, Source: Experiential. Every intake procedure leaves a record. This is the record.'

> *Revised `desc`:* In the Weimar archive in the late afternoon, four documents lie in sequence. Sweelinck reads each one and turns it face-down when finished. When all four are face-down, he sits still for a moment before writing. 'The sword was iron mixed with plumbum caeleste.' He sets Caterina's pages down. 'She thinks the source had experiential knowledge. I think she is right.' He is quiet for a moment. 'The poem describes the gate. The folio describes the procedure the poem implies but does not state. Bartolo kept it sealed for twenty-three years because the pilgrim asked him to.' He picks up his pen. 'First entry. The Gate of Purgatory — Procedural Record of the 1301 Intake, Source: Experiential. Every intake procedure leaves a record. This is the record.'

> *Original `hint`:* Account to Sweelinck for the folio and its witnesses (CHA, DC 12).

> *Revised `hint`:* Account to Sweelinck for the folio and its witnesses (CHA · Persuasion, DC 12).

> *Original `failText`:* N/A — delivery act.

> *Revised `failText`:* Sweelinck files the folio among the poem's commentaries, as interpretation, not procedure. Bartolo's twenty-three years of silence go unrecorded, until you can account for them.


### `flr_10_act5`

> *Original `desc`:* Weimar Archive, morning. Sweelinck examines the vellum first, before reading the letter. He touches it once with his fingertip, then removes his hand and reads. 'The double wave on the seal. White and gold.' He reads the two-column entry slowly. 'What was erased. What was restored.' He sets the letter down. 'Matilda tends the garden. She keeps the garden's records. This is the only record I have seen that describes what she records.' He reads Fra Pietro's analysis, then Ser Taddeo's. 'The author knew the Augustinian tradition. He organized his transcription using its vocabulary because that was the vocabulary that fit. He was not performing erudition; he was using the most precise framework available.' He picks up his pen. 'The garden has records. Someone should have expected that.'

> *Revised `desc`:* In the Weimar archive in the morning, Sweelinck examines the vellum first, before reading the letter. He touches it once with his fingertip, then removes his hand and reads. 'The double wave on the seal. White and gold.' He reads the two-column entry slowly. 'What was erased. What was restored.' He sets the letter down. 'Matilda tends the garden. She keeps the garden's records. This is the only record I have seen that describes what she records.' He reads Fra Pietro's analysis, then Ser Taddeo's. 'The author knew the Augustinian tradition. He organized his transcription using its vocabulary because that was the vocabulary that fit. He was not performing erudition; he was using the most precise framework available.' He picks up his pen. 'The garden has records. Someone should have expected that.'

> *Original `hint`:* Account to Sweelinck for the letter and its four witnesses (CHA, DC 12).

> *Revised `hint`:* Account to Sweelinck for the letter and its four witnesses (CHA · Persuasion, DC 12).

> *Original `failText`:* N/A — delivery act.

> *Revised `failText`:* Sweelinck files the letter under allegory. Matilda's two columns, what was erased and what was restored, sit in the wrong drawer until you can show him they are a registry.


### `flr_11_act5`

> *Original `desc`:* Weimar Archive, afternoon. Sweelinck opens the register to the last entry first. He reads: mortuus est. He closes the register and sits with it in his hands for a moment before opening it to the first page. He reads the register front to back. Then Fra Domenico's cipher identification. Then the White exile network letter. Then Ser Bartolomeo's comparative annotation in full. 'Twelve of fourteen predictions confirmed in the register. The registrant knew about the prophecy. He did not record it; he recorded its fulfillment. He watched what was promised come true, year by year, and he wrote it down. Not because it proved anything about the afterlife. Because it was accurate. And accuracy, to a notary, is a form of respect.' He picks up his pen. 'The Love that moves the sun and the other stars also, apparently, keeps accurate records.'

> *Revised `desc`:* In the Weimar archive in the afternoon, Sweelinck opens the register to the last entry first. He reads: mortuus est. He closes the register and sits with it in his hands for a moment before opening it to the first page. He reads the register front to back. Then Fra Domenico's cipher identification. Then the White exile network letter. Then Ser Bartolomeo's comparative annotation in full. 'Twelve of fourteen predictions confirmed in the register. The registrant knew about the prophecy. He did not record it; he recorded its fulfillment. He watched what was promised come true, year by year, and he wrote it down. Not because it proved anything about the afterlife. Because it was accurate. And accuracy, to a notary, is a form of respect.' He picks up his pen. 'The love that turns the sun and the stars, it seems, also keeps good records.'

> *Original `hint`:* Account to Sweelinck for the register and its comparison (CHA, DC 12).

> *Revised `hint`:* Account to Sweelinck for the register and its comparison (CHA · Persuasion, DC 12).

> *Original `passText`:* Sweelinck enters the register under Cacciaguida's Prophecy — Notarial Record of Fulfillment, 1302–1321, Registrant: Cavalcanti Collateral Branch. You receive the Archive Receipt: Prophecy Fulfilled. Quest complete.

> *Revised `passText`:* Sweelinck enters the register under Cacciaguida's Prophecy — Notarial Record of Fulfillment, 1302–1321, Registrant: Cavalcanti Collateral Branch. You receive the Archive Receipt: Prophecy Fulfilled.

> *Original `failText`:* N/A — delivery act.

> *Revised `failText`:* Sweelinck files the register as a prophecy, not as a notary's record of its fulfilment. The twelve confirmed entries wait in the wrong drawer until you can show him the difference.

## Appendix AJ — forty-second pass, *The Knight in the Panther's Skin* `tbs_c1`–`tbs_c5`

Every changed field, original then revised. A `hint` had no original.

### `tbs_c1a1`

> *Original `desc`:* The throne room of Queen Tinatin's Arabian court. The champion Avtandil is being formally commissioned to ride east and find a mysterious weeping knight. Tinatin descends her throne — something queens do not do — and places a sealed message capsule in Avtandil's palm. Her fingers do not linger. Her face does not change. You are assigned as escort to the border. The capsule is warm from being held.

> *Revised `desc`:* In the throne room of Queen Tinatin's court in Arabia, the champion Avtandil is commissioned to ride east and find a weeping knight no one can name. Tinatin comes down from her throne, which queens do not do, and puts a sealed message capsule in his palm. Her fingers do not linger and her face does not change. You are assigned to escort him to the border. The capsule is warm from her hand.

> *Revised `hint`:* Read what passes between the queen and her champion (WIS · Insight, DC 12).

> *Original `passText`:* You accept the charge and read the scene correctly: she has put herself in his pocket inside a case of bone, and smiled while doing it. The capsule will tell whoever finds him who sent him and why. You form up the escort detail.

> *Revised `passText`:* You see it for what it is: she has put herself in his pocket in a case of bone, and smiled while she did it. Whoever finds him will know who sent him and why. You form up the escort.

> *Original `failText`:* You hesitate at the door-post. Tinatin's attention remains on Avtandil. You are reassigned from escort-captain to escort-member. The commission still stands.

> *Revised `failText`:* You hesitate at the door-post, and Tinatin's attention stays on Avtandil. You ride out as one of the escort, not its captain. The commission stands.


### `tbs_c1a2`

> *Original `desc`:* Three days east, camped in pines. Avtandil is carrying something too large to set down. At the fire he opens his mail coat and takes out the capsule. He turns it in his fingers without opening it. 'She said: come back. Not as a command. The way you say something when you know you cannot make it a command.' The road ahead is unknown country. Your role is to keep the party safe and moving.

> *Revised `desc`:* Three days east, camped in pines, Avtandil is carrying something too heavy to set down. At the fire he opens his mail coat and takes out the capsule, and turns it in his fingers without opening it. 'She said come back. Not as a command. The way you say something when you know you cannot make it one.' The country ahead is unknown, and the party is yours to keep safe and moving.

> *Revised `hint`:* Keep the party's pace through the hard country (CON, DC 11).

> *Original `passText`:* You keep the party's pace and morale through difficult terrain without drawing attention to the weight he is carrying. By morning the outriders are rested and Avtandil has slept.

> *Revised `passText`:* You hold the pace through bad ground without once drawing attention to what he is carrying. By morning the outriders are rested and Avtandil has slept.

> *Original `failText`:* You push the pace too hard. A horse throws a shoe. Half a day lost. Avtandil waits without reproach while you arrange the repair.

> *Revised `failText`:* You push too hard and a horse throws a shoe. Half a day goes on the repair, and Avtandil waits without a word of reproach.


### `tbs_c1a3`

> *Original `desc`:* The shale road east of the Alazani ford, midday. Eight armed men from both treelines. Avtandil draws and you move to take the wider arc. In the fighting Avtandil takes a cut across his forearm. The message capsule's cord snaps in the scramble and it falls in the shale. You see it fall.

> *Revised `desc`:* At midday at a ford on the shale road east, eight armed men break from both treelines. Avtandil draws and you take the wider arc. In the fighting he takes a cut across the forearm, the capsule's cord snaps, and it falls into the shale. You see it fall.

> *Revised `hint`:* Fight the wider arc and reach the capsule (STR · Athletics, DC 13).

> *Original `passText`:* Both groups down. You retrieve the capsule from the stones before Avtandil's attention comes back to it. The seal is cracked but holding. You hand it back without comment. He stares at it: 'I thought it was gone.' You: 'It held.'

> *Revised `passText`:* Both groups go down. You take the capsule from the stones before Avtandil looks for it; the seal is cracked but holding. You hand it back without a word. He stares at it. 'I thought it was gone.' 'It held.'

> *Original `failText`:* The brigands are driven off but Avtandil retrieves the capsule himself from the stones. He finds it cracked. A wave of cold recognition crosses his face before he puts it away.

> *Revised `failText`:* The brigands are driven off, but Avtandil finds the capsule in the stones himself, cracked. Something cold crosses his face before he puts it away.


### `tbs_c1a4`

> *Original `desc`:* The border marker — a standing stone carved with the kingdom's device. The escort's commission ends here. Avtandil dismounts and looks east for a long time, then back west toward the court. 'If I'm not back in three years, tell her nothing. She will know.' He takes the cracked capsule from his neck and holds it out. 'Take this back to her. I don't need it found on a dead man.'

> *Revised `desc`:* The border stone is carved with the kingdom's device, and the escort's commission ends here. Avtandil dismounts and looks east a long time, then back west toward the court. 'If I am not back in three years, tell her nothing. She will know.' He takes the cracked capsule from his neck and holds it out. 'Take this back to her. I don't want it found on a dead man.'

> *Revised `hint`:* Give him the one answer that sends him on (CHA · Persuasion, DC 12).

> *Original `passText`:* 'She gave it to you. Not to me.' Long silence. He puts the capsule back inside his mail. He mounts. He does not look back again. He turned down the one thing that could have brought him home early — and that is exactly what she knew he would do.

> *Revised `passText`:* 'She gave it to you. Not to me.' A long silence. He puts the capsule back inside his mail, mounts, and does not look back again. He has turned down the one thing that might have brought him home early, which is exactly what she knew he would do.

> *Original `failText`:* You reach for it. He pulls it back at the last moment — not indecision, but recognition. He holds it a long time, then puts it back himself. He mounts without speaking.

> *Revised `failText`:* You reach for it, and at the last moment he pulls it back: not doubt, but recognition. He holds it a long time, puts it away himself, and mounts without speaking.


### `tbs_c1a5`

> *Original `desc`:* Three years later. The throne room, morning. Avtandil has returned with Tariel and the woman Tariel spent three years dying for. He places the cracked capsule — worn and darkened from three years at a warrior's skin — in Tinatin's hands. She opens it. She reads the two words inside. She holds it to the candle. The silk burns in three seconds. She holds the empty bone cylinder.

> *Revised `desc`:* Three years later, in the throne room in the morning, Avtandil has come back with Tariel and the woman Tariel spent three years dying for. He puts the cracked capsule, worn dark from three years against a warrior's skin, in Tinatin's hands. She opens it, reads the two words inside, and holds the silk to the candle. It burns in three breaths. She is left holding the empty bone.

> *Revised `hint`:* Watch the queen, not the court (WIS · Insight, DC 11).

> *Original `passText`:* 'It worked,' she says. Not to the court. To him. Avtandil crosses the room without protocol and takes her hand in front of everyone. The bone cylinder falls from her open palm and rolls across the stone floor. No one picks it up. You stand at the door-post where you stood three years ago.

> *Revised `passText`:* 'It worked,' she says, not to the court but to him. Avtandil crosses the room without ceremony and takes her hand in front of everyone. The bone cylinder falls from her palm and rolls across the floor, and no one picks it up. You stand at the door-post where you stood three years ago.

> *Original `failText`:* You arrive a moment late and see the ash settling from her palm. The room is very quiet. You understand what has just completed.

> *Revised `failText`:* You look up a moment late and see only the ash settling from her palm. The room is very quiet, and you understand what has just been finished.


### `tbs_c2a1`

> *Original `desc`:* Court physician Maro has tried food, water, medicines, three clergymen, two musicians, and the court jester. The warrior in the panther's skin lies on the cell floor and speaks only in verse — always the same woman, always her name, always the cadences of absolute loss. 'He will die within the month. Not from starvation, precisely. From refusing to be in the world.' She holds out a blank cedar tablet. 'Write down anything he says about her. I have run out of things to try.'

> *Revised `desc`:* The court physician Maro has tried food, water, medicine, three clergymen, two musicians and the jester. The warrior in the panther's skin lies on the cell floor and speaks only in verse, always of the same woman, always her name, always in the cadence of absolute loss. 'He will die within the month. Not from hunger, exactly. From refusing to be in the world.' She holds out a blank cedar tablet. 'Write down anything he says about her. I have run out of things to try.'

> *Revised `hint`:* Show Maro you see what might keep him alive (WIS · Insight, DC 12).

> *Original `passText`:* You tell Maro the difference between making someone want to live and finding the single remaining obligation that makes staying possible — that the question is not 'do you want to live' but 'who will do the one thing you have not yet done.' She hands over the tablet without another word. TOKEN GRANTED: The Name-Tablet.

> *Revised `passText`:* You tell her the question is not whether he wants to live but who will do the one thing he has not yet done: find the last obligation that makes staying possible. She hands you the tablet without another word. You receive the Name-Tablet.

> *Original `failText`:* 'You're going to tell him to think of people who love him.' She is not unkind. 'Come back at the afternoon bell with a better answer.'

> *Revised `failText`:* 'You are going to tell him to think of the people who love him.' She is not unkind. 'Come back at the afternoon bell with something better.'


### `tbs_c2a2`

> *Original `desc`:* The cell. The warrior recites the way a man prays when he has stopped expecting an answer: a woman whose face, when she turns it away, makes the world go dark. He says it three times. Then the letter-verse: about a woman who gave him a letter that he killed a man over. He says this one only once. It costs him more. He has stopped.

> *Revised `desc`:* In the cell the warrior recites the way a man prays when he has stopped expecting an answer: a woman whose face, turned away, makes the world go dark. He says it three times. Then a verse about a letter she gave him, which he killed a man over. That one he says only once, and it costs him more. Then he stops.

> *Revised `hint`:* Find the question he will answer (WIS · Insight, DC 12).

> *Original `passText`:* You ask about the letter — specifically, what happens to the letter's words when he is gone. After a long silence: 'The letter exists.' He says nothing more. But he has stopped reciting. You write 'the letter exists' on the cedar tablet. The blank is no longer blank.

> *Revised `passText`:* You ask about the letter: what happens to its words when he is gone. After a long silence he says, 'The letter exists.' Nothing more, but he has stopped reciting. You write it on the cedar tablet, and the blank is no longer blank.

> *Original `failText`:* The question was too direct. He turns his face to the wall. Try again — find the question he will answer before the approach is lost.

> *Revised `failText`:* The question is too direct, and he turns his face to the wall. There will be another chance, but not many.


### `tbs_c2a3`

> *Original `desc`:* The warrior is looking at the tablet. He did not expect anyone to write down what he said. Something changes in his face — not softening, exactly. Recognition. 'You wrote it down.' 'Yes.' 'Why?' He wants to know if you are writing down evidence, or writing down witness. These are different things.

> *Revised `desc`:* The warrior is looking at the tablet. He did not expect anyone to write down what he said, and something in his face changes: not softening, recognition. 'You wrote it down.' 'Yes.' 'Why?' He wants to know whether you are taking evidence or bearing witness. They are different things.

> *Revised `hint`:* Tell him why you wrote it down (CHA · Persuasion, DC 13).

> *Original `passText`:* You tell him: a man about to die has one remaining act — to put her name in a record that will exist after him; the record begins with what you wrote but is completed by what he writes; he is the only one who knows her name. After a long silence he takes the tablet and writes her name. He hands it back.

> *Revised `passText`:* You tell him that a man about to die has one act left, to put her name in a record that outlasts him; you began it, but only he can finish it, because only he knows her name. After a long silence he takes the tablet and writes it, and hands it back.

> *Original `failText`:* He goes still. The answer sounded like leverage. He is not wrong — it is leverage. Try again with fewer words. The argument is true; the delivery was wrong.

> *Revised `failText`:* He goes still. What you said sounded like leverage, and he is not wrong: it was. The argument is true, but you have said it badly, and he waits to see if you can say it plainly.


### `tbs_c2a4`

> *Original `desc`:* Two guards outside the cell. The court captain's voice through the planks: the physician's assessment is terminal; take him to the lower level before the morning count. They open the door ready to use force. If they move him now, the last conversation is over. They will stop at half health or if given a reason to wait.

> *Revised `desc`:* Two guards stand outside the cell, and through the planks you hear the captain: the physician's verdict is terminal, so take him to the lower level before the morning count. The door opens on men ready to use force. If they move him now, the last conversation is over.

> *Revised `hint`:* Hold the door until the guards think better of it (STR · Athletics, DC 12).

> *Original `passText`:* Both guards down or persuaded to wait. The cell is quiet again. The warrior watched without moving. 'You could have let them take me.' 'Yes.' He picks up the tablet and writes a place-name beneath her name — a direction, something specific. The tablet now holds three inscriptions.

> *Revised `passText`:* You hold the doorway until the guards decide the morning count can wait. The cell is quiet again. The warrior watched without moving. 'You could have let them take me.' 'Yes.' He picks up the tablet and writes a place-name beneath her name, a direction. The tablet now holds three inscriptions.

> *Original `failText`:* They take the warrior to the lower level. You follow. The conversation continues there — context harsher, the exchange not yet lost.

> *Revised `failText`:* They take him down to the lower level, and you follow. The conversation goes on there, in a harsher room, not yet lost.


### `tbs_c2a5`

> *Original `desc`:* 'If I write my name,' he says, 'it means I am agreeing to be found. To be someone she can ask for when she is free. It means I believe she will be free.' He looks up. He is not asking for hope. He needs you to have looked at the situation and found the belief reasonable.

> *Revised `desc`:* 'If I write my name,' he says, 'I agree to be found. To be someone she can ask for when she is free. It means I believe she will be free.' He looks up. He is not asking you for hope. He needs to know you have looked at the facts and found the belief reasonable.

> *Revised `hint`:* Tell him what you have seen that makes it reasonable (CHA · Persuasion, DC 11).

> *Original `passText`:* You tell him what you actually believe: the woman who sent a letter commanding a war rather than endure an unwanted marriage is not the kind who stays captive; writing his name is not hope, it is the single remaining obligation — to be findable. He takes the tablet. He writes his name. 'Take it to the physician. Tell her I will eat tomorrow.' TOKEN TAKEN: The Name-Tablet.

> *Revised `passText`:* You tell him what you believe: a woman who sent a letter that started a war rather than accept an unwanted marriage is not one who stays a prisoner, and writing his name is not hope but the last obligation, to be findable. He writes his name. 'Take it to the physician. Tell her I will eat tomorrow.' You give the Name-Tablet to Maro.

> *Original `failText`:* He sets the tablet down without writing. Name the one thing you have seen in the past hours that suggests she would act. He has been telling you about her. You should know.

> *Revised `failText`:* He sets the tablet down unsigned. He has been telling you about her all afternoon, and you have not yet found the one thing in it that says she would act.


### `tbs_c3a1`

> *Original `desc`:* A warrior in black armour has been at the mountain road crossroads for three days, turning away all who approach. He disarmed two military delegations without effort. You are the third delegation — alone, without drawn steel. He is not mad. He is not cursed. He is weeping with the absolute attention of a man who has decided that grief is the only honest thing left to do.

> *Revised `desc`:* At the mountain crossroads in Georgia, a warrior in black armour has turned back everyone who approached for three days, and disarmed two military delegations without effort. You are the third delegation, alone, with no steel drawn. He is not mad and not cursed. He is weeping with the whole attention of a man who has decided grief is the only honest thing left to do.

> *Revised `hint`:* See what the man at the crossroads is asking for (WIS · Insight, DC 12).

> *Original `passText`:* You sit down on the far side of the road and wait. You understand before speaking: a man who blocked a road for three days is not asking to be moved, he is asking to be seen. After an hour he speaks. You write what he says. He does not object. TOKEN GRANTED: Crossroads Inquiry.

> *Revised `passText`:* You sit down on the far side of the road and wait. A man who blocks a road for three days is not asking to be moved; he is asking to be seen. After an hour he speaks, and you write down what he says. He does not object. You receive the Crossroads Inquiry.

> *Original `failText`:* You speak first. He looks at you with the patience of a man who has turned down many approaches. You sit down instead and wait. You receive the inquiry at the afternoon bell.

> *Revised `failText`:* You speak first, and he looks at you with the patience of a man who has refused many approaches. You sit and wait instead, and he does not speak until the afternoon bell.


### `tbs_c3a2`

> *Original `desc`:* On the road to Tbilisi with the inquiry in hand, a royal courier intercepts you. The court wants the warrior declared mad and the road cleared by force. The inquiry contradicts this — the warrior is coherent and has stated specific conditions. The courier wants you to summarize it as 'incoherent grief-speech.'

> *Revised `desc`:* On the road to Tbilisi with the inquiry, a royal courier stops you. The court wants the warrior declared mad and the road cleared by force. The inquiry says otherwise: he is coherent and has named specific conditions. The courier wants you to report it as incoherent grief.

> *Revised `hint`:* Persuade the courier the written record speaks for itself (CHA · Persuasion, DC 12).

> *Original `passText`:* The warrior's conditions are specific and can be met; summarizing as madness closes the avenue. The courier accepts that a written record makes a verbal summary unnecessary.

> *Revised `passText`:* You show him the conditions are specific and can be met, and that calling them madness closes the only way through. He accepts that a written record makes his spoken summary unnecessary.

> *Original `failText`:* He files his own verbal report first. You file the inquiry alongside. Both reach the court. The verbal summary created a presumption you must now argue against.

> *Revised `failText`:* He rides ahead and gives his spoken report first. Your inquiry reaches the court beside it, but now it has a presumption of madness to argue against.


### `tbs_c3a3`

> *Original `desc`:* At the Georgian court in Tbilisi, a military commander wants to use the inquiry to identify and conscript the warrior — a man who disarmed two military delegations without injury is valuable. The inquiry was gathered as a record of grief, not a military assessment.

> *Revised `desc`:* At the court in Tbilisi a military commander wants the inquiry to find and conscript the warrior: a man who disarmed two delegations without wounding anyone is worth having. But the inquiry was taken as a record of grief, not a soldier's assessment.

> *Revised `hint`:* See the use the commander means to make of it (WIS · Insight, DC 11).

> *Original `passText`:* You see this before the commander does: the inquiry cannot be used as a scouting document without violating the terms under which the warrior spoke. You withhold the section on his fighting capability. The archive receives the complete document.

> *Revised `passText`:* You see it before he asks: used as a scouting report, the inquiry would break the terms on which the warrior spoke. You keep the passage on his fighting out of the commander's copy. The archive will have the whole.

> *Original `failText`:* The commander reads the full inquiry and adds a military note in the margin. It will travel to Weimar with both texts.

> *Revised `failText`:* The commander reads the full inquiry and writes a military note in its margin. It will go to Weimar with both.


### `tbs_c3a4`

> *Original `desc`:* A court historian wants to use the inquiry as evidence that the warrior is a named casualty from a recent battle — grief with an assigned cause. The inquiry records what he said, not what caused it. Assigning a cause the warrior did not name violates the record.

> *Revised `desc`:* A court historian wants the inquiry as proof that the warrior is a named casualty of a recent battle: grief with a cause attached. The inquiry records what he said, not what caused it, and a cause he did not name would falsify it.

> *Revised `hint`:* Persuade the historian to leave the question open (CHA · Persuasion, DC 11).

> *Original `passText`:* The historian receives a copy with the identity question explicitly unresolved. The archive holds more when it holds the ambiguity.

> *Revised `passText`:* You persuade him that the archive holds more when it holds the doubt. He takes a copy with the warrior's identity marked unresolved.

> *Original `failText`:* He adds an appendix identifying the warrior by inference. The inquiry travels with the appendix and the dissent.

> *Revised `failText`:* He adds an appendix naming the warrior by inference. The inquiry travels on with the appendix and your written dissent.


### `tbs_c3a5`

> *Original `desc`:* Weimar Archive. Sweelinck reads the inquiry. 'He sat at a crossroads for three days and wept. He was not mad. He had conditions. The court wanted him declared mad because madness allows a different kind of response than grief does.' He considers the category.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the inquiry. 'He sat at a crossroads for three days and wept. He was not mad. He had conditions. The court wanted him called mad because madness allows a different answer from the one grief does.' He considers where it belongs.

> *Revised `hint`:* Tell Sweelinck what the inquiry records (INT · Investigation, DC 11).

> *Original `passText`:* Sweelinck creates: Grief as Public Obstruction, First Entry. The Crossroads Inquiry: grief occupies public space with the full sincerity of a man who has nothing left to pretend with; the distinction between the cursed and the broken is the distinction the court must make before acting; the archive holds the statement of a man who asked to be seen, not moved.

> *Revised `passText`:* You tell him it is the statement of a man who asked to be seen, not moved, and that the line between the cursed and the broken is one a court must draw before it acts. Sweelinck opens a new heading: Grief as Public Obstruction, first entry, the Crossroads Inquiry.

> *Original `failText`:* Sweelinck files it under Unexplained Road Incidents. The document is accessible but the quality of the grief is lost in the category.

> *Revised `failText`:* Sweelinck files it under unexplained road incidents. It can be found, but the grief is lost in the heading.


### `tbs_c4a1`

> *Original `desc`:* The princess's tower in Tbilisi, late afternoon. A smuggler carries a letter from the highest window to a champion she trusts. You intercept it. He does not argue. The letter is sealed, wrapped in oilskin. Brief. You do not know if delivering it will start a war or condemn the princess to a marriage she has already refused in the only way available to her.

> *Revised `desc`:* Below the princess's tower in Tbilisi, late in the afternoon, a smuggler carries a letter from the highest window to a champion she trusts. You stop him, and he does not argue. The letter is sealed and wrapped in oilskin, and short. You do not know whether delivering it starts a war or leaves the princess to a marriage she has refused the only way she can.

> *Revised `hint`:* Understand what the letter will do the moment it is read (WIS · Insight, DC 12).

> *Original `passText`:* You understand what you hold: the sealed document that binds someone to an act of war the moment it is received. You carry it sealed toward the scholar in Aleppo who must receive it as a document, not an order. TOKEN GRANTED: The Nestan-Darejan Letter.

> *Revised `passText`:* You see what you hold: a sealed letter that binds its reader to an act of war the moment it is opened. You carry it sealed toward the scholar in Aleppo, who must receive it as a document, not an order. You receive the Nestan-Darejan Letter.

> *Original `failText`:* You hesitate long enough that the smuggler reappears with a second copy — she prepared for interception. You take both. The first is the original. The second complicates provenance.

> *Revised `failText`:* You hesitate long enough for the smuggler to come back with a second copy; she had planned for interception. You take both. The first is the original, and the second muddies its provenance.


### `tbs_c4a2`

> *Original `desc`:* Between Tbilisi and Aleppo, a Mamluk checkpoint. The officer recognizes oilskin-wrapped letters as the format used for political communications across the Georgian-Mamluk border. He wants to open it.

> *Revised `desc`:* South of Tbilisi, on the road to Aleppo, a Mamluk checkpoint stops you. The officer knows oilskin-wrapped letters: it is how political letters cross the Georgian-Mamluk border. He wants it opened.

> *Revised `hint`:* Persuade the officer it is scholarship, not politics (CHA · Persuasion, DC 13).

> *Original `passText`:* This is a scholarly courier carrying a case study in legal philosophy, not active political correspondence. The framing holds. The letter passes sealed.

> *Revised `passText`:* You tell him you carry a case study in legal philosophy to a scholar, not live political correspondence. He accepts it, and the letter passes sealed.

> *Original `failText`:* He opens it. He cannot read Georgian and seals it back, noting the language in his register. The letter travels with that notation.

> *Revised `failText`:* He opens it, finds he cannot read Georgian, and seals it again, entering the language in his register. The letter goes on with that note against it.


### `tbs_c4a3`

> *Original `desc`:* In Aleppo, a legal philosopher has been waiting for exactly this kind of document. He reads the letter: the command that was simultaneously an act of love and a declaration of war. A Mamluk court official then wants the letter as diplomatic evidence of Georgian instability.

> *Revised `desc`:* In the storytellers' quarter of Aleppo, a legal philosopher has been waiting for exactly such a document. He reads the letter: a command that was at once an act of love and a declaration of war. Then a Mamluk court official arrives and wants it as diplomatic evidence of Georgian instability.

> *Revised `hint`:* Persuade the official the letter is philosophy, not diplomacy (CHA · Persuasion, DC 12).

> *Original `passText`:* The letter is a philosophical document about the nature of command authority, not a diplomatic instrument; it goes to the archive, not the court. The official accepts the distinction with visible reluctance.

> *Revised `passText`:* You argue that it is a document about the nature of command, not a diplomatic instrument, and it goes to the archive, not the court. The official accepts the distinction with visible reluctance.

> *Original `failText`:* He claims diplomatic jurisdiction. The scholar files a counter-claim. The letter travels during the dispute and arrives with both claims attached.

> *Revised `failText`:* He claims diplomatic jurisdiction and the scholar files a counter-claim. The letter travels while they dispute it, and arrives at Weimar with both claims attached.


### `tbs_c4a4`

> *Original `desc`:* A second Aleppo scholar — a theologian — argues the letter should be suppressed: a woman commanding her lover to commit murder is sin, not love. The letter should not be preserved.

> *Revised `desc`:* A second Aleppo scholar, a theologian, says the letter should be suppressed: a woman commanding her lover to kill is sin, not love, and should not be kept.

> *Revised `hint`:* Show the theologian that keeping is not endorsing (WIS · Insight, DC 11).

> *Original `passText`:* The archive preserves the record of what happened, not a moral endorsement. Suppressing documents because they contain commands to sin destroys the record of every war started by a letter. He accepts the distinction between archiving and endorsing.

> *Revised `passText`:* You tell him the archive keeps the record of what happened, not a blessing on it; suppress every letter that commands a sin and you lose the record of every war a letter began. He accepts the difference between keeping and approving.

> *Original `failText`:* He attaches a theological caveat. The letter travels with both the analysis and the caveat.

> *Revised `failText`:* He attaches a theological caveat, and the letter goes on with the analysis and the caveat both.


### `tbs_c4a5`

> *Original `desc`:* Weimar Archive. Sweelinck reads the letter and the scholar's analysis. 'She was imprisoned before a marriage she did not choose. She had one instrument: a letter commanding an act she knew would cost him everything. The letter created the war, the crime, and the love story simultaneously.'

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the letter and the scholar's analysis. 'She was shut in a tower before a marriage she did not choose. She had one instrument: a letter commanding an act she knew would cost him everything. The letter made the war, the crime and the love story all at once.'

> *Revised `hint`:* Tell Sweelinck what kind of document the letter is (INT · Investigation, DC 11).

> *Original `passText`:* Sweelinck creates: Command Documents That Create Their Own Consequences, First Entry. The Nestan-Darejan Letter: the command that was simultaneously an act of love and a declaration of war; the only form of authority available to the imprisoned; the archive holds the letter and notes that the consequences were intended, accepted, and irreversible at the moment of sealing.

> *Revised `passText`:* You tell him it is the only authority the imprisoned had, a command whose consequences were intended, accepted and irreversible the moment it was sealed. Sweelinck opens a new heading: Command Documents That Create Their Own Consequences, first entry, the Nestan-Darejan Letter.

> *Original `failText`:* Sweelinck files it under Correspondence — Political Letters. Accessible but without the specific category it earned.

> *Revised `failText`:* Sweelinck files it under political correspondence. It can be found, but without the heading it earned.


### `tbs_c5a1`

> *Original `desc`:* Asmat has lived alone at the edge of Tariel's forest for two years. Not cursed, not compelled by any oath anyone witnessed. She stayed because someone had to, and no one else did. She needs a message carried deeper into the forest. She will not send it with anyone who does not understand why she is here.

> *Revised `desc`:* At the edge of Tariel's forest, off the Georgian mountain road, Asmat has lived alone for two years: not cursed, not bound by any oath anyone heard. She stayed because someone had to and no one else did. She needs a message carried deeper into the forest, and she will not send it with anyone who does not understand why she is there.

> *Revised `hint`:* Show Asmat you know waiting from watching (WIS · Insight, DC 11).

> *Original `passText`:* You understand: not pity, recognition. She needs to see you understand the difference between waiting and watching. She gives you both the message and her written vigil record — 'Someone should know what two years at the edge of a forest produces.' TOKEN GRANTED: Asmat's Vigil Record.

> *Revised `passText`:* It is recognition she wants, not pity, and you give it. She hands you the message and her written vigil record. 'Someone should know what two years at the edge of a forest produces.' You receive Asmat's Vigil Record.

> *Original `failText`:* She gives you the message but not the record. 'Come back with what he says. Then I'll show you the record.'

> *Revised `failText`:* She gives you the message but keeps the record. 'Come back with what he says. Then I'll show you.'


### `tbs_c5a2`

> *Original `desc`:* On the road toward Constantinople, a Byzantine scholar intercepts you at a waystation. He has heard of Asmat's vigil and wants to classify it as monastic vocation — the hesychast who chooses isolation in service of another's spiritual crisis. The vigil was not monastic. It was practical. She brought food and news.

> *Revised `desc`:* At a waystation on the road toward Constantinople, a Byzantine scholar stops you. He has heard of Asmat's vigil and wants to class it as a monastic vocation, the hermit who chooses solitude for another's spiritual crisis. It was not monastic. It was practical: she brought food and news.

> *Revised `hint`:* Persuade the scholar the vigil was labour, not vocation (CHA · Persuasion, DC 12).

> *Original `passText`:* The hesychast classification erases the labor and elevates only the suffering. The scholar receives the record as a document of practical care, not spiritual vocation.

> *Revised `passText`:* You show him that the hermit's reading erases the work and raises only the suffering. He takes the record as a document of practical care.

> *Original `failText`:* He adds a monastic classification to his notes. The record travels with both readings.

> *Revised `failText`:* He adds a monastic classification to his notes, and the record travels with both readings.


### `tbs_c5a3`

> *Original `desc`:* At the Byzantine court, a court lady wants the vigil record as legal evidence to argue for elevating servants who choose to stay beyond their obligation. The vigil record should not be used in a legal argument without Asmat's knowledge. It can be studied, not deployed.

> *Revised `desc`:* At the Byzantine court, a lady of the court wants the vigil record as legal evidence, to argue for raising servants who stay beyond their obligation. It should not be used in a lawsuit without Asmat's knowledge. It can be studied, not deployed.

> *Revised `hint`:* See what the court lady means to do with it (WIS · Insight, DC 12).

> *Original `passText`:* The court lady accepts the boundary. She receives a copy for study. The original continues to Weimar.

> *Revised `passText`:* You see where her argument leads and draw the line before she reaches it. She accepts it and takes a copy for study. The original goes on to Weimar.

> *Original `failText`:* She presents the record at a court session before you can intervene. The archive receives the original before the session's conclusion.

> *Revised `failText`:* She reads from the record at a court session before you can stop her. You get the original away to Weimar before the session ends.


### `tbs_c5a4`

> *Original `desc`:* A Byzantine archivist wants to file the vigil record under women's devotional literature — the same category as hagiographies of women who waited for martyred husbands. The vigil is a secular document, not a devotional one.

> *Revised `desc`:* In the Galata scriptorium a Byzantine archivist wants to file the vigil record with women's devotional writing, beside the lives of women who waited for martyred husbands. The vigil is a secular document, not a devotional one.

> *Revised `hint`:* Persuade the archivist it needs its own category (CHA · Persuasion, DC 11).

> *Original `passText`:* The archivist creates a new category: Solitary Vigil Records — Practical Care Under Impossible Conditions. He files Asmat's record as its first entry.

> *Revised `passText`:* The archivist opens a new category, Solitary Vigil Records: practical care under impossible conditions, and files Asmat's record as its first entry.

> *Original `failText`:* He files it under devotional literature with a note questioning the classification. Sweelinck will refile it.

> *Revised `failText`:* He files it with devotional writing, adding a note that questions the choice. Sweelinck will have to refile it.


### `tbs_c5a5`

> *Original `desc`:* Weimar Archive. Sweelinck reads the vigil record. 'She brought food and news for two years. She did not leave. She was not bound by oath. She stayed because someone had to, and she was there.'

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the vigil record. 'She brought food and news for two years. She did not leave. No oath held her. She stayed because someone had to, and she was there.'

> *Revised `hint`:* Tell Sweelinck what the vigil was (INT · Investigation, DC 11).

> *Original `passText`:* Sweelinck creates: Solitary Vigil Records — Sustained Witness in Impossible Conditions, First Entry. Asmat's Vigil: the person who remains when everyone with better options has left; care performed without witness, without reward, without the certainty of outcome; the archive names this witness as presence.

> *Revised `passText`:* You tell him it is the record of the one who stays when everyone with better options has gone: care given without witness, reward or certainty. Sweelinck opens a new heading: Solitary Vigil Records, Sustained Witness in Impossible Conditions, first entry, Asmat's Vigil.

> *Original `failText`:* Sweelinck files it under Women's Correspondence. The practical labor and the distinction are lost.

> *Revised `failText`:* Sweelinck files it under women's correspondence, and the work and the distinction are both lost.

### Hamlet's letter at `DNS`

### `shk_05_act1`

> *Original `desc`:* At the Birka landing, off a ship from Elsinore, you are handed the letter Hamlet wrote to Ophelia. It was for her alone, a declaration of love written in private. Her father Polonius read it aloud to King Claudius instead, and a private letter became a move in court politics.

> *Revised `desc`:* On the dock below the Danish court, where the royal couriers sail, you are handed the letter Hamlet wrote to Ophelia. It was for her alone, a declaration of love written in private. Her father Polonius read it aloud to King Claudius instead, and a private letter became a move in court politics.


### `shk_05_act2`

> *Original `desc`:* Polonius has men watching the landing. He does not want the letter in an archive, where it would show that he read his daughter's private letter to the king and used Hamlet's love as evidence.

> *Revised `desc`:* Polonius has men watching the dock. He does not want the letter in an archive, where it would show that he read his daughter's private letter to the king and used Hamlet's love as evidence.

> *Original `passText`:* You go out with the fish carts while the watchers count passengers. The letter stays inside your coat.

> *Revised `passText`:* You go out with the courier's porters while the watchers count passengers. The letter stays inside your coat.


### `shk_05_act3`

> *Original `desc`:* Ophelia came over on the same ship and waits by the boathouse. The letter is hers, and she has to choose to let it go: to let it become a record of what the court did with it, not a keepsake. You have to show her that the archive keeping her hurt is kinder than her carrying it alone.

> *Revised `desc`:* Ophelia waits by the boathouse at the end of the dock. The letter is hers, and she has to choose to let it go: to let it become a record of what the court did with it, not a keepsake. You have to show her that the archive keeping her hurt is kinder than her carrying it alone.

## Appendix AK — forty-third pass, *The Knight in the Panther's Skin* `tbs_c6`–`tbs_c9`

Every changed field, original then revised. A `hint` had no original.

### `tbs_c6a1`

> *Original `desc`:* The night before the assault on Kajeti, Tariel, Avtandil, and Pridon gather on the headland above Tbilisi harbor. The ritual requires each man to name the thing he would sacrifice for the others. Avtandil names his queen's command. Tariel names his grief — the most valuable thing he has left. Pridon names his kingdom. You witness. No one asked you to witness.

> *Revised `desc`:* The night before the assault on Kajeti, Tariel, Avtandil and Pridon gather on the bluff above the river at Tbilisi. The rite asks each man to name the thing he would give up for the others. Avtandil names his queen's command. Tariel names his grief, the most valuable thing he has left. Pridon names his kingdom. You are there as witness, though no one asked you to be.

> *Revised `hint`:* Hold all three oaths word for word (WIS · Insight, DC 11).

> *Original `passText`:* You hold the exact words of all three speakers in memory long enough to write them down. Three men, three names, in the order spoken. Tariel's last, because his was the hardest. TOKEN GRANTED: Brotherhood Oath Inscription.

> *Revised `passText`:* You keep the exact words of all three long enough to write them down: three men, three names, in the order spoken, Tariel's last because his was the hardest. You receive the Brotherhood Oath Inscription.

> *Original `failText`:* You write two accurately and paraphrase the third. You note the paraphrase. The record is honest about its own gap.

> *Revised `failText`:* You get two down exactly and the third only in paraphrase, and you mark the paraphrase as such. The record is honest about its own gap.


### `tbs_c6a2`

> *Original `desc`:* On the road south, a court official from Pridon's kingdom intercepts you. Pridon named his kingdom as the thing he would sacrifice — in political hands, this could be used as a territorial renunciation against him.

> *Revised `desc`:* On the road south an official from Pridon's kingdom stops you. Pridon named his kingdom as the thing he would give up, and in the wrong hands that line could be read as renouncing his territory.

> *Revised `hint`:* Persuade the official the oath is no renunciation (CHA · Persuasion, DC 12).

> *Original `passText`:* The inscription is a philosophical document about the nature of sworn brotherhood, not a political renunciation; it cannot be used to press a territorial claim. The older official to the younger: 'We're done here.' They go.

> *Revised `passText`:* You show him it records the nature of a sworn brotherhood, not a political act, and cannot be used to press a claim to land. The older official turns to the younger. 'We're done here.' They go.

> *Original `failText`:* He takes a copy. You retain the original. The copy is now on the road ahead.

> *Revised `failText`:* He takes a copy before you can stop him. You keep the original, but the copy is on the road ahead of you now.


### `tbs_c6a3`

> *Original `desc`:* In Damascus, a legal philosopher reads the inscription. A feudal administrator present wants to use it as evidence that sworn brotherhood is legally subordinate to feudal duty — that Avtandil's disobedience of King Rostevan was criminal and the oath was illegal.

> *Revised `desc`:* In the lower city of Damascus a legal philosopher reads the inscription. A feudal administrator with him wants it as proof that sworn brotherhood ranks below feudal duty: that Avtandil's disobedience to King Rostevan was a crime and the oath unlawful.

> *Revised `hint`:* See what the administrator wants the oath to prove (WIS · Insight, DC 12).

> *Original `passText`:* The inscription records what was sworn, not a legal ruling on its validity. The archive receives the evidence; the court makes the ruling. The scholar adds his analysis as a companion document.

> *Revised `passText`:* You see it in time and say so: the inscription records what was sworn, not a ruling on whether it was lawful. The archive takes the evidence; a court makes the ruling. The philosopher adds his analysis as a companion document.

> *Original `failText`:* The administrator adds a legal opinion in the margin. The inscription travels to Weimar with both the analysis and the legal challenge.

> *Revised `failText`:* The administrator writes a legal opinion in the margin, and the inscription goes on to Weimar with the analysis and the challenge both.


### `tbs_c6a4`

> *Original `desc`:* A Sufi theologian in Damascus argues the oath was the highest form of human act — the alignment of three souls to a single cause without material interest — and wants to file the inscription as sacred text. The inscription is a civil document, not a devotional one.

> *Revised `desc`:* A Sufi theologian in Damascus holds that the oath was the highest kind of human act, three souls aligned to one cause without gain, and wants the inscription kept as sacred text. It is a civil document, not a devotional one.

> *Revised `hint`:* Persuade the theologian to keep a copy, not the original (CHA · Persuasion, DC 11).

> *Original `passText`:* The sacred and the civil are not opposed; the inscription belongs in the archive, not a mosque library. The theologian copies it for his own study and releases the original.

> *Revised `passText`:* You tell him the sacred and the civil are not opposed, and the inscription belongs in an archive, not a mosque library. He copies it for his own study and lets the original go.

> *Original `failText`:* He requests the original. You decline and carry it. He has the copy.

> *Revised `failText`:* He asks for the original, and you refuse and carry it on. He keeps his copy, and his displeasure.


### `tbs_c6a5`

> *Original `desc`:* Weimar Archive. Sweelinck reads the inscription. 'Three men on a headland. Each named the most valuable thing he possessed as the price of what he was about to ask of the others. Avtandil named his queen's command. Tariel named his grief. Pridon named his kingdom. The archive has no category for this.' He creates one.

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the inscription. 'Three men on a bluff above a river. Each named the most valuable thing he had as the price of what he was about to ask of the others. Avtandil his queen's command. Tariel his grief. Pridon his kingdom. The archive has no category for this.' He means to make one.

> *Revised `hint`:* Tell Sweelinck what makes the oath different (INT · History, DC 11).

> *Original `passText`:* Sweelinck creates: Sworn Brotherhood Records, First Entry. The Kajeti Oath: the oath that overrides feudal obligation by requiring each man to name what the oath costs him; sworn friendship creates obligations that throne-oaths cannot — not because they are higher, but because they are different; what is named in brotherhood is given, not pledged.

> *Revised `passText`:* You tell him this oath binds where a throne's oath cannot, not because it is higher but because it is different: what is named in brotherhood is given, not pledged. Sweelinck opens a new heading: Sworn Brotherhood Records, first entry, the Kajeti Oath.

> *Original `failText`:* Sweelinck files it under Military Records — Pre-Battle Agreements. The specific character of the sworn gift is lost.

> *Revised `failText`:* Sweelinck files it under military records, agreements before battle. What was given is lost in the heading.


### `tbs_c7a1`

> *Original `desc`:* The night before departure. Pridon's map-maker produces the only tactical document for the assault on Kajeti: a tide-chart with three annotations — gate location, tower stairs, prisoner's window. No other copy exists. The fortress has never been taken. The plan requires the gate to be held from inside by someone with no exit strategy.

> *Revised `desc`:* The night before the march, Pridon's map-maker lays out the only plan of the assault on Kajeti: a tide chart with three notes on it, the gate, the tower stairs, the prisoner's window. There is no other copy. The fortress has never been taken, and the plan needs the gate held from inside by someone with no way out.

> *Revised `hint`:* Read the plan until you see what the gate costs (INT · Investigation, DC 12).

> *Original `passText`:* You read the plan completely enough to understand what the gate defends and why losing it loses everything. The gate is not the hardest part. The hardest part is staying in it when the noise stops. TOKEN GRANTED: Kajeti Assault Plan.

> *Revised `passText`:* You read it until you understand what the gate defends and why losing it loses everything. The gate is not the hardest part. The hardest part is staying in it when the noise stops. You receive the Kajeti Assault Plan.

> *Original `failText`:* You understand the gate but not the tower stairs. Pridon adds a verbal briefing. The plan still works.

> *Revised `failText`:* You understand the gate but not the tower stairs, and Pridon has to walk you through them by lamplight. The plan still holds.


### `tbs_c7a2`

> *Original `desc`:* On the road to Caffa, a Genoese commercial factor intercepts the party. He has heard there is a plan to assault a sea-fortress. He wants to buy the plan — to sell it to the fortress's owner.

> *Revised `desc`:* On the road toward Caffa a Genoese factor falls in with the party. He has heard there is a plan to storm a sea fortress, and he wants to buy it and sell it to the fortress's lord.

> *Revised `hint`:* Persuade the factor the plan is worthless to him (CHA · Persuasion, DC 13).

> *Original `passText`:* The plan is useless to the fortress's owner after the assault has launched — it is a historical document, not an intelligence asset. The factor accepts the argument with visible disappointment.

> *Revised `passText`:* You point out that once the assault is under way the plan is worth nothing to the lord: it is history, not intelligence. The factor takes it with visible disappointment.

> *Original `failText`:* He sends a rider ahead. You change the departure timing by one day. The plan still works.

> *Revised `failText`:* He sends a rider ahead, and you have to put the sailing back a day. The plan still holds.


### `tbs_c7a3`

> *Original `desc`:* In Caffa, the Genoese harbor master wants to document the assault plan as a model for future Black Sea fortress operations. The tide-chart and annotations are exactly the material the harbor authority should hold.

> *Revised `desc`:* In Caffa the Genoese harbour master wants to keep the plan as a model for future attacks on Black Sea fortresses. A tide chart with notes is exactly what his office collects.

> *Revised `hint`:* See why the plan will not serve a second time (WIS · Insight, DC 11).

> *Original `passText`:* The plan's value is specific to this fortress at this tide — a historical document of one assault, not a replicable model. The harbor master receives a copy with site-specific notations highlighted. The original travels.

> *Revised `passText`:* You see, and tell him, that it fits this fortress at this tide and no other: a record of one assault, not a method. He takes a copy with the site notes marked. The original travels.

> *Original `failText`:* He files it as general doctrine. You request it back on grounds of provenance. He releases it.

> *Revised `failText`:* He files it as general doctrine before you can speak, and you have to ask for it back on grounds of provenance. He gives it up, slowly.


### `tbs_c7a4`

> *Original `desc`:* The ship's captain, reading the plan for the night crossing, adds her own navigational notes — current charts, wind patterns, the exact heading for the gate approach in the dark. She wants to keep the plan with her navigational records.

> *Revised `desc`:* The ship's captain reads the plan for the night crossing and adds her own notes in the margin: the currents, the winds, the exact heading for the gate in the dark. She wants to keep the plan with her own sailing records.

> *Revised `hint`:* Persuade the captain her notes belong beside the plan (CHA · Persuasion, DC 11).

> *Original `passText`:* Her navigational notes belong in the archive alongside the plan, not in private records. She makes them a formal attachment. Both travel to Weimar.

> *Revised `passText`:* You tell her that her notes belong in the archive beside the plan, not in a private chest. She writes them up as a formal attachment, and both go to Weimar.

> *Original `failText`:* She keeps her notes. The plan travels without them. Sweelinck will note the gap.

> *Revised `failText`:* She keeps her notes, and the plan goes on without them. Sweelinck will see the gap.


### `tbs_c7a5`

> *Original `desc`:* Weimar Archive. Sweelinck reads the tide-chart and its annotations. 'Three men stormed a sea-fortress that had never been taken. The plan required the gate to be held from inside by someone with no exit. The tide-chart tells you where to approach and when. The annotations tell you where the stairs are. The plan had to work because there was no second plan.'

> *Revised `desc`:* In the Weimar archive, Archivus Sweelinck reads the tide chart and its notes. 'They stormed a sea fortress no one had ever taken. The plan needed the gate held from inside by someone with no way out. The chart tells you where to come in and when; the notes tell you where the stairs are. It had to work, because there was no second plan.'

> *Revised `hint`:* Tell Sweelinck what the plan records (INT · History, DC 11).

> *Original `passText`:* Sweelinck creates: Tactical Records — Impregnable Fortresses Taken, First Entry. The Kajeti Assault Plan: the single-use tactical document that succeeded because the alternative was not returning; the tide-chart as the record of how one fortress fell once, at one tide, in conditions that will not repeat; the gate that had to hold.

> *Revised `passText`:* You tell him it is a plan made for one use, that worked because the alternative was not coming back: how one fortress fell, once, at one tide, in conditions that will not come again. Sweelinck opens a new heading: Tactical Records, Impregnable Fortresses Taken, first entry, the Kajeti Assault Plan.

> *Original `failText`:* Sweelinck files it under Naval Records — Black Sea Operations. The specificity and the cost are lost in the category.

> *Revised `failText`:* Sweelinck files it under naval records of the Black Sea. The one tide, and the cost, are lost in the heading.


### `tbs_c8a1`

> *Revised `hint`:* Read what the lord's lawyers need the dedication to be (WIS · Insight, DC 12).


### `tbs_c8a2`

> *Revised `hint`:* Leave Tbilisi by the way he isn't watching (DEX · Stealth, DC 13).


### `tbs_c8a3`

> *Revised `hint`:* Persuade Amin to wait for the archive (CHA · Persuasion, DC 14).


### `tbs_c8a4`

> *Revised `hint`:* Read the junction before you ride into it (WIS · Perception, DC 12).


### `tbs_c8a5`

> *Original `desc`:* Archivus Sweelinck reads Rustaveli's dedication to Queen Tamar. He reads it carefully and slowly, as he reads everything. He sets it down. He says: 'This is the oldest copy of the dedication in any Western collection. Possibly in any collection outside Georgia.' He looks at you. 'And a local lord wants it as a property deed.' He does not phrase this as a question. He picks up his pen. 'Literary Records — Medieval Georgian — Royal Panegyric. Rustaveli's dedication to Queen Tamar, c.1207. A literary tribute in the Persian qasida tradition adapted for Georgian court poetry — not a political deed, not a statement of alliance, not an instrument of any kind other than literary. Filed under the poet's name and the patron's name. Cross-reference: TBS cycles 1-7, which derive from the poem the dedication introduces.' He writes the notation in the margin of the intake record: 'A dedication is a literary act. It does not transfer property, create alliances, or bind successors.' He closes the manuscript. 'The lord can read that notation when he applies for access.'

> *Revised `desc`:* Archivus Sweelinck reads Rustaveli's dedication to Queen Tamar, carefully and slowly, as he reads everything. He sets it down. 'This is the oldest copy of the dedication in any Western collection. Possibly in any collection outside Georgia.' He looks at you. 'And a local lord wants it as a property deed.' It is not a question. He picks up his pen. 'Literary Records, Medieval Georgian, Royal Panegyric. Rustaveli's dedication to Queen Tamar, c. 1207. A literary tribute in the Persian qasida tradition adapted for the Georgian court, not a political deed, not a statement of alliance, not an instrument of any kind but a literary one. Filed under the poet's name and the patron's. Cross-reference: the Knight in the Panther's Skin records already in this archive, which come from the poem this dedication introduces.' In the margin of the intake record he writes: 'A dedication is a literary act. It does not transfer property, create alliances, or bind successors.' He closes the manuscript. 'The lord can read that notation when he applies for access.'

> *Revised `hint`:* Let Sweelinck file it in his own words (WIS · Insight, DC 11).


### `tbs_c9a1`

> *Revised `hint`:* Understand what Mkhitaryan is really asking the archive for (WIS · Insight, DC 12).


### `tbs_c9a2`

> *Revised `hint`:* Persuade the claimant's men the ledger is already in transit (CHA · Persuasion, DC 13).


### `tbs_c9a3`

> *Revised `hint`:* Show the notary what Georgian law made of the sale (INT · History, DC 14).


### `tbs_c9a4`

> *Revised `hint`:* Spot the hired man before he spots you (WIS · Perception, DC 12).

> *Original `passText`:* You see him before he sees you — he is watching the main harbor road and you approach from the factor quarter's internal passage. He commits before he has the right position. The fight happens at the gate with the harbor behind you.

> *Revised `passText`:* You see him before he sees you: he is watching the main harbour road, and you come through the factor quarter's inner passage. He moves before he has his footing, and the fight at the gate is short. He ends it sitting in the road, and the harbour is behind you.


### `tbs_c9a5`

> *Original `desc`:* Archivus Sweelinck reads the ledger fragment. He reads the transaction entry: the specific date, the description of the prisoner, the price, the destination. He is quiet for a long time. 'This is a crime,' he says. 'Documented in a commercial ledger by the person who profited from it. And someone wants to use it as a deed of property.' He sets it on the table. 'Historical Records — Documents of Captivity. The archive receives this as a primary document of a specific illegal act of captivity, c.1200s, recording the forced transfer of a Georgian noblewoman. Cross-reference: TBS cycles 1-7, the Knight in the Panther's Skin — the events this ledger documents, and the rescue that followed, are the subject of Rustaveli's poem. The poem is in the archive. The crime the poem describes is now in the archive too.' He writes one more line in the intake record: 'Receipt by this archive does not constitute evidence of property title. A record of illegal captivity is not a deed. Any legal claim based on this document should cite this notation alongside the document itself.' He closes the ledger. 'The claimant can read that when he applies for access.'

> *Revised `desc`:* Archivus Sweelinck reads the ledger fragment: the date, the description of the prisoner, the price, the destination. He is quiet a long time. 'This is a crime,' he says. 'Written in a commercial ledger by the man who profited from it. And someone wants to use it as a deed of property.' He sets it on the table. 'Historical Records, Documents of Captivity. The archive receives this as a primary record of a particular unlawful captivity, in the early thirteenth century: the forced transfer of a Georgian noblewoman. Cross-reference: the Knight in the Panther's Skin records already in this archive. The events this ledger documents, and the rescue that followed, are the subject of Rustaveli's poem. The poem is in the archive. Now the crime it describes is here too.' He writes one more line in the intake record: 'Receipt by this archive is no evidence of title. A record of unlawful captivity is not a deed. Any claim that cites this document must cite this notation with it.' He closes the ledger. 'The claimant can read that when he applies for access.'

> *Revised `hint`:* Let Sweelinck write the refusal into the record (WIS · Insight, DC 11).


---

*© 2026 Paul Richeson — MIT License. See [LICENSE](../../LICENSE) for full text.*
