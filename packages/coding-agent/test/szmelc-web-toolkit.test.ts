import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getProfileTemplatesDir } from "../src/config.ts";
import { loadSkillsFromDir } from "../src/core/skills.ts";
import { loadMcpConfig } from "../src/extensions/mcp/config.ts";

const templateDir = join(getProfileTemplatesDir(), "default");

describe("default profile web toolkit", () => {
	const dirs: string[] = [];
	afterEach(() => {
		while (dirs.length > 0) rmSync(dirs.pop() ?? "", { recursive: true, force: true });
	});

	it("ships an mcp.json that validates, with a description and a pinned version for every server", () => {
		const cwd = mkdtempSync(join(tmpdir(), "szmelc-web-"));
		dirs.push(cwd);
		const { servers, errors } = loadMcpConfig({ agentDir: templateDir, cwd, projectTrusted: false });
		expect(errors).toEqual([]);
		expect(servers.map((server) => server.name).sort()).toEqual(["fetch", "playwright", "searxng", "websearch"]);
		for (const { name, config } of servers) {
			expect(config.description, name).toBeTruthy();
			if (!("command" in config)) throw new Error(`${name} must be a stdio server`);
			const pinned = (config.args ?? []).some((arg) => /@\d+\.\d+\.\d+$|==\d+/.test(arg));
			expect(pinned, `${name} pins its package version`).toBe(true);
		}
	});

	it("declares search and fetch, the core browser tools, and hides arbitrary code execution", () => {
		const cwd = mkdtempSync(join(tmpdir(), "szmelc-web-"));
		dirs.push(cwd);
		const byName = new Map(
			loadMcpConfig({ agentDir: templateDir, cwd, projectTrusted: false }).servers.map((s) => [s.name, s.config]),
		);
		expect(byName.get("websearch")?.exposure).toBe("direct");
		expect(byName.get("fetch")?.exposure).toBe("direct");
		const browser = byName.get("playwright");
		expect(browser?.exposure).toBe("deferred");
		expect(browser?.toolExposure?.browser_navigate).toBe("direct");
		expect(browser?.toolExposure?.browser_find).toBe("direct");
		expect(browser?.toolExposure?.browser_run_code_unsafe).toBe("hidden");
		// Without an instance, SearXNG must not try to connect.
		expect(byName.get("searxng")?.enabled).toBe(false);
	});

	it("ships the web-101 skill", () => {
		const { skills, diagnostics } = loadSkillsFromDir({ dir: join(templateDir, "skills"), source: "test" });
		expect(diagnostics).toEqual([]);
		const skill = skills.find((entry) => entry.name === "web-101");
		expect(skill?.description).toMatch(/search the web/);
	});
});
