# pi-agents design

pi-agents gives a Pi session durable, named agents that the parent model and
the user can start, message, wait on, watch, and stop. Agents run in-process as
[pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable)
conversations. A spawn owns one group of agents with one result; dependency
graphs pass results between members of that group. Agents that may spawn
compose groups the same way, recursively.

This document explains the design and why it is so. The
[manual](./usage.md) describes what users see.

## Principles

- The agent is the core abstraction. An agent's result is its last assistant
  message. A group composes agents without changing them; its graph expresses
  dependencies between them.
- pi-durable is the substrate. Agents are durable conversations, not Pi
  processes, so crashes, restarts, and cancellation come from one model.
- The parent conversation stays primary. Agents appear as compact lines, tool
  calls, and result messages, and their results arrive as messages.
- Durable records are the source of truth, so recovery and live operation
  agree on what happened.

## Scope

pi-agents brings durability to Pi. Its core is durable agent execution and
durable messaging: between agents, and from agents back to whoever started
them. Graphs, spawning by agents, and waits compose these primitives, and
the views let users watch them. Everything else is a customization point,
not a feature.

Asynchronous spawning by agents belongs to this core rather than outside
it. An agent that splits its job needs the same durable guarantees as the
parent: results that reach it despite crashes and settle the work that
needed them. A blocking tool call can't give an agent those guarantees
without holding the agent hostage: an interrupt either kills its agents or
leaves the call stuck. Spawning that returns at once, with results that
arrive as input, reuses the parent's model for one more level of owner and
adds no policy.

- **Policy lives outside.** Pricing windows, budgets, quotas, approvals,
  routing, scheduling, and notifications belong to the extensions and users
  that want them. pi-agents offers hooks, events, profiles, and settings at
  its durable boundaries, and the policy sits behind them.
- **Hooks carry data and wait; they don't decide.** pi-agents keeps no
  state, timers, reasons, commands, or views for another extension's
  policy. A hook's contract is its context and when it runs.
- **The smallest hook wins.** A need that extensions can't meet yet gets
  the narrowest hook at an existing durable boundary, preferably one that
  pi-durable already provides, not a mechanism that solves the need inside
  pi-agents.
- **Built-in policy isn't precedent.** Settings such as the working-agent
  cap don't justify adding more policy beside them.

A request that fits none of this is out of scope, even when it is easy to
build. Saying no keeps the core small enough to stay durable.

## Agents

An agent is a named conversation, not a single job. Keeping the conversation
after it answers lets users follow up without reconstructing its context.
Jobs must be self-contained: agents don't see the parent's conversation.

Profiles can travel with the Pi packages that supply their skills and
extensions. Package profiles are lower priority than profiles defined
directly by the user or project, so installing a package cannot replace a
local choice. Project packages contribute profiles only after project trust,
as they do for other resources.

A group composes agents without changing them. Dependency edges carry final
messages, and the group's end nodes provide its result. Agents outlive their
groups and can continue working independently.

