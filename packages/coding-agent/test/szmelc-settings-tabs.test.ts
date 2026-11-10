import { type SettingItem, setKeybindings } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { getSettingsListTheme, initTheme } from "../src/modes/interactive/theme/theme.ts";
import { isExperimentEnabled } from "../src/szmelc/experiments.ts";
import { type ExtraSettingItem, TabbedSettings } from "../src/szmelc/settings-tabs.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const TAB = "\t";
const ENTER = "\r";
const ESCAPE = "\x1b";

function items(): SettingItem[] {
	return [
		{ id: "steering-mode", label: "Steering mode", currentValue: "all", values: ["all", "one-at-a-time"] },
		{ id: "hide-thinking", label: "Hide thinking", currentValue: "false", values: ["true", "false"] },
		{
			id: "theme",
			label: "Theme",
			currentValue: "dark",
			submenu: () => ({ render: () => ["theme submenu"], invalidate: () => {}, handleInput: () => {} }),
		},
	];
}

function render(tabs: TabbedSettings): string {
	return stripAnsi(tabs.render(120).join("\n"));
}

describe("TabbedSettings", () => {
	beforeAll(() => {
		initTheme("dark");
		setKeybindings(new KeybindingsManager());
	});

	it("groups built-in settings into tabs and switches with the tab keys", () => {
		const tabs = new TabbedSettings(
			items(),
			[],
			10,
			getSettingsListTheme(),
			() => {},
			() => {},
		);
		expect(render(tabs)).toContain("Steering mode");
		expect(render(tabs)).not.toContain("Hide thinking");

		tabs.handleInput(TAB);
		expect(render(tabs)).toContain("Hide thinking");
		expect(render(tabs)).not.toContain("Steering mode");

		tabs.handleInput("\x1b[Z"); // Shift+Tab
		expect(render(tabs)).toContain("Steering mode");
	});

	it("searches every tab when the user types and goes back on Escape", () => {
		const onChange = vi.fn();
		const tabs = new TabbedSettings(items(), [], 10, getSettingsListTheme(), onChange, () => {});
		for (const character of "Hide") tabs.handleInput(character);
		expect(render(tabs)).toContain("Hide thinking");
		tabs.handleInput(ENTER);
		expect(onChange).toHaveBeenCalledWith("hide-thinking", "true");

		tabs.handleInput(ESCAPE);
		expect(render(tabs)).toContain("Steering mode");
	});

	it("keeps the tab keys inside an open submenu", () => {
		const tabs = new TabbedSettings(
			items(),
			[],
			10,
			getSettingsListTheme(),
			() => {},
			() => {},
		);
		tabs.selectItem("theme");
		tabs.handleInput(ENTER);
		tabs.handleInput(TAB);
		expect(render(tabs)).toBe("theme submenu");
	});

	it("routes an added setting to its own handler and shows it in its tab", () => {
		const onChange = vi.fn();
		const apply = vi.fn();
		const extra: ExtraSettingItem = {
			tab: "local",
			item: { id: "local-vllm", label: "vLLM", currentValue: "true", values: ["true", "false"] },
			apply,
		};
		const tabs = new TabbedSettings(items(), [extra], 10, getSettingsListTheme(), onChange, () => {});
		tabs.selectItem("local-vllm");
		expect(render(tabs)).toContain("vLLM");
		tabs.handleInput(ENTER);
		expect(apply).toHaveBeenCalledWith("false");
		expect(onChange).not.toHaveBeenCalled();
	});

	it("explains an empty Experiments tab", () => {
		const tabs = new TabbedSettings(
			items(),
			[],
			10,
			getSettingsListTheme(),
			() => {},
			() => {},
		);
		for (let i = 0; i < 6; i++) tabs.handleInput(TAB);
		expect(render(tabs)).toContain("No experimental features yet.");
	});
});

describe("isExperimentEnabled", () => {
	it("follows the user's choice and is off for unknown features", () => {
		expect(isExperimentEnabled({ experiments: { ledger: true } }, "ledger")).toBe(true);
		expect(isExperimentEnabled({ experiments: { ledger: false } }, "ledger")).toBe(false);
		expect(isExperimentEnabled({}, "ledger")).toBe(false);
	});
});
