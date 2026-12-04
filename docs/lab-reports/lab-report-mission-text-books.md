<!-- SPDX-License-Identifier: MIT — Copyright (c) 2026 Paul Richeson -->

# Lab Report — The Mission-Text Pass, Book by Book

### What was removed, what was added, and why, for each source book in §TEXT-01

**Date:** 2026-12-04
**Subject:** quest text in `play.html`, written through `./bin/api textpack` and `./bin/api put`
**Backlog:** §TEXT-01; node moves §TEXT-10, §TEXT-12 to §TEXT-16; NPC defaults §TEXT-11
**Companion:** [`lab-report-textpack-directive.md`](lab-report-textpack-directive.md) §IV (every pass in
full) and its Appendices R to AK (every field, original then revised)

---

## Abstract

Most quest arcs in the game parody a public-domain classic, one prefix per book. A content
pipeline wrote them, and left the same kinds of defect everywhere: designer instructions where
the scene should be, notes where the outcome should be, labels like "TOKEN GRANTED" and "KYA
COMPLETE" in the player's text, failures that destroy what the next quest still carries, and
scenes that fire at the wrong place on the map. This report gives, for each book the pass has
finished, a short account in three parts: **removed** (the defects taken out), **added** (what
was written in), and **intent** (what the change is for). As of this report 2,009 of 2,723
quests (74%) carry a `hint`; 714 remain, in 24 groups.

## I. The intent common to every book

The pass changes wording, never the story (directive, §Source likeness). Each arc is treated as
written as intended: its cast, beats, frame and joke stay. Five aims recur in every book below:

1. **The scene in `desc`, the task in `hint`.** The player reads the description when the
   mission is offered and the hint in the journal while it is open. A description that ends
   "Persuade the scribe…" does the hint's job badly and its own not at all.
2. **Outcomes as events.** `passText` and `failText` say what happens, in the second person,
   crediting the player only with what the player does.
3. **No promise the engine does not keep.** A fail that "loses the scroll" when the next quest
   carries the scroll anyway is a lie the game tells; it becomes a cost (a day, a ducat, a scorch).
4. **No design vocabulary in player text.** Cycle names, token labels, "Quest complete."
5. **The scene where the map puts it** (D31). Where a matching node exists the quest moves to it
   (the user's rule (a), §TEXT-10); where none exists, the text is written to stand where it is.

Every hint takes one house form, `<instruction> (STAT · Skill, DC n).`, with stat and DC read from
the quest's own check, and CON written `(CON, DC n)` because CON has no skill.

## II. Book by book

### A. The Ramayana — `ada02`–`ada48` (235 quests)

**Removed.** Seed stubs: each act was a place name and "The document reaches its destination."
Ten titles cut off at 30 characters.

**Added.** Every field of every act, written from the episode the title names and the five act
subtitles. Where a subtitle names a text, the token is a 1367 scholar's writing about the Rama
story; where it names only people and acts, the episode is restaged in 1367, unnamed (D30).
Eighteen act NPCs set to Sweelinck. A reader's edition, `missions/rama.html`, with a print layout.

**Intent.** The only book written rather than revised: give 47 empty missions a story a player can
follow from the first drawer to the last.

### B. The Shah-Nameh — `kya` (60)

**Removed.** Place-fragment openings; five fails that promised a second check no quest runs;
"the KYA cycle", "KYA Complete", "the TOKEN's chain of custody"; two trips to cities no quest
sends you to; a designer's branch written into a `desc` ("or the opened-and-resealed case, if…").

**Added.** 60 hints. Three scenes written on "the Trebizond waterfront" while firing at Tabriz now
stand at Tabriz's caravanserai.

**Intent.** Wording and repair only: the arcs were written and good.

### C. Frithiof's Saga — `hft` (55)

**Removed.** The book's signature defect: nearly every `desc` ended on the designer's instruction.
Nine pass texts that explained the solution. "Frithiof's Saga is complete. The quest is done."

**Added.** 55 hints. Eight Ring's-court scenes moved to `RNG` (§TEXT-10, where the rule (a) was
set). The player put beside Frithiof at the mast in the storm, where the roll is.

**Intent.** Keep the two styles the book has (carrier arcs, then witness arcs) and make each read
cleanly in its own style.

### D. The Poetic Edda — `rkv` (55)

**Removed.** The same closing instructions; "The Poetic Edda series is complete" with four arcs
still to come; 35 off-frame NPCs (Grimani, Konstantinos, Fra Bernardo) that no text names.

**Added.** 55 hints. NPCs set to Sweelinck, the first book under §TEXT-11 (c).

**Intent.** The book whose census found §TEXT-11, the 319 quests defaulting to Alvise Grimani.

### E. The Song of Roland — `ost` (55)

