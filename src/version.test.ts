import * as assert from 'assert';
import { cliVersion, compareVersions } from './version';

describe('CLI version helpers', () => {
	it('parses baby-skink version output', () => {
		assert.strictEqual(cliVersion('baby-skink 0.2.0\n'), '0.2.0');
		assert.strictEqual(cliVersion('other'), undefined);
	});

	it('compares semantic versions numerically', () => {
		assert.strictEqual(compareVersions('0.2.0', '0.2.0'), 0);
		assert.strictEqual(compareVersions('0.10.0', '0.2.0'), 1);
		assert.strictEqual(compareVersions('0.1.9', '0.2.0'), -1);
	});
});
