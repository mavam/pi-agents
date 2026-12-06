import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai/providers/faux";
import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  type ExtensionAPI,
  type ExtensionContext,
  type ExtensionFactory,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { AgentModelUsage } from "../../src/agents/types.js";
import agentExtension from "../../src/index.js";
import { USAGE_KIND, UsageRecorder } from "../../src/pi/usage.js";
import { tempDir, until } from "../agents/helpers.js";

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
    // differ even where their IDs don't; other extensions' entries (even
    // with kind "subagent" and the same note) never count as ours.
    entries.splice(
      0,
      entries.length,
      entry("3@500", 100),
      { ...entry("3@500", 100), note: "explorer" },
      { ...entry("3@2000", 100), kind: "subagent" },
    );
    const forked = new UsageRecorder(pi);
    forked.start(ctx);
    forked.sync([scout("3@2000", 100)]);
    expect(entries.at(-1)).toEqual(entry("3@2000", 100));
  });

  test("a failing append reports once, never counts twice, and finishes the batch when saved", () => {
    // Pi saves each entry, then throws (e.g. an event listener threw):
    // remaining slots in the same sync still land.
    const entries: Array<Record<string, unknown>> = [];
    let save = true;
    const pi = {
      appendUsage: (record: object) => {
        if (save) entries.push({ type: "usage", ...record });
        throw new Error("listener failed");
      },
    } as unknown as ExtensionAPI;
    const ctx = {
      sessionManager: { getEntries: () => entries },
    } as unknown as ExtensionContext;
    const problems: string[] = [];
    const recorder = new UsageRecorder(pi, (problem) => problems.push(problem));
    recorder.start(ctx);
    recorder.sync([scout("3@1000", 100), scout("4@1000", 40)]);
    recorder.sync([scout("3@1000", 100), scout("4@1000", 40)]);
    recorder.sync([scout("3@1000", 150), scout("4@1000", 40)]);
    expect(entries).toEqual([
      entry("3@1000", 100),
      entry("4@1000", 40),
      entry("3@1000", 50),
    ]);
    // When Pi doesn't save the entry (e.g. disk full), sync stops early.
    save = false;
    let attempts = 0;
    const failing = new UsageRecorder(
      {
        appendUsage: () => {
          attempts++;
          throw new Error("disk full");
        },
      } as unknown as ExtensionAPI,
      (problem) => problems.push(problem),
    );
    failing.start(ctx);
    failing.sync([scout("5@1000", 10), scout("6@1000", 20)]);
    expect(attempts).toBe(1);
    expect(problems).toEqual([
      "Recording agents' usage in Pi's session failed: listener failed",
      "Recording agents' usage in Pi's session failed: disk full",
    ]);
  });

  test("switching back to the same session file does not double-count usage", async () => {
    const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
    const root = tempDir("pi-agents-same-file-");
    const agentDir = path.join(root, "agent");
    const sessionDir = path.join(root, "sessions");
    const cwd = path.join(root, "cwd");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
    process.env.PI_CODING_AGENT_DIR = agentDir;

    const faux = fauxProvider();
    let seen = 0;
    let releaseSecond: (() => void) | undefined;
    let holdSecond = false;
    // Hold the second agent turn until an earlier shutdown handler runs so
    // the answer commits and the 50ms refresh fires during same-file teardown.
    faux.setResponses(
      Array.from({ length: 10 }, () => async () => {
        seen++;
        if (holdSecond) {
          holdSecond = false;
          await new Promise<void>((resolve) => {
            releaseSecond = resolve;
          });
        }
        return fauxAssistantMessage(`reply-${seen}`);
      }),
    );
    let delayShutdown = false;
    const slowShutdown: ExtensionFactory = (pi) => {
      pi.on("session_shutdown", async () => {
        if (!delayShutdown) return;
        delayShutdown = false;
        releaseSecond?.();
        // Even concurrent input during shutdown must not unpause recording.
        try {
          pi.sendUserMessage("stray");
        } catch {}
        // Long enough for the held turn to commit and the refresh timer to run.
        await new Promise((resolve) => setTimeout(resolve, 200));
      });
    };
    const fauxModel = faux.getModel();
    const registerFaux: ExtensionFactory = (pi) => {
      pi.registerProvider(faux.provider.id, {
        baseUrl: fauxModel.baseUrl,
        apiKey: "test",
        api: fauxModel.api,
        models: [
          {
            id: fauxModel.id,
            name: fauxModel.name,
            reasoning: fauxModel.reasoning,
            input: [...fauxModel.input],
            cost: { ...fauxModel.cost },
            contextWindow: fauxModel.contextWindow,
            maxTokens: fauxModel.maxTokens,
          },
        ],
        streamSimple: faux.provider.streamSimple,
      });
    };

    const runtime = await createAgentSessionRuntime(
      async ({ cwd: dir, sessionManager, sessionStartEvent }) => {
        const services = await createAgentSessionServices({
          cwd: dir,
          agentDir,
          settingsManager: SettingsManager.inMemory(),
          resourceLoaderOptions: {
            noExtensions: true,
            noSkills: true,
            noPromptTemplates: true,
            noThemes: true,
            noContextFiles: true,
            extensionFactories: [registerFaux, slowShutdown, agentExtension],
          },
        });
        return {
          ...(await createAgentSessionFromServices({
            services,
            sessionManager,
            sessionStartEvent,
            noTools: "all",
          })),
          services,
          diagnostics: services.diagnostics,
        };
      },
      { cwd, sessionManager: SessionManager.create(cwd, sessionDir) },
    );

    try {
      await runtime.session.bindExtensions({ mode: "json" });
      // Persist the session file before spawning so agent storage persists.
      runtime.session.sessionManager.appendMessage({
        role: "user",
        content: "start",
        timestamp: Date.now(),
      });
      const sessionFile = runtime.session.sessionManager.getSessionFile();
      expect(sessionFile).toBeDefined();
      const ctx = runtime.session.extensionRunner.createContext();
      const model = ctx.modelRegistry.find(faux.provider.id, fauxModel.id);
      expect(model).toBeDefined();
      if (model) await runtime.session.setModel(model);

      const spawn = runtime.session.extensionRunner
        .getAllRegisteredTools()
        .find((tool) => tool.definition.name === "agent_spawn")?.definition;
      expect(spawn).toBeDefined();
      await spawn?.execute(
        "call-1",
        { agents: [{ name: "scout", job: "look" }] },
        undefined,
        undefined,
        ctx,
      );
      const subagentEntries = (
        list: ReturnType<SessionManager["getEntries"]>,
      ) =>
        list.filter(
          (each): each is Extract<typeof each, { type: "usage" }> =>
            each.type === "usage" && each.kind === USAGE_KIND,
        );
      const subagentTokens = (list: ReturnType<SessionManager["getEntries"]>) =>
        subagentEntries(list).reduce(
          (sum, each) => sum + each.usage.totalTokens,
          0,
        );
      await until(
        () => subagentTokens(runtime.session.sessionManager.getEntries()) > 0,
      );
      const afterFirst = subagentTokens(
        runtime.session.sessionManager.getEntries(),
      );

      // Send a second message whose answer commits while an earlier
      // session_shutdown handler delays teardown on a same-file switch.
      const send = runtime.session.extensionRunner
        .getAllRegisteredTools()
        .find((tool) => tool.definition.name === "agent_send")?.definition;
      holdSecond = true;
      await send?.execute(
        "call-2",
        { name: "scout", message: "again" },
        undefined,
        undefined,
        ctx,
      );
      await until(() => releaseSecond !== undefined);
      delayShutdown = true;
      await runtime.switchSession(sessionFile as string);
      await runtime.session.bindExtensions({ mode: "json" });
      await until(
        () =>
          subagentTokens(runtime.session.sessionManager.getEntries()) >
          afterFirst,
      );
      // Re-reading the session file from disk must match the incoming session's
      // entries exactly: no hidden shutdown delta landed behind its snapshot.
      const incoming = subagentEntries(
        runtime.session.sessionManager.getEntries(),
      );
      const onDisk = subagentEntries(
        SessionManager.open(sessionFile as string, sessionDir).getEntries(),
      );
      expect(onDisk.map((each) => each.usage.totalTokens)).toEqual(
        incoming.map((each) => each.usage.totalTokens),
      );
    } finally {
      await runtime.dispose();
      if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
