This release lets other extensions tell when a finished result can't reach Pi until you act, such as while you're attached to an agent. Status integrations can then show that the session needs you instead of reporting it as idle.

## 🚀 Features

### Report results held back by the attach view

Extensions can now tell when a finished result waits for you to close the attach view. `pi-agents:state` snapshots carry `heldResult: true` while the view is open and a result is due to the parent, so integrations can show that the session needs you instead of reporting it as idle.

*By @wyattjoh in #145.*
