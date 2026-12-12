---
title: Pi 1.10.0 required
type: breaking
authors:
  - mavam
prs:
  - 144
created: 2026-12-12T09:00:21.431153Z
---

pi-agents now requires Pi 1.10.0 or later. Let active `codemode` calls finish, then update Pi before updating pi-agents. Pi migrates saved `pi.tool` tasks from version 4 to 5, but `codemode` version 3 can't resume unfinished version 2 scripts.

Each agent's system prompt now names its own model and provider. Agents with `codemode` also see which MCP servers are still connecting. A script can call a tool such as `tools.mcp.docs.search({ query: "setup" })` before the server lists it. The call waits up to a minute for the tool to arrive, even when the script computes its name at runtime.
