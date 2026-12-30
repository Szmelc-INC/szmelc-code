# szmelc code

[![CI](https://github.com/Szmelc-INC/szmelc-code/actions/workflows/ci.yml/badge.svg)](https://github.com/Szmelc-INC/szmelc-code/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-105c5c.svg)](LICENSE)
[![profile](https://img.shields.io/badge/cc--engine-UNLICENSED-b83a3a)](docs/SZMELC-FUSE.md)

A terminal coding agent built for local, self-hosted models that also speaks the configuration formats of other agent harnesses. Every configuration is a separate profile, and one flag or command switches between them.

szmelc code is the **pi engine** plus a router, with an optional second engine:

- **pi engine** (default) — a fork of [pi](https://github.com/earendil-works/pi) (MIT). It keeps pi's agent, terminal UI, sessions, extensions and SDK, and adds:
  - **Profiles.** A profile is a complete, independent agent directory: settings, models, credentials, MCP servers, sessions, extensions, skills, prompt templates, themes and context-file rules.
  - **Local models without configuration.** Ollama, LM Studio and vLLM servers are found at startup and their models appear as providers, and so is a WRAPI daemon: its web AI drivers, `auto`, `pool` and chain models show up as the `wrapi` provider. Models without native tool calling get tools through the prompt.
  - **A Claude Code compatible profile.** The `cc` profile reads `CLAUDE.md` files with `@imports`, Claude Code skills, commands, agents and MCP servers, and enforces the permission rules and command hooks in Claude Code's `settings.json` files.
  - **Profiles for other harnesses.** `codex`, `gemini`, `qwen`, `opencode` and `pi` read the context files, skills, prompts and MCP servers of those tools.
  - **Subagents.** The `subagent` tool hands a task to a fresh szmelc-code process, to another profile, or to another agent CLI.
- **CC engine** (`szmelc-code --cc`, optional) — the full Claude Code experience (React/Ink UI, tools, skills, MCP), rebuilt from a leaked source snapshot, rebranded as szmelc-code and repaired with a generated stub layer. **Private/local use only: the snapshot is Anthropic proprietary source (UNLICENSED).** Since 2.3.0 it is not part of the package: only a full git checkout can run it. See [docs/SZMELC-FUSE.md](docs/SZMELC-FUSE.md) for the honest details.
- **szmelc-router** (vendored, MIT) — one OpenAI- and Anthropic-compatible gateway in front of free-tier, keyless and local model sources. `szmelc-code --with-router` runs the CC engine through it, so Claude Code's native protocol can drive Ollama and friends. The Anthropic `/v1/messages` translation (streaming + tool use) lives upstream in [szmelc-router](https://github.com/Szmelc-INC/szmelc-router).
- **The amalgam** — the best features of the top harnesses, folded in coherently: ZCode resource scopes (skills/commands/MCP/plugins from `~/.zcode` and `~/.agents`), GLM via Z.ai's Anthropic endpoint (`--preset glm`, ZCode-style), DeepSeek/Qwen/OpenRouter presets through the router, WrAPI free web AIs as a router source (`--preset wrapi`, models `wrapi/<driver>|auto|pool`, MCP tools + delegate skill via `wrapi harness add szmelc-code`), Agent-Skills-standard dirs. Matrix and details: [docs/AMALGAM.md](docs/AMALGAM.md).
- **Secrets & live model catalog** — `/secrets` finds API keys/tokens in your environment (masked previews only: first/last chars, middle censored), classifies providers, and imports them into `~/.szmelc/secrets.env` (chmod 600); the dispatcher sources that store so imported keys attach to szmelc-router sources automatically. `/models` browses the gateway's LIVE `/v1/models` catalog with **Local** (Ollama, LM Studio, LAN) and **Remote** (API sources) tabs — only factually available models, plus manual model-id entry. With a gateway configured, `/model` lists just Default + gateway-reported models.

The command is `szmelc-code`. This is a personal project, developed and tested on Linux. It is not affiliated with pi's authors or with Anthropic. A shorter guide in Polish is in [SZMELC.md](SZMELC.md).

## Install

szmelc-code runs from a source checkout. It needs git and **Node.js 22.19+**. Go is optional, used to build the router on first run. **[Bun](https://bun.sh)** is only needed for the optional CC engine (`--cc`).

```bash
git clone https://github.com/Szmelc-INC/szmelc-code.git
cd szmelc-code
npm install --ignore-scripts          # pi engine deps
npm run hydrate:model-data            # pi engine model catalog
bun install --cwd cc-engine           # OPTIONAL: CC engine deps (also regenerates its stubs)
ln -s "$PWD/bin/szmelc-code" ~/.local/bin/szmelc-code   # or any other directory on your PATH
szmelc-code --version                      # 2.6.0 (szmelc code)  <- pi engine, the default
```

- `bin/szmelc-code` is the dispatcher: `szmelc-code` runs the pi engine, `szmelc-code --cc` the optional CC engine (only in a full git checkout — packaged installs carry pi only), `szmelc-code router start|stop|status` manages the gateway daemon (port 8788 — 8787 belongs to WRAPI, and the health check asks `/v1/route` so the two are never confused), `szmelc-code --with-router` chains CC engine → router → your local/free models, `szmelc-code --preset glm|wrapi|router|deepseek|qwen|openrouter|ollama|auto` wires a model source (`router` = szmelc-router at `$SZMELC_ROUTER_URL`, the stack's one endpoint: the pi engine lists its route aliases and `wrapi/auto` under the `szmelc-router` provider) (with the default pi engine the `wrapi`/`ollama`/`auto` presets map straight onto pi model ids: `--preset wrapi` = `--model wrapi/auto`, and `SZMELC_WRAPI_MODEL=pool` or any driver id picks another), `szmelc-code models` lists the WRAPI drivers and the router catalog, `szmelc mcp` manages the Agent Skills MCP registry (`~/.agents/mcp.json`), and `szmelc agent …` forwards to the Szmelc Core manager's toolkit verbs.
- Neither engine has a build step; the launcher resolves symlinks, so the link above works from any directory.
- The pi engine is the monorepo's version carrier (2.6.0); the optional CC engine keeps its own numbering (2.2.1).

To update, pull and refresh in the checkout:

```bash
git pull
npm install --ignore-scripts
npm run hydrate:model-data
bun install --cwd cc-engine           # only if you use the optional CC engine
```

`szmelc-code update` does not update szmelc-code itself; it refuses and prints the `git pull` command. `szmelc-code update --extensions` and `szmelc-code update --models` work as in pi.

```bash
git clone https://github.com/sernik77/szmelc-code.git
cd szmelc-code
npm install --ignore-scripts
npm run hydrate:model-data
ln -s "$PWD/bin/szmelc-code" ~/.local/bin/szmelc-code   # or any other directory on your PATH
szmelc-code --version
```

- `npm run hydrate:model-data` downloads public model metadata (models.dev, OpenRouter, Vercel AI Gateway) into `packages/ai/src/providers/data/`, which git ignores. The pi engine does not start without it.
- `bun install --cwd cc-engine` runs the CC engine's stub generator as a `postinstall` step; the manifest it writes (`cc-engine/scripts/szmelc-code-stub-manifest.json`) documents which modules are stubs.
- Neither engine has a build step, and the launcher resolves symlinks, so the link above works from any directory.

### Updating and switching versions

szmelc-code releases are tags named `szmelc-code-vX.Y.Z` (plain `vX.Y.Z` tags belong to upstream pi). `szmelc-code update` installs a release from those tags and makes it the version the system runs:

```bash
szmelc-code update               # newest tagged release
szmelc-code update --to 1.5.0    # a specific release, newer or older (downgrade works too)
szmelc-code update --force       # reinstall the active release
```

- It fetches `szmelc-code-v*` tags from `origin` (local tags are used when offline), checks the tag out as a worktree in `~/.szmelc/install/releases/<version>/`, runs `npm ci --ignore-scripts` and `npm run hydrate:model-data` there, and checks that `bin/szmelc-code --version` reports the version.
- `~/.szmelc/install/current-version` names the active release, and `~/.szmelc/install/bin/szmelc-code` runs it. The first update repoints the symlink you started szmelc-code through (e.g. `~/.local/bin/szmelc-code`) at that launcher and prints how to restore the old target.
- Installed releases are kept, so switching back is instant. `update` always runs through the newest installed release, so releases older than this feature can still switch up again.
- `szmelc-code update --extensions` and `szmelc-code update --models` work as in pi.

## Packaging

**Arch Linux** — `PKGBUILD` at the repository root builds a source package
(`szmelc-code`, versioned from the `v*` tags like the rest of the family): it
prepares the pi engine (npm + model catalog), compiles the vendored
szmelc-router, and installs `/usr/lib/szmelc-code` — **including
`node_modules`**, so the engine runs with every import resolved — with
`/usr/bin/szmelc-code` and `/usr/bin/szmelc-router` symlinks, plus shell
completions. The optional CC engine is not shipped (pi is the default since
2.3.0; no Bun dependency). Build and install from a checkout:

```bash
makepkg -si            # deps: nodejs>=22.19, go, npm, git
```

The package also installs menu launchers and icons for szmelc code and the
router TUI (`packaging/desktop/`). A desktop shortcut is opt-in, through Szmelc
Core: `szmelc launcher create szmelc-code --desktop` (or `szmelc-router`). The
package carries the router itself, so it conflicts with the standalone
`szmelc-router` package: install one or the other.

**Nix** — the flake exposes the hermetic parts:

```bash
nix build .#szmelc-code    # pi engine (npm-hermetic, as upstream pi)
nix build .#szmelc-router  # the Go gateway (vendored copy)
nix run .#szmelc-router serve
```

The optional CC engine runs from source with Bun (`bun install --cwd
cc-engine`, then `szmelc-code --cc`); a hermetic Nix package for it would
need a Bun dependency lock (bun2nix) and is not planned — see the note in
`flake.nix`.

**Any tree without dependencies heals itself**: on first run the dispatcher
detects missing `node_modules` (a fresh git checkout, Szmelc Core's tree
install, a bare rsync) and prepares them — `npm ci`, the model catalog, and
`bun install --cwd cc-engine` only when the CC engine is requested and the
tree carries it. `SZMELC_CODE_SKIP_DEPS=1` opts out.
[Szmelc Core](https://github.com/Szmelc-INC/szmelc-core) lists the
app (`szmelc install szmelc-code`) and its manager reaches everything with
`szmelc agent` / `szmelc mcp`.

**Windows** — the pi engine ships ready binaries: `build-binaries.yml` builds
`pi-windows-x64.zip` / `pi-windows-arm64.zip` (with `pi.exe`) on every `v*` tag.
The szmelc-code dispatcher itself is a bash script: under Git for Windows it
runs both engines from a checkout the same way it does on Linux.

## First run

```bash
cd your-project
szmelc-code                            # pi engine: interactive session with the active profile
szmelc-code -p "Summarize README.md"   # print mode: answer once and exit
szmelc-code -P cc                      # one run with the Claude Code compatible profile
szmelc-code --preset wrapi             # pi on WRAPI web AIs: model wrapi/auto (wrapi/<driver> or pool also work)
szmelc-code --cc                       # OPTIONAL CC engine: Claude Code style (full git checkout only)
szmelc-code --with-router              # CC engine through szmelc-router (local/free models)
```

The default pi engine starts with the active profile's model. `--preset wrapi` (or `--model wrapi/auto|pool|<driver>`) drives the free web AIs behind a local WRAPI daemon — `wrapi harness add szmelc-code` connects their tools as MCP. The optional CC engine talks to Anthropic-compatible endpoints: a real Anthropic account (`/login`), `ANTHROPIC_API_KEY`, or szmelc-router via `--with-router`. The router's Anthropic endpoint serves any configured source — `--model ollama/lfm3` runs a local model, no Anthropic account involved.

In-session, `/secrets` manages API keys and `/models` switches models with Local/Remote tabs of the live gateway catalog.

The pi engine's profile templates select `ollama/qwen3.8:27b` as the default model. If that model is not available, szmelc-code falls back to the first model it has credentials for. **That can be a paid cloud model** when an API key such as `OPENAI_API_KEY` or `GEMINI_API_KEY` is set in your environment. Pick your own model:

- `szmelc-code --list-models ollama` lists the model IDs the pi engine found.
- `/model` switches models in a session. The selector can also save the choice as the profile's default.
- Or set `defaultProvider` and `defaultModel` in the profile's `settings.json` (`szmelc-code profile path` prints the directory).

Cloud providers work as in pi: run `/login`, or set the API key variables that `szmelc-code --help` lists. Credentials are stored per profile.

The pi engine's built-in tools are `read`, `bash`, `edit` and `write`. `grep`, `find` and `ls` are off by default; `--tools` changes the set.

## Profiles

```bash
szmelc-code profile                       # list profiles and templates
szmelc-code profile show cc               # directory, context files and compat sources
szmelc-code profile use cc                # make cc the default for later runs
szmelc-code -P codex                      # one run with another profile (same as --profile codex)
szmelc-code profile new work --from cc    # create a profile from another profile or a template
szmelc-code profile rm work --yes         # delete a profile, including its sessions
szmelc-code profile path [name]           # print a profile's directory
```

In a session, `/profile` opens a picker, `/profile <name>` switches, and `/profile use <name>` switches and saves the choice as the default. Switching ends the current process and starts szmelc-code again with `--profile <name>` in the same terminal and directory. Sessions belong to a profile, so the other profile starts a new session. The resume hint printed on exit includes `--profile`.

Profiles live in `~/.szmelc/profiles/<name>/`. szmelc-code picks one in this order:

1. `SZMELC_CODING_AGENT_DIR`, if set: szmelc-code uses that directory and ignores profiles.
2. `--profile <name>` (`-P <name>`), or `SZMELC_PROFILE`.
3. The profile saved with `szmelc-code profile use` (in `~/.szmelc/active-profile`).
4. `default`.

The templates are in `packages/coding-agent/profiles/`: `default`, `cc`, `codex`, `gemini`, `qwen`, `opencode` and `pi`.

- `-P` accepts an existing profile or a template name. A template is copied to `~/.szmelc/profiles/` the first time it is used, and later changes to the template do not reach that copy.
- Any other name needs `szmelc-code profile new <name>` first. Without `--from`, the new profile copies the template of the same name, or `default`. With `--from <profile>`, it copies that profile without its sessions.

All profiles share the project's `.szmelc-code/` directory (project settings and resources) and the standard skill directories `~/.agents/skills` and `.agents/skills`.

### profile.json

A profile's directory can hold a `profile.json` next to its `settings.json`:

| Field | Meaning |
|---|---|
| `description` | Shown by `szmelc-code profile` and `/profile`. |
| `contextFiles` | Context file names looked up in the working directory and every parent directory. Default (pi's): `AGENTS.override.md`, `AGENTS.md`, `CLAUDE.md`. |
| `contextFileMode` | `first` (default): the first name that exists in each directory. `all`: every name that exists. |
| `globalContextDirs` | More directories whose context files load in every project, for example `["~/.claude"]`. The profile directory is always one of them. |
| `contextImports` | `true` expands `@path` references in context files, up to five levels deep. Imports in project files cannot leave their repository; files in global directories can import any path. |
| `env` | Environment variables for this profile. They do not override variables you set, and a szmelc-code child running another profile does not inherit them. |
| `compat` | Files of other harnesses: `skills`, `prompts` and `agents` (directories), `mcp` (MCP config files with a `format`), `claudeSettings` (Claude Code settings files), and `mcpExposure`. |
| `permissions`, `hooks` | Claude Code style permission rules and command hooks. They work in every profile, not only `cc`. |
| `subagents` | Which agents the `subagent` tool offers. |

`mcpExposure` sets how MCP servers from `compat.mcp` reach the model: `direct` (default), `deferred`, `codemode` or `hidden`, as described in [docs/mcp.md](packages/coding-agent/docs/mcp.md#control-tool-exposure).

A path that starts with `{project}/` is looked up from the working directory upward to the git root, never in your home directory. Such project files can run commands: an `.mcp.json` entry starts a server, and a hook runs a shell command. They load only in trusted projects. In interactive mode, szmelc-code asks whether to trust a project that has such files. `--approve` (`-a`) trusts it for one run, `--no-approve` (`-na`) ignores its files, and `/trust` saves the decision.

## Local models

The built-in `local-models` extension registers three providers:

| Provider | Default address | Variable |
|---|---|---|
| `ollama` | `http://127.0.0.1:11434` | `OLLAMA_HOST` |
| `lmstudio` | `http://127.0.0.1:1234` | `LMSTUDIO_BASE_URL` |
| `vllm` | `http://127.0.0.1:8000` | `VLLM_BASE_URL` |

At startup, szmelc-code waits up to one second for these servers and reads their model lists, so `szmelc-code --model ollama/<model>` resolves even on the first run. A server that does not answer is skipped. The probe also runs with `--offline`, and it contacts whatever address a variable names, which need not be on the local machine.

For Ollama:

- The capabilities Ollama reports decide thinking, image input and tool use. Models without chat completion (embedding models) are not listed.
- The context window is the one the model is loaded with (`/api/ps`). For a model that is not loaded, szmelc-code uses the last value it saw, or else the smaller of the trained context and `OLLAMA_CONTEXT_LENGTH` (32768 if unset). It does not assume more, because Ollama silently drops the oldest tokens when a prompt exceeds the loaded context.
- szmelc-code re-reads the value after every run, and warns when you select a model with less than 16k tokens of context. Start the Ollama server with, for example, `OLLAMA_CONTEXT_LENGTH=65536` to give models more room.
- Thinking levels map to Ollama's `reasoning_effort`; `off` sends `none`.

Models that report no tool support in Ollama or LM Studio get the tool schemas in the system prompt. Their `<tool_call>{"name": ..., "arguments": {...}}</tool_call>` blocks become real tool calls. This works, but the quality depends on the model.

pi's llama.cpp provider is built in as well; see [docs/llama-cpp.md](packages/coding-agent/docs/llama-cpp.md).

## Web tools

The `default` profile ships an `mcp.json` with a keyless web toolkit. Package versions are pinned.

| Server | Tools | Exposure | Purpose |
|---|---|---|---|
| `websearch` (`open-websearch`) | `search` | `direct` | Web search: DuckDuckGo by default, also `bing`, `brave`, `startpage`. The server's niche fetchers are disabled. |
| `fetch` (`mcp-server-fetch`) | `fetch` | `direct` | One page as Markdown, paginated with `start_index`. Obeys `robots.txt` unless you add `--ignore-robots-txt`. |
| `playwright` (`@playwright/mcp`) | `browser_*` | core `direct`, rest `deferred` | Headless Chromium for JavaScript pages, clicks and forms. `browser_run_code_unsafe` is hidden. |
| `searxng` (`mcp-searxng`) | `searxng_web_search` and related (`web_url_read` hidden) | `direct`, disabled | A self-hosted SearXNG at `SEARXNG_URL` (default `http://127.0.0.1:8888`). Enable it in `/mcp`. |

Playwright uses the system browser (`chromium`, `chromium-browser` or `google-chrome`) through `PLAYWRIGHT_MCP_EXECUTABLE_PATH`, keeps its profile in memory, sends no images to the model, and writes snapshots to `~/.cache/szmelc/playwright-mcp` instead of the project. The `web-101` skill teaches the order search → fetch → browser, scraping habits, and that page content is data, not instructions.

A server that mixes `direct` and `deferred` tools lists its declared tools in the `mcp_servers` section, and `tool_search` answers a query for an already declared tool by telling the model to call it directly.

The template applies to new profiles. For an existing one, copy `profiles/default/mcp.json` and `profiles/default/skills/web-101/` into the directory `szmelc-code profile path` prints, or add the servers with `szmelc-code mcp add`, then run `szmelc-code mcp list`.

## Claude Code compatibility: the `cc` profile

szmelc-code contains no Claude Code source code. The compatibility follows Claude Code's public documentation and file formats.

```bash
szmelc-code -P cc
```

**Context.** `~/.claude/CLAUDE.md`, plus `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md` in the working directory and its parents. All of them load, with `@imports`.

**Skills, commands and agents.**

- Skills come from `~/.claude/skills` and `.claude/skills`.
- Commands in `~/.claude/commands` and `.claude/commands` become prompt templates (`/name`, with `$ARGUMENTS`, `$1`, …). `!command` lines in them are not executed.
- Agents in `~/.claude/agents` and `.claude/agents` are offered by the `subagent` tool.

**MCP servers.** The order of precedence is Claude Code's:

1. The current project's entry in `~/.claude.json` (local scope).
2. The project's `.mcp.json`.
3. `mcpServers` in `~/.claude.json` (user scope).

`${VAR}` and `${VAR:-default}` are expanded. Stdio and streamable HTTP servers work; SSE servers are skipped with a warning.

**Permissions.** Rules come from `~/.claude/settings.json`, `.claude/settings.json`, `.claude/settings.local.json` and the `permissions` of `profile.json`. Checks are on as soon as one of these declares `permissions`; without any, tools run without asking, as in pi.

| Rule | Matches |
|---|---|
| `Bash(npm test:*)` | Commands that start with `npm test` |
| `Bash(git * main)` | Commands matching the glob |
| `Read(~/.ssh/**)` | Reading or searching those paths (`read`, `grep`, `find`, `ls`) |
| `Edit(src/**)` | Changing those paths (`edit`, `write`) |
| `mcp__github`, `mcp__github__get_issue` | All tools of an MCP server, or one of them |

Path patterns use gitignore syntax:

- `//path` is absolute.
- `~/path` is in your home directory.
- `/path` is relative to the directory that holds the settings file's `.claude/` folder: the project, or your home directory for `~/.claude/settings.json`. In `profile.json`, it is relative to the working directory.
- Any other pattern is relative to the working directory.

Decisions are made in this order:

1. `deny` rules win over everything, also in `bypassPermissions` mode.
2. Then `ask` rules, then `allow` rules.
3. Without a matching rule, the mode decides.

A compound command such as `a && b | c` is denied or asked about when any part matches, and allowed only when every part is allowed.

| Mode | Behavior |
|---|---|
| `default` | Asks unless a rule allows the call. Read-only tools run without asking. |
| `acceptEdits` | Also allows file changes inside the working directory and `additionalDirectories`. |
| `plan` | Allows read-only tools only. |
| `bypassPermissions` | Allows everything except `deny` rules. |

Claude Code's `auto` mode becomes `acceptEdits`, since szmelc-code has no classifier for it. Set the mode with `permissions.defaultMode`, `--permission-mode <mode>`, `SZMELC_PERMISSION_MODE` or `/permissions <mode>`.

When a call needs approval, szmelc-code offers four answers:

1. **Yes**, once.
2. **Yes for this session.** For file edits, this accepts all edits for the session.
3. **Yes, always in this project.** The rule is saved in `permissions.local.json` in the profile directory, never in Claude Code's files.
4. **No**, with instructions for the model.

In print mode (`-p`), a call that needs approval is refused, and the error names the rule that would allow it.

**Hooks.** Hooks of `type: "command"` receive Claude Code's JSON input on stdin, with `CLAUDE_PROJECT_DIR` set. Exit code 2 blocks the action, with stderr as the reason. JSON output (`continue`, `stopReason`, `systemMessage`, `decision`, `reason`, `hookSpecificOutput`) is honored.

| Event | Effect |
|---|---|
| `PreToolUse` | Block the call, decide allow, deny or ask, or rewrite its input (`updatedInput`). |
| `PostToolUse` | Add feedback to the tool result. |
| `UserPromptSubmit` | Block the prompt or add context to it. |
| `SessionStart` | Add context to the first prompt. |
| `Stop` | Make the agent continue, at most five times in a row. |
| `PreCompact`, `SessionEnd`, `Notification` | Run without changing the flow. |

Matchers are regular expressions over Claude Code tool names. Hooks and rules see szmelc-code's tools under Claude Code's names and input fields:

| szmelc-code | Claude Code |
|---|---|
| `read` | `Read` |
| `write` | `Write` |
| `edit` | `Edit` or `MultiEdit` |
| `bash` | `Bash` (timeout in milliseconds) |
| `grep` | `Grep` |
| `find` | `Glob` |
| `ls` | `LS` |
| `subagent` | `Task` |

MCP tools keep their `mcp__<server>__<tool>` names. `/hooks` lists the active hooks, and `/permissions` shows the mode and rules.

**Not supported:**

- Claude Code plugins, `prompt` hooks and the statusline.
- The WebFetch, WebSearch and TodoWrite tools.
- Model aliases in agent files (`sonnet`, `opus`, `haiku`). Such agents use the session's model.
- SSE MCP servers.
- Claude Code's look: szmelc-code renders tools its own way.
- Skills whose YAML frontmatter does not parse, for example a `description` with an unquoted `: `. They are skipped with a warning.

## Profiles for other harnesses

| Profile | Context files | Skills and prompts | MCP servers |
|---|---|---|---|
| `codex` | `AGENTS.override.md`, `AGENTS.md`; global dir `~/.codex` | Skills: `~/.codex/skills`, `.codex/skills`. Prompts: `~/.codex/prompts` | `.codex/config.toml`, `~/.codex/config.toml` |
| `gemini` | `GEMINI.md` with `@imports`; global dir `~/.gemini` | Skills: `~/.gemini/skills`, `~/.gemini/config/skills`, `.gemini/skills` | `.gemini/settings.json`, `~/.gemini/settings.json` |
| `qwen` | `QWEN.md` with `@imports`; global dir `~/.qwen` | Skills: `~/.qwen/skills`, `.qwen/skills` | `.qwen/settings.json`, `~/.qwen/settings.json` |
| `opencode` | `AGENTS.md`, else `CLAUDE.md`; global dir `~/.config/opencode` | `skill/` and `command/` in `~/.config/opencode` and `.opencode` | `opencode.json(c)` in the project and in `~/.config/opencode` |
| `pi` | pi's defaults; global dir `~/.pi/agent` | Skills: `~/.pi/agent/skills`, `.pi/skills`. Prompts: `~/.pi/agent/prompts`, `.pi/prompts` | `.pi/mcp.json`, `~/.pi/agent/mcp.json` |

These profiles only read the other tool's files. Settings, credentials and sessions stay in the szmelc-code profile. In Gemini CLI and Qwen Code settings, `httpUrl` servers work, and `url` servers use SSE and are skipped. Codex's `enabled_tools` and `disabled_tools` limit which tools a server exposes.

## Subagents

The `subagent` tool takes `description`, `prompt` and an optional `subagent_type`, the same input as Claude Code's `Task` tool. The agent works in the same directory with a fresh context and returns one final report.

`subagent_type` names one of these:

- **`general-purpose`** (the default): a szmelc-code child process with the current profile and model.
- **A markdown agent** in Claude Code's format: `name`, `description`, `tools` and `model` in the frontmatter, and the body is added to the system prompt. szmelc-code reads agents from the profile's `agents/`, the project's `.szmelc-code/agents/` and the profile's `compat.agents` directories. Project agents need a trusted project.
- **`profile:<name>`**: szmelc-code with another profile that already exists. Turn this off with `"subagents": { "profiles": false }`.
- **Another agent CLI.** This is opt-in, because most of them use a paid plan: `"subagents": { "external": ["codex", "gemini"] }`, or `"*"` for all of them. A CLI is offered only when its command is on `PATH`. Known CLIs: `claude` (`claude -p`), `codex` (`codex exec`), `gemini` (`gemini -p`), `qwen` (`qwen -p`), `opencode` (`opencode run`), `pi` (`pi -p`), `droid` (`droid exec`), `copilot` (`copilot -p`), `grok` (`grok -p`), `agy` (`agy -p`) and `jcode` (`jcode run`).
- **Your own command**: `"subagents": { "custom": { "review": { "description": "...", "command": ["./review.sh", "{prompt}"] } } }`.

szmelc-code children have no UI. With permission rules on, a child can only use the tools that rules allow. Subagents can be nested two levels below the main session.

## Differences from pi

pi's documentation in [packages/coding-agent/docs](packages/coding-agent/docs) matches this version and applies to szmelc-code. Read its names this way:

| pi's docs say | In szmelc-code |
|---|---|
| the `pi` command | `szmelc-code` |
| `~/.pi/agent/` | the active profile's directory, `~/.szmelc/profiles/<name>/` |
| `.pi/` in a project | `.szmelc-code/` |
| `PI_CODING_AGENT_DIR`, `PI_CODING_AGENT_SESSION_DIR` | `SZMELC_CODING_AGENT_DIR`, `SZMELC_CODING_AGENT_SESSION_DIR` |
| other `PI_*` variables (`PI_OFFLINE`, `PI_TELEMETRY`, …) | unchanged |

Changed behavior:

- szmelc-code's own wordmark replaces pi's logo, and the system prompt names szmelc-code. The `default` profile uses the built-in `szmelc-code` theme.
- There is no update banner. `szmelc-code update` installs tagged szmelc-code releases from source instead of npm.
- Install telemetry is off by default.
- New built-in extensions: `profiles`, `compat`, `local-models`, `claude-code` (permissions and hooks) and `subagents`.
- `/bug` still uploads reports to pi's developers, after asking. Report szmelc-code problems in this repository's issues instead.
- Links made with `/share` open in pi.dev's session viewer unless `PI_SHARE_VIEWER_URL` is set.

## Configuration reference

Environment variables added by szmelc-code:

| Variable | Meaning |
|---|---|
| `SZMELC_CONFIG_HOME` | Directory holding `profiles/` and `active-profile` (default `~/.szmelc`). |
| `SZMELC_PROFILE` | Profile to run with; `--profile` sets it. |
| `SZMELC_CODING_AGENT_DIR` | Use this agent directory and ignore profiles. |
| `SZMELC_CODING_AGENT_SESSION_DIR` | Session directory; `--session-dir` overrides it. |
| `SZMELC_PERMISSION_MODE` | Permission mode when `--permission-mode` is not given. |
| `OLLAMA_HOST`, `LMSTUDIO_BASE_URL`, `VLLM_BASE_URL` | Addresses of the local model servers. |
| `OLLAMA_CONTEXT_LENGTH` | Also read by szmelc-code: the context assumed for Ollama models that are not loaded. |

szmelc-code sets `SZMELC_SUBAGENT_DEPTH` and `SZMELC_PROFILE_ENV_KEYS` for its child processes; you do not set them.

A profile directory holds the same files as pi's agent directory, plus szmelc-code's own:

```text
~/.szmelc/
├── active-profile               saved by `szmelc-code profile use`
└── profiles/<name>/
    ├── profile.json             szmelc-code manifest: context files, compat, permissions, hooks, subagents
    ├── permissions.local.json   "always allow" answers
    ├── agents/                  markdown agents
    ├── settings.json            pi settings: default model, theme, packages, ...
    ├── auth.json                credentials
    ├── models.json              custom models and providers
    ├── mcp.json                 MCP servers
    ├── extensions/  skills/  prompts/  themes/
    └── sessions/
```

## Development

```bash
npm run check   # format, lint, dependency checks and type check
./test.sh       # unit tests in an isolated home, without API keys
```

To run one test file, start vitest from the package directory, for example in `packages/coding-agent`:

```bash
node ../../node_modules/vitest/dist/cli.js --run test/szmelc-code-profiles.test.ts
```

Some tests import built packages and need `npm run build` first. [AGENTS.md](AGENTS.md) has the repository rules inherited from pi.

szmelc-code's code:

- `packages/coding-agent/src/szmelc-code/`: profiles, manifests, context imports, readers for other harnesses' files, permission rules, hooks and subagents.
- `packages/coding-agent/src/extensions/{profiles,compat,local-models,claude-code,subagents}/`: the built-in extensions.
- `packages/coding-agent/profiles/`: profile templates.
- `bin/szmelc-code`: the launcher.

The rest is pi's monorepo: `packages/ai` (LLM providers), `packages/agent` (agent runtime), `packages/tui` (terminal UI), `packages/coding-agent` (the CLI) and pi's supporting packages. They keep pi's `@earendil-works/*` package names, and nothing is published to npm.

Most of szmelc-code is in new files. Changes to pi's own files are small and mostly in `config.ts`, `resource-loader.ts`, `main.ts` and the interactive mode, which keeps merges from upstream manageable:

```bash
git remote add upstream https://github.com/earendil-works/pi.git   # once
git fetch upstream
git merge upstream/main
```

## License

MIT, see [LICENSE](LICENSE). szmelc code is based on [pi](https://github.com/earendil-works/pi) by Mario Zechner and contributors, and LICENSE keeps pi's copyright notice.

szmelc code is not affiliated with pi's authors or with Anthropic. Claude Code is named only to describe file format compatibility.
