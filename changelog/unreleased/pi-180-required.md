---
title: Pi 1.8.0 required
type: breaking
authors:
  - mavam
prs:
  - 139
created: 2026-12-04T09:14:20.212997Z
---

pi-agents now requires Pi 1.8.0 or later, so update Pi before updating pi-agents. The update brings changes that agents benefit from:

- Agents prepare images in `read` and tool results with `pi-durable`'s `pi-images` processor instead of Photon, decoding and resizing large images much faster with far lower peak memory.
- Agents' MCP connections support the stateless `2026-07-28` MCP protocol revision and `"protocol": "2026-07-28"` server entries in `mcp.json`.
- Agents' `codemode` scripts warn when a schema-less tool returns truncated nested text, allow local `const` or `let` declarations named `tools` or `console`, and support OpenRouter `/images` models as well as OpenCode and Baseten classifier models.
- Filtering `/messages` now accepts shifted characters and `Shift+Backspace` in terminals using the Kitty keyboard protocol or xterm `modifyOtherKeys`, and `/agents` matches parsed `j`/`k` keys under Kitty CSI-u.
- Loaded agent skills no longer keep full `SKILL.md` contents in memory, and Windows agents running under Git Bash handle shell commands longer than 8 KB reliably.
