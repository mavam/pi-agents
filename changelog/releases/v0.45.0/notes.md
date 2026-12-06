This release upgrades pi-agents to Pi 1.8.0 and records agents' model usage directly in Pi's session totals. Agents also switch to a faster, lighter image processor and support the stateless Model Context Protocol revision.

## 💥 Breaking changes

### Pi 1.8.0 required

pi-agents now requires Pi 1.8.0 or later, so update Pi before updating pi-agents. The update brings changes that agents benefit from:

- Agents prepare images in `read` and tool results with `pi-durable`'s `pi-images` processor instead of Photon, decoding and resizing large images much faster with far lower peak memory. Supported formats are PNG, JPEG, GIF, WebP, and BMP; rare tool-result formats that Photon previously converted (such as TIFF or PPM) are no longer re-encoded.
- Agents' MCP connections support the stateless `2026-07-28` MCP protocol revision and `"protocol": "2026-07-28"` server entries in `mcp.json`.
- Agents' `codemode` scripts warn when a schema-less tool returns truncated nested text, allow local `const` or `let` declarations named `tools` or `console`, and support OpenRouter `/images` models as well as OpenCode and Baseten classifier models. As in Pi 1.8.0, custom `models.json` entries that used `"api": "openrouter-images"` for chat-completions image models must switch to `"openrouter-chat-images"`.
- Filtering `/messages` now accepts shifted characters and `Shift+Backspace` in terminals using the Kitty keyboard protocol or xterm `modifyOtherKeys`, and `/agents` matches parsed `j`/`k` keys under Kitty CSI-u.
- Loaded agent skills no longer keep full `SKILL.md` contents in memory, and Windows agents running under Git Bash handle shell commands longer than 8 KB reliably.

*By @mavam in #139.*

## 🚀 Features

### Agents' usage counts in Pi's session totals

Pi's footer totals (tokens and cost), `/session`, and its breakdown by model now count what agents spend, including agents that agents spawned and their compactions, under the models they requested. An agent's usage counts once its answers finish, so the totals grow while agents work, and each answer counts once, also after Pi restarts, reloads, or crashes. Pi also records agents' usage as the session closes, so saved session totals count it (including print and JSON runs with a session file; JSON stdout stops before shutdown). Sessions started with an earlier version count their agents' past usage when you resume them.

Usage that shared extensions record with `pi.appendUsage()` in the tool twin now counts in Pi's totals too. Usage that agents' tools return with their results, such as their scripts' `models.classify()` and `models.generateImages()` calls, still shows only in the panel: extensions can record usage in Pi's session only under a model, and agent storage keeps tools' usage without one.

*By @mavam in #140.*
