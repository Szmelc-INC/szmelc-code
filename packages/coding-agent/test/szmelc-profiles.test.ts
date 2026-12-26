import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_PROFILE_NAME,
	ENV_AGENT_DIR,
	ENV_HOME,
	ENV_PROFILE,
	ENV_PROFILE_ENV_KEYS,
	getActiveProfile,
	getAgentDir,
	getProfileDir,
	isValidProfileName,
} from "../src/config.ts";
import {
	activateProfile,
	applyProfileEnv,
	applyProfileFlag,
	createProfile,
	ensureProfileDir,
	removeProfile,
	saveActiveProfile,
	UnknownProfileError,
} from "../src/szmelc/profiles.ts";

let home: string;

beforeEach(() => {
	// A fresh home per test also gives the cached profile resolution a fresh key.
	home = mkdtempSync(join(tmpdir(), "szmelc-code-profiles-"));
	vi.stubEnv(ENV_HOME, home);
	vi.stubEnv(ENV_PROFILE, undefined);
	vi.stubEnv(ENV_AGENT_DIR, undefined);
	vi.stubEnv(ENV_PROFILE_ENV_KEYS, undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

describe("profile resolution", () => {
	it("falls back to the default profile", () => {
		expect(getActiveProfile()).toEqual({
			name: DEFAULT_PROFILE_NAME,
			dir: join(home, "profiles", DEFAULT_PROFILE_NAME),
			source: "default",
		});
		expect(getAgentDir()).toBe(join(home, "profiles", DEFAULT_PROFILE_NAME));
	});

	it("uses the saved active profile", () => {
		saveActiveProfile("work");
		expect(getActiveProfile()).toMatchObject({ name: "work", source: "active" });
	});

	it("prefers the profile variable over the saved profile", () => {
		saveActiveProfile("work");
		vi.stubEnv(ENV_PROFILE, "cc");
		expect(getActiveProfile()).toMatchObject({ name: "cc", source: "env", dir: getProfileDir("cc") });
	});

	it("lets an explicit agent directory bypass profiles", () => {
		vi.stubEnv(ENV_AGENT_DIR, join(home, "custom"));
		expect(getAgentDir()).toBe(join(home, "custom"));
	});

	it("rejects names that could escape the profiles directory", () => {
		vi.stubEnv(ENV_PROFILE, "../outside");
		expect(() => getActiveProfile()).toThrow(/Invalid profile name/);
		expect(isValidProfileName("cc-work_2.1")).toBe(true);
		expect(isValidProfileName("..")).toBe(false);
		expect(isValidProfileName("a/b")).toBe(false);
		expect(isValidProfileName("-P")).toBe(false);
	});
});

describe("profile flag", () => {
	it("removes --profile, --profile= and -P before -- and selects the profile", () => {
		expect(applyProfileFlag(["-P", "cc", "-p", "hi"])).toEqual(["-p", "hi"]);
		expect(process.env[ENV_PROFILE]).toBe("cc");
		expect(applyProfileFlag(["--profile=codex", "--model", "x"])).toEqual(["--model", "x"]);
		expect(process.env[ENV_PROFILE]).toBe("codex");
		expect(applyProfileFlag(["--profile", "gemini", "--", "--profile", "kept"])).toEqual(["--", "--profile", "kept"]);
		expect(process.env[ENV_PROFILE]).toBe("gemini");
	});

	it("requires a name", () => {
		expect(() => applyProfileFlag(["--profile"])).toThrow(/requires a profile name/);
		expect(() => applyProfileFlag(["-P", "--model"])).toThrow(/requires a profile name/);
	});
});

describe("profile store", () => {
	it("creates a missing profile from the template of the same name", () => {
		const profile = getActiveProfile();
		ensureProfileDir(profile);
		expect(existsSync(join(profile.dir, "profile.json"))).toBe(true);
	});

	it("refuses unknown profiles without a template", () => {
		vi.stubEnv(ENV_PROFILE, "no-such-profile");
		expect(() => activateProfile()).toThrow(UnknownProfileError);
	});

	it("copies another profile without its sessions", () => {
		const source = createProfile("base", undefined);
		writeFileSync(join(source, "settings.json"), '{"theme":"dark"}\n');
		mkdirSync(join(source, "sessions"), { recursive: true });
		writeFileSync(join(source, "sessions", "a.jsonl"), "\n");

		const copy = createProfile("copy", "base");
		expect(readFileSync(join(copy, "settings.json"), "utf-8")).toBe('{"theme":"dark"}\n');
		expect(existsSync(join(copy, "sessions"))).toBe(false);
		expect(() => createProfile("copy", "base")).toThrow(/already exists/);
	});

	it("forgets the saved active profile when it is removed", () => {
		createProfile("work", undefined);
		saveActiveProfile("work");
		removeProfile("work");
		expect(existsSync(getProfileDir("work"))).toBe(false);
		expect(existsSync(join(home, "active-profile"))).toBe(false);
	});
});

describe("profile env", () => {
	it("sets variables the user has not set and drops the ones a parent profile set", () => {
		const dir = createProfile("envs", undefined);
		writeFileSync(
			join(dir, "profile.json"),
			JSON.stringify({ env: { SZMELC_TEST_A: "profile", SZMELC_TEST_B: "profile" } }),
		);
		vi.stubEnv("SZMELC_TEST_B", "user");
		vi.stubEnv("SZMELC_TEST_PARENT", "parent");
		vi.stubEnv(ENV_PROFILE_ENV_KEYS, "SZMELC_TEST_PARENT");

		applyProfileEnv(dir);

		expect(process.env.SZMELC_TEST_A).toBe("profile");
		expect(process.env.SZMELC_TEST_B).toBe("user");
		expect(process.env.SZMELC_TEST_PARENT).toBeUndefined();
		expect(process.env[ENV_PROFILE_ENV_KEYS]).toBe("SZMELC_TEST_A");
	});
});
