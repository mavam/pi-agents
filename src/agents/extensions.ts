/**
 * pi-agents' behavior as pi-durable extensions, so any registry can install
 * it, the way Pi's session worker installs its coding tools and prompt. A
 * host creates them, installs them in the registry of the harness it opens,
 * and hands the harness to `AgentService`. Every agent names the extensions
 * it selects, so the harness's default selection, such as Pi's own tools
 * and prompt in a session worker, never reaches agents.
 */

import {
  type AgentChange,
  AgentDoc,
  type Conversation,
  type ConversationId,
  defineExtension,
  type Extension,
  type HookRegistration,
  type Registry,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import { createPromptExtension, type PromptOptions } from "../host/prompt.js";
import { createToolsExtension } from "../host/tools.js";
import {
  isTwinNamespace,
  TWIN_EXTENSION,
  TwinTools,
} from "../host/twin-tools.js";
import { WorkingAgents } from "../host/working.js";
import { CONTEXT } from "./context.js";
import { createGraphsExtension } from "./graphs.js";
import { MessagingHub } from "./hub.js";
import {
  createMessagingExtension,
  type MessagingOptions,
} from "./messaging.js";
import { AgentsDoc } from "./records.js";
import { SPAWNING_LIMITS, type SpawningLimits } from "./spawn-support.js";
import { type SpawningOptions, spawningTools } from "./spawning.js";
import type { HelperResolver } from "./types.js";

export interface AgentExtensions {
  /** The tools agents select from. */
  tools: Extension;
  /** The system prompt of agents. */
  prompt: Extension;
  /** Graph and node tasks; they resolve from the registry, and agents never
   * select them. */
  graphs: Extension;
  /** `agent_spawn`, `agent_wait`, and `agent_stop`; only agents that may spawn select it. */
  spawning: Extension;
  /** `agent_send` and `agent_status`; every agent selects it. */
  messaging: Extension;
  /** The tool twin's tools; every agent selects their extensions with all
   * of its tools. The host attaches the twin once it opened. */
  twin: TwinTools;
  /** What the messaging tools share with the service. */
  hub: MessagingHub;
  /** The cap on agents that work at once; the host observes its harness
   * with it. */
  working?: WorkingAgents;
  /** Stop running scripts, after the harness closed. */
  close(): Promise<void>;
}

export interface AgentExtensionOptions {
  prompt: PromptOptions;
  /** Resolves the profiles, models, and skills of helpers. */
  resolveHelper: HelperResolver;
  /** Tests only: tighter spawning limits. */
  spawningLimits?: Partial<SpawningLimits>;
  messaging?: MessagingOptions;
  /** How many agents work at once; unlimited when absent. */
  maxWorkingAgents?: number;
  /** Co-loaded extensions' hooks on every agent's requests. */
  hooks?: readonly HookRegistration[];
  /** Co-loaded extensions' state for agents that agents spawn. */
  inheritExtensionState?: SpawningOptions["inheritExtensionState"];
}

export function createAgentExtensions(
  options: AgentExtensionOptions,
): AgentExtensions {
  const twin = new TwinTools();
  const { extension, close } = createToolsExtension({
    beforeNestedTool: (name, signal) => twin.prepareNestedTool(name, signal),
  });
  const working =
    options.maxWorkingAgents === undefined
      ? undefined
      : new WorkingAgents(options.maxWorkingAgents);
  // Every agent selects the tools, so their hooks see every request.
  // Extensions' hooks run before the cap's, so a held run takes no slot.
  const hooks = [
    ...(extension.hooks ?? []),
    ...(options.hooks ?? []),
    ...(working?.hooks ?? []),
  ];
  const tools = hooks.length > 0 ? { ...extension, hooks } : extension;
  const prompt = createPromptExtension({
    ...options.prompt,
    toolPrompt: (tool) =>
      options.prompt.toolPrompt?.(tool) ?? twin.promptContribution(tool),
  });
  const hub = new MessagingHub();
  const limits = { ...SPAWNING_LIMITS, ...options.spawningLimits };
  const pause = working
    ? { pause: (agentId: string) => working.pause(agentId) }
    : {};
  const messaging = createMessagingExtension(hub, options.messaging);
  let spawning: Extension | undefined;
  const spawnTools = spawningTools({
    resolve: options.resolveHelper,
    limits,
    hub,
    ...pause,
    ...(options.inheritExtensionState
      ? { inheritExtensionState: options.inheritExtensionState }
      : {}),
    // What a new agent selects besides its own tools.
    selection: (spawn) => ({
      extensions: [
        tools,
        prompt,
        ...(spawn && spawning ? [spawning] : []),
        messaging,
        ...twin.extensions(),
      ],
      tools: [
        ...(spawn ? (spawning?.tools ?? []) : []),
        ...(messaging.tools ?? []),
      ],
      always: ambientTwinNames(tools, twin),
      filter: (own) => toolFilter(tools, own, twin),
    }),
  });
  spawning = defineExtension({
    name: "pi-agents-spawning",
    tools: spawnTools,
  });
  return {
    tools,
    prompt,
    graphs: createGraphsExtension(),
    spawning,
    messaging,
    twin,
    hub,
    ...(working ? { working } : {}),
    close,
  };
}

/**
 * Twin tool names every agent gets regardless of its built-in tool
 * allowlist: tools the twin adds rather than overrides of built-in tools.
 * A twin tool sharing a built-in name (such as a custom `read` or `grep`)
 * follows that built-in's allowlist slot and overrides its implementation
 * when selected.
 */
export function ambientTwinNames(tools: Extension, twin: TwinTools): string[] {
  const builtin = new Set((tools.tools ?? []).map((tool) => tool.name));
  return twin.names().filter((name) => !builtin.has(name));
}

/**
 * The tool filter of an agent whose own tools are `own`: every tool of the
 * extensions it selects but the agent tools it lacks. The tool twin's
 * tools change as servers connect, so a filter that removes keeps them all
 * unless they share a built-in tool name excluded by the allowlist.
 * An agent with `codemode` reaches the twin's script tools from scripts,
 * so it doesn't get `tool_search` for them too.
 */
export function toolFilter(
  tools: Extension,
  own: readonly ToolRegistration[],
  twin: TwinTools,
): AgentChange["tools"] {
  const names = new Set(own.map((tool) => tool.name));
  return {
    remove: [
      ...(tools.tools ?? []).filter((tool) => !names.has(tool.name)),
      ...(names.has(CODEMODE_TOOL_NAME) ? [twin.search] : []),
    ],
  };
}

export function installAgentExtensions(
  registry: Registry,
  extensions: AgentExtensions,
): void {
  for (const extension of [
    extensions.tools,
    extensions.prompt,
    extensions.graphs,
    extensions.spawning,
    extensions.messaging,
  ])
    registry.install(extension);
  extensions.twin.attach(registry);
}

/**
 * What an agent selects: its tools and prompt, the spawning tools when it
 * may spawn, and messaging when it may message other agents.
 */
export function agentSelection(
  extensions: AgentExtensions,
  options: { spawn?: boolean; messaging?: boolean } = {},
): Extension[] {
  return [
    extensions.tools,
    extensions.prompt,
    ...(options.spawn ? [extensions.spawning] : []),
    ...(options.messaging ? [extensions.messaging] : []),
    ...extensions.twin.extensions(),
  ];
}

/**
 * Give every agent the tool twin's extensions as they are now: one per
 * namespace, which come and go as MCP servers connect. Agents name the
 * extensions they select, so the change is written to each. Agents of
 * earlier versions that didn't select the twin keep going without it.
 */
export async function syncTwinSelections(
  anchor: Conversation,
  extensions: AgentExtensions,
): Promise<void> {
  await anchor.commit(async (tx) => {
    // Inside the commit, so a change that comes meanwhile updates again.
    const names = extensions.twin.extensions().map((each) => each.name);
    const { agents } = await tx.doc(AgentsDoc);
    for (const id of Object.keys(agents)) {
      const state = await tx.doc(AgentDoc, Number(id) as ConversationId);
      const selected = state.extensions;
      if (!Array.isArray(selected) || !selected.includes(TWIN_EXTENSION))
        continue;
      const others = selected.filter(
        (name) => name !== TWIN_EXTENSION && !isTwinNamespace(name),
      );
      const next = [...others, ...names];
      if (JSON.stringify(next) !== JSON.stringify(selected))
        state.extensions = next;
    }
  }, CONTEXT);
}
