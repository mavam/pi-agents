/**
 * Agent profiles: reusable spawn defaults in Markdown files with frontmatter.
 * User profiles live in `agents` of Pi's agent dir (`~/.pi/agent/agents`),
 * project profiles in `.pi/agents` of the working directory, where Pi reads
 * the project's skills and settings too, and package profiles in the
 * `agents` directory of installed Pi packages. Local profiles win on name
 * conflicts, and only trusted projects contribute any.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
  DefaultPackageManager,
  getAgentDir,
  type PackageManager,
  parseFrontmatter,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
  isThinkingLevel,
  THINKING_LEVELS,
  type ThinkingLevel,
} from "../agents/types.js";

export type Source = "user" | "project" | "package";

export interface Profile {
  name: string;
  description: string;
  model?: string;
  thinking?: ThinkingLevel;
  /** Skills to apply; absent keeps the ambient skill catalog. */
  skills?: string[];
  /** Tool allowlist; absent selects the default tools. */
  tools?: string[];
  /** Whether agents of this profile may spawn agents of their own. */
  spawn?: boolean;
  /** Tool rounds one run of an agent may take before it fails. */
  maxTurns?: number;
  /** The Markdown body, appended to the agent's system prompt. */
  instructions: string;
  source: Source;
  filePath: string;
}

interface Diagnostic {
  source: Source;
  filePath: string;
  message: string;
}

export interface ProfileCatalog {
  profiles: Profile[];
  diagnostics: Diagnostic[];
}

const ALLOWED_FRONTMATTER_KEYS = new Set([
  "name",
  "description",
  "model",
  "thinking",
  "skills",
  "tools",
  "spawn",
  "maxTurns",
]);

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A YAML array of strings or a comma-separated string. An explicitly empty
 * list is preserved: it means "none", not "default". */
function parseList(
  raw: unknown,
  key: string,
): string[] | undefined | { error: string } {
  if (raw === undefined) return undefined;
  let names: string[];
  if (typeof raw === "string") names = raw.split(",");
  else if (Array.isArray(raw) && raw.every((item) => typeof item === "string"))
    names = raw as string[];
  else
    return {
      error: `Invalid '${key}' (must be a YAML array of strings or a comma-separated string)`,
    };
  return [...new Set(names.map((name) => name.trim()).filter(Boolean))];
}

/** A parsed profile, or an error message. */
export function parseProfileFile(
  filePath: string,
  source: Source,
): Profile | string {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf-8");
  } catch (error) {
    return `Could not read file: ${toErrorMessage(error)}`;
  }
  let frontmatter: Record<string, unknown>;
  let body: string;
  try {
    const parsed = parseFrontmatter<Record<string, unknown>>(raw);
    frontmatter = parsed.frontmatter;
    body = parsed.body;
  } catch (error) {
    return `Could not parse frontmatter: ${toErrorMessage(error)}`;
  }

  const unknownKeys = Object.keys(frontmatter).filter(
    (key) => !ALLOWED_FRONTMATTER_KEYS.has(key),
  );
  if (unknownKeys.length > 0)
    return `Unsupported frontmatter keys: ${unknownKeys.join(", ")}. Allowed keys: ${[...ALLOWED_FRONTMATTER_KEYS].join(", ")}.`;
  const { name, description, model, thinking } = frontmatter;
  if (typeof name !== "string" || !name.trim())
    return "Missing or invalid 'name' (must be a non-empty string)";
  if (typeof description !== "string" || !description.trim())
    return "Missing or invalid 'description' (must be a non-empty string)";
  if (model !== undefined && typeof model !== "string")
    return "Invalid 'model' (must be a string)";
  if (thinking !== undefined && !isThinkingLevel(thinking))
    return `Invalid 'thinking' (must be one of ${THINKING_LEVELS.join("|")})`;
  const skills = parseList(frontmatter.skills, "skills");
  if (skills && "error" in skills) return skills.error;
  const tools = parseList(frontmatter.tools, "tools");
  if (tools && "error" in tools) return tools.error;
  const spawn = frontmatter.spawn;
  if (spawn !== undefined && typeof spawn !== "boolean")
    return "Invalid 'spawn' (must be true or false)";
  const maxTurns = frontmatter.maxTurns;
  if (
    maxTurns !== undefined &&
    (typeof maxTurns !== "number" ||
      !Number.isSafeInteger(maxTurns) ||
      maxTurns < 1)
  )
    return "Invalid 'maxTurns' (must be a positive integer)";

  return {
    name: name.trim(),
    description: description.trim(),
    ...(typeof model === "string" && model.trim()
      ? { model: model.trim() }
      : {}),
    ...(thinking !== undefined ? { thinking } : {}),
    ...(skills ? { skills } : {}),
    ...(tools ? { tools } : {}),
    ...(spawn !== undefined ? { spawn } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    instructions: body.trim(),
    source,
    filePath,
  };
}

