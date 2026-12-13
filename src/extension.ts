import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BabyProjectManifest, parseBabyManifest, upsertBabyKey } from './manifest';
import { cliVersion, compareVersions } from './version';

const MINIMUM_CLI_VERSION = '0.2.0';

interface CliResult {
	code: number;
	stdout: string;
	stderr: string;
}

interface SkinkLanguageApi {
	setBabySkinkConfiguration(config: { path: string; moduleHome?: string } | undefined): Promise<boolean>;
	isLanguageServerRunning(): boolean;
}

let output: vscode.OutputChannel;
let status: vscode.StatusBarItem;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	output = vscode.window.createOutputChannel('Baby-Skink');
	status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
	status.command = 'baby-skink.configure';
	context.subscriptions.push(output, status);

	context.subscriptions.push(
		vscode.commands.registerCommand('baby-skink.newProject', () => newProject()),
		vscode.commands.registerCommand('baby-skink.selectBoard', () => selectBoard()),
		vscode.commands.registerCommand('baby-skink.selectPort', () => selectPort()),
		vscode.commands.registerCommand('baby-skink.configure', () => configureProject()),
		vscode.commands.registerCommand('baby-skink.build', () => buildFirmware()),
		vscode.commands.registerCommand('baby-skink.flash', () => flashFirmware()),
		vscode.commands.registerCommand('baby-skink.monitor', () => openMonitor()),
		vscode.window.onDidChangeActiveTextEditor(() => refreshStatus()),
		vscode.workspace.onDidSaveTextDocument((doc) => {
			if (path.basename(doc.uri.fsPath) === 'skink.toml') {
				refreshStatus();
			}
		}),
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration('baby-skink.cliPath')) {
				void configureLanguageServer();
			}
			if (event.affectsConfiguration('baby-skink.showHostStatus')) {
				refreshStatus();
			}
		}),
	);

	const manifestWatcher = vscode.workspace.createFileSystemWatcher('**/skink.toml');
	context.subscriptions.push(
		manifestWatcher,
		manifestWatcher.onDidCreate(() => refreshStatus()),
		manifestWatcher.onDidChange(() => refreshStatus()),
		manifestWatcher.onDidDelete(() => refreshStatus()),
	);

	await configureLanguageServer();
	refreshStatus();
}

export function deactivate(): void {
	// The status item and output channel are extension subscriptions.
}

async function configureLanguageServer(): Promise<void> {
	const cli = resolveBabySkinkCli();
	if (!cli) {
		return;
	}
	// Do not configure the LSP with a pre-0.2 CLI: it lacks the project
	// contract and would silently produce host-mode embedded diagnostics.
	if (!(await cliMeetsMinimum(cli))) {
		output.appendLine(`baby-skink: ${cli} is missing or older than ${MINIMUM_CLI_VERSION}; language-server integration disabled`);
		vscode.window.showWarningMessage(`Baby-Skink language support requires baby-skink ${MINIMUM_CLI_VERSION}+; the CLI at ${cli} is unavailable or too old.`);
		return;
	}
	const extension = vscode.extensions.getExtension('skink-lang.skink-lang');
	if (!extension) {
		vscode.window.showWarningMessage('Baby-Skink requires the skink-lang.skink-lang extension for language support.');
		return;
	}
	const api = await extension.activate() as SkinkLanguageApi | undefined;
	if (!api || typeof api.setBabySkinkConfiguration !== 'function') {
		vscode.window.showWarningMessage('The installed Skink extension does not expose the Baby-Skink language-server API. Update skink-lang to the local 0.6.3+ build.');
		return;
	}
	const configured = await api.setBabySkinkConfiguration({ path: cli });
	if (!configured) {
		output.appendLine('baby-skink: language server configuration was stored, but skink-lsp is not currently running');
	}
}

function resolveBabySkinkCli(): string | undefined {
	const configured = vscode.workspace.getConfiguration('baby-skink').get<string>('cliPath', '').trim();
	if (configured) {
		const resolved = resolveExecutable(configured);
		if (resolved) {
			return resolved;
		}
	}
	for (const candidate of candidateCliPaths()) {
		if (fs.existsSync(candidate) && isExecutable(candidate)) {
			return candidate;
		}
	}
	return undefined;
}

function resolveExecutable(command: string): string | undefined {
	if (command.includes('/') && fs.existsSync(command) && isExecutable(command)) {
		return path.resolve(command);
	}
	for (const dir of (process.env.PATH || '').split(path.delimiter)) {
		const candidate = path.join(dir, command);
		if (fs.existsSync(candidate) && isExecutable(candidate)) {
			return candidate;
		}
	}
	return undefined;
}

