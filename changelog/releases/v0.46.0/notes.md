This release lets Pi packages ship agent profiles next to their skills and prompt templates. Installed packages contribute the profiles in their agents directory, while your own user and project profiles keep precedence.

## 🚀 Features

### Agent profiles in Pi packages

Pi-agents discovers agent profiles in the `agents/` directory of installed Pi packages, so a package can ship agents alongside their skills and prompt templates. Local user and project profiles take precedence, and project packages require project trust.

*By @adamrdrew in #141.*
