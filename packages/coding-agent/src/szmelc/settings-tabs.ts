// Tabs for /settings: the settings grouped into one list per tab, plus a search across every tab that
// starts when the user types.
import {
	type Component,
	getKeybindings,
	type SettingItem,
	SettingsList,
	type SettingsListTheme,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { keyDisplayText } from "../modes/interactive/components/keybinding-hints.ts";
import { theme } from "../modes/interactive/theme/theme.ts";

/** The tabs of /settings. */
export type SettingsTabId = "general" | "interface" | "models" | "context" | "network" | "local" | "experiments";

/** A setting szmelc-code adds to /settings: its tab, its list item, and what choosing a value does. */
export interface ExtraSettingItem {
	tab: SettingsTabId;
	item: SettingItem;
	apply: (value: string) => void;
}

const TABS: ReadonlyArray<{ id: SettingsTabId; label: string; empty?: string }> = [
	{ id: "general", label: "General" },
	{ id: "interface", label: "Interface" },
	{ id: "models", label: "Models" },
	{ id: "context", label: "Context" },
	{ id: "network", label: "Network" },
	{ id: "local", label: "Local models" },
	{
		id: "experiments",
		label: "Experiments",
		empty: "No experimental features yet. New ones appear here and in /experiments.",
	},
];

// The tab of each built-in setting; one missing here (a new upstream setting) lands in General.
const BUILTIN_TABS: Readonly<Record<string, SettingsTabId>> = {
	"steering-mode": "general",
	"follow-up-mode": "general",
	"double-escape-action": "general",
	"tree-filter-mode": "general",
	"skill-commands": "general",
	"default-project-trust": "general",
	"share-destination": "general",
	"collapse-changelog": "general",
	"install-telemetry": "general",
	warnings: "general",
	theme: "interface",
	"hide-thinking": "interface",
	"mermaid-rendering": "interface",
	"quiet-startup": "interface",
	"show-images": "interface",
	"image-width-cells": "interface",
	"show-hardware-cursor": "interface",
	"editor-padding": "interface",
	"output-padding": "interface",
	"autocomplete-max-visible": "interface",
	"clear-on-shrink": "interface",
	"terminal-progress": "interface",
	"tui-mode": "interface",
	"fullscreen-exit-output": "interface",
	"fullscreen-scrollbar": "interface",
	"fullscreen-copy-on-select": "interface",
	"fullscreen-wheel-scroll-lines": "interface",
	"model-thinking": "models",
	"auto-resize-images": "models",
	"block-images": "models",
	autocompact: "context",
	"cache-warming-mode": "context",
	"cache-miss-notices": "context",
	transport: "network",
	"http-idle-timeout": "network",
};

// The tab bar and the blank line below it sit above the list.
const HEADER_ROWS = 2;

/** Settings lists grouped into tabs; typing searches every tab at once. */
export class TabbedSettings implements Component {
	readonly capturesViewportInput = true;
	private readonly tabs: Array<{
		id: SettingsTabId;
		label: string;
		empty?: string;
		items: SettingItem[];
		list: SettingsList;
	}>;
	private readonly allItems: SettingItem[];
	private readonly maxVisible: number;
	private readonly listTheme: SettingsListTheme;
	private readonly onChange: (id: string, value: string) => void;
	private readonly onCancel: () => void;
	private searchList: SettingsList;
	private active = 0;
	private searching = false;

	constructor(
		items: readonly SettingItem[],
		extras: readonly ExtraSettingItem[],
		maxVisible: number,
		listTheme: SettingsListTheme,
		onChange: (id: string, value: string) => void,
		onCancel: () => void,
	) {
		const applyById = new Map(extras.map((extra) => [extra.item.id, extra.apply]));
		this.onChange = (id, value) => {
			const apply = applyById.get(id);
			if (apply) apply(value);
			else onChange(id, value);
		};
		this.onCancel = onCancel;
		this.maxVisible = maxVisible;
		this.listTheme = listTheme;
		// Every list shares the same item objects, so a value changed in one shows in the others.
		const grouped = TABS.map((tab) => ({
			...tab,
			items: [
				...items.filter((item) => (BUILTIN_TABS[item.id] ?? "general") === tab.id),
				...extras.filter((extra) => extra.tab === tab.id).map((extra) => extra.item),
			],
		}));
		this.tabs = grouped.map((tab) => ({
			...tab,
			list: new SettingsList(tab.items, maxVisible, listTheme, this.onChange, onCancel),
		}));
		this.allItems = grouped.flatMap((tab) => tab.items);
		this.searchList = this.createSearchList();
	}

	/** Set the value an item shows, in whichever tab holds it. */
	updateValue(id: string, value: string): void {
		const item = this.allItems.find((candidate) => candidate.id === id);
		if (item) item.currentValue = value;
	}

	/** Show the tab holding the item and select it there. */
	selectItem(id: string): void {
		const index = this.tabs.findIndex((tab) => tab.items.some((item) => item.id === id));
		if (index === -1) return;
		this.leaveSearch();
		this.active = index;
		this.tabs[index]!.list.selectItem(id);
	}

	invalidate(): void {
		this.currentList().invalidate();
	}

	render(width: number): string[] {
		const tab = this.tabs[this.active]!;
		if (!this.searching && tab.list.isSubmenuOpen()) return tab.list.render(width);
		const lines = [this.renderTabBar(width), ""];
		if (!this.searching && tab.empty && tab.items.length === 0) {
			lines.push(truncateToWidth(theme.fg("muted", `  ${tab.empty}`), width), "");
		} else {
			lines.push(...this.currentList().render(width));
		}
		if (!this.searching) lines.push(truncateToWidth(theme.fg("dim", `  ${this.tabHint()}`), width));
		return lines;
	}

	handleInput(data: string): void {
		const kb = getKeybindings();
		if (this.searching) {
			if (!this.searchList.isSubmenuOpen() && kb.matches(data, "tui.select.cancel")) {
				this.leaveSearch();
				return;
			}
			this.searchList.handleInput(data);
			if (!this.searchList.isSubmenuOpen() && this.searchList.getSearchQuery() === "") this.leaveSearch();
			return;
		}
		const list = this.tabs[this.active]!.list;
		// A submenu keeps every key, so switching tabs cannot drop its state.
		if (list.isSubmenuOpen()) {
			list.handleInput(data);
		} else if (kb.matches(data, "app.settings.nextTab")) {
			this.active = (this.active + 1) % this.tabs.length;
		} else if (kb.matches(data, "app.settings.previousTab")) {
			this.active = (this.active - 1 + this.tabs.length) % this.tabs.length;
		} else if (isSearchCharacter(data) && !isListKey(data)) {
			this.searching = true;
			this.searchList.handleInput(data);
		} else {
			list.handleInput(data);
		}
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const tab = this.tabs[this.active]!;
		if (!this.searching && tab.list.isSubmenuOpen()) return tab.list.handleMouse(event);
		if (event.y === 0) {
			if (this.searching || event.button !== "left" || event.type !== "click") return undefined;
			const index = this.tabAt(event.x);
			if (index === undefined) return undefined;
			this.active = index;
			return { handled: true };
		}
		if (event.y < HEADER_ROWS) return undefined;
		return this.currentList().handleMouse({ ...event, y: event.y - HEADER_ROWS });
	}

	private currentList(): SettingsList {
		return this.searching ? this.searchList : this.tabs[this.active]!.list;
	}

	private createSearchList(): SettingsList {
		return new SettingsList(this.allItems, this.maxVisible, this.listTheme, this.onChange, this.onCancel, {
			enableSearch: true,
		});
	}

	private leaveSearch(): void {
		if (!this.searching) return;
		this.searching = false;
		this.searchList = this.createSearchList();
	}

	private renderTabBar(width: number): string {
		if (this.searching) {
			return truncateToWidth(
				`${theme.bold(theme.fg("accent", " Search "))}${theme.fg("dim", " all tabs · Esc to go back")}`,
				width,
			);
		}
		const labels = this.tabs.map((tab, index) =>
			index === this.active
				? theme.bg("selectedBg", theme.bold(theme.fg("accent", ` ${tab.label} `)))
				: theme.fg("muted", ` ${tab.label} `),
		);
		return truncateToWidth(labels.join(theme.fg("dim", "│")), width);
	}

	private tabAt(column: number): number | undefined {
		let start = 0;
		for (const [index, tab] of this.tabs.entries()) {
			const end = start + visibleWidth(` ${tab.label} `);
			if (column >= start && column < end) return index;
			start = end + 1;
		}
		return undefined;
	}

	private tabHint(): string {
		const next = keyDisplayText("app.settings.nextTab");
		const previous = keyDisplayText("app.settings.previousTab");
		return `${next} next tab · ${previous} previous tab · type to search all tabs`;
	}
}

/** A single printable character other than space, which the lists use to change a value. */
function isSearchCharacter(data: string): boolean {
	return [...data].length === 1 && /^[^\s\p{C}]$/u.test(data);
}

function isListKey(data: string): boolean {
	const kb = getKeybindings();
	return (
		kb.matches(data, "tui.select.up") ||
		kb.matches(data, "tui.select.down") ||
		kb.matches(data, "tui.select.confirm") ||
		kb.matches(data, "tui.select.cancel")
	);
}
