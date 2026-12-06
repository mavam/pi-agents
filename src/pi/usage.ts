/**
 * Agents' model usage in Pi's session, which counts it in its totals: the
 * footer's tokens and cost, `/session`, and its breakdown by model, under
 * the models agents requested. Usage reaches the session once agent
 * storage committed it, as `pi-agents:subagent` usage entries: one per agent and
 * model whenever its usage grew. Answers that still stream count once
 * committed.
 *
 * Pi's session and agent storage are separate, so neither can tell what
 * the other holds after a crash. Each entry's note therefore ends with its
 * agent's identity, and the session's entries alone say how much of an
 * agent's usage the session holds, on any branch, also after a restart.
 * An entry either exists or it doesn't, so usage never counts twice or
 * goes missing. A Pi session forked from another copies its entries, while
 * its agents start over in a new store, whose identities differ.
 *
 *   { kind: "pi-agents:subagent", provider: "openrouter",
 *     model: "anthropic/claude-sonnet-4", note: "scout 3@1718000000000" }
 *
 * Usage that agents' tools return with their results, such as their
 * scripts' model calls, stays out: an extension can record usage only
 * under a provider and a model, and agent storage keeps theirs by tool.
 */

import type { Usage } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { AgentModelUsage } from "../agents/types.js";

export const USAGE_KIND = "pi-agents:subagent";

/** The agent's identity at the end of a usage entry's note. */
const IDENTITY = /(?:^|\s)([^\s@]+@\d+)$/;

const TOKENS = [
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "totalTokens",
] as const;
/** Parts of the token counts that only some providers report. */
const SPLITS = ["cacheWrite1h", "reasoning", "imageOutput"] as const;
const COSTS = ["input", "output", "cacheRead", "cacheWrite", "total"] as const;
/** Smaller cost differences are rounding, not usage. */
const COST_EPSILON = 1e-9;

/**
 * A `provider/modelId` key's provider and model, split at the first slash:
 * model IDs may contain slashes, such as OpenRouter's
 * `anthropic/claude-sonnet-4`, while provider IDs don't.
 */
export function splitModelKey(
  key: string,
): { provider: string; model: string } | undefined {
  const slash = key.indexOf("/");
  if (slash <= 0 || slash === key.length - 1) return undefined;
  return { provider: key.slice(0, slash), model: key.slice(slash + 1) };
}

function numberOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Combine `a` and `b` field by field with `op`; `undefined` stands for
 * nothing recorded yet. */
function combine(
  a: Usage,
  b: Usage | undefined,
  op: (a: number, b: number) => number,
): Usage {
  const usage = { cost: {} } as Usage;
  for (const key of TOKENS)
    usage[key] = op(numberOf(a[key]), numberOf(b?.[key]));
  for (const key of SPLITS)
    if (a[key] !== undefined || b?.[key] !== undefined)
      usage[key] = op(numberOf(a[key]), numberOf(b?.[key]));
  for (const key of COSTS)
    usage.cost[key] = op(numberOf(a.cost?.[key]), numberOf(b?.cost?.[key]));
  return usage;
}

/** What `total` adds to `recorded`, or undefined when it adds nothing. */
function growth(total: Usage, recorded: Usage | undefined): Usage | undefined {
  const usage = combine(total, recorded, (a, b) => Math.max(0, a - b));
  // Recorded usage that `total` lacks isn't usage.
  for (const key of SPLITS) if (total[key] === undefined) delete usage[key];
  const grew =
    TOKENS.some((key) => usage[key] > 0) || usage.cost.total > COST_EPSILON;
  return grew ? usage : undefined;
}

/** Where the session's usage of one agent and model is tallied. */
function slot(identity: string, model: string): string {
  return `${identity} ${model}`;
}

/** Appends a usage entry whenever an agent's committed usage of a model
 * grows beyond what the session holds. */
export class UsageRecorder {
  /** The usage the session holds, by agent identity and model. */
  private readonly recorded = new Map<string, Usage>();
  /** Problems this session reported already, so they report once. */
  private readonly reported = new Set<string>();
  private ctx: ExtensionContext | undefined;
  private paused = false;

  constructor(
    private readonly pi: ExtensionAPI,
    /** A problem the user should know about, in the session's context. */
    private readonly onProblem: (
      message: string,
      ctx: ExtensionContext,
    ) => void = () => {},
  ) {}

  /** Session start: tally the usage the session holds already. */
  start(ctx: ExtensionContext): void {
    this.ctx = ctx;
    this.paused = false;
    this.reported.clear();
    this.tally();
  }

  /** Hold appends while Pi switches back to the same session file so no
   * write lands behind the incoming snapshot. */
  pause(): void {
    this.paused = true;
  }

  resume(): boolean {
    if (!this.paused) return false;
    this.paused = false;
    return true;
  }

  stop(): void {
    this.paused = false;
    this.ctx = undefined;
  }

  /** Tally the session's usage entries, on any branch. */
  private tally(): void {
    this.recorded.clear();
    let entries: ReturnType<ExtensionContext["sessionManager"]["getEntries"]>;
    try {
      entries = this.ctx?.sessionManager.getEntries() ?? [];
    } catch {
      // A stale context after a session switch records nothing more.
      this.ctx = undefined;
      return;
    }
    for (const entry of entries) {
      if (entry.type !== "usage" || entry.kind !== USAGE_KIND) continue;
      const identity = IDENTITY.exec(entry.note ?? "")?.[1];
      if (!identity || typeof entry.usage !== "object" || !entry.usage)
        continue;
      const key = slot(identity, `${entry.provider}/${entry.model}`);
      this.recorded.set(
        key,
        combine(entry.usage, this.recorded.get(key), (a, b) => a + b),
      );
    }
  }

  /** Report a problem once per session. */
  private report(key: string, message: string): void {
    const ctx = this.ctx;
    if (!ctx || this.reported.has(key)) return;
    this.reported.add(key);
    this.onProblem(message, ctx);
  }

  sync(agents: readonly AgentModelUsage[]): void {
    if (!this.ctx || this.paused) return;
    for (const agent of agents) {
      const note = `${agent.name} ${agent.key}`;
      // A tally after a restart must find the agent again, or its usage
      // would count twice.
      if (IDENTITY.exec(note)?.[1] !== agent.key) {
        this.report(
          `identity:${agent.key}`,
          `Agent ${agent.name}'s usage stays out of Pi's totals: its identity ${agent.key} can't be recorded`,
        );
        continue;
      }
      for (const [model, total] of Object.entries(agent.models)) {
        const split = splitModelKey(model);
        if (!split) continue;
        const key = slot(agent.key, model);
        const recorded = this.recorded.get(key);
        const usage = growth(total, recorded);
        if (!usage) continue;
        try {
          this.pi.appendUsage({ kind: USAGE_KIND, ...split, usage, note });
        } catch (error) {
          this.report(
            "append",
            `Recording agents' usage in Pi's session failed: ${error instanceof Error ? error.message : String(error)}`,
          );
          // Pi may have saved it before it failed; the session knows.
          this.tally();
          // If the entry landed (e.g. a listener threw after saving), keep
          // recording the remaining slots; otherwise stop retrying now.
          if (!this.ctx || growth(total, this.recorded.get(key)) !== undefined)
            return;
          continue;
        }
        this.recorded.set(
          key,
          combine(usage, recorded, (a, b) => a + b),
        );
      }
    }
  }
}
