/** Per-harness request identity and optional extension request hooks. */
import { randomUUID } from "node:crypto";
import {
  BACKGROUND_CONTEXT,
  type Context,
} from "@earendil-works/chord/context";
import type { AssistantMessage, Models } from "@earendil-works/pi-ai";
import {
  AgentDoc,
  type CommitPublication,
  CompactionTask,
  type ConversationId,
  GenerationTask,
  type Harness,
  type HookApi,
  type HookRegistration,
  hook,
  ProviderDoc,
  type ToolExecutionResult,
  type ToolHookCall,
  ToolTask,
} from "@earendil-works/pi-durable";
import { AgentsDoc, type AgentsState } from "../agents/records.js";
import type { SpawningOptions } from "../agents/spawning.js";
import type {
  AgentBeforeRequestContext,
  AgentExtensionState,
  AgentHooks,
  AgentRequestContext,
  AgentToolCall,
  AgentToolContext,
  AgentToolResult,
  ReadonlyAgentExtensionValue,
} from "../hooks.js";
import {
  checkStateSize,
  copyExtensionValue,
  freezeValue,
  hookError,
} from "./hook-state.js";
import { isCodemodeModelTool } from "./tools.js";

/** Where a failing observer is reported; it never fails the agent. */
export type HookReporter = (error: Error) => void;

/** Report an observer error without ever letting a broken reporter throw back. */
function reportSafe(
  report: HookReporter,
  namespace: string,
  hookName: string,
  error: unknown,
): void {
  try {
    report(hookError(namespace, hookName, error));
  } catch {
    // Reporter failures must never block or fail the agent.
  }
}

/** Combine an invocation's abort signal with a host-lifetime shutdown signal. */
function combineSignals(
  signal: AbortSignal | undefined,
  hostSignal: AbortSignal | undefined,
): AbortSignal | undefined {
  if (!signal) return hostSignal;
  if (!hostSignal) return signal;
  return AbortSignal.any([signal, hostSignal]);
}

/** Whether a ToolTask result comes from abort or restart-interruption cleanup. */
function isAbortResult(result: ToolExecutionResult): boolean {
  return (
    result.isError === true &&
    (result.diagnostics?.some(
      (diagnostic) =>
        diagnostic.code === "aborted" ||
        diagnostic.code === "interrupted" ||
        diagnostic.code === "abandoned",
    ) ??
      false)
  );
}

