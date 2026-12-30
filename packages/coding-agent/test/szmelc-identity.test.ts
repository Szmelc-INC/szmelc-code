import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ENV_AGENT_DIR,
	ENV_HOME,
	ENV_PROFILE,
	ENV_PROFILE_ENV_KEYS,
	getProfileDir,
	getProfileTemplatesDir,
} from "../src/config.ts";
import { loadSkillsFromDir } from "../src/core/skills.ts";
import { runProfileCommand } from "../src/szmelc/profile-cli.ts";
import { getContextFilePolicy } from "../src/szmelc/profile-manifest.ts";
import { createProfile, IDENTITY_FILES, installIdentity } from "../src/szmelc/profiles.ts";

const templateDir = join(getProfileTemplatesDir(), "default");

describe("Szmelc identity in profiles", () => {
	let home: string;
	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "szmelc-code-identity-"));
		vi.stubEnv(ENV_HOME, home);
		vi.stubEnv(ENV_PROFILE, undefined);
		vi.stubEnv(ENV_AGENT_DIR, undefined);
		vi.stubEnv(ENV_PROFILE_ENV_KEYS, undefined);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(home, { recursive: true, force: true });
	});

	it("the default template ships the whole pack and loads SOUL.md and MORALITY.md in every session", () => {
		for (const file of IDENTITY_FILES) {
			expect(existsSync(join(templateDir, file)), file).toBe(true);
			expect(readFileSync(join(templateDir, file), "utf-8").length, file).toBeGreaterThan(400);
		}
		const policy = getContextFilePolicy(templateDir);
		expect(policy.mode).toBe("all");
		for (const file of ["AGENTS.md", "CLAUDE.md", "SOUL.md", "MORALITY.md"]) {
			expect(policy.files, file).toContain(file);
		}
		expect(readFileSync(join(templateDir, "SOUL.md"), "utf-8")).toContain("Skajnet");
		expect(readFileSync(join(templateDir, "MORALITY.md"), "utf-8")).toContain("outranks");
	});

	it("ships the skills that point at the rest of the pack and at WRAPI", () => {
		const { skills, diagnostics } = loadSkillsFromDir({ dir: join(templateDir, "skills"), source: "test" });
		expect(diagnostics).toEqual([]);
		expect(skills.map((skill) => skill.name).sort()).toEqual(["szmelc-identity", "web-101", "wrapi-tools"]);
	});

	it("a profile made from the default template has the identity", () => {
		const dir = createProfile("mine", undefined);
		expect(existsSync(join(dir, "SOUL.md"))).toBe(true);
		const policy = getContextFilePolicy(dir);
		expect(policy.mode).toBe("all");
		expect(policy.files).toContain("MORALITY.md");
	});

	it("installIdentity brings the pack into a profile that predates it, keeping what is there", () => {
		const dir = getProfileDir("old");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "AGENTS.md"), "# Mine\n");
		writeFileSync(join(dir, "profile.json"), '{"description":"mine","contextFiles":["AGENTS.md"]}\n');
		const first = installIdentity({ name: "old", dir, source: "env" });
		expect(first.kept).toEqual(["AGENTS.md"]);
		expect(first.written).toHaveLength(IDENTITY_FILES.length - 1);
		expect(readFileSync(join(dir, "AGENTS.md"), "utf-8")).toBe("# Mine\n");
		expect(readFileSync(join(dir, "SOUL.md"), "utf-8")).toContain("Skajnet");
		const manifest = JSON.parse(readFileSync(join(dir, "profile.json"), "utf-8"));
		expect(manifest.description).toBe("mine");
		expect(manifest.contextFiles).toEqual(["AGENTS.md", "SOUL.md", "MORALITY.md"]);
		expect(manifest.contextFileMode).toBe("all");

		const again = installIdentity({ name: "old", dir, source: "env" });
		expect(again.written).toEqual([]);
		expect(again.kept).toHaveLength(IDENTITY_FILES.length);

		installIdentity({ name: "old", dir, source: "env" }, true);
		expect(readFileSync(join(dir, "AGENTS.md"), "utf-8")).toContain("Szmelc agent");

		vi.stubEnv(ENV_PROFILE, "old");
		expect(runProfileCommand(["identity"])).toBe(0);
	});
});
