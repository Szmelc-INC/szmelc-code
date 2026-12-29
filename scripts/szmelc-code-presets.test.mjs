import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const launcher = fileURLToPath(new URL("../bin/szmelc-code", import.meta.url));

async function writeScript(path, body) {
	await writeFile(path, `#!/usr/bin/env bash\n${body}`);
	await chmod(path, 0o755);
}

/**
 * Runs the launcher with stubbed curl, node and bun, so no real daemon is asked, started or stopped.
 * `ollama` is the /api/tags body (undefined = down); the engine stubs print the model they were given.
 */
async function runPreset(args, { ollama, router = false, wrapi = false, routerBinary = false, env = {} }) {
	const root = await mkdtemp(join(tmpdir(), "szmelc-code-presets-"));
	try {
		const bin = join(root, "bin");
		const home = join(root, "home");
		await mkdir(bin);
		await mkdir(home);
		const started = join(root, "router-started");
		await writeScript(
			join(bin, "curl"),
			`case "\${!#}" in
  *:11434/api/tags) [ -n "\${STUB_OLLAMA:-}" ] || exit 7; printf '%s' "$STUB_OLLAMA" ;;
  */v1/route) [ "$STUB_ROUTER" = 1 ] || [ -e "$STUB_STARTED" ] || exit 7 ;;
  */health) [ "$STUB_WRAPI" = 1 ] || exit 7 ;;
  *) exit 7 ;;
esac
`,
		);
		await writeScript(
			join(bin, "node"),
			`case "$1" in
  --import) shift 3; echo "pi $*" ;;
  *) exec "$REAL_NODE" "$@" ;;
esac
`,
		);
		await writeScript(join(bin, "bun"), `echo "cc $ANTHROPIC_MODEL"\n`);
		const routerBin = join(root, "szmelc-router");
		if (routerBinary) await writeScript(routerBin, `touch "$STUB_STARTED"\n`);
		const result = spawnSync("bash", [launcher, ...args], {
			encoding: "utf8",
			timeout: 30_000,
			env: {
				PATH: `${bin}${delimiter}${process.env.PATH}`,
				HOME: home,
				REAL_NODE: process.execPath,
				STUB_OLLAMA: ollama ?? "",
				STUB_ROUTER: router ? "1" : "0",
				STUB_WRAPI: wrapi ? "1" : "0",
				STUB_STARTED: started,
				SZMELC_CODE_SKIP_DEPS: "1",
				SZMELC_ROUTER_BIN: routerBin,
				...env,
			},
		});
		return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr };
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

const oneModel = JSON.stringify({ models: [{ name: "qwen3:8b" }] });
const noModels = JSON.stringify({ models: [] });

const cases = [
	["pi: a local Ollama model wins", ["--preset", "ollama"], { ollama: oneModel, router: true }, "pi --model ollama/qwen3:8b"],
	["pi: Ollama down, only the router up", ["--preset", "ollama"], { router: true }, "pi --model szmelc-router/auto"],
	["pi: Ollama down, WRAPI before the router", ["--preset", "ollama"], { router: true, wrapi: true }, "pi --model wrapi/auto"],
	["pi: Ollama without models", ["--preset", "ollama"], { ollama: noModels, router: true }, "pi --model szmelc-router/auto"],
	["pi: an installed router is started", ["--preset", "ollama"], { routerBinary: true }, "pi --model szmelc-router/auto"],
	["pi: auto without WRAPI and Ollama", ["--preset", "auto"], { router: true }, "pi --model szmelc-router/auto"],
	[
		"pi: SZMELC_ROUTER_MODEL picks the route",
		["--preset", "ollama"],
		{ router: true, env: { SZMELC_ROUTER_MODEL: "code" } },
		"pi --model szmelc-router/code",
	],
	["cc: a local Ollama model wins", ["--cc", "--preset", "ollama"], { ollama: oneModel, router: true }, "cc ollama/qwen3:8b"],
	["cc: Ollama down, only the router up", ["--cc", "--preset", "ollama"], { router: true }, "cc auto"],
	["cc: Ollama down, WRAPI up", ["--cc", "--preset", "ollama"], { router: true, wrapi: true }, "cc wrapi/auto"],
];

for (const [name, args, services, expected] of cases) {
	test(name, async () => {
		const result = await runPreset(args, services);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout, expected);
		assert.equal(/CLOUD route/.test(result.stderr), !expected.includes("ollama/"));
	});
}

test("pi: nothing reachable stops with a hint", async () => {
	const result = await runPreset(["--preset", "ollama"], {});
	assert.equal(result.status, 1);
	assert.equal(result.stdout, "");
	assert.match(result.stderr, /wrapi daemon start/);
});
