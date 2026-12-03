#!/usr/bin/env node
// SPDX-License-Identifier: MIT — Copyright (c) 2026 Paul Richeson
// check:textpack — the coc-textpack v1 exchange (docs/api/textpack.md) must round-trip.
//
// Live: every quest in play.html is emitted, parsed back and planned against the same
// world; the plan must hold zero changes and zero problems. A quest text the format cannot
// carry (a line beginning "=== " or "--- ", a field the parser misreads) fails here, before
// an editor pulls it and finds the apply refused.
// Selftest: the refusals — stale rev, code-valued field, empty body, unknown quest,
// non-text field, duplicate block — on a small fake world.
//
// Run: node scripts/check-textpack.js [--selftest]
'use strict';
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const WBAPI = require(path.join(ROOT, 'src', 'js', 'wbapi-core.js'));
const TP = require(path.join(ROOT, 'src', 'js', 'textpack.js'));

if (process.argv.includes('--selftest')) {
  let pass = 0, fail = 0;
  const ok = (c, m) => { if (c) pass++; else { fail++; console.log(`  ✗ ${m}`); } };
  const W = {
    questDb: {
      arc_1: { id: 'arc_1', type: 'side', title: 'One', desc: 'First line.\nSecond line.', hint: 'Go.', passText: 'Done.', activateNode: 'AAA' },
      arc_2: { id: 'arc_2', type: 'side', title: 'Two', desc: null, hint: 'h', passText: 'p', failText: 'f' },
      other_1: { id: 'other_1', title: 'Else' },
    },
    nodeMap: { AAA: { label: 'Alpha' } },
    birkaNpcs: {},
    _questSeq: { arc_2: { upstream: new Set(['arc_1']), downstream: new Set() } },
  };
  const e = TP.emitPack(W, { arcs: ['arc'] }, { brief: 'P1 hook' });
  ok(e.ok && e.quests === 2, 'an arc pulls its quests and no others');
  ok(/^# P1 hook$/m.test(e.text), 'the brief rides in the pack header');
  ok(/--- desc @fn/.test(e.text), 'a code-valued field is marked @fn');
  ok(/--- failText @new/.test(e.text), 'an absent core field is offered as @new');
  ok(/#ctx side · arc_1|after: arc_1/.test(e.text), 'the context line names the upstream quest');
  ok(/=== arc_1\n#ctx [^\n]*failText unshown/.test(e.text), 'a quest with no skill_check bit is marked: its failText is never shown');
  const p = TP.parsePack(e.text);
  ok(p.ok, `the emitted pack parses (${p.errors.join('; ')})`);
  const same = TP.planApply(W, p.blocks);
  ok(same.ok && same.changes.length === 0, 'an untouched pack is a no-op');
  ok(p.blocks.find((b) => b.id === 'arc_1' && b.field === 'desc').value === 'First line.\nSecond line.', 'a multi-line value round-trips');

  const edited = e.text.replace('Go.', 'Go north, past the mill.').replace(/--- failText @new\n/, '--- failText @new\nThe mill burns.\n');
  const plan = TP.planApply(W, TP.parsePack(edited).blocks);
  ok(plan.ok && plan.changes.length === 2, 'an edited body and a filled @new are the two changes');
  ok(plan.changes.some((c) => c.action === 'insert' && c.after === 'The mill burns.'), '@new inserts');

  const W2 = JSON.parse(JSON.stringify({ ...W, _questSeq: {} }));
  W2.questDb.arc_1.hint = 'Changed by someone else.';
  const stale = TP.planApply(W2, TP.parsePack(edited).blocks);
  ok(!stale.ok && stale.problems.some((x) => x.kind === 'stale' && x.field === 'hint'), 'a rev from before a concurrent edit is stale');

  const fn = TP.planApply(W, TP.parsePack(e.text.replace('# computed in code; not editable here', 'new words')).blocks);
  ok(!fn.ok && fn.problems[0].kind === 'locked', 'text written over a code-valued field is refused');
  const empty = TP.planApply(W, TP.parsePack(e.text.replace('\nGo.\n', '\n\n')).blocks);
  ok(!empty.ok && empty.problems[0].kind === 'empty', 'an emptied body is refused');
  const bad = TP.planApply(W, TP.parsePack(`#coc-textpack v1\n=== nope_1\n--- title @00000000\nX\n=== arc_1\n--- npc @00000000\nX\n`).blocks);
  ok(bad.problems.map((x) => x.kind).join() === 'unknown-quest,not-text', 'an unknown quest and a non-text field are refused');
  const dup = TP.parsePack(`#coc-textpack v1\n=== arc_1\n--- hint @a\nX\n--- hint @a\nY\n`);
  ok(!dup.ok, 'a field given twice does not parse');
  const stray = TP.parsePack(`#coc-textpack v1\nloose words\n`);
  ok(!stray.ok, 'text outside a field block does not parse');
  ok(!TP.emitPack(W, { arcs: ['missing'] }).ok, 'an unknown arc is an error, not an empty pack');
  const arcs = { quest_kg_01: 'quest_kg', ada02_act1: 'ada02', ath_c1a1: 'ath_c1', ist_c10a5: 'ist_c10',
    quest_d0201_a1: 'quest_d0201', shk6_act2: 'shk6', mq_1: 'mq', quest_1367_a_najera: 'quest_1367_a_najera' };
  ok(Object.entries(arcs).every(([id, a]) => TP.arcOf(id) === a), 'an arc is the id less its step, in all four step shapes');
  ok(TP.extractBrief('x\n<!-- textpack:brief -->\nA\nB\n<!-- /textpack:brief -->\n') === 'A\nB', 'the brief is cut from between its markers');

  if (fail) { console.log(`\n✗ check-textpack selftest: ${fail} FAILED, ${pass} passed`); process.exit(1); }
  console.log(`✓ check-textpack selftest: all ${pass} checks pass`);
  return;
}

WBAPI.load(path.join(ROOT, 'play.html'));
const e = TP.emitPack(WBAPI, { all: true });
if (!e.ok) { console.error(`✗ check:textpack — emit failed: ${e.error}`); process.exit(1); }
const p = TP.parsePack(e.text);
const plan = p.ok ? TP.planApply(WBAPI, p.blocks) : null;
const problems = p.ok ? plan.problems.map((x) => x.error) : p.errors;
const changes = plan ? plan.changes.map((c) => `${c.id}.${c.field} would change on a no-op round trip`) : [];
if (problems.length || changes.length) {
  console.error(`✗ check:textpack — ${problems.length + changes.length} finding(s):\n`);
  [...problems, ...changes].slice(0, 40).forEach((f) => console.error('  ' + f));
  process.exit(1);
}
console.log(`✓ check:textpack — ${e.quests} quests · ${e.fields} fields round-trip through coc-textpack v1 unchanged`);