function candidateCliPaths(): string[] {
	const exe = os.platform() === 'win32' ? 'baby-skink.exe' : 'baby-skink';
	const candidates: string[] = [];
	for (const dir of (process.env.PATH || '').split(path.delimiter)) {
		candidates.push(path.join(dir, exe));
	}
	candidates.push(
		path.resolve(__dirname, '..', '..', '..', '..', 'baby-skink', exe),
		path.join(os.homedir(), '.local', 'bin', exe),
		path.join('/usr/local/bin', exe),
		path.join('/usr/bin', exe),
	);
	return candidates;
}

function isExecutable(file: string): boolean {
	try {
		fs.accessSync(file, fs.constants.X_OK);
		return true;
	} catch (_) {
		return false;
	}
}

function runProcess(command: string, args: string[], cwd: string): Promise<CliResult> {
	return new Promise((resolve, reject) => {
		const child = cp.spawn(command, args, { cwd });
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', (data: Buffer) => {
			const text = data.toString();
			stdout += text;
			output.append(text);
		});
		child.stderr.on('data', (data: Buffer) => {
			const text = data.toString();
			stderr += text;
			output.append(text);
		});
		child.on('error', reject);
		child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
	});
}

function runCapture(command: string, args: string[], cwd?: string): Promise<CliResult> {
	return new Promise((resolve, reject) => {
		const child = cp.spawn(command, args, { cwd });
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', (data: Buffer) => { stdout += data.toString(); });
		child.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });
		child.on('error', reject);
		child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
	});
}

async function cliMeetsMinimum(cli: string): Promise<boolean> {
	try {
		const result = await runCapture(cli, ['--version']);
		const version = cliVersion(result.stdout);
		return result.code === 0 && version !== undefined && compareVersions(version, MINIMUM_CLI_VERSION) >= 0;
	} catch (_) {
		return false;
	}
}

