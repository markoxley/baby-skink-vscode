import * as assert from 'assert';
import { hasBabySection, parseBabyManifest, upsertBabyKey } from './manifest';

describe('baby-skink manifest helpers', () => {
	it('parses embedded keys and the generic package entry', () => {
		const parsed = parseBabyManifest('[package]\nname="x"\nentry = "src/app.skink"\n\n[baby-skink]\nboard = "arduino/uno" # uno\nport = "/dev/ttyACM0"\nbaud = 57600\n', '/x/skink.toml', '/x');
		assert.deepStrictEqual(parsed, {
			manifestPath: '/x/skink.toml',
			root: '/x',
			board: 'arduino/uno',
			port: '/dev/ttyACM0',
			baud: 57600,
			entry: 'src/app.skink',
		});
	});

	it('does not treat other sections as project markers', () => {
		assert.strictEqual(hasBabySection('[package]\nname="x"\n'), false);
		assert.strictEqual(hasBabySection('[baby-skink]\nboard="uno"\n'), true);
	});

	it('updates an existing key without disturbing the rest of the section', () => {
		const input = '[baby-skink]\nboard = "old"\n# keep\nport = "/dev/null"\n\n[other]\nx = 1\n';
		const output = upsertBabyKey(input, 'board', 'arduino/nano');
		assert.ok(output.includes('board = "arduino/nano"'));
		assert.ok(output.includes('# keep\nport = "/dev/null"'));
		assert.ok(output.includes('\n[other]'));
	});

	it('inserts a missing key inside an existing baby-skink section', () => {
		const output = upsertBabyKey('[baby-skink]\nboard = "uno"\n\n[other]\nx=1\n', 'port', '/dev/ttyUSB0');
		assert.ok(output.indexOf('port = "/dev/ttyUSB0"') < output.indexOf('[other]'));
	});

	it('creates the section when the manifest has none', () => {
		const output = upsertBabyKey('[package]\nname="x"\n', 'board', 'arduino/uno');
		assert.ok(output.endsWith('[baby-skink]\nboard = "arduino/uno"\n'));
	});

	it('does not mistake a quoted hash for a comment', () => {
		const parsed = parseBabyManifest('[baby-skink]\nboard = "uno#fast" # real comment\n', '/x/skink.toml', '/x');
		assert.strictEqual(parsed?.board, 'uno#fast');
	});

	it('preserves unrelated dependency sections and inline tables exactly', () => {
		const input = '[package]\nname = "x"\n\n[baby-skink]\nboard = "uno"\n\n[dependencies]\nmod = { path = "../lib", version = "1.0#0" } # keep\n';
		const output = upsertBabyKey(input, 'port', '/dev/ttyACM0');
		assert.ok(output.includes('mod = { path = "../lib", version = "1.0#0" } # keep'));
		assert.ok(output.indexOf('port = "/dev/ttyACM0"') < output.indexOf('[dependencies]'));
	});

	it('escapes TOML strings it writes', () => {
		const output = upsertBabyKey('', 'port', 'odd\\path"quote');
		assert.ok(output.includes('port = "odd\\\\path\\"quote"'));
	});
});
