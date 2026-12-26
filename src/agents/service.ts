/**
 * AgentService: the facade over the host's harness and anchor, owning the
 * lifecycle, queries, operations, and refresh orchestration. AgentStore
 * commits bookkeeping, HarnessObserver follows commits, MessageLog tracks
 * messages, Projection derives infos, Delivery reaches the parent, Waits
 * holds results and checks wait conditions, and creation validates and
 * creates agents and graphs. The host owns storage and the harness.
 */

import {
  type Conversation,
  ConversationBusy,
  ConversationTranscript,
  type ConversationWatch,
  type Cursor,
  type Harness,
  InboxDoc,
  type TaskId,
  type WithdrawnInput,
} from "@earendil-works/pi-durable";
import { CONTEXT, contextFor, conversationId, taskId } from "./context.js";
import {
  type CreationDeps,
  createGraph,
  type SpawnOrigin,
} from "./creation.js";
import { Delivery } from "./delivery.js";
import { type AgentExtensions, syncTwinSelections } from "./extensions.js";
import { describeReport, type HarnessReport } from "./failures.js";
import { GroupEnded, groupKey } from "./graphs.js";
import { userInput } from "./inputs.js";
import { MessageLog } from "./message-log.js";
import { droppedMessages } from "./messaging.js";
import {
  obligationsOf,
  RESULTS_ENTRY,
  RESULTS_PREFIX,
  type ResultsEntryData,
} from "./obligations.js";
import { HarnessObserver } from "./observer.js";
import type { Parent } from "./parent.js";
import { Projection } from "./projection.js";
import {
  agentKey,
  type GraphRecord,
  graphDeliveryId,
  isSpawned,
  type ParentRequest,
  resultsRequestId,
} from "./records.js";
import { groupResult } from "./spawning.js";
import { type StalledTask, TaskStalls } from "./stalls.js";
import { AgentStore } from "./store.js";
import {
  AgentError,
  type AgentInfo,
  type AgentModelUsage,
  type GraphInfo,
  type GraphSpec,
  type MessageInfo,
  type MessageMode,
  type PendingDelivery,
  type SendMode,
  type SendResult,
  type Target,
  type TargetRef,
  type TaskNode,
  WaitInterrupted,
  whenBusyOf,
} from "./types.js";
import { Waits } from "./waits.js";

const REFRESH_DELAY_MS = 50;

/** A group that must stop: withdrawn, or stopped by request. */
function needsStop(graph: GraphRecord): boolean {
  return graph.cancelled === true || graph.stopped === true;
}

/** An agent's conversation as the attach view follows it. */
export interface AgentConversation {
  watch: ConversationWatch;
  transcript: ConversationTranscript;
}

export interface AgentServiceOptions {
  /** Host-owned creation hooks, outside the durable transaction. */
  captureExtensionState?: CreationDeps["captureExtensionState"];
  /** The harness the host opened, with `extensions` installed. */
  harness: Harness;
  /** The conversation that owns the graphs the parent starts. */
  anchor: Conversation;
  extensions: AgentExtensions;
  /** The conversation that starts agents and receives their results. */
  parent: Parent;
  /** Receives failures of background work, such as delivery. */
  onReport?: (error: unknown) => void;
  /** How long the service gathers commits before it refreshes; tests
   * shorten it. */
  refreshDelayMs?: number;
}

export interface WaitOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** The direct parent wait carries delivery IDs in its saved result. */
  carrier?: boolean;
}

export interface WaitOutcome {
  agents: AgentInfo[];
  graphs: GraphInfo[];
  /** Agents and graphs still working when the wait timed out. */
  timedOut: string[];
  /** The results the wait took instead of their delivery, by ID. */
  deliveries: string[];
}

/** Open agents, and closed ones that work again. */
export function isVisible(info: AgentInfo): boolean {
  return !info.closed || info.state === "working";
}

/** Open graphs, and closed ones still working. */
export function isGraphVisible(info: GraphInfo): boolean {
  return !info.closed || info.state === "working";
}

export class AgentService {
  private readonly listeners = new Set<() => void>();
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private refreshChain: Promise<void> = Promise.resolve();
  private unsubscribeParent: (() => void) | undefined;
  private unsubscribeTwin: (() => void) | undefined;
  /** The claims of `agent_wait` calls signalled that their group ended. */
  private readonly signaledClaims = new Set<string>();
  /** Updates of agents' twin extensions, one after another. */
  private twinChain: Promise<void> = Promise.resolve();
  private closed = false;

  private readonly creation: CreationDeps;
  private readonly delivery: Delivery;
  private readonly waits: Waits;
  private readonly projection: Projection;
  private readonly messageLog: MessageLog;
  private readonly observer: HarnessObserver;
  private readonly stalls: TaskStalls;
  private readonly store: AgentStore;
  private readonly harness: Harness;
  private readonly extensions: AgentExtensions;
  private readonly parent: Parent;
  private readonly refreshDelayMs: number;
  private readonly onReport: (error: unknown) => void;

