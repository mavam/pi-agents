/**
 * The tools agents work with: pi-durable's `read`, `write`, `edit`, `bash`,
 * and `codemode`, plus Pi's `grep`, `find`, and `ls` adapted to pi-durable.
 * The adapted tools only read, so a rerun after a crash is safe. Behind
 * `codemode` come its internal model tools, which only scripts call.
 */

import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  defineExtension,
  defineTool,
  type Extension,
  type JsonObject,
  NestedCallDoc,
  type NestedCallOptions,
  type PromptSection,
  type ToolExecutionApi,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  CODEMODE_TOOL_NAME,
  createCodemodeExtension,
} from "@earendil-works/pi-durable/codemode";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import { createNodePiImages } from "@earendil-works/pi-durable/images/pi-images/node";
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
  type ImageProcessor,
} from "@earendil-works/pi-durable/tools";

export const TOOLS_EXTENSION = "pi-agents-tools";

/** Every tool name agents can use, in Pi's order. */
export const AGENT_TOOL_NAMES = [
  "read",
  "bash",
  "edit",
  "write",
  "grep",
  "find",
  "ls",
  "codemode",
] as const;

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number];

/** Pi's default selection. */
export const DEFAULT_AGENT_TOOLS: readonly AgentToolName[] = [
  "read",
  "bash",
  "edit",
  "write",
];

type PiToolName = Exclude<AgentToolName, "codemode">;

function isPiToolName(name: string): name is PiToolName {
  return (
    name !== "codemode" &&
    (AGENT_TOOL_NAMES as readonly string[]).includes(name)
  );
}

// biome-ignore lint/suspicious/noExplicitAny: Pi's tool definitions vary in schema.
type AnyDefinition = ToolDefinition<any, any>;

const DEFINITIONS: Record<PiToolName, (cwd: string) => AnyDefinition> = {
  read: createReadToolDefinition,
  bash: createBashToolDefinition,
  edit: createEditToolDefinition,
  write: createWriteToolDefinition,
  grep: createGrepToolDefinition,
  find: createFindToolDefinition,
  ls: createLsToolDefinition,
};

export interface ToolPromptContribution {
  readonly snippet?: string;
  readonly guidelines: readonly string[];
}

/** Pi's prompt contribution of its `codemode` tool, which Pi doesn't export. */
const CODEMODE_PROMPT: ToolPromptContribution = {
  snippet: "Run JavaScript that calls other tools",
  guidelines: [
    "Use codemode to batch independent tool calls (Promise.allSettled), chain them, or filter large output, instead of many separate calls.",
  ],
};

/** Pi's prompt snippet and guidelines for a built-in tool, so agents read like Pi. */
export function toolPromptContribution(
  name: string,
): ToolPromptContribution | undefined {
  if (name === CODEMODE_TOOL_NAME) return CODEMODE_PROMPT;
  if (!isPiToolName(name)) return undefined;
  const definition = DEFINITIONS[name](process.cwd());
  return {
    snippet: definition.promptSnippet,
    guidelines: definition.promptGuidelines ?? [],
  };
}

