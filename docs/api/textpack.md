# textpack — quest wording out and back in one exchange

`coc-textpack v1` carries the player-facing text of any set of quests as one plain-text
file: pull it, edit the bodies, push it back. Every field carries a rev token, so a push
can prove it was made against what is on disk now. The method for *what* to write is
[`docs/story/directive.md`](../story/directive.md); its brief rides in every pack header.

## Commands

```
./bin/api textpack                                    # arc index: arc, quests, first title
./bin/api textpack quest_kg --out build/textpack/quest_kg.txt
./bin/api textpack quest_kg quest_wis --out build/textpack/two.txt
./bin/api textpack --ids mq_1,mq_2 --out build/textpack/mq.txt
./bin/api textpack --all --out build/textpack/all.txt
./bin/api textpack apply build/textpack/quest_kg.txt --dry
./bin/api textpack apply build/textpack/quest_kg.txt
```

An arc is a quest id less its step: `quest_kg_01` → `quest_kg`, `ada02_act1` → `ada02`,
`ath_c1a1` → `ath_c1`, `quest_d0201_a1` → `quest_d0201`; 644 arcs over 2,723 quests
(2026-12-02, after §TEXT-03 and §TEXT-05 retired 130 twin quests).
`./bin/api context --arc` still uses the older `_<n>`-only rule (§DX-02ms).

## Routes

| Route | Answer |
| --- | --- |
| `GET /api/textpack` | `{arcs:[{arc,count,first,title}]}` |
| `GET /api/textpack?arc=a,b` · `?ids=x,y` · `?all=1` | the pack, `text/plain` |
| `POST /api/textpack[?dryRun=1]` `{pack}` | `{changes, unchanged, problems}`; writes and autosaves once unless dry |

## The format

```
#coc-textpack v1
#scope arc=quest_kg quests=11
# DIRECTIVE (docs/story/directive.md) — …
=== quest_kg_1
#ctx side · LHR Birka → LCY Tilbury · npc yael · after: — · before: quest_kg_2
--- title @3fa9c2d1
The Kingsguard Muster
--- desc @9b01e4aa
Three lines
of text
--- failText @new
```

- `=== <id>` opens a quest. `--- <field> @<rev>` opens a field; its body runs to the next
  header. Trailing blank lines are dropped; inner newlines are kept.
- `#` lines outside a body are comments and context. The server ignores them.
- Fields: `title desc hint passText failText vignetteText rumor`. The first five are always
  listed; the last two only when the quest has them.
- `@<8 hex>` is the rev: sha256 of id, field and value at pull time.
- `#ctx … · failText unshown (no skill_check bit)` — the game shows `failText` only when a UQF
  `skill_check` resolves; on any other quest it is never displayed, so do not spend words on it.
  187 quests carried one on 2026-12-02.
- `@new` — the field is absent; a body inserts it, an empty body is no change.
- `@fn` — the field holds code; any text under it is refused.
- A body identical to the pulled value is no change. Delete blocks you leave alone, or
  leave them: both are no-ops.
- An empty body over existing text is refused; remove a field with `./bin/api unset`.
- No body line may begin with `=== ` or `--- `.

## Apply is all-or-nothing

The whole pack is checked before anything is written. Any of these rejects the pack with
409 and lists every problem, and nothing changes:

| kind | Cause | Fix |
| --- | --- | --- |
| `stale` | the field changed since the pull | pull again, redo that block |
| `locked` | text over an `@fn` field | edit it with `./bin/api put --fns` |
| `empty` | an emptied body | write text, or `./bin/api unset` |
| `unknown-quest` · `not-text` · `bad-line` | wrong id, field, or a reserved line start | correct the block |

A clean pack writes every change through the same `editField` path as `./bin/api put`,
then saves once (`autoSaved:true`). `check:textpack` proves every quest in `play.html`
round-trips through the format unchanged.