  private constructor(options: AgentServiceOptions) {
    this.harness = options.harness;
    this.store = new AgentStore({ harness: this.harness });
    this.extensions = options.extensions;
    this.parent = options.parent;
    this.refreshDelayMs = options.refreshDelayMs ?? REFRESH_DELAY_MS;
    this.onReport = options.onReport ?? (() => {});
    this.messageLog = new MessageLog({
      store: this.store,
      agents: () => this.projection.agents(),
    });
    this.observer = new HarnessObserver({
      harness: this.harness,
      store: this.store,
      graphOfNode: (task) => this.projection.graphOfNode(task),
      onChange: () => this.scheduleRefresh(),
      onMessage: (submission) => this.messageLog.noteSubmission(submission),
      onMessagesChanged: () => this.messageLog.markDirty(),
      isMessagesDirty: () => this.messageLog.isDirty(),
      agentIds: () => Object.keys(this.projection.agents()),
    });
    this.stalls = new TaskStalls(this.harness, (changed) =>
      this.onStallsChanged(changed),
    );
    this.projection = new Projection({
      harness: this.harness,
      store: this.store,
      observer: this.observer,
      carried: (id) => this.delivery.carried(id),
      stalls: this.stalls,
    });
    this.waits = new Waits({
      projection: this.projection,
      isClosed: () => this.closed,
    });
    this.delivery = new Delivery({
      parent: this.parent,
      store: this.store,
      projection: this.projection,
      holds: this.waits,
      lookup: this,
      refresh: (ids) => this.refresh(ids),
      report: options.onReport ?? (() => {}),
      isClosed: () => this.closed,
    });
    this.creation = {
      harness: this.harness,
      anchor: options.anchor,
      extensions: this.extensions,
      captureExtensionState: options.captureExtensionState,
      takenNames: () => this.takenNames(),
      workingClosed: () => this.workingClosed(),
    };
    this.extensions.hub.state = (id) => this.projection.info(id)?.state;
    this.extensions.hub.stop = (target) => this.stopTarget(target);
    this.extensions.hub.interrupt = (id) => this.abortInterrupted(id);
  }

  /**
   * Start the service over the host's harness. The host resumes the harness
   * afterwards, so recovered work continues under the service's eyes.
   */
  static async start(options: AgentServiceOptions): Promise<AgentService> {
    const service = new AgentService(options);
    try {
      await service.initialize();
    } catch (error) {
      await service.close();
      throw error;
    }
    return service;
  }

  // --- Lifecycle ---

  private async initialize(): Promise<void> {
    // Listen first, so a namespace that comes during the first update
    // updates again; before any work resumes, so it sees the namespaces.
    this.unsubscribeTwin = this.extensions.twin.onNamespaces(() => {
      this.syncSelections().catch((error) => this.onReport(error));
    });
    // A failure fails startup rather than resume with stale selections.
    await this.syncSelections();
    // Work a crash left running behind a stop fence ends before it can
    // go on: the stop may have recorded the fence before its aborts.
    // Before observing, whose refreshes can resume scheduling.
    const stopped = await this.markStoppedWork();
    this.observer.start();
    await this.stalls.start();
    await this.projection.reload();
    for (const id of stopped) await this.abortAgent(id);
    // A stop a crash cut short may have left messages queued.
    for (const [id, record] of Object.entries(this.projection.agents()))
      if (record.stopped) await this.withdrawMessages(id);
    for (const id of Object.keys(this.projection.agents())) {
      await this.observer.loadLastAssistant(id);
      // A request recorded before a crash may lack its submission.
      await this.store.flushOutbox(id);
    }
    await this.store.flushMessages();
    await this.messageLog.load();
    await this.refresh(Object.keys(this.projection.agents()));
    this.unsubscribeParent = this.parent.subscribe(() =>
      this.delivery.schedule(),
    );
  }

  /**
   * Mark the live work of stopped agents aborted, all before anything
   * resumes scheduling, as aborting a conversation does, so none of it
   * runs again. Returns the agents that had live work.
   */
  private async markStoppedWork(): Promise<string[]> {
    const agents = await this.store.loadAgents();
    const stopped = new Set(
      Object.keys(agents).filter((id) => agents[id]?.stopped),
    );
    if (stopped.size === 0) return [];
    const tasks = await this.harness.commit(async (tx) => {
      const found: Array<{ id: TaskId; agent: string }> = [];
      for (const status of [
        "pending",
        "running",
        "waiting",
        "sleeping",
      ] as const) {
        let cursor: Cursor | undefined;
        do {
          const query = { status, background: false };
          const page = await tx.scanTasks(query, 256, cursor);
          for (const task of page.items) {
            const agent = String(task.conversationId);
            if (stopped.has(agent)) found.push({ id: task.id, agent });
          }
          cursor = page.next;
        } while (cursor !== undefined);
      }
      return found;
    }, CONTEXT);
    for (const task of tasks) await this.harness.abortTask(task.id, CONTEXT);
    return [...new Set(tasks.map((task) => task.agent))];
  }

  /** Update agents' selections of the twin's extensions, one update after
   * another. Resolves once this update ran. */
  private syncSelections(): Promise<void> {
    const run = this.twinChain.then(() =>
      this.closed
        ? undefined
        : syncTwinSelections(this.creation.anchor, this.extensions),
    );
    this.twinChain = run.catch(() => {});
    return run;
  }

