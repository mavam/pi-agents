---
title: Report results held back by the attach view
type: feature
authors:
  - wyattjoh
prs:
  - 145
created: 2026-12-16T14:19:32.259Z
---

Extensions can now tell when a finished result waits for you to close the attach view. `pi-agents:state` snapshots carry `heldResult: true` while the view is open and a result is due to the parent, so integrations can show that the session needs you instead of reporting it as idle.
