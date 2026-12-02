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
| §TEXT-01 | the pass itself, 669 arcs remaining, one per increment | P3 |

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


---

*© 2026 Paul Richeson — MIT License. See [LICENSE](../../LICENSE) for full text.*