  /** Stop observing the harness; the host closes it afterwards. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.extensions.hub.state = () => undefined;
    this.extensions.hub.stop = async () => {
      throw new AgentError("Agents are closing");
    };
    this.extensions.hub.interrupt = async () => {
      throw new AgentError("Agents are closing");
    };
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.observer.stop();
    this.stalls.stop();
    this.unsubscribeParent?.();
    this.unsubscribeTwin?.();
    this.listeners.clear();
    this.waits.check();
    await this.refreshChain.catch(() => {});
    await this.reconcileChain.catch(() => {});
    await this.twinChain;
    await this.delivery.settle();
  }

  // --- Observation ---

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  /**
   * Visible agents, oldest first: open ones and closed ones that work again.
   * `includeClosed` adds every closed agent.
   */
  list(options: { includeClosed?: boolean } = {}): AgentInfo[] {
    return [...this.projection.infos()]
      .filter((info) => options.includeClosed || isVisible(info))
      .sort((left, right) => left.createdAt - right.createdAt);
  }

  /** Visible graphs, oldest first; `includeClosed` adds closed ones.
   * Graphs of one agent the parent started show as their agents; with
   * `includeSingle`, they're listed too. */
  graphs(
    options: { includeClosed?: boolean; includeSingle?: boolean } = {},
  ): GraphInfo[] {
    return [...this.projection.graphInfos()]
      .filter((info) => options.includeClosed || isGraphVisible(info))
      .filter(
        (info) =>
          options.includeSingle || !info.single || info.owner !== undefined,
      )
      .sort((left, right) => left.createdAt - right.createdAt);
  }

  /**
   * What every agent used by model, agents that agents spawned included:
   * their committed answers and compactions, without answers that still
   * stream or usage that tools report.
   */
  modelUsage(): AgentModelUsage[] {
    return Object.entries(this.projection.agents()).flatMap(([id, record]) => {
      const models = this.projection.modelUsageOf(id);
      return models
        ? [{ key: agentKey(id, record), name: record.name, models }]
        : [];
    });
  }

  /**
   * Bring `modelUsage()` up to date now rather than at the next refresh,
   * such as before Pi closes the session. After refreshes underway, and
   * reads only usage, so nothing else happens on the way out.
   */
  flushUsage(): Promise<void> {
    const run = this.refreshChain.then(async () => {
      if (this.closed) return;
      await this.projection.reload();
      // Read every agent's UsageDoc instead of relying on observer.dirtyIds():
      // the refresh timer may drain dirtyIds() while this flush waits for an
      // earlier refresh, enqueueing those agents' refresh behind us.
      await this.projection.refreshModelUsage(
        Object.keys(this.projection.agents()),
      );
    });
    this.refreshChain = run.catch(() => {});
    return run;
  }

  /** How many older messages the log dropped. */
  droppedMessages(): number {
    return this.messageLog.dropped();
  }

  /** Messages between agents, oldest first. */
  messages(): MessageInfo[] {
    return this.messageLog.list();
  }

  /** An agent by exact ID, else visible name, else newest closed name. */
  get(nameOrId: string): AgentInfo | undefined {
    const exact = this.projection.info(nameOrId);
    if (exact) return exact;
    const named = this.list({ includeClosed: true }).filter(
      (info) => info.name === nameOrId,
    );
    return named.find(isVisible) ?? named.at(-1);
  }

  /** A graph by exact ID, else visible name, else newest closed name. */
  getGraph(nameOrId: string): GraphInfo | undefined {
    const exact = this.projection.graphInfo(nameOrId);
    if (exact) return exact;
    const named = this.graphs({ includeClosed: true }).filter(
      (info) => info.name === nameOrId,
    );
    return named.find(isGraphVisible) ?? named.at(-1);
  }

  /**
   * An agent or graph by exact ID, else visible name, else newest closed
   * name. Names are unique among visible agents and graphs.
   */
  find(nameOrId: string): Target | undefined {
    const exactAgent = this.projection.info(nameOrId);
    if (exactAgent) return { kind: "agent", info: exactAgent };
    const exactGraph = this.projection.graphInfo(nameOrId);
    if (exactGraph) return { kind: "graph", info: exactGraph };
    const agent = this.get(nameOrId);
    const graph = this.getGraph(nameOrId);
    const named = (info: { name: string } | undefined) =>
      info?.name === nameOrId;
    if (agent && named(agent) && isVisible(agent))
      return { kind: "agent", info: agent };
    if (graph && named(graph) && isGraphVisible(graph))
      return { kind: "graph", info: graph };
    if (agent && graph && named(agent) && named(graph))
      return agent.createdAt >= graph.createdAt
        ? { kind: "agent", info: agent }
        : { kind: "graph", info: graph };
    if (agent && named(agent)) return { kind: "agent", info: agent };
    if (graph && named(graph)) return { kind: "graph", info: graph };
    if (agent) return { kind: "agent", info: agent };
    if (graph) return { kind: "graph", info: graph };
    return undefined;
  }

  /** An agent by its immutable ID, which no name can shadow. */
  agentById(id: string): AgentInfo | undefined {
    return this.projection.info(id);
  }

  /** A graph by its immutable ID, which no name can shadow. */
  graphById(id: string): GraphInfo | undefined {
    return this.projection.graphInfo(id);
  }

  private require(nameOrId: string): AgentInfo {
    const info = this.get(nameOrId);
    if (!info) throw new AgentError(`No agent named ${nameOrId}`);
    return info;
  }

  private requireAgent(id: string): AgentInfo {
    const info = this.projection.info(id);
    if (!info) throw new AgentError(`No agent with ID ${id}`);
    return info;
  }

