---
title: Model endpoints in agent request hooks
type: feature
authors:
  - mavam
prs:
  - 149
created: 2026-12-27T13:28:33.641853Z
---

Extensions that change agent requests with `onAgentRequest` now receive the model's configured endpoint as `ctx.model.baseUrl`. They can use it to recognize additional accounts of a provider, such as `anthropic-2` from `pi-multi-pass`. For example, it lets `pi-service-tier` apply `/fast` to agents that run on these accounts.
