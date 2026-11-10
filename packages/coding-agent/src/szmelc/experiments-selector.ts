// The /experiments dialog: every experimental feature with an on/off switch that applies at once.
import { Container, SettingsList, Spacer, Text } from "@earendil-works/pi-tui";
import type { SettingsManager } from "../core/settings-manager.ts";
import { DynamicBorder } from "../modes/interactive/components/dynamic-border.ts";
import { getSettingsListTheme, theme } from "../modes/interactive/theme/theme.ts";
import { experimentItems } from "./settings-items.ts";

/** Lists the experimental features; Escape closes it. */
export class ExperimentsSelector extends Container {
	private readonly list: SettingsList;

	constructor(settingsManager: SettingsManager, onClose: () => void) {
		super();
		const extras = experimentItems(settingsManager);
		const applyById = new Map(extras.map((extra) => [extra.item.id, extra.apply]));
		this.list = new SettingsList(
			extras.map((extra) => extra.item),
			10,
			getSettingsListTheme(),
			(id, value) => applyById.get(id)?.(value),
			onClose,
		);

		this.addChild(new DynamicBorder());
		this.addChild(new Text(theme.bold(theme.fg("accent", "Experiments")), 1, 0));
		this.addChild(
			new Text(theme.fg("muted", "Experimental features may change or go away. A switch applies at once."), 1, 0),
		);
		this.addChild(new Spacer(1));
		if (extras.length === 0) {
			this.addChild(new Text(theme.fg("muted", "No experimental features yet."), 1, 0));
			this.addChild(new Spacer(1));
			this.addChild(new Text(theme.fg("dim", "Esc to close"), 1, 0));
		} else {
			this.addChild(this.list);
		}
		this.addChild(new DynamicBorder());
	}

	handleInput(data: string): void {
		this.list.handleInput(data);
	}
}
