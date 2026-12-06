/**
 * Projection: derives agent and graph infos from stored records and the
 * harness, and keeps settled outcomes of undelivered parent requests.
 */

import type { Usage } from "@earendil-works/pi-ai";
import {
  AgentDoc,
  type AgentState as DurableAgentState,
  type Harness,
  LiveDoc,
  UsageDoc,
  type UsageState,
} from "@earendil-works/pi-durable";
import { AGENT_TOOL_NAMES, isCodemodeModelTool } from "../host/tools.js";
import { CONTEXT, conversationId } from "./context.js";
import {
  activityOf,
  addPartialUsage,
  deriveGraphState,
  deriveState,
  resultOf,
  runFailureOf,
  summarizeUsage,
  sumUsage,
} from "./derive.js";
import { type NodeResult, nodeRequestId } from "./graphs.js";
import { covers, obligationsOf } from "./obligations.js";
import type { HarnessObserver } from "./observer.js";
import {
  type AgentRecord,
  answerDeliveryId,
  type GraphNodeRecord,
  type GraphRecord,
  graphDeliveryId,
} from "./records.js";
import { WAIT_TOOL } from "./spawning.js";
import type { StalledTask, TaskStalls } from "./stalls.js";
import type { AgentStore } from "./store.js";
import { endNodes, stages } from "./topology.js";
import {
  type AgentInfo,
  type AgentResult,
  type AgentUsage,
  type GraphInfo,
  type GraphNode,
  isThinkingLevel,
  type NodeOutcome,
  type RequestOutcome,
} from "./types.js";

/** A `stalled` field for an info, when its tasks stalled. */
function stalledField(tasks: readonly StalledTask[]): { stalled?: true } {
  return tasks.length > 0 ? { stalled: true } : {};
}

/** The graph ended and every agent's job has an outcome. */
export function isSettled(
  info: GraphInfo,
): info is GraphInfo & { nodes: Array<GraphNode & { outcome: NodeOutcome }> } {
  return (
    info.state !== "working" &&
    info.nodes.every((node) => node.outcome !== undefined)
  );
}

export class Projection {
  private records: Record<string, AgentRecord> = {};
  private graphRecords: Record<string, GraphRecord> = {};
  private readonly agentInfos = new Map<string, AgentInfo>();
  private readonly graphInfoById = new Map<string, GraphInfo>();
  /** Each agent's committed usage by model, as of its info. */
  private readonly modelUsage = new Map<string, Record<string, Usage>>();
  /** Answers that settled interrupted requests, by agent and request ID;
   * entries never change, so neither does a found answer. */
  private readonly resumed = new Map<string, AgentResult>();
  /** Settled outcomes of undelivered parent requests, per agent. */
  private readonly settled = new Map<string, Map<string, RequestOutcome>>();
  private readonly harness: Harness;
  private readonly store: AgentStore;
  private readonly observer: HarnessObserver;
  private readonly carried: (deliveryId: string) => boolean;
  private readonly stalls: TaskStalls;

  constructor(options: {
    harness: Harness;
    store: AgentStore;
    observer: HarnessObserver;
    /** Whether a delivery is in flight and carried by a wait's result. */
    carried: (deliveryId: string) => boolean;
    stalls: TaskStalls;
  }) {
    this.harness = options.harness;
    this.store = options.store;
    this.observer = options.observer;
    this.carried = options.carried;
    this.stalls = options.stalls;
  }

  /**
   * The stalled tasks that keep agents busy: those of their conversations,
   * their nodes', and the group task of an agent the parent started on its
   * own, which shows as the agent. Also the own tasks of `graphs`.
   */
  stalledTasks(
    agentIds: readonly string[],
    graphs: readonly string[] = [],
  ): StalledTask[] {
    const owned = new Set(graphs);
    const tasks = agentIds.flatMap((id) => {
      const record = this.records[id];
      const graph = record ? this.graphRecords[record.graph] : undefined;
      if (graph?.single && record) owned.add(record.graph);
      const node = graph?.nodes.find((each) => each.agent === id);
      const nodeTask = node ? this.stalls.task(String(node.task)) : undefined;
      return [
        ...this.stalls.inConversation(id),
        ...(nodeTask ? [nodeTask] : []),
      ];
    });
    const own = [...owned].flatMap((id) => {
      const task = this.stalls.task(id);
      return task ? [task] : [];
    });
    return [...own, ...tasks];
  }

