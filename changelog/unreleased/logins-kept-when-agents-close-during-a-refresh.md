---
title: Logins kept when agents close during a refresh
type: bugfix
authors:
  - mavam
prs:
  - 146
created: 2026-12-26T07:32:50.862255Z
---

Quitting Pi or switching sessions could lose a login that an MCP server or shared extension was refreshing for your agents, so you had to sign in again. Closing agents now waits until Pi has saved the new token, for up to 16 seconds.
