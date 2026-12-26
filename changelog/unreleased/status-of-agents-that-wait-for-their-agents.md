---
title: Status of agents that wait for their agents
type: bugfix
authors:
  - mavam
prs:
  - 146
created: 2026-12-26T07:32:51.673549Z
---

When you attach to an agent that waits for the agents it spawned, the status line now says so, and that your messages wait until they finish. It said `Working...` before.
