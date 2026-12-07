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

  test("discovers profiles in installed packages and reports invalid ones", () => {
    const project = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-agents-project-"),
    );
    const pkg = path.join(project, "review-kit");
    const reviewer = write(
      path.join(pkg, "agents"),
      "reviewer.md",
      "---\nname: reviewer\ndescription: Reviews code\n---\nReview carefully.\n",
    );
    const broken = write(
      path.join(pkg, "agents"),
      "broken.md",
      "---\nname: broken\n---\n",
    );
    write(path.join(pkg, "agents"), "notes.txt", "Not a profile.\n");
    const emptyPackage = path.join(project, "empty-package");
    fs.mkdirSync(emptyPackage);
    const packages = {
      listConfiguredPackages: () => [
        {
          source: "review-kit",
          scope: "user" as const,
          filtered: false,
          installedPath: pkg,
        },
        { source: "missing", scope: "user" as const, filtered: false },
        {
          source: "empty-package",
          scope: "user" as const,
          filtered: false,
          installedPath: emptyPackage,
        },
      ],
    };

    const found = discoverProfiles(project, true, packages);
    expect(found.profiles).toEqual([
      {
        name: "reviewer",
        description: "Reviews code",
        instructions: "Review carefully.",
        source: "package",
        filePath: reviewer,
      },
    ]);
    expect(found.diagnostics).toEqual([
      {
        source: "package",
        filePath: broken,
        message:
          "Missing or invalid 'description' (must be a non-empty string)",
      },
    ]);
  });

  test("project package profiles require trust and override user packages", () => {
    const project = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-agents-project-"),
    );
    const userPackage = path.join(project, "user-package");
    const projectPackage = path.join(project, "project-package");
    write(
      path.join(userPackage, "agents"),
      "shared.md",
      "---\nname: shared\ndescription: User package\n---\n",
    );
    write(
      path.join(projectPackage, "agents"),
      "shared.md",
      "---\nname: shared\ndescription: Project package\n---\n",
    );
    const packages = {
      listConfiguredPackages: () => [
        {
          source: "user-package",
          scope: "user" as const,
          filtered: false,
          installedPath: userPackage,
        },
        {
          source: "project-package",
          scope: "project" as const,
          filtered: false,
          installedPath: projectPackage,
        },
      ],
    };

    expect(
      findProfile(discoverProfiles(project, false, packages).profiles, "shared")
        ?.description,
    ).toBe("User package");
    expect(
      findProfile(discoverProfiles(project, true, packages).profiles, "shared")
        ?.description,
    ).toBe("Project package");
  });

  test("local profiles override package profiles", () => {
    const project = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-agents-project-"),
    );
    const pkg = path.join(project, "review-kit");
    write(
      path.join(pkg, "agents"),
      "shared.md",
      "---\nname: shared\ndescription: Package\n---\n",
    );
    const packages = {
      listConfiguredPackages: () => [
        {
          source: "review-kit",
          scope: "project" as const,
          filtered: false,
          installedPath: pkg,
        },
      ],
    };
    const userDir = path.join(getAgentDir(), "agents");
    write(userDir, "shared.md", "---\nname: shared\ndescription: User\n---\n");
    write(
      path.join(project, ".pi", "agents"),
      "shared.md",
      "---\nname: shared\ndescription: Project\n---\n",
    );

    try {
      expect(
        findProfile(
          discoverProfiles(project, false, packages).profiles,
          "shared",
        )?.description,
      ).toBe("User");
      expect(
        findProfile(
          discoverProfiles(project, true, packages).profiles,
          "shared",
        )?.description,
      ).toBe("Project");
    } finally {
      fs.rmSync(userDir, { recursive: true });
    }
  });
});
