# Architecture

Agents run inside your Pi process on
[pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable),
using your Pi logins and models. See the [overview diagram](../README.md#-architecture)
and [design rationale](./design.md).

## Durability

Agents belong to the Pi session that started them. Quitting, crashing, or
switching sessions pauses them. Resume the original session, for example
with `pi -c`, to continue interrupted work and receive pending results. In
Pi's terminal, they open in the background, so Pi starts without waiting
for them; print, JSON, and RPC modes wait until they opened.

Finished graph nodes don't run again, and messages between agents enter
their recipient's conversation once. A model call a crash interrupted
counts as a failed attempt and retries under Pi's retry settings; with no
retry left, the agent fails until you continue it. Tool effects may repeat;
a tool call that can't safely repeat reports its interruption to the agent
instead. Calls of MCP and extension tools run again only when their
authors mark them as read-only or idempotent. Work that crashes Pi repeatedly ends instead of resuming again; see
[states](./usage.md#states).

Pending results aren't lost, but can arrive more than once after a crash
if Pi hadn't saved them, including results returned by a direct wait.

Agents' [usage](./usage.md#usage-and-cost) reaches Pi's session exactly
once: each usage entry names its agent, so a resumed session records only
what it lacks. Pi records what agents committed as the session closes, so saved
session totals (including print and JSON runs with a session file) count
it too; JSON stdout unsubscribes before shutdown, and `--no-session` has
no file afterward. Usage that agents commit while their
storage closes, or that a session quit before its agents reopened in the
background still lacks, counts when you resume the session. A forked
session keeps the usage its copied history recorded, as Pi does for its
own answers, and its agents start from nothing.

If agent storage fails, agents pause and Pi tells you. They resume when
storage reopens. A second failure within a minute leaves them paused until
you next use them. Sessions started with `--no-session` keep agents in
memory: they end with the session and can't recover from a storage failure.

## Storage

Agents' storage lives in `~/.pi/agent/pi-agents/sessions/<session-id>/`,
with one directory per Pi session, apart from Pi's session file. See
[storage retention](./configuration.md#storage-retention) to limit how long
inactive stores remain.

## Usage entries

Pi's session records agents' model usage as usage entries, which Pi counts
in its totals and extensions can read, for example to enforce a budget.
Whenever an agent's committed usage of a model grows, pi-agents appends one
entry of kind `pi-agents:subagent` with that growth, so an agent's entries
add up to its usage. Shortened, without the `id`, `parentId`, and
`timestamp` that Pi adds to every entry:

```json
{"type":"usage","kind":"pi-agents:subagent","provider":"openrouter","model":"anthropic/claude-sonnet-4","usage":{"input":1200,"output":80,"cacheRead":0,"cacheWrite":0,"totalTokens":1280,"cost":{"input":0.0036,"output":0.0012,"cacheRead":0,"cacheWrite":0,"total":0.0048}},"note":"scout 3@1765000000000"}
```

The note names the agent and ends with its identity, its ID and creation
time, which stays unique when Pi forks the session. The model is the one
the agent requested. Usage that agents' tools return with their results
isn't recorded, as it has no model. Usage that
[shared extensions](./configuration.md#extension-tools) record with
`pi.appendUsage()` reaches the session unchanged, with their own kind and
note, as they record it.

## Extension lifecycle events

Co-loaded extensions can observe child agents through `pi.events`, without
parsing the panel or footer. These events describe children, not the parent
Pi session's `agent_start` and `agent_settled` lifecycle.

### Extension hooks

To capture settings, hold model calls, transform requests, or observe
responses and tool calls, use [agent extension hooks](./hooks.md). Unlike
the notification events below, some of these callbacks can change agent
behavior; they don't give agents tools.

### State snapshots

`pi-agents:state` publishes this protocol in every Pi mode:

```ts
type AgentsStateSnapshot = {
  protocol: 1;
  sessionId: string;
  instanceId: string;
  sequence: number;
  type: "snapshot" | "stopped";
  agents: readonly {
    id: string;
    name: string;
    state:
      | "working"
      | "waiting"
      | "idle"
      | "failed"
      | "interrupted"
      | "skipped";
    closed: boolean;
  }[];
  heldResult?: true;
};
```

Each `snapshot` replaces the previous state completely. Its entries are
sorted by ID and include visible agents: open agents and closed agents that
are working again, including graph nodes and spawned agents. It does not
include prompts, results, tool arguments, or other private conversation data.
The payload, agent array, and entries are detached, frozen objects.

`heldResult` promises one thing: a finished result can't reach the parent
until the user acts. Today that means closing the attach view. Don't infer
which agent it belongs to or what the user has to do, since both may change.
It is absent otherwise, also for a result that `agent_wait` already took and
for one that only waits for the parent to become idle.

The initial snapshot follows session restoration, including when no agents
exist. Further snapshots publish when membership, name, state, closed
status, or `heldResult` changes; streaming progress alone does not produce
events.

`instanceId` identifies one publisher/session lifetime and changes on reload
or replacement. `sequence` increases within that instance, starting at one;
never compare sequence numbers across different instances. Consumers should
validate the protocol and payload, scope state to the current session and
publisher instance, and discard duplicate or stale sequences within it.

On graceful shutdown, reload, or session replacement, `stopped` clears live
ownership with an empty array. It does **not** mean stored jobs completed:
durable work may resume in a later process. A process crash cannot publish
this reset; consumers must also respect the owning process's lifetime.

### Requesting current state

Register a `pi-agents:state` listener, then emit
`pi-agents:state:request` with `{ protocol: 1 }` to force a current snapshot.
Requests before initialization are satisfied by the initial snapshot.
Malformed requests and unsupported protocol versions are ignored. This
supports both extension load orders and consumers that attach mid-session.
The protocol is notification-only: it does not resume or stop agents.
Don't emit a request from inside a `pi-agents:state` listener: the reply
arrives synchronously and would trigger the listener again.

For a terminal status integration, keep the pane working while the parent
is active **or** any child's state is `working` or `waiting`. A graph
node's `waiting` state means its work is still pending on its inputs, which
can outlast every `working` child, for example while stored work resumes.
It does not mean waiting for the user, so it must not be interpreted as a
blocked user dialog. `heldResult` does mean waiting for the user, but it can
be present while the parent or other children still work, so show it only
once none of them is active. pi-agents already applies the working rule to
Pi's own terminal status in interactive mode, so terminals that read it need
no integration.
