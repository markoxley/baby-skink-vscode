import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { babyStatusText, findProjectForFile, nearestManifestPath, projectEntryPath, scaffoldMainSource } from './extension';


describe('findProjectForFile', () => {
	function fixture(): string {
		return fs.mkdtempSync(path.join(os.tmpdir(), 'baby-skink-vscode-test-'));
	}

	it('resolves the nearest embedded manifest for a nested source file', () => {
		const root = fixture();
		try {
			fs.writeFileSync(path.join(root, 'skink.toml'), '[baby-skink]\nboard = "uno"\n');
			fs.mkdirSync(path.join(root, 'src', 'deep'), { recursive: true });
			const project = findProjectForFile(path.join(root, 'src', 'deep', 'main.skink'));
			assert.strictEqual(project?.root, root);
			assert.strictEqual(project?.board, 'uno');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it('lets a nearer host-only manifest shadow an outer embedded project', () => {
		const root = fixture();
		try {
			fs.writeFileSync(path.join(root, 'skink.toml'), '[baby-skink]\nboard = "uno"\n');
			const host = path.join(root, 'host-tool');
			fs.mkdirSync(host, { recursive: true });
			fs.writeFileSync(path.join(host, 'skink.toml'), '[package]\nname = "host-tool"\n');
			assert.strictEqual(findProjectForFile(path.join(host, 'main.skink')), undefined);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
	it('still reports the nearest host manifest so fallback selection can be suppressed', () => {
		const root = fixture();
		try {
			fs.writeFileSync(path.join(root, 'skink.toml'), '[baby-skink]\nboard = "uno"\n');
			const host = path.join(root, 'host-tool');
			fs.mkdirSync(host, { recursive: true });
			const hostManifest = path.join(host, 'skink.toml');
			fs.writeFileSync(hostManifest, '[package]\nname = "host-tool"\n');
			assert.strictEqual(nearestManifestPath(path.join(host, 'main.skink')), hostManifest);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

});


describe('projectEntryPath', () => {
	it('defaults to main.skink and resolves nested package entries inside the project', () => {
		assert.strictEqual(projectEntryPath('/p', undefined), path.resolve('/p', 'main.skink'));
		assert.strictEqual(projectEntryPath('/p', 'src/app.skink'), path.resolve('/p', 'src/app.skink'));
	});

	it('refuses entry paths outside the project root', () => {
		assert.strictEqual(projectEntryPath('/p', '../outside.skink'), undefined);
		assert.strictEqual(projectEntryPath('/p', '/tmp/outside.skink'), undefined);
	});
});

describe('babyStatusText', () => {
	it('shows board and full configured port', () => {
		assert.strictEqual(
			babyStatusText({ manifestPath: '/p/skink.toml', root: '/p', board: 'uno', port: '/dev/ttyACM0' }),
			'$(chip) Baby-Skink: uno · /dev/ttyACM0',
		);
	});

	it('explicitly reports missing board and port', () => {
		assert.strictEqual(
			babyStatusText({ manifestPath: '/p/skink.toml', root: '/p' }),
			'$(chip) Baby-Skink: no board · no port',
		);
	});
});

describe('scaffoldMainSource', () => {
	it('uses the portable std/io hello program', () => {
		const source = scaffoldMainSource();
		assert.ok(source.includes('import "std/io"'));
		assert.ok(source.includes('io.PrintLine("hello from baby-skink")'));
		assert.ok(!source.includes('mcu/gpio'), 'the template must remain valid for compile-only host projects');
	});
});