  private requireGraph(id: string): GraphInfo {
    const info = this.projection.graphInfo(id);
    if (!info) throw new AgentError(`No graph with ID ${id}`);
    return info;
  }

  private requireTarget(nameOrId: string): Target {
    const target = this.find(nameOrId);
    if (!target) throw new AgentError(`No agent named ${nameOrId}`);
    return target;
  }

  /**
   * The agent's live durable conversation, for the attach view: a watch of
   * its newest entries and live state, and the transcript that holds what
   * the view loaded, earlier entries included. Stop the watch when done.
   */
  async view(nameOrId: string): Promise<AgentConversation> {
    const info = this.require(nameOrId);
    const conversation = await this.harness.conversation(
      conversationId(info.id),
      CONTEXT,
    );
    if (!conversation) throw new AgentError(`Agent ${info.name} is missing`);
    const transcript = new ConversationTranscript((query, limit, context) =>
      conversation.entries(query, limit, undefined, context),
    );
    return { watch: await conversation.watch(CONTEXT), transcript };
  }

  /** Every live task with its owner edge, for diagnostics and tests. */
  async liveTasks(): Promise<TaskNode[]> {
    const graph = await this.harness.watchTaskGraph(CONTEXT);
    try {
      return Object.values(graph.value.tasks).map((node) => ({
        id: String(node.id),
        kind: node.kind,
        ...(node.owner === undefined ? {} : { owner: String(node.owner) }),
        background: node.background,
        status: node.state.status,
        conversations: node.conversations.map(String),
      }));
    } finally {
      await graph.stop();
    }
  }

  // --- Operations ---

  /**
   * Start agents that work together and report back as one result. An agent
   * that lists others in `after` starts once they ended and receives their
   * results. One commit creates the graph task, a node task per agent, and
   * each agent's conversation owned by its node; the nodes then send the
   * tasks.
   */
  async spawnGraph(spec: GraphSpec, origin?: SpawnOrigin): Promise<GraphInfo> {
    const created = await createGraph(this.creation, spec, origin);
    await this.refresh(created.agents);
    return this.requireGraph(created.id);
  }

  /**
   * Message an agent on behalf of the parent model. An interrupt first
   * aborts the agent's work, as the user's interrupt does, and drops its
   * queued messages; the request follows under the same turn, recorded with
   * the interrupt's watermark, so no message from another agent lands in
   * between. The agent keeps its job and the agents it spawned. A crash
   * after the abort can leave the agent interrupted without the request.
   * Returns the agent and how many queued messages the interrupt dropped.
   */
  async send(
    nameOrId: string,
    message: string,
    mode: MessageMode,
  ): Promise<SendResult> {
    const target = this.requireTarget(nameOrId);
    if (target.kind === "graph")
      throw new AgentError(
        `${target.info.name} is a graph. Message its agents instead: ${target.info.nodes.map((node) => node.name).join(", ")}`,
      );
    const info = target.info;
    const text = message.trim();
    if (!text) throw new AgentError("The message must not be empty");
    await this.extensions.twin.waitForDirect();
    const request: ParentRequest = {
      message: text,
      whenBusy: whenBusyOf(mode),
    };
    if (mode !== "interrupt") {
      await this.store.request(info.id, info.name, request);
      await this.refresh([info.id]);
      return { agent: this.requireAgent(info.id), dropped: 0 };
    }
    const conversation = await this.harness.conversation(
      conversationId(info.id),
      CONTEXT,
    );
    if (!conversation) throw new AgentError(`Agent ${info.name} is missing`);
    let dropped = 0;
    await this.extensions.hub.turn(info.id, async () => {
      // Refuse before aborting anything.
      if (await this.store.awaitsJob(info.id))
        throw new AgentError(
          `${info.name} waits for the agents its job needs and hasn't started; message it once it works`,
        );
      dropped = droppedMessages(await this.abortAgent(info.id));
      await this.store.request(info.id, info.name, request, true);
    });
    await this.refresh(this.projection.withHelpers([info.id]));
    return { agent: this.requireAgent(info.id), dropped };
  }

  /** Message an agent on behalf of the user; results stay in the agent. */
  async prompt(nameOrId: string, text: string, mode: SendMode): Promise<void> {
    const info = this.require(nameOrId);
    await this.extensions.twin.waitForDirect();
    await this.store.submitInput(info.id, info.name, {
      type: "input",
      ...userInput(text),
      whenBusy: mode === "followUp" ? "followUp" : "steer",
    });
  }

  /**
   * Continue an agent whose latest run ended without an answer, for example
   * after crashes or a provider error cut it off, or after an interrupt: a
   * new run on its conversation as it is, without a message. The groups a
   * failed run withdrew stay withdrawn.
   */
  async continue(nameOrId: string): Promise<void> {
    const info = this.require(nameOrId);
    if (info.state !== "failed" && info.state !== "interrupted")
      throw new AgentError(`${info.name} has nothing to continue`);
    const conversation = await this.harness.conversation(
      conversationId(info.id),
      CONTEXT,
    );
    if (!conversation) throw new AgentError(`Agent ${info.name} is missing`);
    // The model only answers a user message or tool results; a run would
    // end at once otherwise.
    const { messages } = await conversation.context(CONTEXT);
    const last = [...messages]
      .reverse()
      .find((message) => message.role !== "system");
    if (last?.role !== "user" && last?.role !== "toolResult")
      throw new AgentError(
        `${info.name} has nothing to continue; message it instead`,
      );
    await this.extensions.twin.waitForDirect();
    try {
      await this.store.submitInput(info.id, info.name, { type: "continue" });
    } catch (error) {
      if (error instanceof ConversationBusy)
        throw new AgentError(`${info.name} is working already`);
      throw error;
    }
    await this.refresh([info.id]);
  }