function toJson(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

/** Run one of Pi's read-only tools against the call's environment. */
function adaptReadOnly(
  create: (cwd: string) => AnyDefinition,
): ToolRegistration {
  const template = create(process.cwd());
  return defineTool({
    name: template.name,
    description: template.description,
    parameters: template.parameters,
    replay: "safe",
    async execute(args, api, context) {
      const cwd = api.env?.cwd;
      if (cwd === undefined) throw new Error("No execution environment");
      const result = await create(cwd).execute(
        api.callId,
        args,
        context.abortSignal,
        undefined,
        // Pi's built-in tools never use the extension context.
        undefined as never,
      );
      const details = toJson(result.details);
      return {
        output: result.content,
        ...(details === undefined ? {} : { details }),
      };
    },
  });
}

/** pi-images, loaded when `read` or a tool result first prepares an image. */
function lazyImages(): ImageProcessor {
  let processor: Promise<ImageProcessor> | undefined;
  return {
    async prepare(bytes, mimeType, limits) {
      processor ??= createNodePiImages();
      return (await processor).prepare(bytes, mimeType, limits);
    },
  };
}

export interface ToolsExtension {
  extension: Extension;
  /** Stop the scripts that run; they resume in the next process. */
  close(): Promise<void>;
}

/** pi-durable reserves these names for the internal tools of `codemode`. */
const CODEMODE_INTERNAL_PREFIX = "pi.codemode.";

/**
 * The internal tools behind `models.classify()` and `models.generateImages()`
 * in `codemode` scripts. Only tools call them, so the model never sees them,
 * but an agent must enable them for its scripts to reach them.
 */
export function isCodemodeModelTool(name: string): boolean {
  return name.startsWith(CODEMODE_INTERNAL_PREFIX);
}

/**
 * `tools` with the `codemode` model tools among `available` when `tools`
 * has `codemode`, so an agent's scripts get `models.*` exactly when it has
 * `codemode`.
 */
export function withCodemodeModels(
  tools: readonly ToolRegistration[],
  available: readonly ToolRegistration[],
): ToolRegistration[] {
  const own = tools.filter((tool) => !isCodemodeModelTool(tool.name));
  if (!own.some((tool) => tool.name === CODEMODE_TOOL_NAME)) return own;
  return [
    ...own,
    ...available.filter((tool) => isCodemodeModelTool(tool.name)),
  ];
}

export interface ToolsExtensionOptions {
  /** Called before a `codemode` script admits a nested tool call, so
   * connecting MCP servers needed by dynamically computed calls can settle. */
  beforeNestedTool?: (name: string, signal?: AbortSignal) => Promise<void>;
}

/**
 * The tools of agents. `codemode` scripts call the agent's other tools as
 * nested calls, which pi-durable replays after a restart. Its prompt
 * section lists those tools only for agents that have `codemode`. Scripts
 * also get `models.*`; their classifier and image calls run as internal
 * tools, which agents with `codemode` enable along with it. Images in the
 * results of any tool fit the agent's model before they are stored.
 */
export function createToolsExtension(
  options: ToolsExtensionOptions = {},
): ToolsExtension {
  // Like Pi, scripts have no deadline unless they ask for one.
  const sandbox = new CodemodeSandbox({ timeoutMs: Number.POSITIVE_INFINITY });
  const codemode = createCodemodeExtension({ sandbox });
  const images = lazyImages();
  // Images of other tools' results, such as an MCP server's screenshot or a
  // script's `image()`, fit the agent's model before they are stored, as
  // `read` fits its own.
  const fit = createFitImagesExtension(images);
  const sections = (codemode.sections ?? []).map(
    (each): PromptSection => ({
      ...each,
      render: (input, context) =>
        input.agent.tools.some((tool) => tool.name === CODEMODE_TOOL_NAME)
          ? each.render(input, context)
          : undefined,
    }),
  );
  const beforeNestedTool = options.beforeNestedTool;
  const codemodeTools = (codemode.tools ?? []).map((tool): ToolRegistration => {
    if (tool.name !== CODEMODE_TOOL_NAME || !beforeNestedTool) return tool;
    return {
      ...tool,
      execute(args, api, context) {
        const executeTool = (async (
          name: string,
          toolArgs: JsonObject,
          callContext: Context,
          callOptions?: NestedCallOptions,
        ) => {
          // A pending namespace belongs to the nested task: let it park and
          // resolve the actual tool name as soon as the registry changes.
          if (callOptions?.namespace === undefined) {
            const key = callOptions?.key;
            const existing =
              key === undefined
                ? undefined
                : await api.snapshot(
                    NestedCallDoc,
                    api.taskId,
                    key,
                    callContext,
                  );
            // Reattach to a recorded call even if its server now hangs.
            if (existing?.taskId === undefined)
              await beforeNestedTool(name, callContext.abortSignal);
          }
          // Forward the options unchanged, including either overload's `wait`.
          return api.executeTool(name, toolArgs, callContext, callOptions);
        }) as ToolExecutionApi["executeTool"];
        return tool.execute(args, { ...api, executeTool }, context);
      },
    };
  });
  const extension = defineExtension({
    name: TOOLS_EXTENSION,
    tools: [
      createReadTool({ images }),
      createBashTool(),
      createEditTool(),
      createWriteTool(),
      adaptReadOnly(createGrepToolDefinition),
      adaptReadOnly(createFindToolDefinition),
      adaptReadOnly(createLsToolDefinition),
      ...codemodeTools,
    ],
    // Lets a parked script with `timeout_ms` end at its deadline.
    tasks: codemode.tasks ?? [],
    sections,
    // codemode's says how to reach tools that only scripts can call.
    hooks: [...(codemode.hooks ?? []), ...(fit.hooks ?? [])],
  });
  return { extension, close: () => sandbox.close() };
}
