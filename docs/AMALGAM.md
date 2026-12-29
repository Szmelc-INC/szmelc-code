# AMALGAM — the best of the harnesses, in one szmelc-code

szmelc-cc v2.2.1 ("amalgam") deliberately folds the best ideas of the top
agentic harnesses into one coherent stack. Every feature lands in the layer
that already owns that concern — nothing is bolted on twice.

| Harness | Best feature taken | Where it landed |
|---|---|---|
| **ZCode** (this ecosystem) | resource scopes: skills, commands, MCP, plugins, hooks across `~/.zcode`, `~/.agents`, `<repo>/.zcode`, `<repo>/.agents`; plugin manifests at `.zcode-plugin/plugin.json`; **GLM Coding Plan over the Anthropic protocol** | **cc-engine discovery** — the CC engine now reads every ZCode scope alongside `.claude` (skills/commands/MCP/plugins); dispatcher `--preset glm` runs GLM exactly the way ZCode does (`ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic`) |
| **DeepSeek Harness (dsh)** | "everything is a plugin" + cross-harness interop (dsh itself reads `.claude/` and `.agents/` dirs) | szmelc-router's config-driven sources (44 providers, zero code changes to add one) + cc-engine's plugin system now accepts `.zcode-plugin/` and `.codex-plugin/` manifests bidirectionally |
| **Qwen Code** | DashScope/qwen3-coder + Qwen config surface | router route `qwen:` (alibaba → modelscope fallback chain); `--preset qwen` reads `QWEN_API_KEY`/`DASHSCOPE_API_KEY`/`MODELSCOPE_API_KEY`; the pi engine additionally has a full `qwen` profile compat |
| **opencode** | 200+ provider catalog (models.dev-style), Agent Skills standard dirs | router `/v1/models` aggregation (44 sources, one endpoint) + `szmelc-code models`; `.agents/skills` discovery in the CC engine |
| **Hermes Agent (Nous)** | tool breadth (60+ tools, gateway, memory, cron, messaging) | not re-implemented: the CC engine already ships the equivalents (MCP for breadth, auto-memory, cron tool, hooks); everything Hermes exposes is reachable via MCP servers configured in any supported scope |
| **WRAPI** | free web AI chats (Google AI Mode, ChatGPT, Mercury, …) as one more model source — and its tools (`wrapi_ask/say/chain/batch/agent`) + `delegate` skill so a session on any model can hand volume work to the web AIs | router `wrapi` source (models: every driver + `auto` + `pool`, live catalog; route alias `web`) + dispatcher `--preset wrapi` (model `wrapi/SZMELC_WRAPI_MODEL`, default `auto`); `wrapi harness add szmelc-code` registers the MCP tools in `~/.agents/mcp.json` and installs `wrapi-delegate`/`wrapi-chains` into `~/.agents/skills`; `szmelc mcp` manages that registry and `szmelc agent …` (Szmelc Core) reaches it all |
| **Claude Code** (upstream of cc-engine) | the whole interaction model | cc-engine — with Anthropic's remote release gates removed |

## Model presets

```bash
szmelc-code --preset glm         # Z.ai GLM Coding Plan, Anthropic protocol, direct
                            #   env: ZAI_API_KEY   (model: SZMELC_GLM_MODEL, default glm-4.6)
szmelc-code --preset deepseek    # via router: deepseek/deepseek-chat
                            #   env: DEEPSEEK_API_KEY
szmelc-code --preset wrapi       # via router: wrapi/auto — free web AI chats (WRAPI)
                            #   env: SZMELC_WRAPI_MODEL (driver id, auto or pool);
                            #   needs the wrapi daemon: wrapi daemon start
szmelc-code --preset router      # szmelc-router, the Szmelc stack's one endpoint: route alias auto
                            #   env: SZMELC_ROUTER_URL (default :8788), SZMELC_ROUTER_MODEL
                            #   (auto, fast, code, wrapi/auto …); pi engine: --model szmelc-router/<id>
szmelc-code --preset qwen        # via router: alibaba/qwen3-coder-plus
                            #   env: QWEN_API_KEY | DASHSCOPE_API_KEY | MODELSCOPE_API_KEY
szmelc-code --preset openrouter  # via router (SZMELC_OPENROUTER_MODEL to pick)
                            #   env: OPENROUTER_API_KEY
szmelc-code --preset ollama      # via router: first local Ollama model; when Ollama is down or
                            #   has no models: a cloud route, with a warning (router auto, else wrapi/auto)
szmelc-code --preset auto        # glm if ZAI_API_KEY, else wrapi when its daemon answers,
                            #   then the first preset whose key is present, else ollama as above
szmelc-code models               # full router catalog + preset list
```

All non-GLM presets ride the szmelc-router (`--with-router` is implied):
the CC engine speaks the Anthropic protocol to `http://127.0.0.1:8788/v1/messages`,
the router translates to each source's native OpenAI-compatible API, with
failover across the whole chain. The router listens on **8788**: WRAPI, the
free web-AI sidecar, owns 8787, and the two must never be confused — the
health check asks `/v1/route`, which only the router answers.

## ZCode resource compat (details)

Discovery order mirrors ZCode exactly — within a level `.claude` first, then
`.zcode`, then `.agents`; user scope before workspace:

| Resource | Paths the CC engine now reads |
|---|---|
| Skills | `~/.claude/skills`, `~/.zcode/skills`, `~/.agents/skills`, `<repo>/.claude|.zcode|.agents/skills` (cwd → repo root) |
| Commands | same shape for `commands/` dirs (markdown slash-commands) |
| Agents | same shape for `agents/` dirs |
| MCP servers | `~/.claude.json` + `~/.zcode/cli/config.json` (`mcp.servers`) + `~/.agents/mcp.json` (`mcpServers`) + every level's `.mcp.json`, `.zcode/config.json`, `.agents/mcp.json` |
| Plugins | manifests at `.claude-plugin/plugin.json`, `.zcode-plugin/plugin.json`, `.codex-plugin/plugin.json` |

Implementation: `cc-engine/src/utils/zcodeCompat.ts` plus patches in
`loadSkillsDir.ts`, `markdownConfigLoader.ts`, `services/mcp/config.ts`,
`plugins/pluginLoader.ts`. All read-only; missing dirs/files are simply
absent.

## Deliberately not taken

- Hermes' messaging-platform connections and voice stack — out of scope for a
  terminal coding harness; use MCP servers for any channel integration.
- opencode's share/server/ACP architecture — the pi engine's SDK and the
  router's control API already cover headless and multi-client use.
- dsh's Cordis runtime — the CC engine's plugin/hook/MCP system is the same
  idea with a far larger ecosystem; two plugin runtimes would be incoherent.

## Verification

- `npx vitest run test/szmelc-code-*.test.ts` (packages/coding-agent) — 80/80.
- CC engine boots with ZCode scopes; live check discovered 53 skills
  including the user's `~/.zcode/skills` entries.
- Router: `go test ./...` green; `glm:`/`qwen:` routes resolve;
  `zai_global` key_env `ZAI_API_KEY`.
- Preset env matrix: `--preset glm` sets
  `ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic` + `ANTHROPIC_MODEL=glm-4.6`;
  keyless presets fail with actionable messages.
