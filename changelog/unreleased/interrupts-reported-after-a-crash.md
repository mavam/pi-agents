---
title: Interrupts reported after a crash
type: bugfix
authors:
  - mavam
prs:
  - 147
created: 2026-12-26T10:38:46.000000Z
---

When Pi crashed while one agent interrupted another, the interrupting agent now still learns after the restart that it interrupted the work and how many queued messages that dropped. Before, it was told that the message was just sent.
