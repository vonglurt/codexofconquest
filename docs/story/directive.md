# directive.md — how mission text is written and reviewed

This is the method for reviewing the wording of a mission arc. It applies to the
player-facing text fields of every quest in `QUEST_DB`. One arc is reviewed at a time,
start to finish, then edited in one pass through the textpack (`docs/api/textpack.md`).

The house voice is fixed: short declarative sentences, dry, understated, people who know
more than they say. *"He does not explain how he knew."* The principles below sharpen that
voice. None of them licenses hype, exclamation, or explaining the joke.

## The eight principles, as quest rules

### P1 — Hook: break the prediction

The first sentence of `desc` must create a question the player cannot answer yet, then
the rest of `desc` partly answers it with something they did not expect. The hook is not
sensation; it is a pattern the mind latches onto. A sensory first line works well:
*"It started with the smell of lamp oil on a letter that should have been dry."*

**Test:** read only the first sentence. Can the player say what the mission is about?
Are they curious? It should be "not quite" and "yes".

### P2 — Establishing shot: orient before the problem

Before the trouble, the player must know four things: where we are, who is here, what the
mood is, and what to look at. A comparison beats a description: say what the place is
*like*. Disorientation costs comprehension; answer the four questions in the first two
sentences of `desc`.

**Test:** read the first two sentences. Can you name the place, the person, the vibe, and
the focus? If not, the player is working too hard.

### P3 — Word pictures: concrete beats abstract

The player remembers the image, not the summary. "Corruption", "danger", "the
investigation" leave nothing behind. A bloodstained map, a crow-marked tree, three torch
flashes do. Every `desc` and `passText` carries at least one detail of colour, pattern,
texture, smell or shine. If a single vivid detail is off-message, it will hijack the
mission — so the vivid detail must be the one that matters.

**Test:** close your eyes and hear the line read aloud. What do you see? If nothing,
rewrite. If you see the wrong thing, rewrite.

### P4 — Structure: pick the arc's shape on purpose

Every arc has a shape, and each quest is a beat in it. Choose one per arc and write it in
the arc's review note:

| Shape | Use when the arc should feel | Beats across quests |
| --- | --- | --- |
| Save the Cat | satisfying, rhythmic | opening image · theme stated · catalyst · midpoint twist · all is lost · finale |
| Problem–Agitation–Solution | urgent | problem · it gets worse · the way out |
| Hero's journey | transformative | leave the known · trials · return changed |
| And–But–Therefore | clear | this is so, *and* this; *but* this breaks it; *therefore* we act |

A two-quest arc is And–But–Therefore. Five or more can carry Save the Cat. The beat a
quest plays decides what its `desc` must do.

**Test:** label each quest in the arc with its beat. If two quests play the same beat, one
of them is padding or the shape is wrong.

### P5 — Chekhov's gun: every emphasised detail pays off

A named object, person, place or oddity in a `desc` is a promise. It must pay off in a
later `passText`, `hint`, item, flag, or another quest in the arc. An unpaid detail is an
open loop that breeds frustration, not curiosity. When everything shown matters, the
player starts hunting for connections.

**Test:** for each sentence, name its job — orient, hook, raise stakes, point the way,
plant, pay off. A sentence with no job is cut. List each plant and where it pays off; an
unpaid plant is either paid or removed.

### P6 — The villain: a bigger, hungrier mouse

Every arc has an opposing force with a face and a record, not a vague trouble. "The
harbour is unsafe" is weak. "The harbour master signs off every manifest twice and burns
the second copy" is a villain. Build it in four moves across the arc: stack the
consequences, name what is feeding it, show the remedies that already failed, and say why
they failed. `failText` is where the villain wins a round — it should make the threat
larger, not just say "try again".

**Test:** can you name the arc's antagonist in five words, and point to the line where
an earlier remedy failed?

### P7 — Sugar-coating: deliver the mechanic inside the drama

What the player must know — where to go, what stat is checked, what to carry — is the
medicine. Conflict, character, humour and motion are the sugar. Put the instruction inside
a person's mouth or an event, not in a bare imperative. `hint` may stay plain, but `desc`
and `passText` never read like a manual.

**Test:** strike every sentence that only instructs. Does the drama still tell the player
what to do? If yes, the struck sentences were dead weight.

### P8 — Bookend: return to the opening, changed

The last quest of an arc echoes something from the first — an image, a question, a
belief — and turns it. The ending is the one the player wants, reached by a route they did
not predict. Looking back, the whole arc should feel purposeful.

**Test:** remove the final `passText`. Does the arc still feel complete? If it does, the
ending is decorative and must be rewritten to close the opening's loop.

## The job of each field

