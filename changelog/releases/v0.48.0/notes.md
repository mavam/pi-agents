This release upgrades pi-agents to Pi 1.12.0, where agents at high thinking levels no longer fail for good after a compaction. It also lets `pi -p` exit right after its answer when agents use OpenAI Codex models, and keeps logins that are being refreshed while agents close.

## 💥 Breaking changes

### Pi 1.12.0 required

pi-agents now requires Pi 1.12.0 or later. Let active `codemode` calls finish, then update Pi before updating pi-agents. Agents that you saved with earlier versions keep working, but a `codemode` script that was still running can't resume after the update.

The update brings changes that agents benefit from:

- Compaction no longer limits the length of its summary. At high thinking levels, the summary could hit that limit, and then every later message to the agent failed too.
- Each agent's system prompt now names its own model and provider.
- Agents with `codemode` see which MCP servers are still connecting. A script can call a tool such as `tools.mcp.docs.search({ query: "setup" })` before the server lists it. The call waits up to a minute for the tool to arrive, even when the script computes its name at runtime. Meanwhile the script pauses, also across a restart of Pi.
- Scripts get up to 1 MiB of a command's output from `bash` instead of the last 50 KB.
- When an agent directly calls a tool that only scripts can use, the error now says to call it from a script.
- File tools keep a leading `@` and Unicode spaces in paths, so agents can read and write files such as `@types/global.d.ts`.

*By @mavam in #144 and #146.*

## 🐞 Bug fixes

### Logins kept when agents close during a refresh

Quitting Pi or switching sessions could lose a login that an MCP server or shared extension was refreshing for your agents, so you had to sign in again. Closing agents now waits until Pi has saved the new token, for up to 16 seconds.

*By @mavam in #146.*

### pi -p exits once its agents are done

`pi -p` no longer hangs for about five minutes after its answer when an agent used an OpenAI Codex model. The agents' connections to the provider now close with them.

*By @mavam in #146.*

### Status of agents that wait for their agents

When you attach to an agent that waits for the agents it spawned, the status line now says so, and that your messages wait until they finish. It said `Working...` before.

*By @mavam in #146.*