async function requireCli(): Promise<string | undefined> {
	const cli = resolveBabySkinkCli();
	if (!cli) {
		vscode.window.showErrorMessage('Could not find the baby-skink CLI. Install baby-skink 0.2.0+ or set baby-skink.cliPath.');
		return undefined;
	}
	try {
		const result = await runCapture(cli, ['--version']);
		const version = cliVersion(result.stdout);
		if (result.code !== 0 || !version) {
			vscode.window.showErrorMessage(`The baby-skink CLI at ${cli} did not report a valid version.`);
			return undefined;
		}
		if (compareVersions(version, MINIMUM_CLI_VERSION) < 0) {
			vscode.window.showErrorMessage(`Baby-Skink extension requires baby-skink ${MINIMUM_CLI_VERSION}+; found ${version}.`);
			return undefined;
		}
		return cli;
	} catch (error) {
		vscode.window.showErrorMessage(`Could not execute baby-skink: ${errorMessage(error)}`);
		return undefined;
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function findProjectForFile(filePath: string): BabyProjectManifest | undefined {
	let dir = path.dirname(filePath);
	for (;;) {
		const manifestPath = path.join(dir, 'skink.toml');
		if (fs.existsSync(manifestPath)) {
			try {
				return parseBabyManifest(fs.readFileSync(manifestPath, 'utf8'), manifestPath, dir);
			} catch (_) {
				return undefined;
			}
		}
		const parent = path.dirname(dir);
		if (parent === dir) {
			return undefined;
		}
		dir = parent;
	}
}

function activeProject(): BabyProjectManifest | undefined {
	const editor = vscode.window.activeTextEditor;
	if (editor && editor.document.uri.scheme === 'file' && editor.document.languageId.toLowerCase() === 'skink') {
		const project = findProjectForFile(editor.document.uri.fsPath);
		if (project) {
			return project;
		}
	}
	for (const folder of vscode.workspace.workspaceFolders || []) {
		const project = findProjectForFile(path.join(folder.uri.fsPath, 'main.skink'));
		if (project) {
			return project;
		}
	}
	return undefined;
}

function refreshStatus(): void {
	const project = activeProject();
	if (!project) {
		const showHost = vscode.workspace.getConfiguration('baby-skink').get<boolean>('showHostStatus', false);
		if (showHost) {
			status.text = '$(symbol-namespace) Skink';
			status.tooltip = 'Host Skink project (no [baby-skink] section)';
			status.show();
		} else {
			status.hide();
		}
		return;
	}
	const board = project.board || 'no board';
	const port = project.port ? ` · ${project.port}` : '';
	status.text = `$(chip) Baby-Skink: ${board}${port}`;
	status.tooltip = `${project.manifestPath}\nClick to configure board and port`;
	status.show();
}

async function requireProject(): Promise<BabyProjectManifest | undefined> {
	const project = activeProject();
	if (project) {
		return project;
	}
	const choice = await vscode.window.showWarningMessage(
		'No Baby-Skink project was found. A project is a folder whose skink.toml contains a [baby-skink] section.',
		'New Baby-Skink Project',
	);
	if (choice) {
		await newProject();
	}
	return activeProject();
}

async function pickWorkspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
	const folders = vscode.workspace.workspaceFolders || [];
	if (folders.length === 0) {
		vscode.window.showErrorMessage('Open a workspace folder before creating a Baby-Skink project.');
		return undefined;
	}
	if (folders.length === 1) {
		return folders[0];
	}
	const picked = await vscode.window.showQuickPick(
		folders.map((folder) => ({ label: folder.name, description: folder.uri.fsPath, folder })),
		{ placeHolder: 'Select the workspace folder for the Baby-Skink project' },
	);
	return picked?.folder;
}

async function listBoards(cli: string): Promise<string[]> {
	const result = await runCapture(cli, ['--list-boards']);
	if (result.code !== 0) {
		throw new Error((result.stderr || result.stdout).trim() || 'baby-skink --list-boards failed');
	}
	return result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

async function boardInfo(cli: string, board: string): Promise<Map<string, string>> {
	const result = await runCapture(cli, ['--board-info', board]);
	const info = new Map<string, string>();
	if (result.code !== 0) {
		return info;
	}
	for (const line of result.stdout.split(/\r?\n/)) {
		const sep = line.indexOf(':');
		if (sep > 0) {
			info.set(line.slice(0, sep).trim(), line.slice(sep + 1).trim());
		}
	}
	return info;
}

async function pickBoard(cli: string): Promise<string | undefined> {
	let boards: string[];
	try {
		boards = await listBoards(cli);
	} catch (error) {
		vscode.window.showErrorMessage(errorMessage(error));
		return undefined;
	}
	if (boards.length === 0) {
		vscode.window.showErrorMessage('baby-skink reported no boards.');
		return undefined;
	}
	const items = await Promise.all(boards.map(async (board) => {
		const info = await boardInfo(cli, board);
		const vendor = info.get('vendor') || info.get('family') || '';
		const mcu = info.get('mcu') || '';
		const flash = info.get('flash_tool') ? `flash: ${info.get('flash_tool')}` : 'not flashable';
		return {
			label: board,
			description: [vendor, mcu].filter(Boolean).join(' · '),
			detail: `${flash}${info.get('cpu_hz') ? ` · ${info.get('cpu_hz')} Hz` : ''}`,
		};
	}));
	const picked = await vscode.window.showQuickPick(items, {
		placeHolder: 'Select the Baby-Skink board',
		matchOnDescription: true,
		matchOnDetail: true,
	});
	return picked?.label;
}

async function writeBabyKey(project: BabyProjectManifest, key: 'board' | 'port' | 'baud', value: string | number): Promise<void> {
	const text = fs.existsSync(project.manifestPath) ? fs.readFileSync(project.manifestPath, 'utf8') : '';
	fs.writeFileSync(project.manifestPath, upsertBabyKey(text, key, value));
	refreshStatus();
}

async function selectBoard(): Promise<void> {
	const project = await requireProject();
	const cli = await requireCli();
	if (!project || !cli) {
		return;
	}
	const board = await pickBoard(cli);
	if (!board) {
		return;
	}
	await writeBabyKey(project, 'board', board);
	vscode.window.showInformationMessage(`Baby-Skink board set to ${board}.`);
}

async function selectPort(): Promise<void> {
	const project = await requireProject();
	const cli = await requireCli();
	if (!project || !cli) {
		return;
	}
	const result = await runCapture(cli, ['--list-ports']);
	if (result.code !== 0) {
		vscode.window.showErrorMessage((result.stderr || result.stdout).trim() || 'baby-skink --list-ports failed');
		return;
	}
	const ports = result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	if (ports.length === 0) {
		vscode.window.showInformationMessage('No serial ports were detected.');
		return;
	}
	const picked = await vscode.window.showQuickPick(ports, { placeHolder: 'Select the serial port' });
	if (!picked) {
		return;
	}
	await writeBabyKey(project, 'port', picked);
	vscode.window.showInformationMessage(`Baby-Skink serial port set to ${picked}.`);
}

async function configureProject(): Promise<void> {
	const project = await requireProject();
	if (!project) {
		return;
	}
	const picked = await vscode.window.showQuickPick([
		{ label: '$(circuit-board) Select Board', action: 'board', description: project.board || 'not set' },
		{ label: '$(plug) Select Serial Port', action: 'port', description: project.port || 'not set' },
		{ label: '$(package) Build Firmware', action: 'build' },
		{ label: '$(zap) Flash Firmware', action: 'flash' },
		{ label: '$(terminal) Open Serial Monitor', action: 'monitor' },
	], { placeHolder: `Configure ${project.root}` });
	if (!picked) {
		return;
	}
	if (picked.action === 'board') {
		await selectBoard();
	} else if (picked.action === 'port') {
		await selectPort();
	} else if (picked.action === 'build') {
		await buildFirmware();
	} else if (picked.action === 'flash') {
		await flashFirmware();
	} else if (picked.action === 'monitor') {
		await openMonitor();
	}
}

async function buildFirmware(): Promise<boolean> {
	const project = await requireProject();
	const cli = await requireCli();
	if (!project || !cli) {
		return false;
	}
	output.clear();
	output.show(true);
	output.appendLine(`$ baby-skink   # cwd: ${project.root}`);
	const result = await runProcess(cli, [], project.root);
	if (result.code === 0) {
		vscode.window.showInformationMessage('Baby-Skink firmware build succeeded.');
		return true;
	}
	vscode.window.showErrorMessage(`Baby-Skink build failed with status ${result.code}. See the Baby-Skink output.`);
	return false;
}

async function flashFirmware(): Promise<void> {
	const project = await requireProject();
	const cli = await requireCli();
	if (!project || !cli) {
		return;
	}
	if (!project.port) {
		const choice = await vscode.window.showWarningMessage('No serial port is configured in skink.toml.', 'Select Port');
		if (choice) {
			await selectPort();
		}
		return;
	}
	output.clear();
	output.show(true);
	output.appendLine(`$ baby-skink --flash   # cwd: ${project.root}`);
	const result = await runProcess(cli, ['--flash'], project.root);
	if (result.code === 0) {
		vscode.window.showInformationMessage(`Baby-Skink firmware flashed to ${project.port}.`);
	} else {
		vscode.window.showErrorMessage(`Baby-Skink flash failed with status ${result.code}. See the Baby-Skink output.`);
	}
}

async function openMonitor(): Promise<void> {
	const project = await requireProject();
	const cli = await requireCli();
	if (!project || !cli) {
		return;
	}
	if (!project.port) {
		const choice = await vscode.window.showWarningMessage('No serial port is configured in skink.toml.', 'Select Port');
		if (choice) {
			await selectPort();
		}
		return;
	}
	const terminal = vscode.window.createTerminal({
		name: `Baby-Skink Monitor (${project.port})`,
		cwd: project.root,
	});
	terminal.show();
	terminal.sendText(`${shellQuote(cli)} --monitor`);
}

function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

async function newProject(): Promise<void> {
	const folder = await pickWorkspaceFolder();
	const cli = await requireCli();
	if (!folder || !cli) {
		return;
	}
	const board = await pickBoard(cli);
	if (!board) {
		return;
	}
	const root = folder.uri.fsPath;
	const manifestPath = path.join(root, 'skink.toml');
	let text = '';
	if (fs.existsSync(manifestPath)) {
		text = fs.readFileSync(manifestPath, 'utf8');
	} else {
		const safeName = path.basename(root).replace(/[^A-Za-z0-9_-]/g, '-') || 'baby-skink-project';
		text = `[package]\nname = "${safeName}"\n`;
	}
	fs.writeFileSync(manifestPath, upsertBabyKey(text, 'board', board));

	const mainPath = path.join(root, 'main.skink');
	if (!fs.existsSync(mainPath)) {
		fs.writeFileSync(mainPath, `module main\n\nimport "mcu/gpio"\nimport "mcu/timer"\n\n// Blink the onboard LED once per second. Pin 13 is correct for the\n// classic Arduino AVR boards; adjust it for other board families.\nfn main() -> int {\n    gpio.Mode(13, gpio.PIN_OUTPUT)\n    for {\n        gpio.Write(13, gpio.HIGH)\n        timer.DelayMs(500)\n        gpio.Write(13, gpio.LOW)\n        timer.DelayMs(500)\n    }\n    return 0\n}\n`);
	}
	refreshStatus();
	const doc = await vscode.workspace.openTextDocument(mainPath);
	await vscode.window.showTextDocument(doc);
	vscode.window.showInformationMessage(`Baby-Skink project initialized for ${board}.`);
}
