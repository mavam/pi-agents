This release upgrades pi-agents to Pi 1.9.0 with compact codemode discovery, minimal prompt updates, and safer tool schema handling. It also adds observer hooks so extensions can trace agent spawns, model responses, and tool calls without affecting agent behavior.

## 💥 Breaking changes

### Pi 1.9.0 required

pi-agents now requires Pi 1.9.0 or later, so update Pi before updating pi-agents. Let active `codemode` calls finish before upgrading, since Pi 1.9.0 updates the codemode sandbox prelude and refuses to replay unfinished 1.8.0 scripts. The update brings changes that agents benefit from:

- Agents' `codemode` tool uses Pi 1.9.0's shorter description and `api()` lookup for namespaces, tools, and search, supports dotted namespace calls (such as `tools.mcp.<server>.<tool>()`) and case- or punctuation-insensitive tool names (such as `tools.Bash`), tells scripts what non-text offered tools resolve to, and fixes `searchTools(query, { namespace })` ranking.
- Prompt-section and tool updates (such as MCP servers settling after startup) now patch only what changed instead of re-sending the entire prompt or tool list, reducing context growth and avoidable prompt-cache invalidation.
- MCP tools configured `direct` whose parameter names providers reject (such as `$vectorSearch`) automatically move to `codemode` and stay out of `tool_search` instead of failing agent requests, and on POSIX systems stdio MCP server process groups are cleaned up when a server exits on its own.
- Partial model patterns for spawning agents and profiles now prefer the lowest model rank (picking llama.cpp presets ahead of draft models), and agents share Pi 1.9.0's Google AI Ultra models and `LLAMA_BASE_URL` catalog refresh fix.

*By @mavam in #142.*

## 🚀 Features

### Hooks to trace agents

Extensions can now trace agents across spawns, requests, and tool calls. `onAgentResponse` observes each model response with its usage and stop reason, under a `requestId` that it shares with `onAgentRequest`. `onAgentToolStart` and `onAgentToolEnd` provide best-effort tool-task notifications with arguments, pre-finalization outputs, and diagnostics. `onAgentCreate` receives the parent's `agent_spawn` call ID, and `onAgentSpawn` lets an extension update its state when an agent spawns agents, so nested agents can link to the call that started them. Observer failures are reported and do not fail agents or block cancellation.

*By @wyattjoh in #143.*
