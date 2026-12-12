# Future Trajectory: `coding-agent`, `pi-durable`, and `p4`

Living strategy reference for tracking upstream
[`earendil-works/pi`](https://github.com/earendil-works/pi) across Pi releases,
guiding maintenance of the `coding-agent` bridge, and refining how `pi-agents`
evolves alongside `p4`. Update the [Release Log](#release-log) and refine the
[Expectations & Open Questions](#expectations--open-questions) on every Pi
release.

## Long-Term Picture

- **`packages/coding-agent` (`pi` CLI)** stays on `pi-agent-core` +
  `ExtensionFactory`. The `coding-agent` <-> `pi-durable` bridge (including
  the headless tool twin in `src/host/twin*.ts`) remains necessary for as long
  as `pi-agents` runs inside `coding-agent`.
- **`apps/p4`** (`@earendil-works/p4`, started as a verbatim copy of `p3`'s
  base in `614cf8d33` on `2026-11-30` and replaced `apps/p3` / Pi Roam on
  `2026-12-04`) is upstream's durable platform on `Chord v2` + `pi-durable`:
  one server per person, one `pi-durable` worker process per session,
  workspace/thing/tick permissions, built-in `codemode` and image fitting,
  server-owned and file-based MCP (`plugins/mcp`), instructions, skills,
  templates, named subagents, Files, terminals, SSH/Radius machines, `@` mentions,
  multi-author inputs (`InputAuthor`), web + desktop WebView shells
  (`apps/p4-mac`, `apps/p4-windows`), and hot-reloading three-facet plugins
  (`@earendil-works/p4/v1`, still private `0.0.1` and actively evolving).
- **`apps/p2`** remains in-tree as the older proving ground (TUI, native
  Durable MCP, subagents, codemode); `p4` is the active successor.

## How `pi-agents` Could Work With `p4`

### Build on native subagents, not a second registry

All four [readiness gates](#2-p4-readiness-gates) are met. A small plugin
prototype makes sense now; a wholesale port does not. Keep `coding-agent` as
the CLI/TUI host. A terminal pane in a web app is not a Pi TUI. If `p4`
becomes the daily driver, reconsider maintaining both hosts.

- **Reuse** `plugins/subagents` (`ERNDL-1631`). The single `subagent` tool
  manages named, persistent conversations, including model, location, tools,
  archive and restore. It supports `context: "fresh" | "fork"`, messages to
  main or siblings, and reports back to the sender. In scripts, `wait: true`
  on spawn/send returns the answer instead of reporting it, `once: true` on
  spawn also archives the agent, and `schema` on either kind of waiting
  spawn gives it a `reply` tool. `Promise.all` over those calls covers
  ordinary fan-out and a script can merge the answers itself.
- **Prototype the difference:** declarative `after` edges, `failFast` or
  `allSettled` with one durable, merged group delivery, and a live graph
  view. Verify a restart mid-graph doesn't duplicate or lose results.
  Native spawning is main-only; bounded recursive spawning (depth cap and
  non-replenishing child budget), reusable agent profiles, and `interrupt`
  with a replacement message also remain distinct. Don't assume a sequence
  of native stop and send calls has the same queue semantics.
- **Leave the CLI bridge behind on `p4`.** The session worker already
  supplies Durable, models, environments, prompts, MCP, image fitting,
  `codemode`, and native conversation transcripts. The twin, session locks,
  storage, retention, and terminal views stay with `coding-agent`.

### A thin plugin to try

- **Server:** declare an inheritable orchestration toolset and profiles as
  things with workspace permissions, following `SubagentToolsKind` and
  `InstructionsKind`. Use the existing session agent thing for membership.
- **Worker:** use `thingHarness` and `SessionHarness` from `/v1/worker/harness`
  to add graph tasks and tools. First test how to consume native subagent
  results without also sending individual reports. The `/v1/subagents`
  contract exposes the tools kind, not its private carrier tasks.
- **Web:** add a graph pane via `SessionParts` / `sidePart()` and tool cards
  via `toolCard` (`/v1/web/transcript`); open an agent's own conversation
  via the native subagents UI (`/v1/web/subagents`).

Keep `src/agents/` free of direct `coding-agent` or `p4` imports (note
`tests/architecture.test.ts` currently enforces the inverse boundary — only
`src/host/`, `src/agents/`, and `src/ui/attach.ts` may import `pi-durable`).
As prep work before porting to `p4`, decouple `src/agents/extensions.ts`,
`creation.ts`, `projection.ts`, and `spawn-support.ts` from
`../host/{tools,prompt,twin-tools,working}.js`, since `tools.ts` and
`prompt.ts` import `@earendil-works/pi-coding-agent`.

### Concrete `p4` constraints to design around

- **One public API:** `ERNDL-1704` removed the internal tier. Built-ins and
  external plugins import the same `/v1/<plugin>` and `/v1/<facet>/<plugin>`
  contracts. The package is still private `0.0.1`; test against a pinned
  checkout, not a presumed stable SDK.
- **One registry and settings writer:** `AgentKind.addAgent`
  (`/v1/sessions`) replaces the base-internal `pi.sessions.subagents`
  registry. If creating a conversation directly, follow the native order:
  commit the anchor and conversation, register its name and initial choices
  (agents only, Configure tick), then wait until the worker applies the
  settings before submitting. Account for orphan cleanup if registration
  fails. Change the model, location and tools through `AgentKind`, not
  `Durable.configure()`, which server settings can overwrite.
- **Native sender attribution:** `InputAuthor` (`/v1/harness`) identifies
  messages between agents as `conversation` and reports as `subagent` with
  `outcome: "answered" | "failed" | "stopped"`. Prefer native attribution
  over parsing `<sender>` text.
- **Per-session boundary:** `p4` forbids one session's worker from reaching
  another session's worker (`SessionAccess`), which matches `pi-agents`'s
  current per-session scope; cross-session orchestration waits on upstream
  coordinator routing.
- **Runtime floor:** `p4` currently requires POSIX and Node `>=26.3.1`
  (Windows is deferred pending a local-user socket boundary).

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
  aligned with `p4`'s substrate.

## Expectations & Open Questions

Revisit and refine these assumptions on every Pi release:

| Question | Current expectation (`2026-12-12`) | What would change our plan |
|---|---|---|
| **Built-in `p4` subagents (`ERNDL-1631`)** | Named persistent agents, peer messaging, fresh/fork context, script `wait`/`once` fan-out and `schema`/`reply` output are native. Only main spawns. | If native graphs gain `after`, group policies and merged delivery, reassess whether profiles, recursive budgets and `interrupt` alone justify a plugin. |
| **External plugin access** | `AgentKind.addAgent` and the unified `/v1` contracts (`ERNDL-1704`) remove the old registry blocker. The package is private `0.0.1`. | Prototype graph delivery now. Check whether public calls suffice across restarts without importing carrier internals; wait for API stability before a full port. |
| **`p4` terminal / TUI** | Web and macOS meet the daily-driver gate. Ghostty WASM terminals run shells in a pane, not a CLI TUI. Windows still has a stand-in. | Keep `coding-agent` for terminal users until `p4` ships a TUI or replaces CLI use. |
| **Native MCP in `p4`** | Server-owned HTTP/stdio and `mcp.json` stdio servers use `mcp__<server>__<tool>` and pending namespaces. No twin needed there. | Revisit the CLI twin only if `coding-agent` exposes its own tools to durable workers. |
| **Prompt & skills in `p4`** | `SkillsKind` (`ERNDL-1702`) and `TemplatesKind` (`ERNDL-1717`) join instructions and watched project files. Gate 1 is met. | A native agent profile kind could eliminate custom profile support on `p4`. |
| **Sleeping workers & waker (`ERNDL-1414`)** | Still planned: workers stay alive through Durable sleeps. | A server-side waker would let parked graphs hibernate. |
| **Subagent usage in `coding-agent` (`pi.appendUsage()`)** | Session totals include model usage and twin extensions' usage (`#140`). `UsageDoc.tools` still keys usage by tool, not model, so codemode model-tool spend stays panel-only. | Include it once Durable records model identity or Pi accepts model-less usage. |
| **Codemode parity** | In `1.10.0`, Durable waits on pending calls but not discovery globals. `packages/durable/src/codemode/models.ts` still omits `sessionId` on `classify()` / `generateImages()` and the third `{ aspectRatio, size }` argument for images. | Retire discovery waits once Durable implements them. Check model-tool forwarding on each upgrade. |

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

### 2. `p4` readiness gates

Inspect `apps/p4/plugins/`, `apps/p4/README.md`, `apps/p4/docs/harness.md`,
`apps/p4/docs/sessions.md`, `planned` markers in `apps/p4/docs/target-api.md`,
and recent headings at the end of `apps/p4/docs/things-decisions.md`. Score
these four gates:

1. **Core harness & prompts:** worker Durable harness, models, coding tools,
   and `prompt` (instructions/skills) plugins exist.
2. **Daily-driver surface:** usable end-to-end (web/desktop and/or TUI) with
   real coding workflows.
3. **Native subagents & codemode:** compare `plugins/subagents` (`ERNDL-1631`)
   and script fan-out against declarative graphs, delivery policies, recursive
   budgets, profiles, and interruption. Check external access through
   `AgentKind.addAgent` and the per-plugin contracts.
4. **Native MCP & user plugins:** server-owned MCP plugin exists and external
   plugins can contribute Durable tools, tasks, and views via
   `@earendil-works/p4/v1`.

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
  `src/host/tools.ts`, and `printableText()` in `src/ui/stream.ts` (mirrors
  `Input.handleInput`).
- Before writing a release changelog entry, verify every user-facing claim
  directly against the installed `node_modules/@earendil-works/*` packages
  (confirming the behavior actually reaches `pi-durable` agents, not just
  `coding-agent` sessions).

### 4. Assessment summary

Cover five points:

1. **`pi-durable` status:** version delta, breaking changes, and whether an
   upgrade PR is warranted.
2. **`p4` readiness:** `X/4` gates met, what landed since the latest entry in
   the [Release Log](#release-log), and any subagent or plugin API changes.
3. **Expectations refined:** which rows in
   [Expectations & Open Questions](#expectations--open-questions) changed.
4. **Port decision:** whether it is time to prototype `pi-agents`'s DAG +
   messaging UX as a `p4` plugin.
5. **`coding-agent` shim & unlocks:** any breakage, maintenance needed, or
   newly unlocked extension features.

## Release Log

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