  /** The agents and everything below them: the groups they spawned, those
   * groups' agents, and so on. */
  below(agentIds: readonly string[]): { agents: string[]; graphs: string[] } {
    const agents = new Set(agentIds);
    const graphs = new Set<string>();
    let grew = true;
    while (grew) {
      grew = false;
      for (const [id, graph] of Object.entries(this.graphRecords)) {
        if (graphs.has(id) || !graph.owner || !agents.has(graph.owner.agent))
          continue;
        graphs.add(id);
        grew = true;
        for (const node of graph.nodes) agents.add(node.agent);
      }
    }
    return { agents: [...agents], graphs: [...graphs] };
  }

  agents(): Readonly<Record<string, AgentRecord>> {
    return this.records;
  }

  graphs(): Readonly<Record<string, GraphRecord>> {
    return this.graphRecords;
  }

  info(id: string): AgentInfo | undefined {
    return this.agentInfos.get(id);
  }

  graphInfo(id: string): GraphInfo | undefined {
    return this.graphInfoById.get(id);
  }

  infos(): Iterable<AgentInfo> {
    return this.agentInfos.values();
  }

  /** The agent's committed usage by model, keyed `provider/modelId`. */
  modelUsageOf(id: string): Readonly<Record<string, Usage>> | undefined {
    return this.modelUsage.get(id);
  }

  /** Read the committed usage of the agents again, and of agents read for
   * the first time, without the rest of their infos. */
  async refreshModelUsage(ids: readonly string[]): Promise<void> {
    const targets = new Set(ids);
    for (const id of Object.keys(this.records))
      if (!this.modelUsage.has(id)) targets.add(id);
    for (const id of targets) {
      if (!this.records[id]) continue;
      const usage = await this.harness.snapshot(
        UsageDoc,
        conversationId(id),
        CONTEXT,
      );
      this.setModelUsage(id, usage);
    }
  }

  /** Tools' usage has no model; streaming answers aren't committed. A copy,
   * as the harness may change its own. */
  private setModelUsage(id: string, usage: UsageState | undefined): void {
    if (usage)
      this.modelUsage.set(
        id,
        structuredClone(usage.models) as Record<string, Usage>,
      );
  }

  graphInfos(): Iterable<GraphInfo> {
    return this.graphInfoById.values();
  }

  settledOf(agentId: string): Map<string, RequestOutcome> | undefined {
    return this.settled.get(agentId);
  }

  settledIds(): Iterable<string> {
    return this.settled.keys();
  }

  clearSettled(agentId: string): void {
    this.settled.delete(agentId);
  }

  deleteSettled(agentId: string, rid: string): void {
    this.settled.get(agentId)?.delete(rid);
    this.resumed.delete(`${agentId}:${rid}`);
  }

  async reload(): Promise<void> {
    this.records = await this.store.loadAgents();
    this.graphRecords = await this.store.loadGraphs();
  }

  async refresh(
    ids: string[],
  ): Promise<{ drops: Array<[string, string[]]>; stopped: string[] }> {
    const targets = new Set(ids);
    for (const id of Object.keys(this.records))
      if (!this.agentInfos.has(id)) targets.add(id);
    const drops: Array<[string, string[]]> = [];
    for (const id of targets) {
      const record = this.records[id];
      if (!record) continue;
      drops.push([id, await this.compute(id, record)]);
    }
    const stopped = await this.computeGraphs();
    return { drops, stopped };
  }

  markClosed(graphIds: readonly string[]): void {
    for (const id of graphIds) {
      const info = this.graphInfoById.get(id);
      if (info) info.closed = true;
      for (const node of this.graphRecords[id]?.nodes ?? []) {
        const agent = this.agentInfos.get(node.agent);
        const record = this.records[node.agent];
        if (agent && record) agent.closed = record.closed;
      }
    }
  }

  /** A graph agent's own results wait while its graph's result is due. */
  isHeldByGraph(record: AgentRecord): boolean {
    return this.graphRecords[record.graph]?.pending === true;
  }

  graphOfNode(task: number): GraphRecord | undefined {
    return Object.values(this.graphRecords).find((graph) =>
      graph.nodes.some((node) => node.task === task),
    );
  }

  /** The agents and the helpers they started. */
  withHelpers(ids: string[]): string[] {
    const all = new Set(ids);
    for (const graph of Object.values(this.graphRecords))
      if (graph.owner && all.has(graph.owner.agent))
        for (const node of graph.nodes) all.add(node.agent);
    return [...all];
  }

