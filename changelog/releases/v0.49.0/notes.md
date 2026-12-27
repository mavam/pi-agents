Extensions now learn which endpoint an agent's request uses, so they can support additional accounts of a provider. This release also reports interrupts correctly after a crash and makes more codemode scripts wait for MCP servers that are still connecting.

## 🚀 Features

### Model endpoints in agent request hooks

Extensions that change agent requests with `onAgentRequest` now receive the model's configured endpoint as `ctx.model.baseUrl`. They can use it to recognize additional accounts of a provider, such as `anthropic-2` from `pi-multi-pass`. For example, it lets `pi-service-tier` apply `/fast` to agents that run on these accounts.

*By @mavam in #149.*

## 🐞 Bug fixes

### Interrupts reported after a crash

When Pi crashed while one agent interrupted another, the interrupting agent now still learns after the restart that it interrupted the work and how many queued messages that dropped. Before, it was told that the message was just sent.

*By @mavam in #147.*

### Scripts that pass api on wait for MCP servers

After a restart of Pi, an agent's `codemode` script that passes `api` on, such as `names.map(api)`, now waits for MCP servers that are still connecting, as scripts that call `api()` directly already do.

*By @mavam in #147.*
