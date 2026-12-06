---
title: Agents' usage counts in Pi's session totals
type: feature
authors:
  - mavam
prs:
  - 140
created: 2026-12-04T09:40:05.119966Z
---

Pi's footer totals (tokens and cost), `/session`, and its breakdown by model now count what agents spend, including agents that agents spawned and their compactions, under the models they requested. An agent's usage counts once its answers finish, so the totals grow while agents work, and each answer counts once, also after Pi restarts, reloads, or crashes. Pi also records agents' usage as the session closes, so saved session totals count it (including print and JSON runs with a session file; JSON stdout stops before shutdown). Sessions started with an earlier version count their agents' past usage when you resume them.

Usage that shared extensions record with `pi.appendUsage()` in the tool twin now counts in Pi's totals too. Usage that agents' tools return with their results, such as their scripts' `models.classify()` and `models.generateImages()` calls, still shows only in the panel: extensions can record usage in Pi's session only under a model, and agent storage keeps tools' usage without one.
