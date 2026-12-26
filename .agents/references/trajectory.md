# Future Trajectory: `coding-agent`, `pi-durable`, and Pi Roam

Living strategy reference for tracking upstream
[`earendil-works/pi`](https://github.com/earendil-works/pi) across Pi releases,
guiding maintenance of the `coding-agent` bridge, and refining how `pi-agents`
evolves alongside Pi Roam (`apps/roam`, called `p4` until `2026-12-21`).
Update the [Release Log](#release-log) and refine the
[Expectations & Open Questions](#expectations--open-questions) on every Pi
release.

## Long-Term Picture

- **`packages/coding-agent` (`pi` CLI)** stays on `pi-agent-core` +
  `ExtensionFactory`. The `coding-agent` <-> `pi-durable` bridge (including
  the headless tool twin in `src/host/twin*.ts`) remains necessary for as long
  as `pi-agents` runs inside `coding-agent`.
- **Pi Roam (`apps/roam`)** is upstream's durable platform on Chord and
  `pi-durable`: one server per person, one `pi-durable` worker process per
  session, workspace/thing/tick permissions, web and desktop apps, and
  built-in plugins for the coding app, MCP, prompts, subagents, terminals,
  machines, and more. `a5c7226935` renamed it from `apps/p4` (`ERNDL-1192`),
  and it was announced as a
  [public alpha](https://earendil.com/posts/pi-roam/) the same day,
  `2026-12-21`. `@earendil-works/pi-roam` is public on npm, versioned with
  Pi, and plugins import its API from `@earendil-works/pi-roam/v1/...`.
- **Roam doesn't replace the CLI.** The announcement says so, and that Roam
  has no good terminal interface yet, though one is intended "further down
  the line".
- **`apps/p2`**, the older proving ground, was removed in `0fee867b55`
  (`2026-12-24`).

## How `pi-agents` Could Work With Roam

### Decision: no port, no plugin for now

Matthias decided this on `2026-12-26`, after an agent tried the built-in
subagents of Roam `1.12.0` (see [the trial](#what-the-trial-showed)).

1. Don't port `pi-agents` as a whole. Keep `coding-agent` as its host for
   terminal users.
2. In Roam, use the built-in subagents without `wait`.
3. Reconsider a small separate plugin in `roam/` in this repository, limited
   to `after`, stop on failure, one merged result, and a graph pane, if real
   use shows one of these:
   - The main agent skips or misorders steps in larger graphs or after a
     compaction.
   - Its extra turns get expensive on the models in daily use.
   - Not seeing which agent waits for which gets in the way.

### What Roam's subagents cover

`plugins/subagents` (`ERNDL-1631`) gives scripts one tool per action in the
namespace `pi__subagents__tools`: `spawn`, `send`, `answer`, `update`,
`stop`, and `list`. Subagents need code mode.

- **Covered:** named, persistent agents with their own model, location, and
  tools; `context: "fresh" | "fork"`; messages to the main agent and between
  siblings; and reports back to the sender. In scripts, `wait: true` returns
  the answer, `once: true` also archives the agent, and `schema` asks for a
  structured answer. `answer({ name })` in a script passes a result on to
  another agent unchanged.
- **Missing as features:** background graphs with `after`, stop on failure,
  and one merged result. Without `wait`, the main agent does all three
  itself, one turn per report.
- **Missing:** agents that start agents (only the main agent spawns);
  interrupting with a replacement message; and built-in profiles.
- **`wait` isn't durable.** A script that waits for a spawn or a send fails
  when the worker or server restarts, with "was interrupted and may have
  partially run". The subagent works on, but its answer never reaches the
  main agent: the carrier task marks it as delivered to the waiting call
  (`settled` in `tasks.ts`), whether or not that call still exists. A script
  timeout loses the answer the same way. The cause is that `waitFor()` in
  `tool.ts` waits with `api.waitForTask()`, which doesn't park the call, and
  that `spawn` declares no `replay`. A plugin reload doesn't interrupt it.
  Check on every release whether waiting calls park.

### What the trial showed

One agent used Roam `1.12.0` on `2026-12-26` with Gemini 3.8 Flash, mostly
one run per scenario. Claude and GPT models, graphs of more than seven
agents, real model errors, and a compaction during a graph are untested.

- **Without `wait`:** a fan-out, pipelines, follow-ups, and a seven-step
  graph ran in order. Each result arrived once, also after killing the
  worker or the server, and the main agent answered questions meanwhile. Its
  own turns were $0.10 of $0.37 for the seven steps.
- **With `wait`:** every restart broke the script. The person's messages
  waited until it ended, for over four minutes in one case. The main agent
  recovered poorly: it repeated work, polled, or went astray.
- **Models choose `wait` by default:** in 4 of 4 runs unless asked for
  background work, and in 0 of 5 with this rule in the project's
  `AGENTS.md`:

  > Start subagents and message them without `wait` or `once`, then end your
  > turn: their answers arrive as messages, also after a restart. When one
  > needs the answers of others, start it once those have arrived. Don't
  > retype their answers: in the script that starts it, read each with
  > `answer({ name })` and put its `text` into the task. Until the last
  > answer is in, reply to each with one short line and call no other tools.

- **Web UI:** a bar, a list grouped by state, a card per spawn, and a tab per
  agent. Neither shows dependencies or steps that haven't started. After a
  restart, waiting spawns show as failed although their agents work on.
- **Upstream bugs seen, not reported:** the lost answers above; Google Vertex
  with Application Default Credentials signs in, but every request asks to
  sign in again (`NO_AMBIENT` in `plugins/providers/stored-credential.ts`);
  and `bash` commands outlive a killed worker while the agent runs them
  again.

### What third-party plugins show

- **`pi-offload-roam` `0.8.0`** (JohnnyTheTank/pi-offload, `2026-12-23`) runs
  durable background agents of its own through the public `/v1` API. It
  registers them with `AgentKind.addAgent`, so they appear in Roam's
  subagent list, and submits work through its own tasks instead of the
  built-in spawn. Its engine is shared between hosts: the host passes in its
  `pi-durable` module. After a server kill, both results of a trial run
  arrived once. That makes a graph plugin feasible without private imports.
- **`pi-roam-power-pack` `0.1.1`** has a `fusion` plugin that adds role
  profiles on top of the built-in subagents by resolving them into spawn
  parameters.

### A thin plugin, if one is needed

- **Server:** an inheritable tools kind with workspace permissions, following
  `SubagentToolsKind`. Use the existing session agent thing for membership.
- **Worker:** graph tasks and tools through `thingHarness` and
  `SessionHarness` (`/v1/worker/harness`). Submit agents' work from its own
  tasks, as `pi-offload-roam` does, so no individual reports are sent beside
  the merged one. Verify that a restart mid-graph neither duplicates nor
  loses results.
- **Web:** a graph pane via `SessionParts` / `sidePart()` and tool cards via
  `toolCard` (`/v1/web/transcript`).

The session worker already supplies Durable, models, environments, prompts,
MCP, image fitting, `codemode`, and transcripts. The twin, session locks,
storage, retention, and terminal views stay with `coding-agent`.

To share `src/agents/` between hosts, first decouple
`src/agents/extensions.ts`, `creation.ts`, `projection.ts`, and
`spawn-support.ts` from `../host/{tools,prompt,twin-tools,working}.js`, since
`tools.ts` and `prompt.ts` import `@earendil-works/pi-coding-agent`. Keep
`src/agents/` free of direct `coding-agent` or Roam imports
(`tests/architecture.test.ts` enforces only the inverse boundary: just
`src/host/`, `src/agents/`, and `src/ui/attach.ts` may import `pi-durable`).

### Concrete Roam constraints to design around

- **One public API:** built-ins and external plugins import the same
  `/v1/<plugin>` and `/v1/<facet>/<plugin>` contracts (`ERNDL-1704`). It is
  published, but the product is an alpha: pin the version in tests.
- **One registry and settings writer:** register agents with
  `AgentKind.addAgent` (`/v1/sessions`). If creating a conversation directly,
  follow the native order: commit the anchor and conversation, register its
  name and initial choices (agents only), then wait until the worker applies
  the settings before submitting. Account for orphan cleanup if registration
  fails. Change the model, location, and tools through `AgentKind`, not
  `Durable.configure()`, which server settings can overwrite.
- **Native sender attribution:** `InputAuthor` (`/v1/harness`) identifies
  messages between agents as `conversation`, reports as `subagent` with
  `outcome: "answered" | "failed" | "stopped"`, and messages from another
  session's agent as `agent`. Prefer it over parsing `<sender>` text.
- **Across sessions:** the `agent-to-agent` plugin (`ERNDL-726`,
  `2026-12-20`) lets the main agents of different sessions message, ask, and
  stop each other, within limits set per place and by each session's inbox.
  Subagents don't get these tools. `pi-agents` stays within one session.
- **Runtime floor:** Node `>=26.15.1`. Windows is in progress
  (`ERNDL-1059`).

## Maintenance Posture While on `coding-agent`

- Treat the `coding-agent` tool twin as **feature-complete** (bug fixes and
  config-schema parity only).
- Do not replace the twin with a bespoke `@earendil-works/pi-mcp` runtime
  inside `pi-agents` (more code, same duplicate connections, still needs a
  twin for shared extensions).
- Do not spend effort chasing low-odds `coding-agent` core hooks unless
  upstream signals interest first.
- Adopt clean `coding-agent` / `pi-durable` / `pi-tui` unlocks as they ship
  (e.g., `createNodePiImages()`, `decodePrintableKey()`, and
  `pi.appendUsage()`).
- Keep tracking `@earendil-works/pi-durable` releases so `src/agents/` stays
  aligned with Roam's substrate.

## Expectations & Open Questions

Revisit and refine these assumptions on every Pi release:

| Question | Current expectation (`2026-12-26`) | What would change our plan |
|---|---|---|
| **Built-in Roam subagents (`ERNDL-1631`)** | Named persistent agents, peer messages, fresh/fork context, and script `wait` / `once` / `schema`. Only the main agent spawns. Reliable without `wait`; with it, a restart or a script timeout loses the answer. | If waiting calls park, the rule against `wait` can go. If graphs gain `after`, stop on failure, and one merged result, a plugin has little left to add. |
| **A Roam plugin** | Decided against for now, after a trial of the built-in subagents. | The conditions under [the decision](#decision-no-port-no-plugin-for-now). |
| **External plugin access** | Public package and `/v1` API since `2026-12-21`. `pi-offload-roam` proves durable background agents work from outside. | Breaking `/v1` changes during the alpha. |
| **Roam in the terminal** | No good terminal interface yet; intended later. | Keep `coding-agent` until Roam ships one or replaces CLI use. |
| **Agents across sessions** | `agent-to-agent` lets main agents of different sessions message, ask, and stop each other. | If users want `pi-agents` to reach other sessions in the CLI, which has no counterpart. |
| **Native MCP in Roam** | Server-owned HTTP/stdio and `mcp.json` servers with pending namespaces. No twin needed there. | Revisit the CLI twin only if `coding-agent` exposes its own tools to durable workers. |
| **Prompt & skills in Roam** | Instructions, `SkillsKind` (`ERNDL-1702`), and `TemplatesKind` (`ERNDL-1717`). No profiles. | A native agent profile kind would make our profiles unnecessary there. |
| **Sleeping workers & waker (`ERNDL-1414`)** | Still planned: workers stay alive through Durable sleeps. | A server-side waker would let parked graphs hibernate. |
| **Subagent usage in `coding-agent` (`pi.appendUsage()`)** | Session totals include model usage and twin extensions' usage (`#140`). `UsageDoc.tools` still keys usage by tool, not model, so codemode model-tool spend stays panel-only. | Include it once Durable records model identity or Pi accepts model-less usage. |
| **Codemode parity** | In `1.12.0`, Durable waits on pending calls but not discovery globals. `packages/durable/src/codemode/models.ts` still omits `sessionId` on `classify()` / `generateImages()` and the third `{ aspectRatio, size }` argument for images. | Retire discovery waits once Durable implements them. Check model-tool forwarding on each upgrade. |

## Upstream Status Check

Compare this repository against an up-to-date clone of
[`earendil-works/pi`](https://github.com/earendil-works/pi) (or query GitHub
directly; note the inspected `HEAD` commit and date, and flag if a local clone
is stale).

### 1. `pi-durable` delta

- Compare `@earendil-works/pi-durable` in `package.json` against
  `packages/durable/package.json` and `packages/durable/CHANGELOG.md`
  (`## [Unreleased]` and releases newer than our pinned version).
- Note breaking API changes needing an upgrade PR, and any new primitives or
  performance wins that simplify `src/host/` or `src/agents/` (e.g.,
  `beforeProviderRequest` covering compaction with error propagation,
  multi-namespace extensions, storage or image-processor upgrades).

### 2. Roam readiness gates

Inspect `apps/roam/plugins/` (above all `subagents/README.md` and `tool.ts`,
and `agent-to-agent/README.md`), `apps/roam/README.md`,
`apps/roam/docs/{harness,sessions,writing-plugins}.md`, `planned` markers in
`apps/roam/docs/target-api.md`, and recent headings at the end of
`apps/roam/docs/things-decisions.md`. Score these four gates:

1. **Core harness & prompts:** worker Durable harness, models, coding tools,
   and `prompt` (instructions/skills) plugins exist.
2. **Daily-driver surface:** usable end-to-end (web/desktop and/or TUI) with
   real coding workflows.
3. **Native subagents & codemode:** compare `plugins/subagents` (`ERNDL-1631`)
   and script fan-out against declarative graphs, delivery policies, recursive
   budgets, profiles, and interruption. Check whether waiting spawns park,
   and external access through `AgentKind.addAgent`.
4. **Native MCP & user plugins:** server-owned MCP plugin exists and external
   plugins can contribute Durable tools, tasks, and views via
   `@earendil-works/pi-roam/v1`.

### 3. `coding-agent`, `pi-ai`, `pi-mcp`, `pi-codemode`, and `pi-tui` delta

- Skim `packages/coding-agent/CHANGELOG.md`, `packages/ai/CHANGELOG.md`,
  `packages/mcp/CHANGELOG.md`, `packages/codemode/CHANGELOG.md`, and
  `packages/tui/CHANGELOG.md` for changes affecting `src/host/twin*.ts`,
  `src/host/tools.ts`, `src/pi/`, `src/ui/`, or the shared model runtime, and
  for newly unlocked extension APIs.
- Re-verify logic that `pi-agents` mirrors from Pi so it does not drift:
  `validateMcpServerConfig()`, `mcpNamespace()`, `serverSummary()`,
  `wordMatchesNamespace()`, and `matchingSubstringEntries()` in
  `src/host/twin.ts`, `reachForToolCall()`, `isDeclarableInputSchema()`, and
  `summary()` in `src/host/twin-tools.ts`, `resolveModelPattern()` in
  `src/catalog/models.ts`, `CODEMODE_PROMPT` in
  `src/host/tools.ts`, `harnessIdentity()` in `src/host/harness-setup.ts`
  (mirrors `getClientIdentity()`), and `printableText()` in
  `src/ui/stream.ts` (mirrors `Input.handleInput`).
- `createToolsExtension()` rebuilds Durable's codemode extension from its
  parts. Check that it still passes on every part that extension has.
- Changelogs leave out what upstream considers internal, such as the client
  token of `1.11.0`. Diff the mirrored files between the release tags too.
- Before writing a release changelog entry, verify every user-facing claim
  directly against the installed `node_modules/@earendil-works/*` packages
  (confirming the behavior actually reaches `pi-durable` agents, not just
  `coding-agent` sessions).

### 4. Assessment summary

Cover five points:

1. **`pi-durable` status:** version delta, breaking changes, and whether an
   upgrade PR is warranted.
2. **Roam readiness:** `X/4` gates met, what landed since the latest entry in
   the [Release Log](#release-log), and any subagent or plugin API changes.
3. **Expectations refined:** which rows in
   [Expectations & Open Questions](#expectations--open-questions) changed.
4. **Plugin decision:** whether real use of Roam's subagents justifies a
   graph plugin.
5. **`coding-agent` shim & unlocks:** any breakage, maintenance needed, or
   newly unlocked extension features.

## Release Log

Entries before `2026-12-21` call Roam by its earlier names, `p3` and `p4`.

### 2026-12-25 — Pi `1.11.0` and `1.12.0` (`v1.11.0` at `968e93846b` on `2026-12-21`, `v1.12.0` at `145f6b3a1f`; `main` inspected at `99807607b` on `2026-12-26`)

- **`pi-agents`:** `v0.48.0`, with the Pi `1.10.0` and `1.12.0` upgrades (`#144`, `#146`).
  Users go from `pi-durable` `1.9.0` to `1.12.0`.
- **`packages/durable` (`1.10.0` → `1.12.0`):**
  - Compaction summaries set no `maxTokens` (`#13546`). Nothing of ours sets
    one. A compaction interrupted under an older version retries without it.
  - Codemode parks while a script waits only on parked nested calls. For us
    these are calls to MCP servers that still connect; `agent_wait` isn't
    callable from scripts. `createToolsExtension()` now passes on codemode's
    `tasks` (the deadline of a parked script with `timeout_ms`) and `hooks`
    (how to reach script-only tools). Views count a parked tool as the
    current one, which also fixed the attach view's status for `agent_wait`.
    Recovery also waits for servers that parked scripts look up.
  - `Conversation.abort()` returns the inputs it withdrew. Interrupts use
    them instead of reading the inbox before the abort.
  - No stored version changed after `1.10.0`: storage from `1.9.0` and
    `1.10.0` opens and resumes. `CODEMODE_MODULE_VERSION` stays 3, so only scripts from before
    `1.10.0` can't resume.
- **CLI bridge:**
  - Pi's client identity gained `client: "pi-coding-agent"`, sent only to
    `pi.dev` services. Durable's default is `pi-durable`, so
    `harnessIdentity()` sets Pi's. No changelog mentions it.
  - `findInitialModel()` asks providers with `getDefaultModelId` (Radius) for
    a default over the network, for up to five seconds. The twin gets the
    name of the session's model as its default, so it asks only when it
    can't resolve that one, such as a model of an extension that isn't
    shared. Never hand it the session's model object: its endpoint may not
    be the one that the twin's credentials are for.
  - Closing the twin disposes its model runtime (`ModelRuntime.dispose()`),
    which waits until refreshed logins are saved. That wait has no limit,
    so the twin gives up a second after Pi's 15-second limit for a refresh.
  - Pi disposes the parent's model runtime only after `session_shutdown`,
    when our harness has closed.
- **Roam: 4/4 gates met**, as before. Renamed from `apps/p4` and released as
  a public alpha. 44 built-in plugins, adding `agent-to-agent`, `canvas`,
  `context`, `git`, `html-widgets`, `model-tools`, `onboarding`, `ports`,
  `search`, and others. Subagent tools are split into one per action behind
  code mode. `apps/p2` is gone.
- **Decision:** upgrade to `1.12.0`. No Roam plugin for now, after trying
  the built-in subagents.
- **Worth adopting later:** `onRunEnd` for run-end bookkeeping,
  `ToolRegistration.subject` for `agent_spawn` and `agent_send` in scripts'
  call lists, `MarkdownTheme.resolveLink` for clickable file links in agent
  results, and one twin extension with several namespaces.

### 2026-12-11 — Pi `1.10.0` (tag `v1.10.0` at `23b38e60d`; `main` inspected at `8d3d0b452` on `2026-12-12`)

- **`pi-agents`:** `v0.47.0` + the Pi `1.10.0` upgrade. Match Pi `1.9.1`'s
  `<model>` prompt section before `<cwd>` using each agent's model. Publish
  connecting MCP namespaces as pending, including when a shared tool adds
  metadata to the same namespace. Keep one extension per namespace for now.
- **`packages/durable` (`1.9.0` → `1.10.0`):** `ToolNamespace.pending`
  (`d3a56cf94`) lets `codemode` list connecting namespaces and forward
  `executeTool(..., { namespace })` for tools missing from the starting
  catalog. The nested task parks for up to a minute and resolves the real
  tool name on registry changes; `NestedToolExecutionResult.structured`
  tells scripts how to read the result. `pi.tool` v5 migrates v4 tasks,
  but `CODEMODE_MODULE_VERSION` 2 → 3 rejects replay of unfinished older
  scripts. Finish active calls before upgrading. No other required API
  migration. `ToolRegistration.namespace` (`1.9.1`) plus `Extension.namespaces`
  (`1.10.0`) make a single twin extension possible in a separate follow-up.
- **CLI bridge:** `coding-agent` now uses `pi.registerPendingNamespace()` /
  `pi.getPendingNamespaces()`; its `codemode.reachesTools` returns `[]`.
  Durable doesn't wait inside `api()`, `searchTools()`, `describeNamespace()`,
  or `describeTool()`. Keep startup and recovery waits for discovery and
  MCP resources, and prepare calls from saved catalogs. Let Durable handle
  the nested wait when it supplies `namespace`. `pi-ai` adds GPT-6.3 Astra,
  `pi-mcp` bounds stdio shutdown, and `pi-tui` speeds up long transcripts
  and non-ASCII wrapping. No change to tool usage attribution or codemode's
  missing session ID and image options.
- **`apps/p4` readiness: 4/4 gates met** (up from 2/4 met, 2 partial).
  31 built-in plugins, adding `subagents`, `terminals`, `shell-env` (login
  shell variables), and `auth` (external sign-ins).
  1. **Core harness & prompts:** `prompt` adds `SkillsKind` (`ERNDL-1702`,
     listed in the prompt and picked with `@`) and `TemplatesKind`
     (`ERNDL-1717`, picked with `/`) on the session's machine.
  2. **Daily driver:** web/macOS plus a Ghostty WASM terminal pane
     (`ERNDL-1640`) backed by persistent machine shells; still no CLI TUI.
  3. **Subagents & codemode:** `subagents` (`ERNDL-1631`) brings named
     persistent conversations, peer messages, fresh/fork context, script
     fan-out with `wait` / `once` and structured `schema` / `reply` answers.
     `AgentKind.addAgent` replaces base-internal `pi.sessions.subagents`.
  4. **MCP & user plugins:** `mcp` adds machine/project `mcp.json` stdio
     servers (`ERNDL-1573`) and pending namespaces for both file and managed
     servers. `ERNDL-1704` unifies built-in and third-party APIs under
     `/v1/<plugin>` and `/v1/<facet>/<plugin>`, removing the internal tier.
- **Decision:** prototype a native DAG and merged delivery on top of `p4`'s
  subagents rather than porting the whole stack. Keep the CLI bridge.
  `@earendil-works/p4` is private `0.0.1` and the server waker (`ERNDL-1414`)
  is still planned.

### 2026-12-09 — Pi `1.9.0` (released `2026-12-09`, tag `1a6ac0bd5`; `main` inspected at `ef2c4592f`)

- **`pi-agents`:** `v0.46.0` + the Pi `1.9.0` upgrade on
  `@earendil-works/pi-durable` `1.9.0` (updated twin MCP reach matching for
  `api()`, dotted namespaces, and case/punctuation-insensitive tool names;
  excluded undeclarable deferred MCP tools from `tool_search` via
  `callers: ["tools"]`; matched `mcpServerSummary()` colon-heading skipping;
  preferred lowest model `rank` in `resolveModelPattern()`).
- **`packages/durable` (`1.9.0`):**
  - No breaking API changes.
  - **Prompt-cache & token win (`ERNDL-1609`):** `planSystemEntry()` now
    patches only changed prompt sections and tools in one `pi.system` entry
    (via `pi-ai`'s `getToolStateChanges()`), instead of wiping and re-sending
    the entire prompt or tool set when order changes (directly benefiting lazy
    MCP server arrivals).
  - **Codemode `api()` & discovery:** `api(...)` lookup, shorter description
    (2,445 -> 1,978 chars in Durable with `models` enabled; base description
    ~3× shorter), `inlineBudget` defaulting to `0`, `offeredToolsLine` for
    non-text offered tools, dotted namespace calls (`tools.mcp.foo.bar()`),
    case/punctuation-insensitive member resolution (`tools.Bash`), fixed
    `searchTools(query, { namespace })` ranking, and `discoveryCatalog(agent)`
    for priming subagents with namespace APIs (example 21).
  - **`pi.live` v4 (`ERNDL-1581`):** generation and compaction retry backoffs
    record `from` alongside `at` (auto-migrated). `pi.` prefix restriction
    relaxed to convention-only (only built-in tasks `pi.generation`,
    `pi.tool`, `pi.compaction` refused in hooks).
- **`packages/coding-agent` / `pi-ai` / `pi-mcp` / `pi-codemode` / `pi-tui` (`1.9.0`):**
  - No breaking changes. `packages/coding-agent` remains on `pi-agent-core` +
    `ExtensionFactory`, so the headless tool twin remains necessary for CLI
    usage.
  - Added `isMcpInputSchemaDeclarable()` (`pi-mcp` + `coding-agent`): direct
    MCP tools with provider-rejected parameter names (such as `$vectorSearch`)
    demote to `codemode` and stay out of `tool_search`; `createMcpResultSchema()`
    titles blocks `McpContent`; `mcpServerSummary()` skips colon-ending
    headings; `StdioTransport` terminates the process group on self-exit.
  - Added Google AI Ultra plan OAuth provider (`google-interactions`), model
    `rank`/`label` fields, `pi.getAllTools()` `outputSchema`, and
    `LLAMA_BASE_URL` catalog refresh fix. Post-1.9.0 `main` also fixed HTML
    export counting `pi.appendUsage()` (`ef2c4592f`) and TUI `visibleWidth`
    for box-drawing characters (`1b1a07069`).
  - **Remaining parity gaps:** `pi-durable`'s `UsageDoc.tools` still lacks
    model identity, and `packages/durable/src/codemode/models.ts` still omits
    `sessionId` forwarding and `{ aspectRatio, size }` for `models.classify()` /
    `models.generateImages()`.
- **`apps/p4` readiness: 2/4 gates met, 2 partial** (up from 1/4 met, 3 partial
  on `2026-12-04`; 27 built-in plugins — removed `admin` / Super Admin; added
  `files`, `login-import`, `mcp`, `mentions`, `preferences`, `prompt`,
  `radius`, `ssh`, `translations-de`):
  1. Core harness & prompts: **partial** — `plugins/prompt` landed
     (`InstructionsKind` + watched `AGENTS.md`/`CLAUDE.md` per location);
     only `SkillsKind` (`ERNDL-1259`) remains planned.
  2. Daily-driver surface: **met on web & macOS (still no TUI)** — added
     `files`, `ssh`, `radius`, `@` mentions, pane-grid session layout,
     self-hosting (`pi__control__plugins__apply`/`__restart`). `apps/p4-mac`
     bundles Node + `p4` with signed/notarized DMG CI; `apps/p4-windows`
     (renamed from `p3-windows`) has MSIX packaging but still runs against
     `StandInChannel` pending the Windows local-user socket boundary.
  3. Native subagents & codemode: **partial** — `codemode` has `api()`, dotted
     namespaces, and minimal patching, but **`ERNDL-1266` (Subagents) is still
     planned** and `pi.sessions.subagents` remains base-internal (not exported
     from `/v1/worker`), blocking external plugins from `AgentKind.conversations`,
     per-conversation `setModel`/`moveLocation`, and restart-time `pending`
     recovery.
  4. Native MCP & user plugins: **met (early API)** — **`plugins/mcp`
     (`ERNDL-1572`) landed** with server-owned HTTP (OAuth in `secrets`) and
     stdio (This device) MCP servers exposed behind agents' codemode; external
     plugins load via `~/.pi/p4/<name>/plugins/`, `p4 apply`, and `/v1/testing`,
     though `@earendil-works/p4` is still private `0.0.1` with frequent `/v1`
     churn (e.g. `p4.*` -> `pi.*`, `CodingSessionParts` -> `SessionParts` +
     `sidePart()`, branded IDs, roles/rungs rework).
- **Decision:** stay on `coding-agent` for daily CLI use and hold off on a
  full `p4` plugin port until `ERNDL-1266` lands and clarifies native subagents
  and `pi.sessions.subagents` access. Safe prep work meanwhile: decouple
  `src/agents/{creation,extensions,projection,spawn-support}.ts` from
  `../host/*`.

### 2026-12-04 — Pi `1.8.0` (released `2026-12-03`, tag `867444aa6`; `main` inspected at `08a6827fd`)

- **`pi-agents`:** `v0.44.0` + the Pi `1.8.0` upgrade (`#139`) on
  `@earendil-works/pi-durable` `1.8.0` (swapped Photon for
  `createNodePiImages()`, adopted `decodePrintableKey()` +
  `tui.editor.deleteCharBackward` in `/messages`, and added `protocol`
  validation in `src/host/twin.ts`).
- **`packages/durable` (`1.8.0`):**
  - Breaking changes (`FileSystem.flushDir`, plain-text indexed strings in
    SQLite/StoreStorage, lone-surrogate/NUL checks) did not affect `pi-agents`
    (`openNodeJsonlStorage` uses `NodeExecutionEnv`, and all doc/task/request
    IDs are generated ASCII).
  - Added `@earendil-works/pi-durable/images/pi-images` (`createPiImages`)
    and `/images/pi-images/node` (`createNodePiImages`, ~7× faster and ~12×
    lower peak RAM than Photon on upstream's 12 MP JPEG benchmark, with idle
    drop).
  - Fixed `Harness.observeConversation()` / `observeTaskGraph()` first-revision
    retention (`ERNDL-1289`), `codemode` warning on truncated nested text
    from schema-less tools (`#12594`), `JsonlStorage` `fsync` directory
    flushes (`#12683`), and Windows Git Bash >8 KB commands (`#12340`).
- **`packages/coding-agent` / `pi-ai` / `pi-mcp` / `pi-codemode` / `pi-tui` (`1.8.0`):**
  - Audited breaking changes (`getShellConfig()` Windows `commandTransport: "env"`,
    `SessionManager.open(path)` directory behavior, `openrouter-images` API
    rename): no `pi-agents` code changes are needed (we do not call
    `getShellConfig()`, and `twin.ts` uses `SessionManager.inMemory()`),
    though users with custom `models.json` chat-completions image entries on
    `openrouter-images` must switch to `openrouter-chat-images` because
    agents share Pi's model runtime (the saved model store migrates
    automatically).
  - **Unlocked & adopted (`#140`):** `pi.appendUsage()` now records committed
    subagent model usage (`kind: "pi-agents:subagent"`) and forwards twin
    extensions' `pi.appendUsage()` calls into Pi's session totals. Remaining
    upstream gap: `pi-durable`'s `UsageDoc.tools` has no durable model
    identity, so codemode `classify()` / `generateImages()` usage stays
    panel-only.
  - Stateless MCP `2026-07-28` (`"protocol": "2026-07-28"`), `mcp.json` JSON
    schema, `decodePrintableKey()` export, `SKILL.md` memory fix, OpenRouter
    `/images` + OpenCode/Baseten decision models in `pi-ai`, and
    `const tools`/`const console` shadowing fix in `pi-codemode`.
  - **Remaining parity gaps:** `pi-durable`'s codemode still omits `sessionId`
    forwarding and `{ aspectRatio, size }` for `models.classify()` /
    `models.generateImages()`.
- **Platform shift (`apps/p3` -> `apps/p4`):**
  - **`apps/p3` (Pi Roam) was deleted** in `14a5a08fe` (`2026-12-04`;
    `203feefb9` was the last commit to modify `apps/p3`, and `881bfe1ae` is
    the final commit containing it) and replaced by **`apps/p4`** (started as
    a verbatim copy of `p3`'s base in `614cf8d33`; 19 built-in plugins:
    `admin`, `backup`, `chrome`, `coding`, `control`, `environments`,
    `harness`, `home`, `host-bridge`, `layout`, `notes`, `providers`,
    `runner`, `secrets`, `sessions`, `sign-in`, `things`, `tools`,
    `transcript`). `apps/p3-mac` and `apps/p3-windows` remain as desktop
    WebView shells on `p4`'s host bridge. Note `@earendil-works/p4/v1` is still
    actively breaking (e.g. `c06ec85aa` renamed `TranscriptFeed` to
    `AgentConversation`).
  - **Readiness: 1/4 met, 3 partial** (compared with `p3`'s 2/4 on `2026-11-27`):
    1. Core harness & prompts: **partial** (harness, tools, providers,
       environments, sessions, and `codemode` built; `plugins/prompt` not
       ported yet).
    2. Daily-driver surface: **met on web/macOS** (`coding` app with
       projects/rail/flat settings, `home` launcher, `admin` Super Admin +
       `layout` pane grid, multi-author `transcript` + `Composer`, macOS
       WebView shell; `p3-windows` still shows a stand-in page); still **no
       TUI**.
    3. Native subagents & codemode: **partial** (`codemode` is now built in
       `plugins/harness/codemode.ts` and `InputAuthor` / `AgentKind` prepare
       for subagents, but `ERNDL-1266` subagents plugin is still planned;
       `sessions.subagents` is currently base-internal).
    4. Native MCP & user plugins: **partial** (three-facet `@earendil-works/p4/v1`
       plugin SDK + `p4 apply` hot-reload + `testServer`/`openPage` exist,
       still evolving; no MCP plugin built yet).
  - **Decision:** stay on `coding-agent`; revisit `p4` prototyping after
    `ERNDL-1266` and MCP land.

### 2026-11-27 — Pi `1.7.0` (`cdf740625`; `v1.7.0` is `fb0fe8235`)

- **`pi-agents`:** `v0.43.1` + Pi `1.7.0` upgrade (`#138`) on
  `@earendil-works/pi-durable` `1.7.0`.
- **`packages/durable`:** `1.7.0` released with no API changes (`[Unreleased]`
  had `cdf740625`: `codemode` warns on truncated nested text from schema-less
  tools).
- **`apps/p3/plugins/`:** 19 plugins (`backup`, `canvas`, `checklist`,
  `chrome`, `control`, `environments`, `files`, `harness`, `layout`, `notes`,
  `prompt`, `providers`, `runner`, `sessions`, `sign-in`, `terminals`,
  `things`, `tools`, `transcript`). **2/4 port gates met:** core harness &
  prompts met; web daily-driver met (no TUI); subagents partial (named
  persistent conversations in `harness/subagents.ts`, no DAGs/messaging/
  recursive spawning/profiles/`codemode`); MCP not built.

### 2026-11-21 — Pi `1.6.0` (`780bf31fc`)

- **`pi-agents`:** `v0.41.0` + structured output (`#130`), twin prompt
  contributions (`#131`), and lazy MCP readiness (`#132`) on
  `@earendil-works/pi-durable` `1.6.0`.
- **`packages/durable`:** `1.6.0` released (`[Unreleased]` had breaking
  tagged-union cleanup `32c71a6d4` and `submit(tx)` -> `admit(tx)`).
- **`apps/p3/plugins/`:** 4 headless foundation plugins (`control`, `runner`,
  `sessions`, `sign-in`). **0/4 port gates met.**