function loadProfilesFromDir(dir: string, source: Source): ProfileCatalog {
  const catalog: ProfileCatalog = { profiles: [], diagnostics: [] };
  if (!fs.existsSync(dir)) return catalog;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    catalog.diagnostics.push({
      source,
      filePath: dir,
      message: `Could not read directory: ${toErrorMessage(error)}`,
    });
    return catalog;
  }
  for (const entry of entries) {
    if (
      !entry.name.endsWith(".md") ||
      (!entry.isFile() && !entry.isSymbolicLink())
    )
      continue;
    const filePath = path.join(dir, entry.name);
    const result = parseProfileFile(filePath, source);
    if (typeof result === "string")
      catalog.diagnostics.push({ source, filePath, message: result });
    else catalog.profiles.push(result);
  }
  return catalog;
}

/**
 * Profiles from installed packages, the user, and a trusted project. A
 * project `.pi` that is Pi's agent dir itself holds the user's profiles, not
 * the project's.
 */
export function discoverProfiles(
  cwd: string,
  trusted: boolean,
  packages?: Pick<PackageManager, "listConfiguredPackages">,
): ProfileCatalog {
  const agentDir = path.resolve(getAgentDir());
  const projectDir = path.resolve(cwd, ".pi");
  const packageManager =
    packages ??
    new DefaultPackageManager({
      cwd,
      agentDir,
      settingsManager: SettingsManager.create(cwd, agentDir, {
        projectTrusted: trusted,
      }),
    });
  const packageCatalogs: ProfileCatalog[] = [];
  for (const pkg of packageManager.listConfiguredPackages()) {
    if (!pkg.installedPath || (!trusted && pkg.scope === "project")) continue;
    packageCatalogs.push(
      loadProfilesFromDir(path.join(pkg.installedPath, "agents"), "package"),
    );
  }
  const user = loadProfilesFromDir(path.join(agentDir, "agents"), "user");
  const project =
    trusted && projectDir !== agentDir
      ? loadProfilesFromDir(path.join(projectDir, "agents"), "project")
      : { profiles: [], diagnostics: [] };
  const merged = new Map<string, Profile>();
  for (const catalog of packageCatalogs)
    for (const profile of catalog.profiles) merged.set(profile.name, profile);
  for (const profile of user.profiles) merged.set(profile.name, profile);
  for (const profile of project.profiles) merged.set(profile.name, profile);
  const rank: Record<Source, number> = { project: 0, user: 1, package: 2 };
  return {
    profiles: [...merged.values()].sort(
      (left, right) =>
        rank[left.source] - rank[right.source] ||
        left.name.localeCompare(right.name),
    ),
    diagnostics: [
      ...packageCatalogs.flatMap((catalog) => catalog.diagnostics),
      ...user.diagnostics,
      ...project.diagnostics,
    ],
  };
}

/** Exact match first, then a unique case-insensitive one. */
export function findProfile(
  profiles: readonly Profile[],
  name: string,
): Profile | undefined {
  const exact = profiles.find((profile) => profile.name === name);
  if (exact) return exact;
  const lowered = name.toLowerCase();
  const matches = profiles.filter(
    (profile) => profile.name.toLowerCase() === lowered,
  );
  return matches.length === 1 ? matches[0] : undefined;
}
