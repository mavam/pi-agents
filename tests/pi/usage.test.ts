import { describe, expect, test } from "bun:test";
import type { Usage } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { AgentModelUsage } from "../../src/agents/types.js";
import { USAGE_KIND, UsageRecorder } from "../../src/pi/usage.js";

/** Input tokens at a cost that adds up without rounding. */
function usage(input: number, extraCost = 0): Usage {
  const cost = input / 1024 + extraCost;
  return {
    input,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input,
    cost: { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
  };
}

const MODEL = "openrouter/anthropic/claude-sonnet-4";

function scout(key: string, input: number, extraCost = 0): AgentModelUsage {
  return { key, name: "scout", models: { [MODEL]: usage(input, extraCost) } };
}

function entry(key: string, input: number) {
  return {
    type: "usage",
    kind: USAGE_KIND,
    provider: "openrouter",
    model: "anthropic/claude-sonnet-4",
    usage: usage(input),
    note: `scout ${key}`,
  };
}

describe("usage", () => {
  test("committed usage reaches the session once, also after a restart", () => {
    // Pi's session: the usage entries extensions appended.
    const entries: Array<Record<string, unknown>> = [];
    const pi = {
      appendUsage: (record: object) =>
        entries.push({ type: "usage", ...record }),
    } as unknown as ExtensionAPI;
    const ctx = {
      sessionManager: { getEntries: () => entries },
    } as unknown as ExtensionContext;

    const first = new UsageRecorder(pi);
    first.start(ctx);
    first.sync([scout("3@1000", 100)]);
    // Neither the same usage nor rounding adds an entry.
    first.sync([scout("3@1000", 100)]);
    first.sync([scout("3@1000", 100, 1e-12)]);
    first.sync([scout("3@1000", 150)]);
    expect(entries).toEqual([entry("3@1000", 100), entry("3@1000", 50)]);

    // After a restart, the session's entries say what it holds.
    const second = new UsageRecorder(pi);
    second.start(ctx);
    second.sync([scout("3@1000", 150)]);
    expect(entries).toHaveLength(2);
    second.sync([scout("3@1000", 160)]);
    expect(entries.at(-1)).toEqual(entry("3@1000", 10));

    // A fork copies entries of agents in another store, whose identities
    // differ even where their IDs don't; other extensions' entries name no
    // agent of ours.
    entries.splice(0, entries.length, entry("3@500", 100), {
      ...entry("3@500", 100),
      note: "explorer",
    });
    const forked = new UsageRecorder(pi);
    forked.start(ctx);
    forked.sync([scout("3@2000", 100)]);
    expect(entries.at(-1)).toEqual(entry("3@2000", 100));
  });

  test("a failing append reports once and never counts twice", () => {
    // Pi saves each entry, but then fails, as when a listener throws.
    const entries: Array<Record<string, unknown>> = [];
    const pi = {
      appendUsage: (record: object) => {
        entries.push({ type: "usage", ...record });
        throw new Error("listener failed");
      },
    } as unknown as ExtensionAPI;
    const ctx = {
      sessionManager: { getEntries: () => entries },
    } as unknown as ExtensionContext;
    const problems: string[] = [];
    const recorder = new UsageRecorder(pi, (problem) => problems.push(problem));
    recorder.start(ctx);
    recorder.sync([scout("3@1000", 100)]);
    recorder.sync([scout("3@1000", 100)]);
    recorder.sync([scout("3@1000", 150)]);
    expect(entries).toEqual([entry("3@1000", 100), entry("3@1000", 50)]);
    expect(problems).toEqual([
      "Recording agents' usage in Pi's session failed: listener failed",
    ]);
  });
});
