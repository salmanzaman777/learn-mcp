https://learn-mcp-step-04.bi-genie.workers.dev/mcp

# Step 04 notes: Sign-in with Better Auth and D1

Route: FDE Hackathon
Hours: in class 0 · at home 8 · total 8
Defence video: [To be added after recording]

Claude Code built the server, wrote the tests and drafted these notes. My guide reviewed every permission prompt. I created the GitHub OAuth app, entered the secrets, tested both clients, took screenshots and committed my work. Codex helped refine these notes.

## What I built and how to run it

My notes server now requires GitHub sign-in through Better Auth. D1 stores authentication data, while notes remain in Workers KV, private to each user. Only company admins can use list_company_members.

Run npm install, then npm run dev. Run npm test to test and npm run deploy to deploy. GitHub sign-in is configured only for the deployed server, so local testing relies on automated tests. All 85 passed before the last deployment.

## How the company is chosen and scopes note keys

My first sign-in created a company and made me its admin. Each request gets my user and company IDs from the verified token and checks my current role in D1.

The KV prefix org:{orgId}:user:{userId}:note: keeps notes private even within the same company. Neither ID comes from tool input.

The tests in test/isolation.test.ts confirm that colleagues can't list, read or delete my notes and that my own notes remain separate across companies.

Someone in one company goes straight through, while someone in several picks one on the "Choose a company" page while connecting, and switching company means connecting again. The server checks they belong to it, puts it in the token as org_id, and checks membership again on every token renewal and every /mcp call. test/auth.test.ts and test/identity.test.ts cover this, but I didn't try it live.

## My decisions

* GitHub sign-in to avoid password hashing exceeding the Free plan's 10 ms CPU limit.
* CIMD first, with DCR as a fallback for client registration.
* One GitHub OAuth app for the deployed server, with automated tests locally. This was my own change.
* 10-minute access tokens with refresh to limit exposure without repeated sign-ins.

## Testing in clients

* Claude sign-in (claude-sign-in.png): The approval page showed Claude, my company and the permissions requested.
* Claude (claude.png): I saved a note, listed my notes and listed my company's members.
* ChatGPT sign-in (chatgpt-sign-in.png): The connection succeeded without another approval prompt because I'd already granted access.
* ChatGPT (chatgpt.png): I retrieved the note I'd saved through Claude.

## Checked on the live server

|Check|Result|
|-|-|
|How Claude and ChatGPT identified themselves|Both used CIMD (Client ID Metadata Document)|
|/mcp without a token or with a fake token|401. Without a token, the response also pointed to the sign-in details|
|App identifying itself from an unknown site|Refused|
|Claude's identity with an incorrect return address|Refused|

## Security fixes

A security review led to these changes.

|Fix|How it was checked|
|-|-|
|Reject plain HTTP to prevent tokens travelling over unencrypted connections|Live, 403|
|Close the alternative registration route that bypassed rate limits|Live, 404|
|Remove unrestricted cross-origin access from browser responses|Live on refused requests and automated tests|
|Label self-registered apps as unverified because they can claim any name|Automated tests|
|Reject authentication secrets shorter than 32 characters|Automated tests|

## CPU time

Cloudflare's live logs showed that a typical authenticated /mcp request dropped from about 50 ms (64 requests) to 18 ms (22 requests). Token verification no longer builds the entire sign-in server, and tool schemas are built once when the Worker starts.

I confirmed that I'm on the Cloudflare Workers Free plan ($0/month). Of the 22 requests measured after optimization, 14 still exceeded the 10 ms CPU limit, although none failed.

## Reflection

* What I learned: The server remembers consent, and Worker secrets can only be set after the Worker exists.
* What was hard, and how I got past it: Reducing CPU usage was the hardest part. Removing repeated work cut it by roughly 64%, but successful requests didn't necessarily mean I was within the CPU limit.
* What I'll learn next: How to profile individual parts of a request and identify where the remaining CPU time is spent.