**Removed.** Eight fails that destroyed what the next act carries ("The letter is destroyed", "The
mason's confession is burned"); "OST COMPLETE."; "the archivist" for Sweelinck; 35 off-frame NPCs.

**Added.** 55 hints. Six Birka-shore scenes moved to Aix, the Pyrenees and Roncevaux (§TEXT-12).

**Intent.** The book that set the rule now used everywhere: a fail costs something the story can
carry on from.

### F. Egil's Saga — `rix` (55)

**Removed.** "Keep moving." and "The thinking is not part of the delivery", a designer's note to
himself, on four road acts; Sonatorrek quoted in a translation's own words; the player credited
with Egil's runes and Egil's sword; 29 quests given to Isaac of York, the York node's resident.

**Added.** 55 hints. The road acts now cost half a day spent turning the document over. The
Sonatorrek lines paraphrased.

**Intent.** Likeness, never transcription, and the player's deeds kept apart from the hero's.

### G. The Knights of the Cross — `arn` (50)

**Removed.** A few closing instructions and fragment openings; "the vow parchment from cycle 4".

**Added.** 50 hints. Four scenes moved from the Kraków court to Jurand's castle and the Teutonic
border (§TEXT-13). The player holding Zbyszko's second horse at the duel's edge.

**Intent.** The best-written book of the census; touched lightly. Grunwald (1410) kept as written.

### H. Grettir's Saga — `vby` (50)

**Removed.** Closing instructions; five fails that ended the arc ("must turn back", "Someone else
will be strong enough"); 35 off-frame NPCs.

**Added.** 50 hints, with skills by beat (Medicine for the wound, Arcana for the rune-marks).
Grettir's swim moved from the Birka shore to Reykjaness (§TEXT-14).

**Intent.** Keep the saga's hard edge without letting a failed roll end a story the next quest
continues.

### I. Mandeville's Travels — `bey` (50)

**Removed.** Four fails that gave away the object the arc carries; "BEY Complete"; in the second
half, every field read as a design note: place-fragment openings, outcomes in semicolon clauses,
seven outcomes that told the player what to do.

**Added.** 50 hints; every field of `bey_c3`–`c7` rewritten as scene. The Regensburg inn moved
from Strasbourg to Regensburg. Sweelinck no longer clears a challenge at Regensburg while at Weimar.

**Intent.** Make the most note-like book in the census read as a story.

### J. Shakespeare — `shk` (47)

**Removed.** "SHK COMPLETE", "Quest complete.", "The Shakespeare archive is complete"; receipts
numbered Fifth to Fourteenth with no first four and no ninth; a fail in nearly every three-act
quest that gave the retry's answer; a clerk dating a seal to the 1520s in 1367; "Portia's bond".

**Added.** 47 hints. Ten scenes moved from Birka to London and Venice (§TEXT-15) and Hamlet's
letter to the Danish court's dock (§TEXT-16). Found on the way and fixed: four Dante deliveries
with "N/A — delivery act." as their fail and the *Paradiso*'s last line quoted in translation.

**Intent.** Anachronism kept where it is the arc's joke (Agincourt, the plays themselves);
removed where it is only an error.

### K. The Knight in the Panther's Skin — `tbs` (45)

**Removed.** "TOKEN GRANTED" and "TOKEN TAKEN"; a combat rule in a `desc` ("stop at half health");
three retry-answer fails; a contradiction (a passage withheld and the document delivered
complete); a harbour at inland Tbilisi; "TBS cycles 1-7" in Sweelinck's mouth.

**Added.** 45 hints. Tinatin's whole arc moved from the goblin cave to Arabia (§TEXT-16): the book
prefix `tbs` and the node code `TBS` had collided. The Caffa gate fight given an ending.

**Intent.** The first case where a node mismatch came from a code collision rather than a pipeline
default; worth a check in the books to come.

### L. The books before the census

The Odyssey and Iliad twins (`zth`, `ath`), Dante (`flr`), Tasso (`jrs`), Camões (`lis`), the
Birka originals and the small `quest_*` arcs came first. **Removed:** DCs written in descriptions
(267 quests), "the Fighter" for the player (221), hints that led with the check, combat stat lines
no data runs, progress reports in place of payoffs. **Added:** hints throughout, each arc given a
shape, an antagonist and a bookend (directive P4, P6, P8). **Intent:** establish the method on
the books with the clearest sources.

## III. What remains

714 quests: sixteen books of 35 (`lhr` Beowulf next, then `lcy`, `lgw`, `gci`, `inv`, `bhd`,
`sdq`, `plw`, `gdn`, `boo`, `alf`, `ksu`, `cdg`, `vie`, `erf`, `cid`) and partial remainders in
`ath`, `lis`, `mol`, `cph`, `jrs`, `ist`, `clr`. 195 quests still default to Grimani and are fixed
as their books pass. "Try again." closes 73 fail texts across the game, Beowulf's among them.

## References

[1] `docs/story/directive.md` — the method: principles P1–P8, §Source likeness, §Stub repair.
[2] `docs/lab-reports/lab-report-textpack-directive.md` — §IV passes, §VI-B decisions D1–D31, Appendices.
[3] `docs/backlog/BACKLOG-3-content-narrative.md` — the §TEXT-01 row and §TEXT-11.
[4] `docs/backlog/plan-archive.md` — §TEXT-10, §TEXT-12 to §TEXT-16 as shipped.

---

*© 2026 Paul Richeson — MIT License. See [LICENSE](../../LICENSE) for full text.*
