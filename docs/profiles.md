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

Pi-agents reads profiles from `~/.pi/agent/agents`, from the
[Pi packages](#ship-profiles-in-a-pi-package) in your settings, and, for
trusted projects, from `.pi/agents` in the directory where you started Pi
and the packages in the project's settings. When profiles share a name,
the first of these wins:

1. A trusted project's `.pi/agents`
2. `~/.pi/agent/agents`
3. Packages in a trusted project's settings
4. Packages in your user settings

## Ship profiles in a Pi package

A Pi package can ship profiles next to the skills and prompt templates its
agents use. Put the profile files directly in the package's `agents/`
directory:

```text
review-kit/
  package.json
  agents/reviewer.md
  skills/review/SKILL.md
  prompts/review.md
```

Pi-agents reads the `.md` files directly in `agents/` at the package root,
also when `package.json` lists the package's other resources under its `pi`
key. Edits to these files apply right away; packages that you add or remove
contribute their profiles after `/reload`.

Ask users to install pi-agents next to your package rather than bundling
it: two copies of pi-agents in one Pi session register the same tools and
open the same agent storage.

Packages that you load for one run with `pi -e` don't contribute profiles.
Package filters in your settings don't apply to profiles either: to drop a
package's profile, override it with a profile of the same name or remove
the package.
