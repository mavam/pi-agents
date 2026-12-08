import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
  discoverProfiles,
  findProfile,
  parseProfileFile,
} from "../../src/catalog/profiles.js";

function write(dir: string, name: string, content: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

describe("profiles", () => {
  test("parses frontmatter and keeps absent skills absent", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-agents-profile-"));
    const file = write(
      dir,
      "planner.md",
      "---\nname: planner\ndescription: Plans\nmodel: openai/gpt\nthinking: high\ntools: read, grep\nmaxTurns: 20\n---\n\nPlan carefully.\n",
    );
    expect(parseProfileFile(file, "project")).toEqual({
      name: "planner",
      description: "Plans",
      model: "openai/gpt",
      thinking: "high",
      tools: ["read", "grep"],
      maxTurns: 20,
      instructions: "Plan carefully.",
      source: "project",
      filePath: file,
    });
  });

  test("keeps an explicitly empty skill list", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-agents-profile-"));
    const file = write(
      dir,
      "a.md",
      "---\nname: a\ndescription: A\nskills: []\n---\n",
    );
    const profile = parseProfileFile(file, "user");
    expect(typeof profile !== "string" && profile.skills).toEqual([]);
  });

  test("reports invalid frontmatter", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-agents-profile-"));
    expect(
      parseProfileFile(write(dir, "a.md", "---\nname: a\n---\n"), "user"),
    ).toContain("description");
    expect(
      parseProfileFile(
        write(
          dir,
          "b.md",
          "---\nname: b\ndescription: B\nthinking: huge\n---\n",
        ),
        "user",
      ),
    ).toContain("thinking");
    expect(
      parseProfileFile(
        write(dir, "c.md", "---\nname: c\ndescription: C\nflow: x\n---\n"),
        "user",
      ),
    ).toContain("Unsupported frontmatter keys: flow");
    expect(
      parseProfileFile(
        write(dir, "d.md", "---\nname: d\ndescription: D\nmaxTurns: 0\n---\n"),
        "user",
      ),
    ).toContain("maxTurns");
  });

  test("project profiles override user profiles", () => {
    write(
      path.join(getAgentDir(), "agents"),
      "shared.md",
      "---\nname: shared\ndescription: user\n---\n",
    );
    const project = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-agents-project-"),
    );
    write(
      path.join(project, ".pi", "agents"),
      "shared.md",
      "---\nname: shared\ndescription: project\n---\n",
    );
    const trusted = discoverProfiles(project, true).profiles;
    expect(findProfile(trusted, "shared")?.description).toBe("project");
    expect(findProfile(trusted, "SHARED")?.description).toBe("project");
    const untrusted = discoverProfiles(project, false).profiles;
    expect(findProfile(untrusted, "shared")?.description).toBe("user");
    fs.rmSync(path.join(getAgentDir(), "agents"), { recursive: true });
  });

  test("project profiles come from the working directory, like Pi's skills", () => {
    const project = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-agents-project-"),
    );
    write(
      path.join(project, ".pi", "agents"),
      "root.md",
      "---\nname: root\ndescription: Root\n---\n",
    );
    const sub = path.join(project, "sub");
    fs.mkdirSync(sub);
    expect(
      findProfile(discoverProfiles(project, true).profiles, "root"),
    ).toBeDefined();
    expect(
      findProfile(discoverProfiles(sub, true).profiles, "root"),
    ).toBeUndefined();
  });

  test("configured packages contribute profiles below local ones", () => {
    const previous = process.env.PI_CODING_AGENT_DIR;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "pi-agents-home-"));
    const agentDir = path.join(home, "agent");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    try {
      const project = path.join(home, "project");
      const userKit = path.join(home, "user-kit");
      const projectKit = path.join(home, "project-kit");
      const profile = (name: string, description: string) =>
        `---\nname: ${name}\ndescription: ${description}\n---\n`;
      write(path.join(userKit, "agents"), "kit.md", profile("kit", "Kit"));
      write(
        path.join(userKit, "agents"),
        "shared.md",
        profile("shared", "User package"),
      );
      write(
        path.join(projectKit, "agents"),
        "shared.md",
        profile("shared", "Project package"),
      );
      // A single-file package holds no profiles and hides none.
      const extension = write(home, "extension.ts", "export default {};\n");
      write(
        agentDir,
        "settings.json",
        JSON.stringify({ packages: [extension, userKit] }),
      );
      write(
        path.join(project, ".pi"),
        "settings.json",
        JSON.stringify({ packages: [projectKit] }),
      );
      const shared = (trusted: boolean) =>
        findProfile(discoverProfiles(project, trusted).profiles, "shared")
          ?.description;

      expect(
        findProfile(discoverProfiles(project, false).profiles, "kit")?.source,
      ).toBe("package");
      expect(shared(false)).toBe("User package");
      expect(shared(true)).toBe("Project package");
      write(
        path.join(agentDir, "agents"),
        "shared.md",
        profile("shared", "User"),
      );
      expect(shared(true)).toBe("User");
    } finally {
      if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previous;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
