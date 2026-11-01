// A small TOML reader for other harnesses' config files (Codex's config.toml): tables, strings, numbers, booleans, arrays, inline tables.

/** A parsed TOML value. Dates are kept as their source text. */
export type TomlValue = string | number | boolean | TomlValue[] | TomlTable;

/** A parsed TOML table. */
export interface TomlTable {
	[key: string]: TomlValue;
}

/** Parse TOML text; throws with a line number on syntax this reader does not understand. */
export function parseToml(text: string): TomlTable {
	return new TomlReader(text).read();
}

class TomlReader {
	private readonly text: string;
	private pos = 0;
	private readonly root: TomlTable = {};

	constructor(text: string) {
		this.text = text;
	}

	read(): TomlTable {
		let table = this.root;
		while (this.skipBlankLines()) {
			if (this.peek() === "[") {
				const isArray = this.text.startsWith("[[", this.pos);
				this.pos += isArray ? 2 : 1;
				const path = this.readKeyPath();
				this.expect(isArray ? "]]" : "]");
				table = isArray ? this.appendArrayTable(path) : this.ensureTable(this.root, path);
			} else {
				const path = this.readKeyPath();
				this.expect("=");
				const value = this.readValue();
				const parent = this.ensureTable(table, path.slice(0, -1));
				parent[path[path.length - 1]] = value;
			}
			this.endLine();
		}
		return this.root;
	}

	/** Skip whitespace, comments and newlines; false at the end of the text. */
	private skipBlankLines(): boolean {
		while (this.pos < this.text.length) {
			const char = this.text[this.pos];
			if (char === "#") {
				while (this.pos < this.text.length && this.text[this.pos] !== "\n") this.pos++;
			} else if (/\s/.test(char)) {
				this.pos++;
			} else {
				return true;
			}
		}
		return false;
	}

	private skipSpaces(): void {
		while (this.text[this.pos] === " " || this.text[this.pos] === "\t") this.pos++;
	}

	private endLine(): void {
		this.skipSpaces();
		if (this.text[this.pos] === "#") {
			while (this.pos < this.text.length && this.text[this.pos] !== "\n") this.pos++;
		}
		if (this.pos < this.text.length && this.text[this.pos] !== "\n" && this.text[this.pos] !== "\r") {
			this.fail("expected end of line");
		}
	}

	private readKeyPath(): string[] {
		const path: string[] = [];
		do {
			this.skipSpaces();
			path.push(this.readKey());
			this.skipSpaces();
		} while (this.consume("."));
		return path;
	}

	private readKey(): string {
		const char = this.peek();
		if (char === '"' || char === "'") return this.readString();
		const match = /^[A-Za-z0-9_-]+/.exec(this.text.slice(this.pos));
		if (!match) this.fail("expected a key");
		this.pos += match[0].length;
		return match[0];
	}

	private readValue(): TomlValue {
		this.skipSpaces();
		const char = this.peek();
		if (char === '"' || char === "'") return this.readString();
		if (char === "[") return this.readArray();
		if (char === "{") return this.readInlineTable();
		const match = /^[^\s,\]}#]+/.exec(this.text.slice(this.pos));
		if (!match) this.fail("expected a value");
		this.pos += match[0].length;
		const word = match[0];
		if (word === "true" || word === "false") return word === "true";
		const number = Number(word.replace(/_/g, ""));
		// Dates and other bare values this reader does not interpret stay text.
		return Number.isNaN(number) ? word : number;
	}

	private readString(): string {
		const quote = this.peek();
		if (this.text.startsWith(quote.repeat(3), this.pos)) {
			this.fail("multi-line strings are not supported");
		}
		this.pos++;
		let value = "";
		while (this.pos < this.text.length) {
			const char = this.text[this.pos++];
			if (char === quote) return value;
			if (char === "\n") break;
			if (char === "\\" && quote === '"') {
				value += this.readEscape();
			} else {
				value += char;
			}
		}
		return this.fail("unterminated string");
	}

	private readEscape(): string {
		const char = this.text[this.pos++];
		const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", '"': '"', "\\": "\\" };
		if (char in simple) return simple[char];
		if (char === "u" || char === "U") {
			const length = char === "u" ? 4 : 8;
			const code = Number.parseInt(this.text.slice(this.pos, this.pos + length), 16);
			this.pos += length;
			return String.fromCodePoint(code);
		}
		return this.fail(`invalid escape \\${char}`);
	}

	private readArray(): TomlValue[] {
		this.pos++;
		const values: TomlValue[] = [];
		while (true) {
			this.skipBlankLines();
			if (this.consume("]")) return values;
			values.push(this.readValue());
			this.skipBlankLines();
			if (!this.consume(",")) {
				this.skipBlankLines();
				this.expect("]");
				return values;
			}
		}
	}

	private readInlineTable(): TomlTable {
		this.pos++;
		const table: TomlTable = {};
		this.skipSpaces();
		if (this.consume("}")) return table;
		while (true) {
			const path = this.readKeyPath();
			this.expect("=");
			const value = this.readValue();
			const parent = this.ensureTable(table, path.slice(0, -1));
			parent[path[path.length - 1]] = value;
			this.skipSpaces();
			if (this.consume("}")) return table;
			this.expect(",");
		}
	}

	private ensureTable(start: TomlTable, path: string[]): TomlTable {
		let table = start;
		for (const key of path) {
			const existing = table[key];
			if (existing === undefined) {
				const created: TomlTable = {};
				table[key] = created;
				table = created;
			} else if (Array.isArray(existing)) {
				// [[array.of.tables]]: later keys belong to the last element.
				const last = existing[existing.length - 1];
				if (!isTable(last)) this.fail(`"${key}" is not a table`);
				table = last;
			} else if (isTable(existing)) {
				table = existing;
			} else {
				this.fail(`"${key}" is not a table`);
			}
		}
		return table;
	}

	private appendArrayTable(path: string[]): TomlTable {
		const parent = this.ensureTable(this.root, path.slice(0, -1));
		const key = path[path.length - 1];
		const existing = parent[key] ?? [];
		if (!Array.isArray(existing)) this.fail(`"${key}" is not an array of tables`);
		const table: TomlTable = {};
		existing.push(table);
		parent[key] = existing;
		return table;
	}

	private peek(): string {
		return this.text[this.pos] ?? "";
	}

	private consume(token: string): boolean {
		this.skipSpaces();
		if (!this.text.startsWith(token, this.pos)) return false;
		this.pos += token.length;
		return true;
	}

	private expect(token: string): void {
		if (!this.consume(token)) this.fail(`expected "${token}"`);
	}

	private fail(message: string): never {
		const line = this.text.slice(0, this.pos).split("\n").length;
		throw new Error(`TOML line ${line}: ${message}`);
	}
}

function isTable(value: TomlValue | undefined): value is TomlTable {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
