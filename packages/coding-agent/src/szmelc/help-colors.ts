// Colors for `szmelc-code --help`: the logo on top, then section headers, commands, flags, arguments and
// descriptions each in their own shade, recognized from the layout of the plain help text.
import chalk from "chalk";
import { APP_NAME, VERSION } from "../config.ts";
import { stripAnsi } from "../utils/ansi.ts";

const teal = chalk.hex("#2a7a7a");
const tealLight = chalk.hex("#4fb8b3");
const tealPale = chalk.hex("#93d6d0");
const tealDark = chalk.hex("#1c5454");
const amber = chalk.hex("#e6c87a");
const sky = chalk.hex("#8fb0e8");
const quoted = chalk.hex("#8fd19e");

/**
 * Color the help text line by line. Without color support (pipe, NO_COLOR) chalk emits nothing, so the
 * text comes back plain and without the logo.
 */
export function colorizeHelp(text: string): string {
	const [title = "", ...rest] = stripAnsi(text).split("\n");
	const body = rest.map(colorizeLine);
	if (chalk.level === 0) return [title, ...body].join("\n");
	return [...helpLogo(title), ...body].join("\n");
}

function helpLogo(title: string): string[] {
	const tagline = title.replace(new RegExp(`^${APP_NAME}\\s*-\\s*`), "");
	return [
		`   ${teal("▟█▙")}`,
		`  ${teal("▟█")}${tealPale("▀")}${teal("█▙")}    ${teal.bold(APP_NAME)} ${chalk.dim(`v${VERSION}`)}`,
		` ${teal("▟█")}${tealPale("▞▀▚")}${teal("█▙")}   ${chalk.dim(tagline)}`,
		tealDark("▝▀▀▀▀▀▀▀▘"),
	];
}

// A two-column entry: indented name, then two or more spaces or " - ", then the description.
const ENTRY = /^( {2})(\S.*?)( {2,}- | {2,}| - )(.*)$/;
// A description continued on its own line, aligned with the description column.
const CONTINUATION = /^ {10,}\S/;

function colorizeLine(line: string): string {
	if (/^[A-Z][A-Za-z -]*:$/.test(line)) return tealLight.bold(line);
	const comment = /^(\s+)(# .*)$/.exec(line);
	if (comment) return `${comment[1]}${chalk.dim.italic(comment[2])}`;
	if (line.startsWith(`  ${APP_NAME} `) && !/ {2,}\S/.test(line.trimEnd().slice(2))) {
		return `  ${colorizeCommand(line.slice(2))}`;
	}
	const entry = ENTRY.exec(line);
	if (entry) {
		const [, indent, name, separator, description] = entry;
		return `${indent}${colorizeNames(name)}${chalk.dim(separator)}${colorizeDescription(description)}`;
	}
	if (CONTINUATION.test(line)) return colorizeDescription(line);
	return line.trim() === "" ? line : chalk.dim(line);
}

/** An example command: program name, flags, quoted arguments and plain words. */
function colorizeCommand(command: string): string {
	return command
		.split(/("[^"]*"|'[^']*'|\s+)/)
		.map((token) => {
			if (token === APP_NAME) return teal.bold(token);
			if (/^["']/.test(token)) return quoted(token);
			if (token.startsWith("-")) return tealLight(token);
			return token;
		})
		.join("");
}

/** The name column: flags, `<arguments>`, `[optional]` parts, environment variables and subcommands. */
function colorizeNames(names: string): string {
	return names
		.split(/(\s+|,)/)
		.map((token) => {
			if (token === "" || /^(\s+|,)$/.test(token)) return chalk.dim(token);
			if (token === APP_NAME) return teal.bold(token);
			if (token.startsWith("-")) return tealLight.bold(token);
			if (/^[<[]/.test(token) || /[>\]]$/.test(token)) return amber(token);
			if (/^[A-Z][A-Z0-9_]+$/.test(token)) return sky(token);
			return chalk.bold(token);
		})
		.join("");
}

/** A description: flags and quoted values stand out, parentheticals step back. */
function colorizeDescription(description: string): string {
	return description
		.split(/(\([^)]*\)|"[^"]*"|(?<![\w-])--?[a-z][\w-]*)/)
		.map((part) => {
			if (part.startsWith("(")) return chalk.dim(part);
			if (part.startsWith('"')) return quoted(part);
			if (/^--?[a-z]/.test(part)) return tealLight(part);
			return part;
		})
		.join("");
}
