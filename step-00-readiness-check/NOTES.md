# Step 00 notes: Are You Ready? Readiness Check

Route: FDE Hackathon
Hours: in class 3 · at home 0 · total 3

## What I built and how to run it

My fork `salmanzaman777/learn-mcp`, cloned with GitHub Desktop to `C:\dev\learn-mcp`, worked on in a Code-tab session of Claude Desktop (the README's fallback to a Claude project), with "never commit or push" in my first message.

### Tool versions

| Tool | Version |
| --- | --- |
| node | v24.24.0 (24.22.1 or later: OK) |
| npm | 11.13.0 |
| git | 2.52.0.windows.1 |
| cf | installed in Step 01 (with the step's own packages) |

### Skill self-tests

Self-tests: on Windows, work-checker 35 of 38 (failed: --run typecheck, two report-seal tests) and practice-questions crashed (mock-c file missing). On Linux at the same commit e518e39, run by my guide: 38 of 38 and 29 of 29. So it's a Windows issue in the bootcamp's scripts.

## My decisions

- I didn't let `npx` download `cf` in Step 00; it comes with Step 01's packages.
- I left auto mode, so I approve or refuse each command Claude runs.
- In `~\.claude\settings.json` I narrowed git to read-only commands (`status`, `diff`, `log`, `remote`), denied `git push`, `git commit` and `git tag`, and made `cf deploy`, `cf workers secrets` and `wrangler` ask first, for both Bash and PowerShell. A test `git push --dry-run` was refused in both.
- I found an old GitHub token in that settings file, deleted it on github.com, and removed it from the file.

## Readiness checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes (fork and clone; commit, tag and push done in GitHub Desktop after these notes) | Nothing needed |
| 2. The terminal | Yes | Nothing needed |
| 3. Reading TypeScript | Yes | Nothing needed |
| 4. HTTP, JSON and APIs | Yes | Nothing needed |
| 5. SQL basics | Yes | Nothing needed |
| 6. Keeping secrets safe | Yes | Nothing needed |
| 7. Working with Claude (Code tab fallback) | Yes | Nothing needed |

## Reflection

- What I learned: an instruction isn't a permission; only settings truly block a git push.
- What was hard, and how I got past it: getting Windows tools and Claude's permissions right, and I fixed it by checking each one before installing or changing anything.
- What I will learn next on my own: build my first remote MCP server on Cloudflare in Step 01.
