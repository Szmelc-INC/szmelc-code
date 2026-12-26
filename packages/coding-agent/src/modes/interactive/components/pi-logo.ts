import { backgroundAnsi, foregroundAnsi, isAppleTerminalSession, rgbColor } from "@earendil-works/pi-tui";
import { APP_TITLE, IS_REBRANDED_BUILD } from "../../../config.ts";
import { theme } from "../theme/theme.ts";

const CORAL = rgbColor(228, 138, 122);
const BLUE = rgbColor(79, 142, 179);
const YELLOW = rgbColor(234, 182, 93);
// szmelc-code's brand teal and two shades of it for the logo's eye and base.
const TEAL = rgbColor(42, 122, 122);
const TEAL_LIGHT = rgbColor(110, 200, 194);
const TEAL_DARK = rgbColor(28, 84, 84);
const RESET = "\x1b[0m";

/**
 * The pi logo: 4 cells wide and 2 lines tall. Each cell shows two square pixels with half blocks:
 *
 *   coral coral coral .
 *   blue  .     coral .
 *   blue  blue  .     yellow
 *   blue  .     .     yellow
 *
 * The brand colors stay fixed across themes; they follow the terminal's color mode.
 */
export function piLogoLines(): [string, string] {
	const mode = theme.getColorMode();
	const fg = (color: typeof CORAL) => foregroundAnsi(color, mode);
	// The fourth cell of the top line is empty, so it is padded to the same width as the bottom line.
	const top = `${fg(CORAL)}${backgroundAnsi(BLUE, mode)}▀${RESET}${fg(CORAL)}▀█${RESET} `;
	const bottom = `${fg(BLUE)}█▀${RESET} ${fg(YELLOW)}█${RESET}`;
	return [top, bottom];
}

/**
 * Whether the terminal renders the half-block logo correctly. Apple Terminal draws gaps between rows and
 * misaligns the half blocks, so it gets the text wordmark instead.
 */
export function supportsPiLogo(): boolean {
	return !isAppleTerminalSession();
}

/** The wordmark of a rebranded build: its name in bold teal. Upstream builds show pi's wordmark. */
export function appWordmark(): string {
	if (!IS_REBRANDED_BUILD) return piWordmark();
	return `\x1b[1m${foregroundAnsi(TEAL, theme.getColorMode())}${APP_TITLE}${RESET}`;
}

/**
 * szmelc-code's logo, the eye of providence: 9 cells wide and 4 lines tall, every line padded to the full width
 * so text beside it stays aligned. The eye is light teal, the pyramid brand teal, the base dark teal.
 */
export function szmelcLogoLines(): [string, string, string, string] {
	const mode = theme.getColorMode();
	const teal = (text: string) => `${foregroundAnsi(TEAL, mode)}${text}${RESET}`;
	const light = (text: string) => `${foregroundAnsi(TEAL_LIGHT, mode)}${text}${RESET}`;
	const dark = (text: string) => `${foregroundAnsi(TEAL_DARK, mode)}${text}${RESET}`;
	return [
		`   ${teal("▟█▙")}   `,
		`  ${teal("▟█")}${light("▀")}${teal("█▙")}  `,
		` ${teal("▟█")}${light("▞▀▚")}${teal("█▙")} `,
		dark("▝▀▀▀▀▀▀▀▘"),
	];
}

/**
 * The startup header of a rebranded build: the title beside the logo's second line, the first line of
 * `hints` beside its third, and the remaining hint lines below the logo.
 */
export function appLogoHeader(title: string, hints: string): string {
	const [first, ...rest] = hints.split("\n");
	const [top, upper, lower, base] = szmelcLogoLines();
	const lines = [top, `${upper}  ${title}`, `${lower}  ${first ?? ""}`, base, ...rest];
	return lines.join("\n");
}

/** Text fallback for the logo: "Pi" with the logo's coral and yellow. */
export function piWordmark(): string {
	const mode = theme.getColorMode();
	return `${foregroundAnsi(CORAL, mode)}P${RESET}${foregroundAnsi(YELLOW, mode)}i${RESET}`;
}
