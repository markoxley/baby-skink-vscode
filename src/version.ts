// Minimal semver comparison for enforcing the CLI contract version.
export function compareVersions(a: string, b: string): number {
	const pa = a.split('.').map((x) => Number.parseInt(x, 10) || 0);
	const pb = b.split('.').map((x) => Number.parseInt(x, 10) || 0);
	for (let i = 0; i < 3; i++) {
		const av = pa[i] || 0;
		const bv = pb[i] || 0;
		if (av !== bv) {
			return av < bv ? -1 : 1;
		}
	}
	return 0;
}

export function cliVersion(output: string): string | undefined {
	const match = /^baby-skink\s+([0-9]+\.[0-9]+\.[0-9]+)/m.exec(output.trim());
	return match ? match[1] : undefined;
}
