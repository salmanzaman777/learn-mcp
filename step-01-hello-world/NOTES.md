# Step 01 notes: Hello World: A Minimal Remote MCP Server on Cloudflare

Live server: https://learn-mcp-step-01.bi-genie.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 3 · at home 0 · total 3

## What I built and how to run it

I built a remote MCP server on Cloudflare Workers with two read-only tools. greet welcomes users by name, while get_time returns the current time for any IANA timezone, defaults to UTC, and provides a clear error for invalid inputs.

I used createMcpHandler with SDK v2 and exposed the server over Streamable HTTP at /mcp. To run it locally, execute `npm install` followed by `npx cf dev`, then connect the MCP Inspector to the `/mcp` endpoint using the host and port printed by `npx cf dev`.

## My decisions

- I pinned SDK v2 (@modelcontextprotocol/server 2.4.0), the exact version agents 0.37.1 expects, and kept SDK v1 out.
- I build a fresh McpServer for every request and keep no request data at module level.
- I turned traces off and kept logs on, to avoid extra charges.
- Both tools are read-only, and there's no sign-in yet because they return nothing private.
- I ran cf init in a temp folder and copied its files in, so it couldn't touch the bootcamp's README.

## Stateless test

One interesting challenge was ensuring statelessness. I started with a fresh `McpServer` instance per request, and the test passed. As an experiment, I then tried sharing a single instance across requests, but that caused HTTP 500 errors, so I went back to using a fresh instance per request. My test (test/stateless.test.ts) now passes all 20 simultaneous greet calls, with each response retaining its own name and request ID.

## Screenshots

Finally, I verified the integration with both Claude (claude.png) via a custom connector and ChatGPT (chatgpt.png) via a custom MCP server. Both successfully called greet and returned the same response:

"Hello, Salman! Welcome to Stockroom."

## Practice

Practice:

## Reflection

- What I learned: a stateless server builds a fresh McpServer for every request, so one user's call can't leak into another's. When I shared one server, it broke with HTTP 500s.
- What was hard, and how I got past it: cf init treats a folder that isn't empty as an existing project, so I ran it in a temp folder and copied the files in. Reading Cloudflare's long scope list before allowing sign-in took care too.
- What I will learn next on my own: Step 02, adding real tools and data to my MCP server.
