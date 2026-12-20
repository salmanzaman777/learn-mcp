# Checker report: step check of step-01-hello-world

Made by the work-checker skill (scripts/check.py). No AI: the same files always give the same report. Saved unedited; to change it, run the check again.

**Read:** `step-01-hello-world\README.md` (its Submission checklist); the files in `step-01-hello-world`; git (tracked files, tags, changes); `npm run typecheck`, `npm test` and the architecture check; the live /mcp URL, called without signing in

## Exceptions to look into (6)

- [ ] NOTES.md: no `Practice:` line: step 22's scorer reads it (not graded)
- [ ] Git: no package-lock.json committed: pin versions
- [ ] The bootcamp's stack and tenancy rules (AGENTS.md): cloudflare.config.ts still sets nodejs_compat
- [ ] Typecheck, tests and architecture (--run): `npm typecheck` exited with code 127. What it said: [WinError 2] The system cannot find the file specified
- [ ] Typecheck, tests and architecture (--run): `npm test` exited with code 127. What it said: [WinError 2] The system cannot find the file specified
- [ ] The live server (--live): it answered HTTP 403: {"type":"https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1010/","title":"Error 1010: Access denied","st

## What the code checked

**Files the step asks for**

| Check | Result |
| --- | --- |
| `package.json` | yes |
| `cloudflare.config.ts` | yes |
| `tsconfig.json` | yes |
| `NOTES.md` | yes |
| `claude.png` | yes |
| `chatgpt.png` | yes |

**NOTES.md**

| Check | Result |
| --- | --- |
| NOTES.md starts with the live /mcp URL | yes |
| The URL is this step's Worker | yes |
| A Route line (one route kept) | yes |
| An Hours line with your hours | yes |
| Practice answers line (`Practice: 1 B, 2 D, …`) | **no**: no `Practice:` line: step 22's scorer reads it (not graded) |
| Reflection: what you learned | yes |
| Reflection: what was hard and how you got past it | yes |
| Reflection: what you will learn next on your own | yes |

**Git**

| Check | Result |
| --- | --- |
| `.dev.vars` (local secrets) is not committed | yes |
| `.env` is not committed | yes |
| `node_modules/` is not committed | yes |
| `.wrangler/` is not committed | yes |
| `.cloudflare/` is not committed | yes |
| `dist/` (build output) is not committed | yes |
| A lockfile is committed | **no**: no package-lock.json committed: pin versions |
| Tag step-01-done | not checked: not tagged yet: tag the commit in GitHub Desktop once the step is finished |
| Everything is committed | not checked: 12 changed or new file(s) not committed yet (review them in GitHub Desktop) |

**Secrets**

| Check | Result |
| --- | --- |
| No key, token, password or connection string in the step's files | yes |

**The bootcamp's stack and tenancy rules (AGENTS.md)**

| Check | Result |
| --- | --- |
| No wrangler config: the step is configured in cloudflare.config.ts | yes |
| No wrangler dependency | yes |
| compatibilityDate is set in cloudflare.config.ts | yes |
| No nodejs_compat flag (on by default from 2026-08-04) | **no**: cloudflare.config.ts still sets nodejs_compat |
| The Worker is named learn-mcp-step-01 | yes |
| No earlier step's name left in the config | yes |
| MCP SDK v2 (@modelcontextprotocol/server), not v1 | yes |
| No deprecated McpAgent class | yes |
| The server uses createMcpHandler | yes |
| Zod 4 is a dependency | yes |
| Input schemas are wrapped in z.object(...) | yes |
| package.json has a `dev` script | yes |
| package.json has a `deploy` script | yes |
| package.json has a `typecheck` script | yes |
| The deploy script uses cf, not wrangler | yes |
| No data kept in the Worker's memory between requests | yes |

**Typecheck, tests and architecture (--run)**

| Check | Result |
| --- | --- |
| `npm run typecheck` passes | **no**: `npm typecheck` exited with code 127. What it said: [WinError 2] The system cannot find the file specified |
| `npm test` passes | **no**: `npm test` exited with code 127. What it said: [WinError 2] The system cannot find the file specified |

**The live server (--live)**

| Check | Result |
| --- | --- |
| The live server answers `tools/list` at `https://learn-mcp-step-01.bi-genie.workers.dev/mcp` | **no**: it answered HTTP 403: {"type":"https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1010/","title":"Error 1010: Access denied","st |


Seal (lets `stepcheck` confirm this report is unedited): aa9d543d7e690add
