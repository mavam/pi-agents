# Agent extension hooks

Co-loaded Pi extensions can capture state when agents are created, hold
model calls, modify requests, and observe responses and tool calls. Policy
and user controls stay in your extension; registration is optional.

## Register hooks

Register a listener in your extension factory. Pi-agents discovers callbacks
when the session starts, after all extension factories have loaded, and again
on reload or session replacement.

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AgentHooksDiscovery } from "pi-agents/hooks";

export default function (pi: ExtensionAPI) {
  pi.events.on("pi-agents:hooks:discover", (value) => {
    const discovery = value as AgentHooksDiscovery | undefined;
    if (discovery?.protocol !== 1 || typeof discovery.register !== "function")
      return;
    discovery.register({
      namespace: "my-extension",
      onAgentCreate: ({ parent }) => ({
        version: 1,
        owner: parent.sessionId,
      }),
      onAgentRequest: ({ state, model }, payload) => {
        // Read your stored state and return a provider-specific replacement.
        // Undefined leaves the payload unchanged.
        return undefined;
      },
    });
  });
}
```

The import from `pi-agents/hooks` is type-only. Consumers can implement the
same structural contract without importing or depending on pi-agents.

Registration is synchronous. Call `register` before the listener returns;
registrations after discovery finishes are ignored. Late-loaded registrations
require a reload. Pi removes an extension's `pi.events` listeners on reload
and session replacement.

Namespaces start with an ASCII letter or digit, contain only letters, digits,
`.`, `_`, `/`, or `-`, and are at most 128 characters. Pi-agents ignores
malformed registrations and every registration of a namespace that more than
one extension claims, and reports both in one notice. Agents keep working; an
ignored namespace behaves like an absent extension.

## Capture state

`onAgentCreate(ctx)` runs synchronously once per spawn from Pi, after
validation. A group with one or several agents counts as one spawn; agents
spawned by another agent inherit its snapshot instead of calling this hook.
It receives:

- `ctx.parent.sessionId`: the owning Pi session.
- `ctx.parent.branch`: a detached, frozen snapshot of its active branch at
  creation, including custom entries. Use this rather than cached
  `session_start` state to recover branch-local settings.
- `ctx.parent.toolCallId`: the parent's `agent_spawn` call, when the model
  spawned; absent for spawns from commands or the API.

The context describes the parent, not the new agent: its model and provider
are known only per request, possibly after routing.

Return JSON or `undefined`. Pi-agents stores JSON under your namespace in each
agent's durable record, outside its prompt and Pi's transcript. Use a
version field inside your state if its format may evolve. Don't store secrets:
state is persisted in agent storage, not an encrypted credential store.

State must contain only plain objects, arrays, finite numbers, strings,
booleans, and null. Cycles, promises, functions, class instances, and nested
`undefined` values are rejected. Depth is limited to 32 and the combined
namespace map to 8 KiB per agent. Returned values are detached before storage.

Creation callbacks are snapshot operations, not exactly-once side effects:
a failed spawn can be attempted again. A thrown error or invalid state fails
creation without creating a partial group.

### Inheritance

- Agents in a group share the snapshot captured at creation, even if they
  start later.
- Agents spawned by another agent copy their spawner's entire state map
  without invoking creation callbacks; `onAgentSpawn` can replace your
  namespace's copy.
- Follow-ups, retries, compaction, stop/reopen, and session recovery retain
  the stored state. Parent changes affect future top-level spawns only.

## Spawn from agents

`onAgentSpawn(ctx)` runs synchronously once per `agent_spawn` call an agent
makes, before the new agents exist. Return a replacement for your namespace's
inherited state, or `undefined` to keep it. It receives:

| Field | Meaning |
| --- | --- |
| `parent.sessionId` | Owning Pi session |
| `parent.agent.id`, `parent.agent.name` | The agent that spawns |
| `parent.toolCallId` | Its `agent_spawn` call, as tool observers see it |
| `state` | The spawner's state under your namespace, or `undefined` |

The same rules as for `onAgentCreate` apply: state must be JSON within the
size limit, a throw fails the spawn with nothing created, and a spawn that
resumes after a restart can call it again.

## Transform requests

`onAgentRequest(ctx, payload)` runs when the provider has built a generation
or compaction request. It can return a replacement synchronously or through
a promise. `undefined` preserves the incoming payload; any other value,
including `null`, replaces it.

The context contains:

| Field | Meaning |
| --- | --- |
| `sessionId` | Owning Pi session |
| `agent.id`, `agent.name` | Committed agent identity |
| `requestId` | One model call; its rebuilt payloads and response share it |
| `model.provider`, `model.api`, `model.id` | Actual dispatched model, after routing |
| `model.baseUrl` | Its configured endpoint, as in Pi's model definition, to recognize additional accounts of a provider. May contain placeholders such as `{location}` |
| `state` | Your namespace's detached, deeply frozen JSON, or `undefined` |
| `signal` | The child request's abort signal, when available |

Hooks run in lexicographic namespace order, each seeing the preceding
result. Request hooks run even without stored state; stateful consumers
must handle `undefined`.

Hook errors fail the request instead of silently sending the original payload.
The agent's error names the namespace and hook and includes the message of a
thrown `Error` or string, shortened to one line. Pi-agents never adds state or
payload contents; keep them out of your error messages too. Async hooks should
honor the signal. Cancellation ends the host's wait but cannot forcibly stop
arbitrary extension code.
Callbacks can run more than once if a provider rebuilds a request, so make
them idempotent and avoid mutating payloads retained by other code.

These hooks do not run for the parent, classifier/image calls, router-internal
calls, or deferred polling. Custom providers must honor Pi's `onPayload`
contract. Request purpose is not exposed.

## Hold requests

`beforeAgentRequest(ctx)` runs before each generation request and compaction
summary of an agent, before credentials resolve and the request is built. The
call waits until the callback returns or its promise settles. For example,
hold agents' calls during peak pricing:

```ts
discovery.register({
  namespace: "peak-pricing",
  beforeAgentRequest: async ({ model, signal }) => {
    while (isPeak(model.provider, Date.now())) await sleep(60_000, signal);
  },
});
```

The context contains:

| Field | Meaning |
| --- | --- |
| `sessionId` | Owning Pi session |
| `agent.id`, `agent.name` | Committed agent identity |
| `model.provider`, `model.api`, `model.id` | The agent's model; routing may still dispatch to another |
| `operation` | `generation` or `compaction` |
| `state` | Your namespace's detached, deeply frozen JSON, or `undefined` |
| `signal` | The agent's abort signal, when available |

Holding isn't stopping. A held agent stays working: it receives messages,
and tools it already called finish. Only the held call waits.

Your extension owns hold state and controls, such as a command to release
holds and a status entry explaining why agents wait.

- **Cancellation.** Stopping or interrupting the agent, stopping its graph,
  and shutting down end the wait, even if the callback ignores the signal.
  Honor the signal so your own code stops too.
- **Errors.** A throw neither holds nor fails the call: pi-agents reports the
  error with your namespace, and the call proceeds. To fail closed, catch
  errors in the callback and keep waiting.
- **Order.** Callbacks run in lexicographic namespace order, each after the
  previous one returned, so a call proceeds once none holds it.
- **Repeats.** The callback runs again for retries and for calls that resume
  after a restart. A compaction that a restart resumes mid-summary passes
  without it, and so does deferred polling.
- **Working-agent cap.** Callbacks run before an agent takes a slot. A run
  held at its first call takes none, but an agent held later in its run
  keeps its slot, so other agents may wait behind it.

Like the other hooks, it doesn't run for the parent or for classifier and
image calls.

## Observe responses and tool calls

Observers see what an agent did without changing it. A throw is reported
with your namespace and never fails the agent. Contexts and values are
detached and frozen.

`onAgentResponse(ctx, message)` runs once per agent model call, after the
provider's message settles: answers, tool calls, errors, and aborts alike.
`ctx` shares the `requestId` of any `onAgentRequest` calls for that request
(calls that fail before `onPayload` runs, such as credential errors, still
emit `onAgentResponse` without a prior `onAgentRequest`), `ctx.model.id`
uses `message.responseModel ?? message.model` (the model that answered,
including fallbacks), `ctx.model.baseUrl` is absent, and `ctx.signal` aborts
on session shutdown rather than when the request ends. The message carries
the content, `usage`, `stopReason`, and `errorMessage`. Compaction summary
requests get one too; for deferred providers it fires on the `deferred`
handle rather than the later polled response. Observers start in
registration order without blocking the agent or each other, and stop once
shutdown begins.

`onAgentToolStart(ctx, call)` and `onAgentToolEnd(ctx, call, result)` are
best-effort observers on `pi-durable`'s tool-task boundaries (internal
codemode classifier and image calls are excluded). `call` has the
provider-issued `id` (not guaranteed unique across turns), `name`, and
`arguments`; a call a running tool made, such as one from a script, also
has the `parentId` of that call. `result` has pre-finalization `isError`
and `output` (before output-size bounds and nested structured-output
validation), plus `diagnostics` carrying the error reason and code for
blocked, invalid, unavailable, interrupted, or aborted calls. `ctx` has
`sessionId`, `agent`, `state`, and `signal`.

Non-abort tool observers run inline, so keep them quick; abort and
interruption cleanup notifications do not block `agent_stop` or shutdown.
A call that parked at a gate (such as an approval or a connecting MCP
server) runs `onAgentToolStart` again when it wakes, whereas a tool that
parks during execution (such as `agent_wait`, or a script whose own calls
all wait) resumes without it.
`onAgentToolEnd` runs before commit, so a crash can repeat it; on crash
recovery mid-execution or for rejected and invalid calls it can run
without a preceding `onAgentToolStart` in the current process; and
unstarted calls in an interrupted sequential round or restart-limit
fallbacks skip tool hooks altogether.

Pi's own events cover the parent. To follow agents' lifecycle, such as when
one finishes, listen to [`pi-agents:state`](./architecture.md#state-snapshots).

## Optional consumers

If an extension is absent, its stored state remains intact but no callback
applies it. Pi-agents issues no warning and never substitutes current settings.
Loading the extension again restores its ability to interpret that state.

Snapshots never change, so a consumer must keep reading every state shape it
ever wrote. Reject an unknown state `version` explicitly, but within a known
version ignore fields and values you don't recognize. An older consumer then
still reads what a newer one wrote, and no agent fails every request over
state nobody can repair.