  /**
   * A harness report as a notice that names the agent or graph it is
   * about; undefined when another notice covers it.
   */
  describeReport(report: HarnessReport): string | undefined {
    return describeReport(report, ({ conversation, task }) => {
      const agent =
        conversation === undefined
          ? undefined
          : this.projection.info(conversation);
      if (agent) return `Agent ${agent.name}`;
      if (task === undefined) return undefined;
      const graph = this.projection.graphInfo(task);
      if (graph) return `Graph ${graph.name}`;
      const node = this.projection
        .graphOfNode(Number(task))
        ?.nodes.find((each) => each.task === Number(task));
      const owner = node ? this.projection.info(node.agent) : undefined;
      return owner ? `Agent ${owner.name}` : undefined;
    });
  }

  /** Abort the agent's current work and withdraw its queued messages, which
   * it returns for their sender. */
  async interrupt(nameOrId: string): Promise<readonly WithdrawnInput[]> {
    const info = this.require(nameOrId);
    const withdrawn = await this.extensions.hub.turn(info.id, () =>
      this.abortInterrupted(info.id),
    );
    await this.refresh(this.projection.withHelpers([info.id]));
    return withdrawn;
  }

  /** Abort the agent's work and record the interrupt's watermark. Under
   * its turn, so results never land between the abort and the watermark. */
  private async abortInterrupted(
    agentId: string,
  ): Promise<readonly WithdrawnInput[]> {
    const withdrawn = await this.abortAgent(agentId);
    await this.store.markInterrupted(agentId);
    return withdrawn;
  }

  /**
   * End an agent or a graph. An agent's work is interrupted, its pending
   * parent requests dropped, and it closes; storage keeps its conversation,
   * and messaging it later reopens it. A graph is aborted with its agents,
   * delivers nothing to the parent, and closes with them; an agent that
   * spawned it gets its result. Either way, the groups the stopped agents
   * spawned stop too. Stopping the agent of a graph of one stops the graph.
   */
  async stop(nameOrId: string): Promise<Target> {
    const target = this.requireTarget(nameOrId);
    await this.stopTarget({ kind: target.kind, id: target.info.id });
    return target.kind === "graph"
      ? { kind: "graph", info: this.requireGraph(target.info.id) }
      : { kind: "agent", info: this.requireAgent(target.info.id) };
  }

  /** `stop`, by ID. */
  async stopTarget(target: TargetRef): Promise<void> {
    if (target.kind === "graph") return this.stopGraph(target.id);
    const record = (await this.store.loadAgents())[target.id];
    const graph = record?.graph
      ? (await this.store.loadGraphs())[record.graph]
      : undefined;
    if (record?.graph && graph?.single && !graph.owner)
      return this.stopGraph(record.graph);
    await this.stopAgent(target.id);
  }

  /**
   * Stop an agent in its turn, so a send from another agent lands before
   * the stop, and the interrupt withdraws or aborts it, or after it, and is
   * refused. The interrupt comes first: a crash before the stop is recorded
   * leaves an interrupted agent, never a stopped one whose work resumes.
   */
  private async stopAgent(agentId: string): Promise<void> {
    let stopped: string[] = [];
    await this.extensions.hub.turn(agentId, async () => {
      await this.abortAgent(agentId);
      stopped = await this.store.markStopped(agentId);
      // Again, for work that started between the abort and the stop, such
      // as the job of a graph's agent; nothing starts after the stop.
      await this.abortAgent(agentId);
      await this.withdrawMessages(agentId);
    });
    // The agents below it stopped with it: end their work in their turns,
    // so a send to one lands before and is aborted, or is refused.
    for (const id of stopped.slice(1))
      await this.extensions.hub.turn(id, async () => {
        await this.abortAgent(id);
        await this.withdrawMessages(id);
      });
    for (const id of stopped) this.projection.clearSettled(id);
    await this.refresh(this.projection.withHelpers(stopped));
    // Their groups were withdrawn with them; stop them now.
    await this.reconcile();
  }

  /** Abort the agent's work; returns its queued inputs that this withdrew,
   * read in the same commit, so none that arrived meanwhile is missed. */
  private async abortAgent(
    agentId: string,
  ): Promise<readonly WithdrawnInput[]> {
    const id = conversationId(agentId);
    const conversation = await this.harness.conversation(id, CONTEXT);
    const aborted = await conversation?.abort(CONTEXT);
    return (aborted?.withdrawn ?? []).filter(
      (item) => item.conversationId === id,
    );
  }

  /**
   * Withdraw the messages of other agents still queued for a stopped agent.
   * An interrupt keeps them for its next input, as their senders can't take
   * them back, but a stop is final: they show as dropped.
   */
  private async withdrawMessages(agentId: string): Promise<void> {
    const cid = conversationId(agentId);
    const inbox = await this.harness.snapshot(InboxDoc, cid, CONTEXT);
    for (const item of inbox?.items ?? [])
      if (item.mode !== "write" && item.onAbort === "keep")
        await this.harness.abortSubmission(item.id, CONTEXT, cid);
  }

