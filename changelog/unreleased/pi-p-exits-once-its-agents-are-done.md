---
title: pi -p exits once its agents are done
type: bugfix
authors:
  - mavam
prs:
  - 146
created: 2026-12-26T08:30:00.000000Z
---

`pi -p` no longer hangs for about five minutes after its answer when an agent used an OpenAI Codex model. The agents' connections to the provider now close with them.
