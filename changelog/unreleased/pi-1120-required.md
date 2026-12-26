---
title: Pi 1.12.0 required
type: breaking
authors:
  - mavam
prs:
  - 144
  - 146
created: 2026-12-12T09:00:21.431153Z
---

pi-agents now requires Pi 1.12.0 or later. Let active `codemode` calls finish, then update Pi before updating pi-agents. Agents that you saved with earlier versions keep working, but a `codemode` script that was still running can't resume after the update.

The update brings changes that agents benefit from:

- Compaction no longer limits the length of its summary. At high thinking levels, the summary could hit that limit, and then every later message to the agent failed too.
- Each agent's system prompt now names its own model and provider.
- Agents with `codemode` see which MCP servers are still connecting. A script can call a tool such as `tools.mcp.docs.search({ query: "setup" })` before the server lists it. The call waits up to a minute for the tool to arrive, even when the script computes its name at runtime. Meanwhile the script pauses, also across a restart of Pi.
- Scripts get up to 1 MiB of a command's output from `bash` instead of the last 50 KB.
- When an agent directly calls a tool that only scripts can use, the error now says to call it from a script.
- File tools keep a leading `@` and Unicode spaces in paths, so agents can read and write files such as `@types/global.d.ts`.