  private async stopGraph(graphId: string): Promise<void> {
    // Nested tools can stop a group before the next projection refresh.
    const graph = (await this.store.loadGraphs())[graphId];
    if (!graph) throw new AgentError(`No graph with ID ${graphId}`);
    const finished = await this.observer.isFinished(Number(graphId));
    await this.store.stopGraph(graphId, !finished);
    // Aborting the graph aborts its nodes, and they their agents, bottom-up.
    if (!finished) {
      await this.harness.abortTask(taskId(graphId), CONTEXT);
      await this.harness.waitForTask(taskId(graphId), CONTEXT);
    }
    // Agents may work beyond their job, for example on a user's message.
    for (const node of graph.nodes) await this.stopAgent(node.agent);
    await this.refresh(
      this.projection.withHelpers(graph.nodes.map((node) => node.agent)),
    );
  }

  /**
   * Wait until the agents are idle and the graphs finished, and return
   * them. The wait takes their results instead of their delivery: when a
   * parent call waits (`carrier`), its result carries them, so they count
   * as delivered once the parent holds that result; otherwise the caller
   * takes them, and they count at once. Successful answers with no parent
   * request have no delivery; the wait consumes them at once. Aborting
   * `signal` ends only the wait, and so does the parent's attention:
   * either throws `WaitInterrupted`.
   */
  async wait(names: string[], options: WaitOptions = {}): Promise<WaitOutcome> {
    return this.waitFor(
      names.map((name) => {
        const target = this.requireTarget(name);
        return { kind: target.kind, id: target.info.id };
      }),
      options,
    );
  }

  /** `wait`, for agents and graphs by their IDs. The agent of a graph of
   * one stands for its graph while the parent awaits the graph's result. */
  async waitFor(
    requested: readonly TargetRef[],
    options: WaitOptions = {},
  ): Promise<WaitOutcome> {
    const targets = requested.map((target): TargetRef => {
      if (target.kind !== "agent") return target;
      const graphId = this.projection.agents()[target.id]?.graph;
      const graph =
        graphId === undefined ? undefined : this.projection.graphs()[graphId];
      return graphId !== undefined &&
        graph?.single &&
        graph.pending &&
        !this.delivery.isInFlight(graphDeliveryId(graphId, graph))
        ? { kind: "graph", id: graphId }
        : target;
    });
    for (const target of targets)
      if (target.kind === "agent") this.requireAgent(target.id);
      else this.requireGraph(target.id);
    const ids = [
      ...new Set(
        targets.flatMap((target) =>
          target.kind === "agent" ? [target.id] : [],
        ),
      ),
    ];
    const graphIds = [
      ...new Set(
        targets.flatMap((target) =>
          target.kind === "graph" ? [target.id] : [],
        ),
      ),
    ];
    const attention = this.parent.attention();
    const signal = AbortSignal.any(
      [
        options.signal,
        attention.signal,
        ...(options.timeoutMs !== undefined
          ? [AbortSignal.timeout(options.timeoutMs)]
          : []),
      ].filter((each): each is AbortSignal => each !== undefined),
    );
    this.waits.hold(ids, graphIds);
    const idle = new Set<string>();
    const ended = new Set<string>();
    try {
      await Promise.all([
        ...ids.map(async (id) => {
          // A graph agent's job arrives through its node.
          if (!(await this.waits.untilNodeEnded(id, signal))) return;
          const conversation = await this.harness.conversation(
            conversationId(id),
            CONTEXT,
          );
          try {
            // An agent owed the results of agents it spawned answers again
            // once they arrive; its answers before don't count.
            for (;;) {
              await conversation?.waitForIdle(contextFor(signal));
              await this.refresh([id]);
              if (!this.owesResults(id)) break;
              if (
                !(await this.waits.until(() => !this.owesResults(id), signal))
              )
                return;
            }
            idle.add(id);
          } catch (error) {
            if (!signal?.aborted) throw error;
          }
        }),
        ...graphIds.map(async (id) => {
          if (await this.waits.untilSettled(id, signal)) ended.add(id);
        }),
      ]);
      if (options.signal?.aborted) throw new WaitInterrupted("cancelled");
      if (attention.signal.aborted) throw new WaitInterrupted("attention");
      await this.refresh(ids);
      const taken = [
        ...[...ended].flatMap((id) => this.delivery.graphDelivery(id) ?? []),
        ...[...idle].flatMap((id) => this.delivery.agentDeliveries(id)),
      ].filter((each) => !this.delivery.isInFlight(each.id));
      if (!options.carrier) await this.delivery.acknowledgeAll(taken);
      else if (taken.length > 0) {
        this.delivery.markCarried(taken.map((each) => each.id));
        await this.refresh(ids);
      }
      await this.delivery.consumeUnrequested([...idle]);
      return {
        agents: ids.map((id) => this.requireAgent(id)),
        graphs: graphIds.map((id) => this.requireGraph(id)),
        timedOut: [
          ...ids
            .filter((id) => !idle.has(id))
            .map((id) => this.requireAgent(id)),
          ...graphIds
            .filter((id) => !ended.has(id))
            .map((id) => this.requireGraph(id)),
        ].map((info) => info.name),
        deliveries: taken.map((each) => each.id),
      };
    } finally {
      attention.release();
      this.waits.release(ids, graphIds);
      this.emit();
      // Results the wait held back are due again.
      this.delivery.schedule();
    }
  }