| Field | Job | Principles |
| --- | --- | --- |
| `title` | A noun phrase with one concrete image or one tension. No generic "The Quest for X". | P1 P3 |
| `desc` | Hook in sentence one, establishing shot by sentence two, the villain or stake, one plant. | P1 P2 P3 P5 P6 |
| `hint` | Where and how, in one sentence, ideally spoken by someone or pinned to a visible thing. | P7 |
| `passText` | The payoff of a plant, a turn the player did not predict, one image to keep. | P3 P5 P8 |
| `failText` | The villain scores. The situation is worse or stranger, and the way back is implied. | P6 |
| `vignetteText` | Pure establishing shot: sense detail and mood, no instruction. | P2 P3 |
| `rumor` | A hook overheard: a question with no answer attached. | P1 |

## Source likeness: most arcs are parodies

Most arcs retell a public-domain classic: the Ramayana (`ada`), the Iliad and Odyssey
(`ath`, `zth`), the Arabian Nights (`bgw`, `cai`), the Shah-Nameh (`kya`), Dracula (`clj`),
the Nibelungenlied (`lbc`), the sagas and Eddas, Dante, Chaucer, Dumas, Scott and more:
54 source books, one prefix each. The pipeline that wrote them restaged each story in
1367 as a five-act token cycle: the token is **accepted**, **carried**, defended on the
**return**, and **recorded** at the Weimar archive by Sweelinck, in a dry, noir register.
The parody is in that frame: myth handled as paperwork, a goddess's ordeal as a judicial
review, the Sirens as a chest of wax tablets.

- **Treat the arc as written as intended.** Its beats, its cast, its frame and its joke are
  decisions, not drafts. The pass changes wording, never the story.
- **Likeness, not transcription.** Names, events and famous images may come from the
  source. No passage is lifted. The source is elaboration: it tells you which image the
  arc is quietly pointing at, so P3 and P8 can point at it more clearly.
- **Never explain the joke.** The player who knows the source should catch it; the player
  who does not should still get a complete, plain story.
- **When the source is unclear, ask.** The source summaries live in `1367-sources/`, which
  is not on every host. Ask the user for the book and background before guessing.

## Stub repair: pipeline-written arcs

Arcs from the pipeline often carry these defects. Each repair is wording only.

| Defect | Repair |
|---|---|
| Mechanics in `desc` ("Insight DC 12") with no `hint` | Move them to `hint` in the house form `(<STAT> · <Skill>, DC <n>)`, after a one-line instruction. Take stat and DC from the quest's `skill_check` bit, never from the prose |
| The player called "the Fighter" | "you" |
| Stage-direction `desc` ("Tigris river road checkpoint. Officer has a list.") | Full sentences in the house voice, P2 first |
| A fight, item or outcome the text promises but the quest's data does not run | Remove it from the text and file a backlog row. The text may not promise what the engine does not do |
| A title cut mid-word | Restore it when the arc makes the ending certain. Otherwise ask |

## Procedure, one arc at a time

1. **Pull** the arc: `./bin/api textpack <arc> --out build/textpack/<arc>.txt`. The pack
   carries every text field, its rev token, each quest's context line, and this
   directive's brief.
2. **Read the whole arc** before changing a word. Write the review note: the shape (P4),
   each quest's beat, the antagonist (P6), the opening image and its bookend (P8), and
   the plant → payoff list (P5).
3. **Edit** quest by quest against the field table and the tests. Keep facts fixed: node
   codes, NPC names, items, flags, numbers and game mechanics named in the text are
   load-bearing. Change wording, not world state.
4. **Trim the pack** to the blocks that changed. Leave rev tokens untouched.
5. **Dry run**, read the diff, then apply: `./bin/api textpack apply <file> --dry`, then
   without `--dry`.
6. **Verify**: `./bin/api get quest <id>` on a changed quest, then `npm run check:walk
   --prefix src`.
7. **Record** the review note in the arc's story doc under `docs/story/` (or a new section
   if the arc has none), so the next pass starts from the decisions, not from scratch.

## Hard limits

- Do not change any id, node code, NPC key, flag, item name or number by way of text.
- Do not add a clue the mechanics do not back. A plant with no payoff in data is a P5
  violation the text cannot fix; file it as a backlog row.
- Free movement is inviolable: no text may say a road is closed or a place is barred.
- A text field holding a function (`@fn` in the pack) is engine code; it is not edited here.
- Length: `desc` at most five sentences; `hint`, `passText`, `failText` at most three.

<!-- textpack:brief -->
DIRECTIVE (docs/story/directive.md) — review one arc, then edit:
P1 hook: desc's first sentence raises a question the player cannot answer yet.
P2 establishing shot: by sentence two, where / who / mood / focus are clear.
P3 word pictures: one concrete colour, texture, smell or shine per desc and passText.
P4 structure: choose the arc's shape; each quest is one beat; no two quests share a beat.
P5 Chekhov's gun: every emphasised detail pays off later; a line with no job is cut.
P6 villain: a named antagonist with a record; failText lets it win a round.
P7 sugar: instruction lives inside a person or an event, not a bare imperative.
P8 bookend: the last passText returns to the first image, turned.
Keep facts fixed (ids, nodes, NPCs, items, flags, numbers). House voice: dry, short, understated.
Edit only bodies; keep every "--- field @rev" header as pulled; delete blocks you leave alone.
<!-- /textpack:brief -->