See the [usage glossary](./usage.md#glossary) for user-facing terms and
[graphs](./graphs.md) for composition and agents that spawn agents.

## Extension hooks

Agents run outside Pi's extension runner, so Pi's provider events don't
reach them. [Agent hooks](./hooks.md) let extensions capture settings, hold
model calls, transform requests, and observe responses and tool calls
without making those extensions runtime dependencies.

Creation captures a snapshot rather than a live link to the parent. This
keeps an agent's settings consistent across retries and recovery; changing
the parent affects future agents only. Agents that agents spawn inherit
their spawner's snapshot, which each extension may replace for its own
namespace. Request transformations use the actual dispatched model, so a
child's provider needn't match the parent's.

Observers are best-effort callbacks on pi-durable's request and tool-task
boundaries rather than a mirror of Pi's events, and they report failures
instead of failing agents or blocking cancellation: tracing an agent must
never change what it does.

The core stores opaque, namespaced state and awaits callbacks. Decisions
about budgets, pricing, or approvals stay with the extension that owns
them.

## Composition

One spawn starts one group of 1 to 12 agents and reports once to its owner.
The group owns that result; its graph describes only `after` dependencies
within the group. A single tool covers single agents, fan-outs, and
pipelines, so models don't choose between overlapping tools. A singleton
follows the same protocol but has distinct group and agent IDs; only its
agent appears in ordinary views. Edges carry final messages without
references, schemas, loops, or conditions. For repeated rounds, Pi can
message the same agents again.

Agents that may spawn handle work whose shape emerges during a job, such
as one agent per discovered file. They use the parent's tools, and their
groups report to them the way Pi's groups report to Pi. Permission is
explicit and doesn't pass down unless asked for, and nesting stops after
three agent levels, so the tree stays bounded. Each agent may spawn at most
24 children over its lifetime. Completed and cancelled children still count:
this intentional, nonreplenishing budget bounds total fan-out, not just
concurrent work.

Ownership is separate from reachability: an agent reaches the agent that
spawned it, the agents spawned with it, and its own agents, but no other
subtree. Names are aliases for IDs, which the tools return and accept.
An ID selects a particular reachable agent even after its name is reused;
it doesn't grant additional authority. A call that stops or messages an
agent binds it by ID on its first run, so a rerun after a restart can't
reach another agent that took the name.

An agent's work settles with its first answer after the results it is
owed. An answer before them, such as "checking with my agents", is an
intermediate one, so whoever waits for the agent never gets it as the
result. The evidence is the agent's own transcript: the input that carried
a result, or a committed, model-visible result from a direct wait. A raw
return to a nested script isn't evidence: the script can throw, discard the
return, or truncate it before the model sees it. For this reason,
`agent_wait` is model-only, both in Pi and inside agents, not callable from
codemode. Other agent tools remain composable from scripts. Settlement and
recovery use the same transcript evidence.

Waiting holds nothing. A node that sent its agent the job, and an agent's
wait for its groups, sleep until the work they wait for signals that it
settled, so they occupy no running work meanwhile, and a restart finds
them where they were, timeouts included. A script whose calls all wait
parks the same way and resumes by replaying what it did. It is still the
agent's current tool, so views show it as running.

Cancellation follows the work. Interrupting an agent corrects it: its
agents keep working, and their results wait until the agent answered
again, so they don't restart the work the user just stopped. Stopping an
agent stops every agent below it in one durable step, through graphs that
finished too, since finished agents can work again. A run that fails
withdraws the groups it spawned whose results are still owed, even if a
quick retry answered meanwhile: the retry never asked for them. It doesn't
withdraw groups of earlier runs, interrupted or answered: a later failure
must not erase work their requests still need. Withdrawn groups
stop, and nothing a stopped agent would start runs, also after a crash.
Stopping one of its groups still hands the agent what finished.

## Messages between agents

Messages are one-way inputs, not requests that wait for a reply. This lets
agents coordinate without coupling their lifetimes. An agent that needs an
answer asks the recipient to send one back. Peer messages don't wake a
blocked wait, so a child asking its waiting spawner for clarification can't
make progress through that exchange until the wait ends. Asynchronous
results avoid this limitation; waits aren't a general coordination loop.

An interrupt keeps the messages other agents queued for its target. Their
senders can't take them back or learn that they were lost, unlike the
user, whose queued text returns to the editor, so dropping them would lose
work nobody asked to undo. The
target's next input brings them. A stop is final, so it drops them.

A message can interrupt its recipient first, so a correction doesn't wait
for work it makes pointless. The interrupt belongs to the send, not to a
separate authority: whoever may message an agent may interrupt it, and
stopped agents refuse both. The message is recorded together with the
interrupt, after the abort, so a send that resumes after a crash knows
whether it already interrupted and never aborts the work its own message
started. The abort waits for the recipient's work to end, so a sender
that is itself interrupted meanwhile gives up instead of waiting; two
agents interrupting each other can't deadlock, at the price that the
recipient may stay interrupted without the message.

Messages between agents are visible to the user but don't start parent
turns. Parent results and peer messages serve different audiences; see
[messaging](./messaging.md) for delivery guarantees and limitations.

## Delivery

The parent conversation stays primary. Spawning and sending return at once;
results arrive as messages. Only an explicit wait blocks, for example when
the parent must combine results before answering. A group reports once
rather than interrupting the owner for every intermediate result. Agents
get their groups' results as input unless they wait for them; a result
reaches its agent one way, never both.

Interrupting an agent means correcting its work, not withdrawing the job.
The parent's request, or the agent's job in its graph, stays open for a
later answer. Stopping the agent withdraws it. Pi can interrupt with the
correcting message in one send, which keeps that answer open the same way.

Within agent storage, an input commits together with the record that
asks for it: a request with Pi's request, a message with the message log,
and a group's result with its delivery attempt. A crash therefore can't
record one without sending it, and nothing has to send it again later.

Pi's session and agent storage are separate, so result delivery is
**at least once**: a crash can repeat a result, but doesn't lose it.
This does not guarantee exactly-once tool effects. See
[durability](./architecture.md#durability) for recovery behavior.

## Usage

What agents spend belongs to the session that started them, so Pi's
totals count it like the session's own spend: by model, which keeps Pi's
breakdown by model true. Only committed usage counts. A streaming answer's
usage can still change or vanish with an interrupt or a crash, while
committed usage only grows, so recording its growth never has to take
anything back.

Usage, unlike results, reaches Pi's session **exactly once**, although no
commit covers both stores either. Each usage entry names its agent, so
the session's entries alone say how much of each agent's usage the session
holds, on any branch. After a restart or a crash, the session records what
it lacks: an entry exists or it doesn't, and no second record, which a
crash could separate from it, says what was recorded. Identities include
the agent's creation time, as delivery identities do, because a forked
session copies its entries while its agents start over in a new store.
Recording growth rather than single answers needs no identity per answer,
and catching up after Pi was closed takes one entry per agent and model.

The session records committed usage once more as it closes, since a
single-shot run or a session nobody resumes has no later chance. Only
reading usage happens then, so closing does no other work, and agents
still opening are left alone, as waiting for them would resume their work
on the way out. What agents commit after it, while their storage closes,
waits for the session's next start.

Agent storage keeps the usage that tools return with their results, such
as that of scripts' model calls, by tool, without the model. Pi counts
such usage when its own tools report it, but an extension can record usage
in Pi's session only under a provider and a model, and attributing it to
another model would misstate that model's spend. So Pi's totals leave it
out; the panel still counts it.

## Working-agent cap

The optional cap limits active agents rather than individual requests.
Keeping an agent's requests together benefits model servers with a single
conversation cache. An agent that waits for its agents yields its slot so
the cap cannot prevent them from running; an agent that ends its turn
instead holds no slot anyway. An agent whose script parks keeps its slot:
scripts can't wait for agents, so the script never waits for work that
needs the slot.

## Tools from Pi

Agents get the tools of Pi's MCP servers and of extensions the user shares.
Pi runs those tools only in its own sessions and has no durable version of
them. The user's session has them, but Pi lets an extension call another
extension's tool only from inside one of the session's own tool calls, as
part of that call. Agents work in the background, between and during the
user's turns, so their calls would show up under unrelated calls in the
user's transcript, stop with the user's interrupts, and have nothing to run
in after a restart until the user's model called a pi-agents tool again.

So pi-agents runs a tool twin: a headless Pi session in the same process
that loads Pi's own MCP support and the shared extensions, and whose tools
agents call. Running Pi's code in a real Pi session keeps the tools as Pi
has them, with no copy of Pi's MCP to maintain. The twin isn't durable: it
holds only connections and extension memory, which it builds again when
agents' storage opens. Agents' calls to its tools are durable tool calls
like any other. The twin is meant to go: once Pi offers durable versions of
these tools, or a way to call the user's session's tools from outside its
turns, agents use those instead.

Each namespace of tools, such as an MCP server, is a group of its own, as
in Pi: scripts see it listed with its description, `api()` returns its tools
and short instructions, and `describeNamespace()` returns its full
instructions. The twin declares configured MCP namespaces as pending on
the first turn. If a script calls a tool before it arrives, pi-durable
can wait for that tool inside the call, even when the script computes its
name. The twin clears the pending flag once the server connects or fails.
Namespaces that appear or disappear later still update every agent's
selection.

Discovery calls such as `api()` and MCP resource tools need the catalog
rather than a single tool. They wait for connecting servers up to the
startup budget. Recovery also waits for servers needed by unfinished calls,
including scripts interrupted before saving their catalog, and running or
parked ones that use live discovery. Agents wait once for servers with
`direct` tools before starting work.

The twin is separate from the user's session: it connects to the servers
again and never shares the user's conversation, UI, or session-only
changes. The one exception is usage its extensions record in its session
with `pi.appendUsage()`, such as that of a model a tool calls: the user
paid for it, and the twin's session keeps nothing, so it reaches the
user's session as the extension records it, as if the extension ran
there. Its extensions see the user's model as the session's if the twin
has it too, which it lacks when the model comes from an extension that
isn't shared. The twin looks the model up by name in its own
configuration rather than taking the session's model object, since that
one's endpoint may not be the one that the twin's credentials are for.
Closing the twin waits until logins it is refreshing are saved, since a
provider accepts a refresh token only once, but not for a refresh that
outlasts Pi's own limit: a provider that never answers must not keep the
user from quitting or switching sessions. Usage a tool returns with its
result belongs to the call, like that of any tool: it counts toward the
calling agent's usage.

Every agent gets all of its own tools: choosing among them would be
policy, and an allowlist that named them would break as servers connect and
change. A shared extension tool that overrides a built-in name (such as a
custom `read` or `grep`) still follows that built-in's allowlist slot, so
read-only allowlists and helper delegation stay intact while selected slots
use the shared implementation. A call to an external system isn't replayed
after a crash unless its author marks it as read-only or idempotent.

## Model requests

Agents share the parent's models, so logins and providers that extensions
registered work for them too. Each agent's system prompt names its own
model and provider, which can differ from the parent's. Pi sets the client
identity per request, outside the models. Agents use Pi's `User-Agent`,
client token, and attribution on every request, including compaction and
scripts' model calls.

## Recovery

Work that crashes Pi must not crash it on every resume. pi-durable ends a
task that crashes cut off too often in a row, visibly: a tool call with an
error the agent sees, a compaction as failed, and a turn by ending the run
without an answer. An agent whose run ended so fails, but a crash isn't the
agent's fault, so it is a correction, like an interrupt: its job and its
owner's requests stay open, and the groups it spawned keep working. Only
the user continues it: a crash loop needs a judgment the models can't make,
so models see the failure but get no tool for it.

Graph steps only wait for their agents, whose own work pi-durable bounds.
A step resumed after its agent got further counts that as progress, so Pi
crashing now and then during a long job doesn't fail the job, while a step
that crashes Pi itself still ends.

Continuing starts a run on the agent's conversation as it is, without a
message, so it works after any run that ended without an answer. A turn
limit ends a run the same way, but as a failure: the agent spent what its
profile allowed, so its job fails and its groups stop.

Work this version can't run, such as a task of an extension it lacks,
keeps its agent working but shows it as stalled until the extension
changes.

Reports from the harness name what failed: the agent or graph a task
belongs to, and the extension or host callback whose code failed. A storage
failure reports once, through the recovery.

## Views

The panel shows live state; the transcript and message list show history;
the attach view shows one agent's conversation. Historical tool results
describe what a call observed, not the agent's current state.

Failures come from the durable run state, which says why the latest run
ended without an answer, so they show the same after a restart.

Pi's own terminal status follows the parent session, so it would report
idle while children still work. In interactive mode the panel therefore
reports working whenever the parent is idle or done and any child is
working or waiting, following the rule for
[terminal status integrations](./architecture.md#requesting-current-state).
Questions, permissions, errors, and clearing pass through unchanged, and
the parent's latest status returns once no child is active.

The attach view follows a window of an agent's newest entries and loads
older ones as the user scrolls up, so attaching costs the same however
long the agent worked. It shows the whole history, with compactions and new
contexts as markers, like Pi's own transcript.

Nothing wakes the parent while the attach view is open, so a finished
result can wait there with every agent idle. State snapshots say so,
because to other extensions the session would otherwise look done.

## Deferred

- Composition beyond graphs: result schemas, loops, conditions, races, and
  edges to agents outside a graph.
- Request handles for message replies and waits that wake for peer messages.
- Store-qualified IDs, authority beyond the default reach, and per-tool
  grants.
- Counting reopened agents against the fixed active-spawn limit. That limit
  counts unfinished initial jobs, including agents waiting for dependencies;
  the optional working-agent cap also covers later turns.
- Crash-idempotent spawning by the parent Pi. An agent's own durable spawn
  can recover its group, but retrying a parent spawn isn't guaranteed to
  reuse a group created before a crash.
- Forking agents, a daemon or CLI, agents shared across sessions, and model
  changes for running agents.
- Counting the usage that tools return in Pi's totals, which needs agent
  storage to keep the model each call requested.
