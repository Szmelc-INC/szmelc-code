# szmelc-code fuse — the CC engine and the router

szmelc code is three projects fused into one checkout:

| Part | Origin | License | Role |
|---|---|---|---|
| `packages/` (pi engine) | [pi](https://github.com/earendil-works/pi) snapshot | MIT | profile engine: local-first models, harness profiles, `cc` compat |
| `cc-engine/` | Claude Code CLI source snapshot (leaked 2026-03-31, imported via `github.com/Szmelc-INC/claude-code`) | **UNLICENSED / proprietary** | the full Claude Code experience, rebranded |
| `szmelc-router/` | [szmelc-router](https://github.com/Szmelc-INC/szmelc-router) vendored @ `8e4546c` | MIT | one gateway in front of free-tier, keyless and local model sources |

`bin/szmelc-code` is the dispatcher that runs them together.

## Engines

```bash
szmelc-code                # CC engine (default): the Claude Code UI and toolset
szmelc-code --pi           # pi engine: profiles, local-first models, harness compat
szmelc-code --version      # 2.0.0 (szmelc code)          <- CC engine
szmelc-code --pi --version # 1.6.0                        <- pi engine
```

The CC engine needs [Bun](https://bun.sh). The pi engine needs Node 22+. Both
run from source; neither has a build step.

## szmelc-router

The router is the bridge that lets the CC engine — which speaks the Anthropic
Messages protocol — run on free, keyless and local models. The vendored
router implements `POST /v1/messages` with full streaming and tool-use
translation (assistant `tool_use` blocks and `tool_result` history survive
the round trip), alongside its OpenAI-compatible `POST /v1/chat/completions`.

```bash
szmelc-code router status|start|stop|url|config|logs
szmelc-code --with-router --model ollama/lfm3 -p "say hi"   # one-shot through the router
```

`--with-router` starts (or reuses) the router daemon
(`~/.cache/szmelc/bin/szmelc-router`, built from the vendored source on first
use), exports `ANTHROPIC_BASE_URL=http://127.0.0.1:8787` and a placeholder
`ANTHROPIC_API_KEY`, and launches the CC engine. Configure sources with
`szmelc-code router config` (writes `~/.config/szmelc/config.yaml`; the legacy
`~/.config/freellm/` locations still work).

## The stub layer (cc-engine)

The leaked snapshot is incomplete: it references ~570 modules and several
Anthropic-internal packages that are not part of it (its git history never
contained them). Rather than patch hundreds of call sites, szmelc-code generates
**black-hole stubs** for every missing module:

- `cc-engine/scripts/generate-szmelc-code-stubs.mjs` scans all imports (`import`,
  `export *`, side-effect, dynamic), writes a stub file for each unresolvable
  path, and real `node_modules` stub packages for Anthropic-internal bare
  imports. It runs automatically on `bun install` (`postinstall`).
- `cc-engine/src/shims/szmelcStub.ts` is the runtime: importing a stub is
  safe; calling or dereferencing it returns another no-op proxy instead of
  throwing. Every first use is appended to `~/.cache/szmelc/cc-stub-usage.log`
  (`SZMELC_CC_STUB_DEBUG=1` also logs to stderr).
- `cc-engine/scripts/szmelc-code-stub-manifest.json` lists every stub with its
  importers — the honest map of what the snapshot is missing.

In practice the boot path barely touches stubs. In a live session the main
hits are `@anthropic-ai/sandbox-runtime` lookups (OS sandboxing silently
degrades to no-op) and a few UI-only subsystems. Check the log to audit your
own usage.

## What szmelc-code changes in the CC engine

- **Identity**: `@szmelc-code/cc-engine` 2.0.0, bin `szmelc-code`, help/banner/version
  say "szmelc code", system prompt starts "You are szmelc code, a terminal
  coding agent."
- **No remote kill switches**: the upstream server-driven minimum-version
  gate is disabled unless `SZMELC_CC_REMOTE_VERSION_GATE=1`.
- **Self-update**: `szmelc-code update` in the CC engine prints the `git pull`
  instruction instead of downloading Anthropic binaries.
- **Telemetry**: the engine still contains upstream analytics/Statsig calls
  behind stubs and flags; treat it as phone-home-capable and run it on a
  machine where that is acceptable. (Hardening: remove/short-circuit the
  analytics modules — a follow-up task, tracked in the stub manifest.)

## Provenance and licensing (read this)

- The pi engine and the router are MIT and fully attributable in-tree.
- `cc-engine/` contains **Anthropic's proprietary source code**, published
  without authorization and marked UNLICENSED upstream. It is included here
  for **private, local use only**. Pushing this branch publicly
  redistributes proprietary code — do it only if you accept the takedown /
  legal risk. The upstream README of the leak repo is preserved in git
  history (import commit) and replaced here by this file.

## Rebuilding the repair layer

If you pull new commits into `cc-engine/` from upstream:

```bash
cd cc-engine
bun install            # postinstall regenerates stubs
bun --preload ./scripts/bun-plugin-shims.ts --preload ./src/shims/macro.ts \
    src/entrypoints/cli.tsx --help    # smoke test
```
