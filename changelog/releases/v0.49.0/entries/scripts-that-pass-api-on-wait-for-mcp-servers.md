---
title: Scripts that pass api on wait for MCP servers
type: bugfix
authors:
  - mavam
prs:
  - 147
created: 2026-12-26T10:38:46.000000Z
---

After a restart of Pi, an agent's `codemode` script that passes `api` on, such as `names.map(api)`, now waits for MCP servers that are still connecting, as scripts that call `api()` directly already do.
