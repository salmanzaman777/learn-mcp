https://learn-mcp-step-03.bi-genie.workers.dev/mcp

# Step 03 notes: Resources and Prompts

Route: FDE Hackathon
Hours: in class 0 · at home 5 · total 5

I built this with Claude Code using the step's prompts, reviewed each change, ran the curl check myself and tested in Claude, ChatGPT and the MCP Inspector. My guide drafted these notes and I rewrote them.

## What I built and how to run it

I exposed each note at note://{id}. resources/list shows titles and categories. resources/read returns Markdown or -32602 for a missing ID. Both create_note and delete_note send a list-changed notification.

My summarize_notes prompt takes an optional category as tag and tells the model to call list_notes and get_note. All 12 tests passed, including 9 from Step 02 and 3 new ones.

Run npm install, then npm run dev. Test with npm test and deploy with npm run deploy.

## Tools, resources and prompts

The model calls tools, the app or user attaches resources, and the user picks prompts. I could select my prompt in Claude but couldn't find it in ChatGPT. In Step 10, I'll turn it into a skill the model can select and load on demand as a resource. That way, any client that supports reading resources can access the same instructions without relying on a dedicated prompt menu.

| Feature | Type | Move? |
|---|---|---|
| All four notes tools | Tool | No |
| note://{id} | Resource | No. resources/list stops at 100. list_notes supports pagination. |
| summarize_notes | Prompt | Yes, to a skill in Step 10 |

## Notification check

I opened a subscriptions/listen stream in one PowerShell window and created a note in another. The first showed notifications/resources/list_changed (curl-notification.png).

Only listeners on the same Worker instance receive the notification. That's fine because it's a hint, and resources/list still reads directly from KV.

## Testing in clients

- Claude (claude.png) — I chose "Summarize my notes" from + → Plugins. Claude called list_notes and get_note but didn't offer the note as an attachment.
- ChatGPT (chatgpt.png) — It summarised my notes using the tools, but its + menu showed neither the note nor the prompt.
- MCP Inspector (inspector-resource.png, inspector-prompt.png) — Both the resource and prompt worked, confirming the client-side limitations.

## Reflection

- What I learned: The model decides when to call a tool, the app or user selects a resource, and the user initiates a prompt.
- What was hard, and how I got past it: Neither app showed my note as a resource, so I verified it independently in the MCP Inspector.
- What I'll learn next: How to add sign-in to my MCP server in Step 04.
