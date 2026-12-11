---
title: Hooks to trace agents
type: feature
authors:
  - wyattjoh
prs:
  - 143
created: 2026-12-10T10:21:47.752Z
---

Extensions can now trace agents across spawns, requests, and tool calls. `onAgentResponse` observes each model response with its usage and stop reason, under a `requestId` that it shares with `onAgentRequest`. `onAgentToolStart` and `onAgentToolEnd` provide best-effort tool-task notifications with arguments, pre-finalization outputs, and diagnostics. `onAgentCreate` receives the parent's `agent_spawn` call ID, and `onAgentSpawn` lets an extension update its state when an agent spawns agents, so nested agents can link to the call that started them. Observer failures are reported and do not fail agents or block cancellation.
