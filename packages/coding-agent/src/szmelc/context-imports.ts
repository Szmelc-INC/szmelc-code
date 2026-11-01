// Claude Code style `@path` imports in context files: each imported file loads as one more context file after its importer.
import { readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { canonicalizePath, isPathWithin, resolvePath } from "../utils/paths.ts";
import { stripBom } from "../utils/text.ts";

/** A loaded context file. */
export interface ContextFile {
	path: string;
	content: string;
}

/**
 * Return the files with everything they import inserted after each importer, up to five hops.
 * `allowedRoot` confines imports (after resolving symlinks) to one directory tree; undefined allows any path.
 * Paths in `seen` are skipped, and every loaded path is added to it.
 */
export function expandContextImports(
	files: ContextFile[],
	allowedRoot: (file: ContextFile) => string | undefined,
	seen: Set<string>,
): ContextFile[] {
	const result: ContextFile[] = [];
	for (const file of files) {
		result.push(file);
		const root = allowedRoot(file);
		collectImports(file, 1, root === undefined ? undefined : canonicalizePath(root), seen, result);
	}
	return result;
}

// Claude Code documents a limit of five hops for nested imports.
const MAX_IMPORT_DEPTH = 5;

function collectImports(
	file: ContextFile,
	depth: number,
	root: string | undefined,
	seen: Set<string>,
	result: ContextFile[],
): void {
	if (depth > MAX_IMPORT_DEPTH) return;
	for (const reference of findImportReferences(file.content)) {
		const path = resolvePath(reference, dirname(file.path));
		if (seen.has(path)) continue;
		// A project file must not pull files from outside its repository (for example ~/.ssh) into the prompt.
		if (root !== undefined && !isPathWithin(root, canonicalizePath(path))) continue;
		const imported = readImportedFile(path);
		if (!imported) continue;
		seen.add(path);
		result.push(imported);
		collectImports(imported, depth + 1, root, seen, result);
	}
}

// Code blocks and code spans are not scanned, as in Claude Code.
const CODE_PATTERN = /```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/g;
// "@" must start a line or follow whitespace, so e-mail addresses never match.
const IMPORT_PATTERN = /(?:^|\s)@([^\s`'"<>()[\]{}]+)/g;

/** The `@path` references in a context file, outside code blocks and code spans. */
export function findImportReferences(content: string): string[] {
	const text = content.replace(CODE_PATTERN, " ");
	// Sentence punctuation after a reference ("see @docs/rules.md.") is not part of the path.
	return [...text.matchAll(IMPORT_PATTERN)].map((match) => match[1].replace(/[.,;:!?]+$/, ""));
}

function readImportedFile(path: string): ContextFile | undefined {
	try {
		if (!statSync(path).isFile()) return undefined;
		return { path, content: stripBom(readFileSync(path, "utf-8")) };
	} catch {
		// Mentions such as "@alice" resolve to files that do not exist.
		return undefined;
	}
}