  /**
   * Results to deliver: finished graphs the parent still expects, and
   * settled parent requests. Agents and graphs under a wait are excluded, and
   * so are agents whose graph's result is still due.
   */
  pendingDeliveries(): PendingDelivery[] {
    return this.delivery.pending();
  }

  /** The pending deliveries that Pi hasn't been handed yet, so only these
   * wait for it to take them. */
  dueDeliveries(): PendingDelivery[] {
    return this.delivery.due();
  }

  /** Mark a delivery done. An answered agent closes, and so does a graph. */
  async acknowledge(delivery: PendingDelivery): Promise<void> {
    await this.delivery.acknowledge(delivery);
  }

  // --- Internals ---

  /** Whether the agent's latest answer finished after `entry`, rather
   * than being cut short by an interrupt. */
  private answeredAfter(agentId: string, entry: number): boolean {
    const latest = this.projection.info(agentId)?.result;
    return (
      (latest?.stopReason === "stop" || latest?.stopReason === "length") &&
      latest.entryId > entry
    );
  }

  /** Whether the agent still awaits results of groups it spawned. */
  private owesResults(agentId: string): boolean {
    return obligationsOf(agentId, this.projection.graphs()).some(
      (each) => each.presented === undefined,
    );
  }

  /** Names of visible agents and graphs, as the service last saw them. */
  private takenNames(): Set<string> {
    return new Set([
      ...this.list().map((info) => info.name),
      ...this.graphs().map((info) => info.name),
    ]);
  }

  /** Closed agents that work again: visible, so their names stay taken. */
  private workingClosed(): string[] {
    return this.list()
      .filter((info) => info.closed)
      .map((info) => info.name);
  }

