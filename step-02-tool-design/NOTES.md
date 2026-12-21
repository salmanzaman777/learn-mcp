https://learn-mcp-step-02.bi-genie.workers.dev/mcp

# Step 02 notes: Tool Design

Route: FDE Hackathon
Hours: in class 0, at home 6, total 6

I built this with Claude Code using the step's prompts, reviewed each change and personally tested all four tools in Claude and ChatGPT.

## What I built and how to run it

I added four notes tools (`list_notes`, `get_note`, `create_note`, `delete_note`) backed by Workers KV for persistent storage. I enforced input limits and categories, returned structured content with text summaries, marked reads as read-only and deletion as destructive, and handled missing notes, invalid cursors and KV outages.

All 9 tests passed. Run `npm install` followed by `npx cf dev`.

## Bad vs good tool design

Comparing `save` with `create_note` made me realise how much guesswork a precise name, description and schema eliminate. See [tool-design-comparison.md](tool-design-comparison.md).

## Testing with Claude and ChatGPT

Both correctly selected all four tools. Interestingly, ChatGPT deleted without confirmation as I had "Approve for me" enabled and reused conversation context instead of calling `get_note` again. Claude also saved my "remember" request to its own memory.

## Reflection

- What I learned: Annotations guide client behaviour but don't enforce it.
- What was hard, and how I got past it: A correct answer could be misleading, so I checked the actual tool calls.
- What I will learn next on my own: How MCP resources and prompts complement tools in Step 03.