  /** A parent request's outcome. An interrupted request stays open until a
   * later answer settles it, and so does one answered before the results
   * of agents the agent spawned. */
  private async outcome(
    id: string,
    name: string,
    rid: string,
  ): Promise<RequestOutcome | undefined> {
    const key = `${id}:${rid}`;
    const known = this.resumed.get(key);
    if (known) return { kind: "answered", result: known };
    const settled = await this.store.requestOutcome(id, name, rid);
    if (settled === undefined || settled.kind === "failed") return settled;
    const obligations = obligationsOf(id, this.graphRecords);
    if (
      settled.kind === "answered" &&
      covers(settled.result.entryId, obligations)
    )
      return settled;
    // An intermediate answer: a later one after the results settles it.
    const since =
      settled.kind === "answered" ? settled.result.entryId + 1 : settled.since;
    const result = await this.store.coveringAnswer(
      id,
      name,
      since,
      obligations,
    );
    if (!result) return undefined;
    this.resumed.set(key, result);
    return { kind: "answered", result };
  }

  /** Recompute one agent's info; returns request IDs whose answer was
   * already delivered, to drop. */
  private async compute(id: string, record: AgentRecord): Promise<string[]> {
    const cid = conversationId(id);
    const [live, usage, agent] = await Promise.all([
      this.harness.snapshot(LiveDoc, cid, CONTEXT),
      this.harness.snapshot(UsageDoc, cid, CONTEXT),
      this.harness.snapshot(AgentDoc, cid, CONTEXT),
    ]);
    const result: AgentResult | undefined = resultOf(
      this.observer.lastAssistantOf(id),
      id,
      record.name,
    );
    const outcomes = new Map<string, RequestOutcome>();
    const delivered: string[] = [];
    for (const rid of Object.keys(record.requests)) {
      const outcome = await this.outcome(id, record.name, rid);
      if (!outcome) continue;
      if (
        outcome.kind === "answered" &&
        record.delivered.includes(outcome.result.entryId)
      )
        delivered.push(rid);
      else outcomes.set(rid, outcome);
    }
    if (outcomes.size > 0) this.settled.set(id, outcomes);
    else this.settled.delete(id);

    const jobAnswer = await this.jobAnswer(id, record);
    const state =
      (live?.run === undefined
        ? await this.nodeState(
            id,
            record,
            result,
            live?.runFailure !== undefined,
          )
        : undefined) ?? deriveState(live, result);
    const failure = runFailureOf(live);
    const previous = this.agentInfos.get(id);
    const now = Date.now();
    const endedAt =
      state === "working" || state === "waiting"
        ? undefined
        : await this.agentEndedAt(id, record);
    const durable = (agent ?? {}) as DurableAgentState;
    // Agents name their own tools, or remove the agent tools they lack.
    const named = Array.isArray(durable.tools)
      ? durable.tools
      : durable.tools
        ? AGENT_TOOL_NAMES.filter(
            (tool) =>
              !(durable.tools as { remove: string[] }).remove.includes(tool),
          )
        : undefined;
    const tools = named?.filter(
      (tool) =>
        (AGENT_TOOL_NAMES as readonly string[]).includes(tool) &&
        !isCodemodeModelTool(tool),
    );
    const group = this.graphRecords[record.graph];
    this.setModelUsage(id, usage);
    this.agentInfos.set(id, {
      id,
      name: record.name,
      ...(record.profile ? { profile: record.profile } : {}),
      job: record.job,
      cwd: durable.cwd ?? process.cwd(),
      ...(durable.model ? { model: { ...durable.model } } : {}),
      ...(isThinkingLevel(durable.thinkingLevel)
        ? { thinking: durable.thinkingLevel }
        : {}),
      ...(tools ? { tools: [...tools] } : {}),
      state,
      closed: record.closed,
      createdAt: record.createdAt,
      stateSince:
        previous?.state === state
          ? previous.stateSince
          : previous
            ? now
            : state === "working"
              ? record.createdAt
              : (result?.at ?? record.createdAt),
      lastActivityAt:
        this.observer.activityAtOf(id) ??
        previous?.lastActivityAt ??
        record.createdAt,
      ...(endedAt !== undefined ? { endedAt } : {}),
      usage: addPartialUsage(summarizeUsage(usage), live),
      activity: activityOf(live),
      ...stalledField(this.stalledTasks([id])),
      ...(live?.compactionFailure
        ? { compactionFailure: live.compactionFailure.error }
        : {}),
      ...(result ? { result } : {}),
      ...(failure && (state === "interrupted" || state === "failed")
        ? {
            unanswered: {
              reason: failure.reason,
              ...(failure.detail !== undefined
                ? { detail: failure.detail }
                : {}),
              current:
                result !== undefined &&
                failure.first !== undefined &&
                result.entryId > failure.first,
            },
          }
        : {}),
      ...(jobAnswer !== undefined ? { jobAnswer } : {}),
      graph: record.graph,
      ...(record.spawn ? { spawn: true } : {}),
      ...(group?.owner ? { owner: group.owner.agent } : {}),
    });
    return delivered;
  }

