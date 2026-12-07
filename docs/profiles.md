# Agent profiles

A profile bundles reusable settings for agents. Create `.pi/agents/planner.md`:

```md
---
name: planner
description: Maps a codebase and proposes implementation plans
model: claude-opus-4-5
thinking: high
tools: [read, grep, find, ls]
skills: [architecture]
---

Map the relevant code and return a concrete implementation plan with file
paths. Do not edit files.
```

Then ask for it:

```text
Have a planner agent plan the caching layer.
```

Profile fields:

| Field | Meaning |
| --- | --- |
| `name` | Profile name. Required. |
| `description` | When to use the profile. Required. |
| `model` | Model as `provider/id` or `id`. Defaults to the session's model. |
| `thinking` | Thinking level. Defaults to the session's level. |
| `tools` | Tool allowlist. Defaults to the session's active tools that agents can run, or `read`, `bash`, `edit`, `write` if it has none. |
| `skills` | Skills to apply in full, including those only you can invoke. Without this field, the agent sees your skill catalog. An empty list disables skills. |
| `spawn` | Whether agents of this profile may spawn agents of their own. Defaults to `false`. |
| `maxTurns` | How many tool rounds one run of an agent may take. The round that reaches it still runs its tools, then the agent fails with `reached its turn limit`; press `r` in `/agents` to continue it for another run. Defaults to no limit. |

The Markdown body extends the agent's system prompt. Arguments that Pi passes
to `agent_spawn` override profile settings. An empty or whitespace-only
`profile` is equivalent to omitting it.

Pi-agents reads profiles from `~/.pi/agent/agents` and, for trusted
projects, `.pi/agents` in the directory where you started Pi. Project
profiles override user profiles with the same name.

## Ship profiles in a Pi package

Put profile Markdown files directly in a package's `agents/` directory. A
package can also ship the skills, prompt templates, and extensions those
agents use:

```text
review-kit/
  package.json
  agents/reviewer.md
  skills/review/SKILL.md
  prompts/review.md
  extensions/review.ts
```

For a single-package install, declare a version of `pi-agents` with package
profile support as a runtime dependency and list its extension entry through
`node_modules`, as Pi requires for Pi package dependencies. The relevant part
of `package.json` is:

```json
{
  "dependencies": {
    "pi-agents": "<version-with-package-profile-support>"
  },
  "bundledDependencies": ["pi-agents"],
  "pi": {
    "extensions": ["./node_modules/pi-agents/src/index.ts", "./extensions"],
    "skills": ["./skills"],
    "prompts": ["./prompts"]
  }
}
```

Pi loads the declared extension and skills. Pi-agents finds profiles in
the installed package's `agents/` directory; no profile copy or separate
profile setting is needed. Only direct `.md` files are read. A missing
package or a package without an `agents/` directory contributes no profiles.
Packages loaded only for one invocation with `pi -e` are not configured
packages, so their profiles are not discovered.

Profiles in a trusted project's packages override profiles in user-level
packages with the same name. A profile in the user's agent directory
overrides either package, and a trusted project's `.pi/agents` profile
overrides all of them. Packages configured by an untrusted project do not
contribute profiles.
