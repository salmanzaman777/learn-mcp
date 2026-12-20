# Good tool, bad tool: `create_note` vs `save`

The model never sees my code. Before it picks a tool, all it reads is the tool's **name, description, input schema and annotations**. Both tools below do the same thing, saving a note to KV, but they read very differently to the model.

- Good: `create_note` in [src/index.ts](src/index.ts) (registered)
- Bad: `save` in [src/bad-tool.ts](src/bad-tool.ts) (not registered)

## What the model sees

|             | Bad: `save`                                        | Good: `create_note`                                                                                                                     |
| ----------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Name        | `save`: save what?                                 | `create_note`: a verb and a noun                                                                                                        |
| Description | none                                               | What it does, when to use it ("note, remember, write down or save something"), and what it doesn't do ("never changes an existing one") |
| Inputs      | `data` (any string), `type` (any string, optional) | `title` (1 to 120 characters), `body` (1 to 5,000), `category` (one of five values, default `general`), each with a description         |
| Annotations | none, so hosts must assume the worst               | not read-only, not destructive, not idempotent                                                                                          |
| Result      | `"ok"`                                             | `Created note "…" (id).` plus the full note as structured content                                                                       |

## Why the good one gets called correctly more often

1. **Choosing the tool.** With other tools around, `save` competes with anything save-shaped, such as a draft order or a setting. Without a description, the model has to guess from one word. `create_note` names its object, and its description gives the phrases users actually say, so "remember to call Ali Traders" matches it.
2. **Filling in the arguments.** `data` gives no hint of shape, so the model invents one: a title on the first line, JSON, or a whole paragraph. The free-text `type` might become `"note"`, `"reminder"` or `"Customer"`, and nothing stops it. The good schema asks for exactly two short fields and an enum, so the model can't send a category that doesn't exist.
3. **Recovering from mistakes.** If the model sends something wrong to `save`, it's stored anyway, and nobody finds out. A bad call to `create_note` is rejected with the field and the reason (for example `title: Too big…`), so the model can fix it and try again.
4. **The next step.** `"ok"` has no ID, so the model can't read, show or delete what it just saved. `create_note` returns the ID and the note, ready for `get_note` or `delete_note`.
5. **Host behaviour.** With no annotations, Claude and ChatGPT can't tell `save` is harmless, so they treat it like any tool that changes data. The good tool's hints tell the host it adds data and deletes nothing.
6. **Directory review.** `save` would fail the Anthropic Directory checks: no `title`, `readOnlyHint` or `destructiveHint`.

## One more cost of the bad version

The good tools keep a note's title and category in KV metadata. `save` stores a blob with neither, so even if it shared their keys, `list_notes` couldn't show what it saved. A loose design doesn't only confuse the model; it also breaks the tools around it.