  /**
   * When the agent's latest run ended: when its latest generation became
   * terminal. A graph's agent that never ran ended with its node.
   */
  private async agentEndedAt(
    agentId: string,
    record: AgentRecord,
  ): Promise<number | undefined> {
    const latest = await this.observer.latestGeneration(agentId);
    if (latest) return latest.endedAt;
    const graph = this.graphRecords[record.graph];
    const node = graph?.nodes.find((each) => each.agent === agentId);
    return node
      ? (await this.observer.settledTask(node.task))?.endedAt
      : undefined;
  }

  /**
   * The entry that answered the agent's job, submitted under its node's
   * request ID.
   */
  private async jobAnswer(
    agentId: string,
    record: AgentRecord,
  ): Promise<number | undefined> {
    const graph = this.graphRecords[record.graph];
    const node = graph?.nodes.find((each) => each.agent === agentId);
    return node
      ? this.observer.jobAnswer(agentId, nodeRequestId(node.task))
      : undefined;
  }

  /**
   * A graph agent's state while its own conversation doesn't run: it waits
   * until its inputs ended, then works until its node ended, also before the
   * node sent the job. An agent that never answered shows why: skipped, or
   * stopped by its graph. Undefined when the conversation decides.
   */
  private async nodeState(
    agentId: string,
    record: AgentRecord,
    result: AgentResult | undefined,
    /** Whether a run of the agent ended without an answer. */
    ran: boolean,
  ): Promise<AgentInfo["state"] | undefined> {
    const graph = this.graphRecords[record.graph];
    const node = graph?.nodes.find((each) => each.agent === agentId);
    if (!graph || !node) return undefined;
    const outcome = await this.observer.taskOutcome(node.task);
    if (outcome === undefined) {
      for (const input of node.after) {
        const task = graph.nodes.find((each) => each.agent === input)?.task;
        if (task !== undefined && !(await this.observer.isFinished(task)))
          return "waiting";
      }
      // Once the agent ran, its job waits for an answer that settles it,
      // and the conversation tells how the agent is.
      if (result || ran) return undefined;
      return "working";
    }
    if (result) return undefined;
    if (
      outcome.status === "completed" &&
      (outcome.result as NodeResult).kind === "skipped"
    )
      return "skipped";
    if (outcome.status === "aborted") return "interrupted";
    return undefined;
  }

  /** How a graph agent's node ended, once it did. */
  private async nodeOutcome(
    task: number,
    agentId: string,
    name: string,
  ): Promise<NodeOutcome | undefined> {
    const outcome = await this.observer.taskOutcome(task);
    if (!outcome) return undefined;
    switch (outcome.status) {
      case "completed": {
        const result = outcome.result as NodeResult;
        if (result.kind === "skipped") return { kind: "skipped" };
        if (result.kind !== "answered") return { kind: "interrupted" };
        const answered = resultOf(
          await this.observer.answer(result.entryId),
          agentId,
          name,
        );
        return answered
          ? { kind: "answered", result: answered }
          : { kind: "failed", reason: "answer missing" };
      }
      case "aborted":
        return { kind: "stopped" };
      case "orphaned":
        return { kind: "failed", reason: outcome.reason };
      default:
        return { kind: "failed", reason: outcome.error.message };
    }
  }

