# Plan — the mission-text directive and the textpack exchange

Goal: review the wording of every mission arc against one written method, and edit that
wording with one API call to pull and one to push, safely, in bulk.

## Pieces

1. **`docs/story/directive.md`** — the method. Eight storytelling principles (hook,
   establishing shot, word pictures, structure, Chekhov's gun, villain, sugar-coating,
   bookend) restated as rules for UQF quest text, each with a pass/fail test the
   reviewer runs on a line. A per-field job table (`title`, `desc`, `hint`, `passText`,
   `failText`, `vignetteText`, `rumor`). A per-arc procedure. A checklist block between
   `<!-- textpack:brief -->` markers that the server copies into every pack.

2. **`src/js/textpack.js`** — pure functions, no server state:
   `rev(id, field, value)` · `emitPack(W, ids, opts)` · `parsePack(text)` ·
   `planApply(W, parsed)`. A rev is the first 8 hex of sha256 over id, field and the
   current value: the token that proves the editor saw what is on disk now.

3. **Routes** in `src/js/wbapi-server.js`:
   - `GET  /api/textpack` — arc index: arc, quest count, first title.
   - `GET  /api/textpack?arc=a[,b]` · `?ids=x,y` · `?all=1` — the pack, `text/plain`.
   - `POST /api/textpack[?dryRun=1]` with `{pack:"…"}` — diff against disk, refuse the
     whole pack on any stale rev or bad field, else write every change through
     `WBAPI.editField` and autosave once.

4. **CLI** `./bin/api textpack [arc…] [--ids a,b] [--all] [--out f]` and
   `./bin/api textpack apply <file> [--dry]`.

5. **Test** — `src/tests/textpack.test.mjs`, node only: emit → parse round trip, stale
   rev refusal, function-field refusal, unchanged blocks are no-ops.

6. **Docs** — `docs/api/textpack.md` (the format), index rows in `docs/design/index.md`.

## The format, `coc-textpack v1`

```
#coc-textpack v1
#scope arc=quest_kg quests=11
#… the directive brief, one # line each …
=== quest_kg_1
#ctx side · LHR Birka → LCY Tilbury · npc yael · after: — · before: quest_kg_2
--- title @3fa9c2d1
The Kingsguard Muster
--- desc @9b01e4aa
…
--- failText @new
```

- `#` lines outside a body are comments and context; the server ignores them on apply.
- A field block whose body is unchanged is a no-op. Delete any block you are not editing.
- `@new` marks an absent field; giving it a body inserts it.
- `@fn` marks a function-valued field; any change to it is refused.
- An empty body over an existing field is refused (removal is `./bin/api unset`).
- A body line may not begin with `=== ` or `--- `.

## Safety

- All-or-nothing: one stale rev, unknown id, or refused field rejects the pack, nothing
  written, every problem listed.
- Stale means the field changed since the pull; pull again and redo that block.
- `--dry` shows exactly what would change.

## Workflow, per arc

```
make wbapi
./bin/api textpack quest_kg --out build/textpack/quest_kg.txt
(Claude edits the file against directive.md)
./bin/api textpack apply build/textpack/quest_kg.txt --dry
./bin/api textpack apply build/textpack/quest_kg.txt
```

## Out of scope for v1

NPC dialogue arrays and node text. The same rev scheme extends to them later.
