# szmelc-router (vendored)

This is a vendored copy of [szmelc-router](https://github.com/Szmelc-INC/szmelc-router)
(MIT), the Go LLM gateway that puts one OpenAI- and Anthropic-compatible
endpoint in front of free-tier, keyless and local model sources.

- Vendored from commit `1c04da3` (branch `main`, 2026-12-30), which includes the
  lease on the local GPU for the `ollama` provider (PR #30), the
  loopback default bind and the `server.host` fixes (PR #28), the
  404 for unknown models with fallback off and the `no credit` status (PR #27),
  the fail-fast forever mode (PR #26) and the free `glm-4.7-flash` first in the
  Z.ai aliases (PR #25).
- Excluded from the vendored copy: `.git`, `.github`, `docker`, `example`,
  `runs`, local agent state.
- Upstream development happens in the standalone repository; copy changes
  back over this directory when pulling upstream updates (`.gitignore` is
  local to the vendored copy, keep it):

```bash
rsync -a --exclude .git --exclude .github --exclude docker --exclude example \
      --exclude runs --exclude .claude --exclude /.gitignore \
      /path/to/szmelc-router/ szmelc-router/
```

The `bin/szmelc-code` dispatcher builds and runs this router:

- `szmelc-code router status|start|stop|url|config` — manage the router daemon
- `szmelc-code --with-router` — start (or reuse) the router for this session and
  point the engine at it via `ANTHROPIC_BASE_URL`
