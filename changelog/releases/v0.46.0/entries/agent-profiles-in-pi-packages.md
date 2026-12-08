---
title: Agent profiles in Pi packages
type: feature
authors:
  - adamrdrew
prs:
  - 141
created: 2026-12-07T19:05:46.285677Z
---

Pi-agents discovers agent profiles in the `agents/` directory of installed Pi packages, so a package can ship agents alongside their skills and prompt templates. Local user and project profiles take precedence, and project packages require project trust.