/** Await a hook without holding shutdown hostage to an uncooperative listener. */
async function abortable<T>(
  value: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return value;
  let abort!: () => void;
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    return await Promise.race([value, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/**
 * Each extension's `beforeAgentRequest` as pi-durable hooks of its own, so
 * pi-durable reports a failing one and still runs the others. They run where
 * pi-durable is about to request the model or summarize a compaction, before
 * credentials resolve, and stop waiting when the agent's work is aborted.
 */
export function beforeRequestHooks(
  sessionId: string,
  hooks: readonly AgentHooks[],
): HookRegistration[] {
  return hooks.flatMap(({ namespace, beforeAgentRequest: callback }) => {
    if (!callback) return [];
    const run = async (
      operation: AgentBeforeRequestContext["operation"],
      api: HookApi,
      context: Context,
    ): Promise<undefined> => {
      const id = String(api.conversationId);
      const [agents, durable] = await Promise.all([
        api.snapshot(AgentsDoc, context),
        api.snapshot(AgentDoc, api.conversationId, context),
      ]);
      const agent = agents?.agents[id];
      const ref = durable?.model;
      const model = ref && api.models.getModel(ref.provider, ref.modelId);
      // Not an agent, or a call that fails for want of a model anyway.
      if (!agent || !model) return undefined;
      const all = agent.extensionState ?? {};
      const signal = context.abortSignal;
      signal?.throwIfAborted();
      try {
        await abortable(
          Promise.resolve(
            callback(
              Object.freeze({
                sessionId,
                agent: Object.freeze({ id, name: agent.name }),
                model: Object.freeze({
                  provider: model.provider,
                  api: model.api,
                  id: model.id,
                }),
                operation,
                state: Object.hasOwn(all, namespace)
                  ? freezeValue(structuredClone(all[namespace]))
                  : undefined,
                ...(signal ? { signal } : {}),
              }),
            ),
          ),
          signal,
        );
      } catch (error) {
        signal?.throwIfAborted();
        throw hookError(namespace, "beforeAgentRequest", error);
      }
      return undefined;
    };
    return [
      hook(GenerationTask, {
        beforeRequest: (_request, api, context) =>
          run("generation", api, context),
      }),
      hook(CompactionTask, {
        beforeCompact: (_compaction, api, context) =>
          run("compaction", api, context),
      }),
    ];
  });
}

/**
 * Each extension's agent-spawn callback over the spawner's state, as one
 * function the spawning tool calls before it commits; undefined without
 * any. A throw fails the spawn.
 */
export function inheritAgentState(
  sessionId: string,
  hooks: readonly AgentHooks[],
  hostSignal?: AbortSignal,
): SpawningOptions["inheritExtensionState"] {
  if (!hooks.some((hook) => hook.onAgentSpawn)) return undefined;
  return ({ agent, toolCallId, state }) => {
    if (hostSignal?.aborted) throw new Error("The spawning session has ended");
    const inherited = state ?? {};
    const next: AgentExtensionState = structuredClone(inherited);
    const parent = Object.freeze({
      sessionId,
      agent: Object.freeze({ id: agent.id, name: agent.name }),
      toolCallId,
    });
    for (const hook of hooks) {
      if (!hook.onAgentSpawn) continue;
      if (hostSignal?.aborted)
        throw new Error("The spawning session has ended");
      try {
        const value = hook.onAgentSpawn(
          Object.freeze({
            parent,
            state: Object.hasOwn(inherited, hook.namespace)
              ? freezeValue(structuredClone(inherited[hook.namespace]))
              : undefined,
          }),
        );
        if (value !== undefined)
          next[hook.namespace] = copyExtensionValue(value);
      } catch (error) {
        throw hookError(hook.namespace, "onAgentSpawn", error);
      }
    }
    if (Object.keys(next).length === 0) return undefined;
    checkStateSize(next);
    return next;
  };
}

/** A call as the tool hooks show it: detached, frozen JSON. */
function toolCallOf(call: ToolHookCall): AgentToolCall {
  return freezeValue({
    id: call.id,
    name: call.name,
    arguments: structuredClone(call.arguments ?? {}),
    ...(call.parent ? { parentId: call.parent.callId } : {}),
  });
}

/** A tool result as the tool hooks show it: detached and frozen. */
function toolResultOf(result: ToolExecutionResult): AgentToolResult {
  return freezeValue({
    isError: result.isError === true,
    ...(result.output ? { output: structuredClone(result.output) } : {}),
    ...(result.diagnostics?.length
      ? {
          diagnostics: result.diagnostics.map((diagnostic) => ({
            severity: diagnostic.severity,
            message: diagnostic.message,
            ...(diagnostic.code !== undefined ? { code: diagnostic.code } : {}),
          })),
        }
      : {}),
  });
}

/**
 * Each extension's tool observers as one pi-durable tool hook. They see the
 * calls of agents only (excluding internal codemode model tools), never
 * block or change one, and a failure is reported instead of failing the call.
 */
export function toolHooks(
  sessionId: string,
  hooks: readonly AgentHooks[],
  report: HookReporter,
  hostSignal?: AbortSignal,
): HookRegistration[] {
  const startObservers = hooks.filter((hook) => hook.onAgentToolStart);
  const endObservers = hooks.filter((hook) => hook.onAgentToolEnd);
  if (startObservers.length === 0 && endObservers.length === 0) return [];
  const observe = async (
    name: "onAgentToolStart" | "onAgentToolEnd",
    observers: readonly AgentHooks[],
    api: HookApi,
    context: Context,
    nonBlocking: boolean,
    prepare: () => (hook: AgentHooks, ctx: AgentToolContext) => unknown,
  ): Promise<undefined> => {
    if (observers.length === 0 || hostSignal?.aborted) return undefined;
    const id = String(api.conversationId);
    const agent = (await api.snapshot(AgentsDoc, context))?.agents[id];
    if (!agent || hostSignal?.aborted) return undefined;
    const all = agent.extensionState ?? {};
    const invocationSignal = context.abortSignal;
    if (!nonBlocking) invocationSignal?.throwIfAborted();
    const signal = combineSignals(
      nonBlocking ? undefined : invocationSignal,
      hostSignal,
    );
    const identity = Object.freeze({ id, name: agent.name });
    let run: (hook: AgentHooks, ctx: AgentToolContext) => unknown;
    try {
      run = prepare();
    } catch (error) {
      if (!hostSignal?.aborted) reportSafe(report, "pi-agents", name, error);
      return undefined;
    }
    const contextFor = (namespace: string): AgentToolContext =>
      Object.freeze({
        sessionId,
        agent: identity,
        state: Object.hasOwn(all, namespace)
          ? freezeValue(structuredClone(all[namespace]))
          : undefined,
        ...(signal ? { signal } : {}),
      });
    if (nonBlocking) {
      // Abort cleanup runs in a fresh invocation whose signal is not aborted by
      // `agent_stop`; fire observers without blocking cancellation or shutdown.
      for (const hook of observers) {
        if (hostSignal?.aborted) return undefined;
        try {
          const pending = run(hook, contextFor(hook.namespace));
          if (pending instanceof Promise) {
            void pending.catch((error) => {
              if (!hostSignal?.aborted)
                reportSafe(report, hook.namespace, name, error);
            });
          }
        } catch (error) {
          if (!hostSignal?.aborted)
            reportSafe(report, hook.namespace, name, error);
        }
      }
      return undefined;
    }
    for (const hook of observers) {
      if (hostSignal?.aborted) return undefined;
      invocationSignal?.throwIfAborted();
      try {
        await abortable(
          Promise.resolve(run(hook, contextFor(hook.namespace))),
          signal,
        );
      } catch (error) {
        if (hostSignal?.aborted) return undefined;
        invocationSignal?.throwIfAborted();
        reportSafe(report, hook.namespace, name, error);
      }
    }
    return undefined;
  };
  return [
    hook(ToolTask, {
      beforeTool: (call, api, context) => {
        if (isCodemodeModelTool(call.name)) return undefined;
        return observe(
          "onAgentToolStart",
          startObservers,
          api,
          context,
          false,
          () => {
            const detachedCall = toolCallOf(call);
            return (hook, ctx) => hook.onAgentToolStart?.(ctx, detachedCall);
          },
        );
      },
      afterTool: (call, result, api, context) => {
        if (isCodemodeModelTool(call.name)) return undefined;
        return observe(
          "onAgentToolEnd",
          endObservers,
          api,
          context,
          isAbortResult(result),
          () => {
            const detachedCall = toolCallOf(call);
            const detachedResult = toolResultOf(result);
            return (hook, ctx) =>
              hook.onAgentToolEnd?.(ctx, detachedCall, detachedResult);
          },
        );
      },
    }),
  ];
}

export class AgentRequestHooks {
  readonly models: Models;
  private agents: AgentsState["agents"] = {};
  private readonly identities = new Map<string, string>();
  private unsubscribe?: () => void;
  private readonly shutdown = new AbortController();
  private readonly hostSignal?: AbortSignal;
  private readonly onHostAbort?: () => void;
  private disposed = false;

  constructor(
    models: Models,
    private readonly sessionId: string,
    private readonly hooks: readonly AgentHooks[],
    private readonly report: HookReporter = () => {},
    hostSignal?: AbortSignal,
  ) {
    this.hostSignal = hostSignal;
    if (hostSignal) {
      if (hostSignal.aborted) {
        this.disposed = true;
        this.shutdown.abort(hostSignal.reason);
      } else {
        this.onHostAbort = () => {
          this.disposed = true;
          this.shutdown.abort(hostSignal.reason);
        };
        hostSignal.addEventListener("abort", this.onHostAbort, { once: true });
      }
    }
    const streamSimple: Models["streamSimple"] = (model, context, options) => {
      const id = options?.sessionId && this.identities.get(options.sessionId);
      const agent = id ? this.agents[id] : undefined;
      if (!id || !agent || this.isDisposed())
        return models.streamSimple(model, context, options);
      const state = freezeValue(
        structuredClone(agent.extensionState ?? {}),
      ) as Record<string, ReadonlyAgentExtensionValue>;
      const identity = Object.freeze({ id, name: agent.name });
      const requestId = randomUUID();
      const previous = options?.onPayload;
      const signal = options?.signal;
      const contextOf = (
        namespace: string,
        dispatched: AgentRequestContext["model"],
        ctxSignal: AbortSignal | undefined,
      ): AgentRequestContext =>
        Object.freeze({
          sessionId: this.sessionId,
          agent: identity,
          requestId,
          model: Object.freeze({
            provider: dispatched.provider,
            api: dispatched.api,
            id: dispatched.id,
            ...(dispatched.baseUrl === undefined
              ? {}
              : { baseUrl: dispatched.baseUrl }),
          }),
          state: Object.hasOwn(state, namespace) ? state[namespace] : undefined,
          signal: ctxSignal,
        });
      const stream = models.streamSimple(model, context, {
        ...options,
        onPayload: async (payload, actualModel) => {
          signal?.throwIfAborted();
          if (previous) {
            const replacement = await abortable(
              Promise.resolve(previous(payload, actualModel)),
              signal,
            );
            if (replacement !== undefined) payload = replacement;
          }
          for (const hook of this.hooks) {
            if (!hook.onAgentRequest) continue;
            signal?.throwIfAborted();
            try {
              const replacement = await abortable(
                Promise.resolve(
                  hook.onAgentRequest(
                    contextOf(hook.namespace, actualModel, signal),
                    payload,
                  ),
                ),
                signal,
              );
              if (replacement !== undefined) payload = replacement;
            } catch (error) {
              signal?.throwIfAborted();
              throw hookError(hook.namespace, "onAgentRequest", error);
            }
          }
          signal?.throwIfAborted();
          return payload;
        },
      });
      if (this.hooks.some((hook) => hook.onAgentResponse))
        void stream.result().then(
          (message) => this.respond(message, contextOf),
          (error) => {
            if (!this.isDisposed() && !signal?.aborted)
              reportSafe(this.report, "pi-agents", "onAgentResponse", error);
          },
        );
      return stream;
    };
    const completeSimple: Models["completeSimple"] = (
      model,
      context,
      options,
    ) => streamSimple(model, context, options).result();
    this.models = new Proxy(models, {
      get(target, key) {
        if (key === "streamSimple") return streamSimple;
        if (key === "completeSimple") return completeSimple;
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  private isDisposed(): boolean {
    return this.disposed || this.hostSignal?.aborted === true;
  }

  /** Start each observer in registration order without letting a slow one stall others. */
  private respond(
    message: AssistantMessage,
    contextOf: (
      namespace: string,
      model: AgentRequestContext["model"],
      ctxSignal: AbortSignal | undefined,
    ) => AgentRequestContext,
  ): void {
    if (this.isDisposed()) return;
    let detached: AssistantMessage;
    try {
      detached = freezeValue(structuredClone(message));
    } catch (error) {
      if (!this.isDisposed())
        reportSafe(this.report, "pi-agents", "onAgentResponse", error);
      return;
    }
    const model = {
      provider: message.provider,
      api: message.api,
      id: message.responseModel ?? message.model,
    };
    for (const hook of this.hooks) {
      if (this.isDisposed()) return;
      if (!hook.onAgentResponse) continue;
      try {
        const pending = hook.onAgentResponse(
          contextOf(hook.namespace, model, this.shutdown.signal),
          detached,
        );
        if (pending instanceof Promise) {
          void pending.catch((error) => {
            if (!this.isDisposed())
              reportSafe(this.report, hook.namespace, "onAgentResponse", error);
          });
        }
      } catch (error) {
        if (!this.isDisposed())
          reportSafe(this.report, hook.namespace, "onAgentResponse", error);
      }
    }
  }

  /** Must finish before service initialization can submit stored outbox work. */
  async start(harness: Harness): Promise<void> {
    const pending: CommitPublication[] = [];
    let bootstrapping = true;
    const observation = harness.observeCommits({
      advance: (publication) => {
        if (bootstrapping) pending.push(publication);
        else this.adopt(publication);
      },
      end: () => {},
    });
    this.unsubscribe = () => observation.detach();
    this.agents =
      (await harness.snapshot(AgentsDoc, BACKGROUND_CONTEXT))?.agents ?? {};
    const providers = await Promise.all(
      Object.keys(this.agents).map(
        async (id) =>
          [
            id,
            await harness.snapshot(
              ProviderDoc,
              Number(id) as ConversationId,
              BACKGROUND_CONTEXT,
            ),
          ] as const,
      ),
    );
    for (const [id, provider] of providers)
      if (provider) this.identities.set(provider.sessionId, id);
    for (const publication of pending) this.adopt(publication);
    bootstrapping = false;
  }

  private adopt(publication: CommitPublication): void {
    // Both halves of the join are updated before any later request can run.
    for (const change of publication.changes) {
      if (change.type !== "document") continue;
      const value = change.kind === "change" ? change.value : undefined;
      if (change.record.kind === AgentsDoc.definition.kind)
        this.agents = (value as AgentsState | undefined)?.agents ?? {};
      else if (
        change.record.kind === ProviderDoc.definition.kind &&
        change.conversationId !== undefined
      ) {
        const id = String(change.conversationId);
        for (const [key, owner] of this.identities) {
          if (owner === id) this.identities.delete(key);
        }
        if (typeof value?.sessionId === "string")
          this.identities.set(value.sessionId, id);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.hostSignal && this.onHostAbort)
      this.hostSignal.removeEventListener("abort", this.onHostAbort);
    this.shutdown.abort();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.identities.clear();
    this.agents = {};
  }
}
