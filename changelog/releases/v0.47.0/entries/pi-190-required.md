---
title: Pi 1.9.0 required
type: breaking
authors:
  - mavam
prs:
  - 142
created: 2026-12-09T21:55:30.551816Z
---

pi-agents now requires Pi 1.9.0 or later, so update Pi before updating pi-agents. Let active `codemode` calls finish before upgrading, since Pi 1.9.0 updates the codemode sandbox prelude and refuses to replay unfinished 1.8.0 scripts. The update brings changes that agents benefit from:

- Agents' `codemode` tool uses Pi 1.9.0's shorter description and `api()` lookup for namespaces, tools, and search, supports dotted namespace calls (such as `tools.mcp.<server>.<tool>()`) and case- or punctuation-insensitive tool names (such as `tools.Bash`), tells scripts what non-text offered tools resolve to, and fixes `searchTools(query, { namespace })` ranking.
- Prompt-section and tool updates (such as MCP servers settling after startup) now patch only what changed instead of re-sending the entire prompt or tool list, reducing context growth and avoidable prompt-cache invalidation.
- MCP tools configured `direct` whose parameter names providers reject (such as `$vectorSearch`) automatically move to `codemode` and stay out of `tool_search` instead of failing agent requests, and on POSIX systems stdio MCP server process groups are cleaned up when a server exits on its own.
- Partial model patterns for spawning agents and profiles now prefer the lowest model rank (picking llama.cpp presets ahead of draft models), and agents share Pi 1.9.0's Google AI Ultra models and `LLAMA_BASE_URL` catalog refresh fix.