  /** Agents whose tasks stalled or run again show it at the next
   * refresh; graphs refresh every time. */
  private onStallsChanged(changed: readonly StalledTask[]): void {
    const agents = this.projection.agents();
    for (const task of changed) {
      if (agents[task.conversation]) this.observer.markDirty(task.conversation);
      const node = this.projection
        .graphOfNode(Number(task.id))
        ?.nodes.find((each) => each.task === Number(task.id));
      if (node) this.observer.markDirty(node.agent);
    }
    this.scheduleRefresh();
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer || this.closed) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      const ids = this.observer.takeDirty();
      void this.refresh(ids).catch(() => {});
    }, this.refreshDelayMs);
  }

  /** Recompute infos for the given agents and every graph, serialized. */
  private refresh(ids: string[]): Promise<void> {
    const run = this.refreshChain.then(async () => {
      if (this.closed) return;
      await this.projection.reload();
      if (this.messageLog.isDirty()) await this.messageLog.load();
      const { drops, stopped } = await this.projection.refresh(ids);
      this.emit();
      for (const [id, rids] of drops)
        if (rids.length > 0) await this.dropRequests(id, rids);
      if (stopped.length > 0) await this.store.clearPending(stopped);
      await this.closeEndedHelpers();
      await this.cancelForFailures();
      await this.signalClaims();
      await this.presentResults();
      this.waits.check();
      this.delivery.schedule();
      this.scheduleReconcile();
    });
    this.refreshChain = run.catch(() => {});
    return run;
  }

  private reconcileChain: Promise<void> = Promise.resolve();
  private reconcileQueued = false;

  /** Reconcile after the refresh, outside its chain, since stopping
   * refreshes. */
  private scheduleReconcile(): void {
    if (this.reconcileQueued || this.closed) return;
    const due =
      Object.values(this.projection.graphs()).some(needsStop) ||
      Object.entries(this.projection.agents()).some(
        ([id, record]) =>
          record.stopped && this.projection.info(id)?.state === "working",
      );
    if (!due) return;
    this.reconcileQueued = true;
    this.reconcileChain = this.reconcileChain
      .then(async () => {
        this.reconcileQueued = false;
        await this.reconcile();
      })
      .catch((error) => this.onReport(error));
  }

  /**
   * Stop withdrawn groups that still work, with their agents: their nodes'
   * abort handlers withdraw the groups those agents spawned, so stops
   * cascade down the tree, also after a crash. Groups stopped by request
   * whose task still runs are aborted too.
   */
  private async reconcile(): Promise<void> {
    for (const [id, graph] of Object.entries(this.projection.graphs())) {
      if (this.closed) return;
      if (!needsStop(graph)) continue;
      if (await this.observer.isFinished(Number(id))) continue;
      await this.harness.abortTask(taskId(id), CONTEXT);
      await this.harness.waitForTask(taskId(id), CONTEXT);
    }
    // Stopped agents never work: what a crash or a race left running stops.
    for (const [id, record] of Object.entries(this.projection.agents())) {
      if (this.closed) return;
      if (record.stopped && this.projection.info(id)?.state === "working")
        await this.extensions.hub.turn(id, async () => {
          await this.abortAgent(id);
          await this.withdrawMessages(id);
        });
    }
  }

  /**
   * An agent whose work failed no longer needs the results of the groups
   * it spawned: withdraw them, so they stop. A graph's agent does the same
   * through its node.
   */
  private async cancelForFailures(): Promise<void> {
    for (const [id, record] of Object.entries(this.projection.agents())) {
      if (record.stopped || !this.owesResults(id)) continue;
      // A quick retry can replace the projected failure before refresh.
      // Durable run boundaries preserve earlier work and exclude retries.
      await this.store.cancelFailedGroups(id);
    }
  }

  /**
   * Wake the `agent_wait` calls that hold the results of groups that ended.
   * A group's outcome can be decided while its agents still work, and a
   * group can end without running its own code, so only its terminal task
   * counts. A repeated signal is a duplicate, so a restart signals again.
   */
  private async signalClaims(): Promise<void> {
    for (const [id, graph] of Object.entries(this.projection.graphs())) {
      if (!isSpawned(graph) || graph.claim === undefined) continue;
      const key = `${graph.claim}:${id}`;
      if (this.signaledClaims.has(key)) continue;
      if (!(await this.observer.isFinished(Number(id)))) continue;
      if (await this.observer.isFinished(graph.claim)) continue;
      await this.harness.signal(
        graph.claim as TaskId,
        GroupEnded,
        groupKey(Number(id)),
        {},
        CONTEXT,
      );
      this.signaledClaims.add(key);
    }
  }

  /**
   * Hand finished groups' results to the agents that spawned them, once
   * each, as input: an input entry carries the result, and its request ID
   * names the attempt. A live `agent_wait` call that holds a result returns
   * it instead. An interrupt that withdraws an attempt is a correction: the
   * result waits until the agent answered after it, so it doesn't restart
   * the work the user just stopped.
   */
  private async presentResults(): Promise<void> {
    for (const [id, graph] of Object.entries(this.projection.graphs())) {
      if (!isSpawned(graph) || graph.cancelled) continue;
      if (graph.presented !== undefined) continue;
      if (!(await this.observer.isFinished(Number(id)))) continue;
      const ownerId = graph.owner.agent;
      const owner = this.projection.agents()[ownerId];
      if (!owner || owner.stopped) continue;
      // A live agent_wait holds the result; its own result presents it.
      if (
        graph.claim !== undefined &&
        !(await this.observer.isFinished(graph.claim))
      )
        continue;
      // After an interrupt, results wait for the agent's next answer; the
      // reservation checks again under the agent's turn.
      if (
        owner.interrupted !== undefined &&
        !this.answeredAfter(ownerId, owner.interrupted)
      )
        continue;
      const presented = await this.store.presentation(
        ownerId,
        graph.owner.since ?? 0,
        id,
      );
      if (presented !== undefined) {
        await this.store.markPresented(id, presented);
        continue;
      }
      let attempt = graph.attempt ?? 1;
      if (graph.attempt !== undefined) {
        const rid = resultsRequestId(id, graph, graph.attempt);
        const submission = await this.store.submission(ownerId, rid);
        if (submission?.type === "input") {
          if (submission.status !== "unanswered") continue;
          if (graph.withdrawn === undefined) {
            await this.store.markWithdrawn(
              id,
              await this.store.newestEntry(ownerId),
            );
            continue;
          }
          if (!this.answeredAfter(ownerId, graph.withdrawn)) continue;
          attempt = graph.attempt + 1;
        }
      }
      // Never queue behind a busy turn: an interrupt can hold it while
      // aborting agent_stop, whose stop operation needs this refresh to
      // finish. Retry later, checking all durable fences again.
      await this.extensions.hub.tryTurn(
        ownerId,
        async () => {
          const conversation = await this.harness.conversation(
            conversationId(ownerId),
            CONTEXT,
          );
          if (!conversation) return;
          const { text } = await groupResult(
            this.harness as unknown as Parameters<typeof groupResult>[0],
            CONTEXT,
            id,
          );
          const data: ResultsEntryData = { groups: [id] };
          // The reservation and the input commit together.
          await this.store.reserveAttempt(id, attempt, (tx) =>
            conversation.admit(tx, {
              type: "input",
              content: `${RESULTS_PREFIX}${text}`,
              whenBusy: "followUp",
              requestId: resultsRequestId(id, graph, attempt),
              entry: { kind: RESULTS_ENTRY, data },
            }),
          );
        },
        () => this.scheduleRefresh(),
      );
    }
  }

  private async dropRequests(agentId: string, rids: string[]): Promise<void> {
    await this.store.dropRequests(agentId, rids);
    for (const rid of rids) this.projection.deleteSettled(agentId, rid);
  }

  /**
   * Groups agents spawned leave the panel once they finished and their
   * result reached the agent, or nobody needs it anymore. Storage keeps
   * them, and `/agents` shows them.
   */
  private async closeEndedHelpers(): Promise<void> {
    const ended: string[] = [];
    for (const [id, graph] of Object.entries(this.projection.graphs())) {
      if (!graph.owner || graph.closed) continue;
      if (!(await this.observer.isFinished(Number(id)))) continue;
      const done =
        graph.presented !== undefined ||
        graph.cancelled === true ||
        this.projection.agents()[graph.owner.agent]?.stopped === true;
      if (done) ended.push(id);
    }
    if (ended.length === 0) return;
    await this.store.closeGraphs(ended);
    await this.projection.reload();
    this.projection.markClosed(ended);
    this.emit();
  }
}
