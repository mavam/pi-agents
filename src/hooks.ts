/** Optional lifecycle protocol for co-loaded Pi extensions. */
import type {
  AssistantMessage,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export type AgentExtensionValue =
  | null
  | boolean
  | number
  | string
  | AgentExtensionValue[]
  | { [key: string]: AgentExtensionValue };

export type AgentExtensionState = Record<string, AgentExtensionValue>;

export type ReadonlyAgentExtensionValue =
  | null
  | boolean
  | number
  | string
  | readonly ReadonlyAgentExtensionValue[]
  | { readonly [key: string]: ReadonlyAgentExtensionValue };

export interface AgentCreateContext {
  readonly parent: {
    readonly sessionId: string;
    /** The active branch at creation, detached and frozen on first read. */
    readonly branch: readonly SessionEntry[];
    /** The parent's `agent_spawn` call, when the model spawned. */
    readonly toolCallId?: string;
  };
}

export interface AgentSpawnContext {
  readonly parent: {
    /** Owning Pi session. */
    readonly sessionId: string;
    /** The agent that spawns. */
    readonly agent: { readonly id: string; readonly name: string };
    /** Its `agent_spawn` call. */
    readonly toolCallId: string;
  };
  /** The spawner's state under your namespace, inherited unless replaced. */
  readonly state: ReadonlyAgentExtensionValue | undefined;
}

export interface AgentRequestContext {
  /** Owning Pi session, not the provider's conversation identity. */
  readonly sessionId: string;
  readonly agent: { readonly id: string; readonly name: string };
  /** One model call: shared by its rebuilt payloads and its response. */
  readonly requestId: string;
  /** Actual dispatched model, after routing. */
  readonly model: {
    readonly provider: string;
    readonly api: string;
    readonly id: string;
    /** The model's configured endpoint. Request hooks only: a response doesn't
     * say which endpoint answered. */
    readonly baseUrl?: string;
  };
  readonly state: ReadonlyAgentExtensionValue | undefined;
  readonly signal?: AbortSignal;
}

export interface AgentBeforeRequestContext {
  /** Owning Pi session. */
  readonly sessionId: string;
  readonly agent: { readonly id: string; readonly name: string };
  /** The agent's model; routing may still dispatch to another. */
  readonly model: {
    readonly provider: string;
    readonly api: string;
    readonly id: string;
  };
  readonly operation: "generation" | "compaction";
  readonly state: ReadonlyAgentExtensionValue | undefined;
  readonly signal?: AbortSignal;
}

export interface AgentToolCall {
  /** Provider-issued call ID (not guaranteed unique across turns); a nested
   * call's ID extends its parent's. */
  readonly id: string;
  readonly name: string;
  readonly arguments: ReadonlyAgentExtensionValue;
  /** The call that made this one from a running tool, if any. */
  readonly parentId?: string;
}

export interface AgentToolContext {
  /** Owning Pi session. */
  readonly sessionId: string;
  readonly agent: { readonly id: string; readonly name: string };
  readonly state: ReadonlyAgentExtensionValue | undefined;
  readonly signal?: AbortSignal;
}

export interface AgentToolDiagnostic {
  readonly severity: "info" | "warn" | "error";
  readonly message: string;
  readonly code?: string;
}

export interface AgentToolResult {
  /** Pre-finalization error flag (nested structured-output validation runs after tool hooks). */
  readonly isError: boolean;
  /** Pre-finalization output before output-size bounds, if the result carries it. */
  readonly output?: ToolResultMessage["content"];
  /** Model-visible diagnostics, such as why a call was blocked, invalid,
   * interrupted, or aborted. */
  readonly diagnostics?: readonly AgentToolDiagnostic[];
}

export interface AgentHooks {
  /** Stable extension-owned namespace. Also keys its persisted state. */
  readonly namespace: string;
  /** Synchronous and side-effect-free. Runs once per spawn: a graph's
   * nodes share one snapshot, and helpers inherit without calling it. */
  readonly onAgentCreate?: (
    ctx: AgentCreateContext,
  ) => AgentExtensionValue | undefined;
  /** Synchronous. Runs once per spawn an agent makes, with the spawner's
   * state; undefined keeps it, any other value replaces it. */
  readonly onAgentSpawn?: (
    ctx: AgentSpawnContext,
  ) => AgentExtensionValue | undefined;
  /** Generation and compaction. May repeat; must be idempotent.
   * Undefined preserves the payload; any other value replaces it. */
  readonly onAgentRequest?: (
    ctx: AgentRequestContext,
    payload: unknown,
  ) => unknown | Promise<unknown>;
  /** Before each generation request and compaction summary, before
   * credentials resolve. The call waits until this returns or settles.
   * A throw is reported and doesn't stop the call. */
  readonly beforeAgentRequest?: (
    ctx: AgentBeforeRequestContext,
  ) => void | Promise<void>;
  /** Best-effort observer for each model response (including errors, aborts,
   * and deferred handles) of an agent request. `ctx.model.id` uses
   * `message.responseModel ?? message.model`; `ctx.signal` aborts on host
   * shutdown. A throw is reported. */
  readonly onAgentResponse?: (
    ctx: AgentRequestContext,
    message: AssistantMessage,
  ) => void | Promise<void>;
  /** Best-effort observer before a tool call runs; may repeat after a gate
   * sleep (such as an approval or MCP startup wait), not execution parks.
   * The call waits until this settles. A throw is reported. */
  readonly onAgentToolStart?: (
    ctx: AgentToolContext,
    call: AgentToolCall,
  ) => void | Promise<void>;
  /** Best-effort pre-commit observer for ToolTask results (including blocked,
   * invalid, unavailable, interrupted, and aborted calls; unstarted calls in
   * interrupted sequential rounds and restart-limit fallbacks skip hooks).
   * Abort notifications do not block cancellation or shutdown. A throw is reported. */
  readonly onAgentToolEnd?: (
    ctx: AgentToolContext,
    call: AgentToolCall,
    result: AgentToolResult,
  ) => void | Promise<void>;
}

/** Respond synchronously from a listener registered during extension loading. */
export interface AgentHooksDiscovery {
  readonly protocol: 1;
  register(hooks: AgentHooks): void;
}

export const AGENT_HOOKS_DISCOVER = "pi-agents:hooks:discover";