  /** Recompute every graph's info; returns stopped graphs still pending. */
  private async computeGraphs(): Promise<string[]> {
    const stopped: string[] = [];
    const now = Date.now();
    for (const [id, record] of Object.entries(this.graphRecords)) {
      // A graph works until it is terminal, also while it holds an outcome.
      const settled = await this.observer.settledTask(Number(id));
      const ended = settled?.terminal ? settled.outcome : undefined;
      const endedAt = settled?.terminal ? settled.endedAt : undefined;
      const topology = record.nodes.map((node) => ({
        key: node.agent,
        inputs: node.after,
      }));
      const ends = new Set(endNodes(topology));
      const byAgent = new Map<string, GraphNodeRecord>(
        record.nodes.map((node) => [node.agent, node]),
      );
      const nodes: GraphNode[] = [];
      for (const agentId of stages(topology).flat()) {
        const node = byAgent.get(agentId);
        if (!node) continue;
        const name = this.records[agentId]?.name ?? agentId;
        const outcome = await this.nodeOutcome(node.task, agentId, name);
        nodes.push({
          agentId,
          name,
          inputs: [...node.after],
          end: ends.has(agentId),
          ...(outcome ? { outcome } : {}),
        });
      }
      const isStopped =
        ended !== undefined &&
        (record.stopped === true || ended.status === "aborted");
      const state = isStopped ? "interrupted" : deriveGraphState(ended, nodes);
      if (isStopped && record.pending) stopped.push(id);
      const previous = this.graphInfoById.get(id);
      this.graphInfoById.set(id, {
        id,
        name: record.name,
        policy: record.policy,
        state,
        closed: record.closed,
        stopped: isStopped,
        createdAt: record.createdAt,
        stateSince:
          previous?.state === state
            ? previous.stateSince
            : previous
              ? now
              : record.createdAt,
        ...(endedAt !== undefined ? { endedAt } : {}),
        nodes,
        usage: sumUsage(
          record.nodes.flatMap((node) => {
            const usage = this.agentInfos.get(node.agent)?.usage;
            return usage ? [usage] : [];
          }),
        ),
        ...(record.owner ? { owner: record.owner.agent } : {}),
        ...(record.single ? { single: true } : {}),
        ...(record.cancelled ? { cancelled: true } : {}),
        ...(ended === undefined
          ? stalledField(this.stalledTasks([], [id]))
          : {}),
        ...(record.pending &&
        ended !== undefined &&
        !isStopped &&
        !this.carried(graphDeliveryId(id, record))
          ? { queued: true }
          : {}),
      });
    }
    this.deriveQueued();
    this.deriveSpawning();
    return stopped;
  }

  /** A hidden single graph's queued result shows on its visible agent. */
  private deriveQueued(): void {
    for (const [id, info] of this.agentInfos) {
      const record = this.records[id];
      if (!record) continue;
      const graph = this.graphInfoById.get(record.graph);
      const outcomes = this.settled.get(id);
      const queued =
        info.state === "idle" &&
        ((graph?.single && graph.queued) ||
          [...(outcomes?.values() ?? [])].some(
            (outcome) =>
              outcome.kind === "answered" &&
              !this.carried(
                answerDeliveryId(id, record, outcome.result.entryId),
              ),
          ));
      if (queued) info.queued = true;
      else delete info.queued;
    }
  }

  /**
   * What spawning adds to the derived infos: a graph's usage includes the
   * helpers its agents started, and an agent that waits for helpers shows
   * their progress instead of its tool.
   */
  private deriveSpawning(): void {
    const owned = new Map<string, GraphInfo[]>();
    for (const graph of this.graphInfoById.values())
      if (graph.owner)
        owned.set(graph.owner, [...(owned.get(graph.owner) ?? []), graph]);
    // A graph's usage includes the graphs its agents spawned, all the way
    // down; ownership has no cycles.
    const own = new Map(
      [...this.graphInfoById.values()].map((graph) => [graph.id, graph.usage]),
    );
    const totals = new Map<string, AgentUsage>();
    const total = (graph: GraphInfo): AgentUsage => {
      const known = totals.get(graph.id);
      if (known) return known;
      const usage = sumUsage([
        own.get(graph.id) ?? graph.usage,
        ...graph.nodes.flatMap((node) =>
          (owned.get(node.agentId) ?? []).map(total),
        ),
      ]);
      totals.set(graph.id, usage);
      return usage;
    };
    for (const graph of this.graphInfoById.values()) graph.usage = total(graph);
    for (const info of this.agentInfos.values()) {
      const working = (owned.get(info.id) ?? []).find(
        (graph) => graph.state === "working",
      );
      const { spawning: _, ...activity } = info.activity;
      if (!working) {
        info.activity = activity;
        continue;
      }
      if (activity.tool === WAIT_TOOL) delete activity.tool;
      info.activity = {
        ...activity,
        spawning: {
          graph: working.name,
          done: working.nodes.filter((node) => node.outcome).length,
          total: working.nodes.length,
        },
      };
    }
  }
}
