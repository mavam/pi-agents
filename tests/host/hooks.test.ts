import { afterEach, describe, expect, test } from "bun:test";
import { BACKGROUND_CONTEXT as CONTEXT } from "@earendil-works/chord/context";
import {
  type FauxResponseFactory,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { type ConversationId, ProviderDoc } from "@earendil-works/pi-durable";
import { AgentsDoc } from "../../src/agents/records.js";
import type { AgentService } from "../../src/agents/service.js";
import type {
  AgentBeforeRequestContext,
  AgentHooks,
  AgentRequestContext,
  AgentSpawnContext,
  AgentToolCall,
  AgentToolResult,
} from "../../src/hooks.js";
import { AgentRequestHooks } from "../../src/host/hooks.js";
import {
  briefly,
  closeService,
  createFaux,
  hostOf,
  jsonlStorage,
  lastUserText,
  MODEL,
  openService,
  tempDir,
  until,
} from "../agents/helpers.js";

let services: AgentService[] = [];
afterEach(async () => {
  for (const service of services) await closeService(service);
  services = [];
});

/** Faux providers leave payload handling to the response factory. */
function provider() {
  const { faux, models } = createFaux();
  const payloads: unknown[] = [];
  const step: FauxResponseFactory = async (context, options, _state, model) => {
    const payload = await options?.onPayload?.({ original: true }, model);
    payloads.push(payload);
    const last = context.messages.at(-1);
    if (last?.role === "user" && lastUserText(context) === "delegate")
      return fauxAssistantMessage(
        [
          fauxToolCall("agent_spawn", {
            agents: [{ name: "helper", job: "help" }],
          }),
        ],
        { stopReason: "toolUse" },
      );
    return fauxAssistantMessage("done");
  };
  faux.setResponses(Array.from({ length: 100 }, () => step));
  return { models, faux, payloads };
}

const spawn = (name: string, job = name) => ({
  name,
  job,
  cwd: ".",
  tools: [],
  model: MODEL,
});

async function open(options: Parameters<typeof openService>[0]) {
  const service = await openService(options);
  services.push(service);
  return service;
}

const observe = (seen: AgentRequestContext[]): AgentHooks => ({
  namespace: "example",
  onAgentRequest(ctx, payload) {
    seen.push(ctx);
    expect(Object.isFrozen(ctx.state)).toBe(true);
    return { ...(payload as object), settings: ctx.state };
  },
});

describe("agent lifecycle hooks", () => {
  test("snapshots follow agents, graphs, spawned agents, compaction, and reopening", async () => {
    const directory = tempDir();
    const { models, payloads } = provider();
    const seen: AgentRequestContext[] = [];
    let captures = 0;
    let setting = "first";
    const captureExtensionState = () => {
      captures++;
      return { example: { setting } };
    };
    let service = await open({
      models,
      storage: await jsonlStorage(directory),
      hooks: [observe(seen)],
      captureExtensionState,
      settings: { compaction: { keepRecentTokens: 0 } },
    });
    const lead = await service
      .spawnGraph({
        agents: [
          {
            ...spawn("lead", "delegate"),
            spawn: true,
          },
        ],
      })
      .then((graph) => graph.nodes[0]?.agentId ?? "");
    await service.wait([lead]);
    expect(captures).toBe(1); // Spawned agents copy state; they never capture from Pi.
    expect(seen.some((ctx) => ctx.agent.name === "lead.helper")).toBe(true);
    expect(seen.every((ctx) => ctx.state?.setting === "first")).toBe(true);
    setting = "second";
    const graph = await service.spawnGraph({
      agents: [spawn("a"), { ...spawn("b"), after: ["a"] }],
    });
    setting = "third";
    await service.wait([graph.id]);
    expect(captures).toBe(2); // One snapshot for the whole graph.
    expect(
      seen
        .filter((ctx) => ["a", "b"].includes(ctx.agent.name))
        .every((ctx) => ctx.state?.setting === "second"),
    ).toBe(true);

    const harness = hostOf(service).harness.harness;
    const conversation = await harness.conversation(
      Number(lead) as ConversationId,
      CONTEXT,
    );
    if (!conversation) throw new Error("Missing lead conversation");
    const before = seen.length;
    const task = await conversation.compact(undefined, CONTEXT);
    await harness.waitForTask(task, CONTEXT);
    expect(seen.length).toBeGreaterThan(before);
    expect(seen.at(-1)?.state).toEqual({ setting: "first" });
    expect(payloads.at(-1)).toEqual({
      original: true,
      settings: { setting: "first" },
    });

    await closeService(service);
    services = [];
    service = await open({
      models,
      storage: await jsonlStorage(directory),
      hooks: [observe(seen)],
      captureExtensionState,
    });
    await service.send(lead, "again");
    await service.wait([lead]);
    expect(captures).toBe(2);
    expect(seen.at(-1)?.state).toEqual({ setting: "first" });
    expect(seen.at(-1)?.sessionId).toBe("test-parent");
  });

  test("observers see spawns, tool calls, and responses; their failures are only reported", async () => {
    const { models } = provider();
    const origins: unknown[] = [];
    const spawns: AgentSpawnContext[] = [];
    const requests: AgentRequestContext[] = [];
    const responses: { ctx: AgentRequestContext; stopReason: string }[] = [];
    const starts: { agent: string; call: AgentToolCall }[] = [];
    const ends: { call: AgentToolCall; result: AgentToolResult }[] = [];
    const reports: string[] = [];
    const service = await open({
      models,
      captureExtensionState: (origin) => {
        origins.push(origin);
        return { trace: { parent: "root" } };
      },
      onHookReport: (error) => reports.push(error.message),
      hooks: [
        {
          namespace: "broken",
          onAgentToolStart: () => {
            throw new Error("observer failed");
          },
          onAgentResponse: () => {
            throw new Error("response failed");
          },
        },
        {
          namespace: "trace",
          onAgentSpawn: (ctx) => {
            spawns.push(ctx);
            return { parent: ctx.parent.toolCallId };
          },
          onAgentRequest: (ctx) => {
            expect(Object.isFrozen(ctx)).toBe(true);
            requests.push(ctx);
            return undefined;
          },
          onAgentResponse: (ctx, message) => {
            expect(Object.isFrozen(ctx)).toBe(true);
            responses.push({ ctx, stopReason: message.stopReason });
          },
          onAgentToolStart: (ctx, call) => {
            starts.push({ agent: ctx.agent.name, call });
          },
          onAgentToolEnd: (_ctx, call, result) => {
            ends.push({ call, result });
          },
        },
      ],
    });
    const lead = await service
      .spawnGraph(
        { agents: [{ ...spawn("lead", "delegate"), spawn: true }] },
        { toolCallId: "parent-call" },
      )
      .then((graph) => graph.nodes[0]?.agentId ?? "");
    await service.wait([lead]);
    await until(() =>
      responses.some((each) => each.ctx.agent.name === "lead.helper"),
    );
    expect(origins).toEqual([{ toolCallId: "parent-call" }]);

    const call = starts.find((each) => each.call.name === "agent_spawn");
    expect(call?.agent).toBe("lead");
    expect(ends.find((each) => each.call.id === call?.call.id)?.result).toEqual(
      expect.objectContaining({ isError: false }),
    );
    expect(spawns).toHaveLength(1);
    expect(spawns[0]).toMatchObject({
      parent: {
        sessionId: "test-parent",
        agent: { id: lead, name: "lead" },
        toolCallId: call?.call.id,
      },
      state: { parent: "root" },
    });
    const helper = requests.find((ctx) => ctx.agent.name === "lead.helper");
    expect(helper?.state).toEqual({ parent: call?.call.id });

    const ids = new Set(requests.map((ctx) => ctx.requestId));
    expect(ids.size).toBe(requests.length);
    expect(responses.length).toBeGreaterThan(0);
    for (const { ctx, stopReason } of responses) {
      expect(ids.has(ctx.requestId)).toBe(true);
      expect(["stop", "toolUse"]).toContain(stopReason);
    }
    expect(reports).toContain(
      "Agent extension broken: onAgentToolStart failed: observer failed",
    );
    expect(reports).toContain(
      "Agent extension broken: onAgentResponse failed: response failed",
    );
  });

  test("tool observers report diagnostics, skip internal codemode model calls, and stop reporting after dispose", async () => {
    const { faux, models } = createFaux();
    models.setProvider({
      id: "cls",
      chat: [],
      image: [],
      classifier: [
        {
          id: "cls-1",
          name: "Classifier",
          api: "pi-decision",
          provider: "cls",
          baseUrl: "https://example.invalid",
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 1000,
        },
      ],
      classify: async (_model, _ctx, _opts) => ({
        answers: { ok: true },
        stopReason: "stop",
      }),
    });
    const starts: AgentToolCall[] = [];
    const ends: { call: AgentToolCall; result: AgentToolResult }[] = [];
    const step: FauxResponseFactory = (context) => {
      const last = context.messages.at(-1);
      if (last?.role === "toolResult") {
        const text = last.content
          .map((block) => (block.type === "text" ? block.text : ""))
          .join("");
        return fauxAssistantMessage(`result:${text}`);
      }
      const job = lastUserText(context);
      if (job === "missing-tool")
        return fauxAssistantMessage([fauxToolCall("no_such_tool", {})], {
          stopReason: "toolUse",
        });
      if (job === "codemode-nested")
        return fauxAssistantMessage(
          [
            fauxToolCall("codemode", {
              code: `await tools.agent_status({});
await models.classify("cls/cls-1", { state: {}, questions: { ok: { type: "bool", instructions: "ok?", criteria: { true: "yes", false: "no" } } } });
return "ok";`,
            }),
          ],
          { stopReason: "toolUse" },
        );
      if (job === "bad-spawn")
        return fauxAssistantMessage(
          [
            fauxToolCall("agent_spawn", {
              agents: [{ name: "helper", job: "help" }],
            }),
          ],
          { stopReason: "toolUse" },
        );
      return fauxAssistantMessage("done");
    };
    faux.setResponses(Array.from({ length: 20 }, () => step));
    const service = await open({
      models,
      hooks: [
        {
          namespace: "obs",
          onAgentSpawn: () => {
            throw new Error("spawn denied");
          },
          onAgentToolStart: (_ctx, call) => {
            starts.push(call);
          },
          onAgentToolEnd: (_ctx, call, result) => {
            ends.push({ call, result });
          },
        },
      ],
    });
    const graph = await service.spawnGraph({
      agents: [
        spawn("bad", "missing-tool"),
        { ...spawn("cm", "codemode-nested"), tools: ["codemode"] },
        { ...spawn("spawner", "bad-spawn"), spawn: true },
      ],
    });
    await service.wait([graph.id]);

    // Rejected calls reach `onAgentToolEnd` with diagnostics and no `onAgentToolStart`.
    expect(starts.some((call) => call.name === "no_such_tool")).toBe(false);
    const missing = ends.find((each) => each.call.name === "no_such_tool");
    expect(missing?.result.isError).toBe(true);
    expect(missing?.result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "tool_unavailable" }),
      ]),
    );

    // Nested calls carry `parentId`, and internal `pi.codemode.*` model calls are skipped.
    const cmCall = starts.find((call) => call.name === "codemode");
    const nested = starts.find((call) => call.name === "agent_status");
    expect(cmCall).toBeDefined();
    expect(nested?.parentId).toBe(cmCall?.id);
    expect(
      [...starts, ...ends.map((each) => each.call)].some((call) =>
        call.name.startsWith("pi.codemode."),
      ),
    ).toBe(false);

    // A throwing `onAgentSpawn` fails the spawn with no helper created.
    expect(service.get("spawner")?.result?.text).toContain(
      "Agent extension obs: onAgentSpawn failed: spawn denied",
    );
    expect(
      service.list().some((agent) => agent.name === "spawner.helper"),
    ).toBe(false);

    // `AgentRequestHooks.dispose()` suppresses responses that settle afterwards.
    const harness = hostOf(service).harness.harness;
    const agentId = Object.keys(
      (await harness.snapshot(AgentsDoc, CONTEXT))?.agents ?? {},
    )[0];
    const identity = await harness.snapshot(
      ProviderDoc,
      Number(agentId) as ConversationId,
      CONTEXT,
    );
    if (!identity) throw new Error("expected provider identity");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let lateResponses = 0;
    let lateReports = 0;
    const facade = new AgentRequestHooks(
      models,
      "test-parent",
      [
        {
          namespace: "late",
          onAgentResponse: () => {
            lateResponses += 1;
            throw new Error("should not run after dispose");
          },
        },
      ],
      () => {
        lateReports += 1;
      },
    );
    await facade.start(harness);
    faux.setResponses([
      async () => {
        await gate;
        return fauxAssistantMessage("late");
      },
    ]);
    const pending = facade.models
      .streamSimple(
        faux.getModel(),
        { messages: [] },
        {
          sessionId: identity.sessionId,
        },
      )
      .result();
    facade.dispose();
    release();
    await pending;
    await briefly();
    expect(lateResponses).toBe(0);
    expect(lateReports).toBe(0);
  });

  test("before-request hooks hold model calls; stopping ends a hold", async () => {
    const { models, payloads } = provider();
    const seen: AgentBeforeRequestContext[] = [];
    let release!: () => void;
    let hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = await open({
      models,
      captureExtensionState: () => ({ gate: { peak: true } }),
      hooks: [
        {
          namespace: "gate",
          // Ignores its signal, which must not block a stop.
          beforeAgentRequest: (ctx) => {
            seen.push(ctx);
            return hold;
          },
        },
      ],
    });
    const info = await service
      .spawnGraph({ agents: [spawn("held")] })
      .then((graph) => graph.nodes[0]?.agentId ?? "");
    await until(() => seen.length === 1);
    await briefly(undefined, 50);
    expect(payloads).toHaveLength(0);
    expect(service.get(info)?.state).toBe("working");
    expect(seen[0]).toMatchObject({
      sessionId: "test-parent",
      agent: { id: info, name: "held" },
      model: { provider: MODEL.provider, id: MODEL.modelId },
      operation: "generation",
      state: { peak: true },
    });
    release();
    await service.wait([info]);
    expect(payloads).toHaveLength(1);

    hold = new Promise(() => {});
    await service.send(info, "again");
    await until(() => seen.length === 2);
    await service.stop(info);
    await until(() => service.get(info)?.state !== "working");
    expect(payloads).toHaveLength(1);
  });

  test("capture failure creates no partial graph; missing adapters retain state", async () => {
    let captures = 0;
    const service = await open({
      captureExtensionState: () => {
        if (++captures === 1) throw new Error("capture failed");
        return { absent: { version: 1 } };
      },
    });
    await expect(
      service.spawnGraph({ agents: [spawn("one"), spawn("two")] }),
    ).rejects.toThrow("capture failed");
    expect(service.list({ includeClosed: true })).toEqual([]);
    const info = await service
      .spawnGraph({ agents: [spawn("ordinary")] })
      .then((graph) => graph.nodes[0]?.agentId ?? "");
    await service.wait([info]);
    const state = await hostOf(service).harness.harness.snapshot(
      AgentsDoc,
      CONTEXT,
    );
    expect(state?.agents[info]?.extensionState).toEqual({
      absent: { version: 1 },
    });
  });

  test("request callbacks compose, see actual models and undefined state, and propagate failures", async () => {
    const { models, faux, payloads } = provider();
    const service = await open({ models });
    const info = await service
      .spawnGraph({ agents: [spawn("legacy")] })
      .then((graph) => graph.nodes[0]?.agentId ?? "");
    await service.wait([info]);
    const harness = hostOf(service).harness.harness;
    const identity = await harness.snapshot(
      ProviderDoc,
      Number(info) as ConversationId,
      CONTEXT,
    );
    if (!identity) throw new Error("Missing provider identity");
    let fail = false;
    let hold = false;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const facade = new AgentRequestHooks(models, "owner", [
      {
        namespace: "constructor", // An absent state must not read Object.prototype.
        async onAgentRequest(ctx, payload) {
          expect(ctx.state).toBeUndefined();
          expect(ctx.model.id).toBe("actual-dispatch");
          expect(payload).toBeNull();
          if (fail) throw new Error("do not dispatch");
          if (hold) {
            entered();
            await new Promise(() => {});
          }
          return { applied: true };
        },
      },
      {
        namespace: "last",
        onAgentRequest: (_ctx, payload) => ({
          ...(payload as object),
          last: true,
        }),
      },
    ]);
    await facade.start(harness);
    faux.setResponses(
      Array.from(
        { length: 10 },
        () => async (_context, options, _state, model) => {
          const payload = await options?.onPayload?.(
            {},
            { ...model, id: "actual-dispatch" },
          );
          payloads.push(payload);
          return fauxAssistantMessage("ok");
        },
      ),
    );
    const options = { sessionId: identity.sessionId, onPayload: () => null };
    try {
      const model = faux.getModel();
      await facade.models
        .streamSimple(model, { messages: [] }, options)
        .result();
      await facade.models.completeSimple(model, { messages: [] }, options);
      expect(payloads.slice(-2)).toEqual([
        { applied: true, last: true },
        { applied: true, last: true },
      ]);
      fail = true;
      const failed = await facade.models.completeSimple(
        model,
        { messages: [] },
        options,
      );
      expect(failed.stopReason).toBe("error");
      expect(failed.errorMessage).toContain(
        "constructor: onAgentRequest failed: do not dispatch",
      );
      fail = false;
      hold = true;
      const controller = new AbortController();
      const result = facade.models.completeSimple(
        model,
        { messages: [] },
        { ...options, signal: controller.signal },
      );
      await waiting;
      controller.abort();
      // Faux reports callback exceptions as errors, including abort reasons.
      expect((await result).errorMessage).toContain("abort");
    } finally {
      facade.dispose();
    }
  });
});
