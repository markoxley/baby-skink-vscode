// Manifest parsing and editing helpers for the subset of skink.toml used by
// the extension. The compiler remains the authoritative parser; these
// helpers exist only for status display and for editing board/port/baud.

export interface BabyProjectManifest {
	manifestPath: string;
	root: string;
	board?: string;
	port?: string;
	baud?: number;
	entry?: string;
}

interface SectionRange {
	start: number;
	end: number;
}

function sectionRange(lines: string[], section: string): SectionRange | undefined {
	let start = -1;
	for (let i = 0; i < lines.length; i++) {
		const trimmed = stripComment(lines[i]).trim();
		if (!trimmed.startsWith('[')) {
			continue;
		}
		if (trimmed === `[${section}]`) {
			start = i;
			continue;
		}
		if (start >= 0) {
			return { start, end: i };
		}
	}
	return start >= 0 ? { start, end: lines.length } : undefined;
}

function stripComment(line: string): string {
	let quoted = false;
	let escaped = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (escaped) {
			escaped = false;
			continue;
		}
		if (c === '\\' && quoted) {
			escaped = true;
			continue;
		}
		if (c === '"') {
			quoted = !quoted;
			continue;
		}
		if (c === '#' && !quoted) {
			return line.slice(0, i);
		}
	}
	return line;
}

function parseStringValue(line: string): string | undefined {
	const eq = line.indexOf('=');
	if (eq < 0) {
		return undefined;
	}
	const raw = stripComment(line.slice(eq + 1)).trim();
	const match = /^"((?:\\.|[^"\\])*)"/.exec(raw);
	if (!match) {
		return undefined;
	}
	return match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

function parseIntegerValue(line: string): number | undefined {
	const eq = line.indexOf('=');
	if (eq < 0) {
		return undefined;
	}
	const raw = stripComment(line.slice(eq + 1)).trim();
	if (!/^[0-9]+/.test(raw)) {
		return undefined;
	}
	return Number.parseInt(raw, 10);
}

function keyLine(lines: string[], range: SectionRange, key: string): number {
	const pattern = new RegExp(`^\\s*${key}\\s*=`);
	for (let i = range.start + 1; i < range.end; i++) {
		if (pattern.test(stripComment(lines[i]))) {
			return i;
		}
	}
	return -1;
}

export function parseBabyManifest(text: string, manifestPath: string, root: string): BabyProjectManifest | undefined {
	const lines = text.split(/\r?\n/);
	const range = sectionRange(lines, 'baby-skink');
	if (!range) {
		return undefined;
	}
	const project: BabyProjectManifest = { manifestPath, root };
	const packageRange = sectionRange(lines, 'package');
	if (packageRange) {
		const entryLine = keyLine(lines, packageRange, 'entry');
		if (entryLine >= 0) {
			project.entry = parseStringValue(lines[entryLine]);
		}
	}
	for (let i = range.start + 1; i < range.end; i++) {
		const line = lines[i];
		if (/^\s*board\s*=/.test(stripComment(line))) {
			project.board = parseStringValue(line);
		} else if (/^\s*port\s*=/.test(stripComment(line))) {
			project.port = parseStringValue(line);
		} else if (/^\s*baud\s*=/.test(stripComment(line))) {
			project.baud = parseIntegerValue(line);
		}
	}
	return project;
}

export function hasBabySection(text: string): boolean {
	return sectionRange(text.split(/\r?\n/), 'baby-skink') !== undefined;
}

function quoteTomlString(value: string): string {
	return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function upsertBabyKey(text: string, key: 'board' | 'port' | 'baud', value: string | number): string {
	const lines = text.split(/\r?\n/);
	const rendered = typeof value === 'number' ? String(value) : quoteTomlString(value);
	let range = sectionRange(lines, 'baby-skink');
	if (!range) {
		if (lines.length > 0 && lines[lines.length - 1] === '') {
			lines.pop();
		}
		if (lines.length > 0) {
			lines.push('');
		}
		lines.push('[baby-skink]', `${key} = ${rendered}`);
		return lines.join('\n') + '\n';
	}

	const existing = keyLine(lines, range, key);
	if (existing >= 0) {
		const indent = /^\s*/.exec(lines[existing])?.[0] || '';
		lines[existing] = `${indent}${key} = ${rendered}`;
		return lines.join('\n');
	}

	// Insert just before the next section header, dropping trailing blank
	// lines inside this section so the new key remains visibly grouped.
	let insertAt = range.end;
	while (insertAt > range.start + 1 && lines[insertAt - 1].trim() === '') {
		insertAt--;
	}
	lines.splice(insertAt, 0, `${key} = ${rendered}`);
	return lines.join('\n');
}
