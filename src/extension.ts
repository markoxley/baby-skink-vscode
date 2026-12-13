import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BabyProjectManifest, parseBabyManifest, upsertBabyKey } from './manifest';
import { cliVersion, compareVersions } from './version';

const MINIMUM_CLI_VERSION = '0.2.0';
const MINIMUM_LSP_VERSION = '0.2.123';

interface CliResult {
	code: number;
	stdout: string;
	stderr: string;
}

interface SkinkLanguageApi {
	setBabySkinkConfiguration(config: { path: string; moduleHome?: string } | undefined): Promise<boolean>;
	isLanguageServerRunning(): boolean;
	getLanguageServerVersion?(): string | undefined;
}

let output: vscode.OutputChannel;
let status: vscode.StatusBarItem;
let workspaceProjects: BabyProjectManifest[] = [];
let languageServerWarningShown = false;
const buildsInProgress = new Set<string>();
const monitorTerminals = new Map<string, vscode.Terminal>();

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
				void refreshWorkspaceProjects().then(refreshStatus);
			}
		}),
		vscode.window.onDidCloseTerminal((terminal) => {
			for (const [key, monitor] of monitorTerminals) {
				if (monitor === terminal) {
					monitorTerminals.delete(key);
				}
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
		manifestWatcher.onDidCreate(() => void refreshWorkspaceProjects().then(refreshStatus)),
		manifestWatcher.onDidChange(() => void refreshWorkspaceProjects().then(refreshStatus)),
		manifestWatcher.onDidDelete(() => void refreshWorkspaceProjects().then(refreshStatus)),
	);

	await configureLanguageServer();
	await refreshWorkspaceProjects();
	refreshStatus();
}

export function deactivate(): void {
	// The status item and output channel are extension subscriptions.
}

async function configureLanguageServer(): Promise<void> {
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

	const cli = resolveBabySkinkCli();
	if (!cli) {
		await api.setBabySkinkConfiguration(undefined);
		output.appendLine('baby-skink: CLI not found; language-server integration disabled');
		return;
	}
	// Do not configure the LSP with a pre-0.2 CLI: it lacks the project
	// contract and would silently produce host-mode embedded diagnostics.
	if (!(await cliMeetsMinimum(cli))) {
		await api.setBabySkinkConfiguration(undefined);
		output.appendLine(`baby-skink: ${cli} is missing or older than ${MINIMUM_CLI_VERSION}; language-server integration disabled`);
		vscode.window.showWarningMessage(`Baby-Skink language support requires baby-skink ${MINIMUM_CLI_VERSION}+; the CLI at ${cli} is unavailable or too old.`);
		return;
	}
	const configured = await api.setBabySkinkConfiguration({ path: cli });
	if (!configured) {
		output.appendLine('baby-skink: language server configuration was stored, but skink-lsp is not currently running');
	}
	const serverVersion = typeof api.getLanguageServerVersion === 'function' ? api.getLanguageServerVersion() : undefined;
	if (!languageServerWarningShown && (!serverVersion || compareVersions(serverVersion, MINIMUM_LSP_VERSION) < 0)) {
		languageServerWarningShown = true;
		const found = serverVersion ? `found ${serverVersion}` : 'the server version is unavailable';
		output.appendLine(`baby-skink: project-aware language support requires skink-lsp ${MINIMUM_LSP_VERSION}+; ${found}`);
		vscode.window.showWarningMessage(`Baby-Skink project-aware completion and diagnostics require skink-lsp ${MINIMUM_LSP_VERSION}+; ${found}. Build, flash, and monitor commands still work.`);
	}
}

// refreshWorkspaceProjects conservatively enumerates manifests in the open
// workspace. The cap keeps very large repositories responsive; nearest-
// manifest resolution for the active editor is still exact and independent.
async function refreshWorkspaceProjects(): Promise<void> {
	const uris = await vscode.workspace.findFiles(
		'**/skink.toml',
		'**/{.git,node_modules,.baby-skink,out,dist}/**',
		100,
	);
	const projects: BabyProjectManifest[] = [];
	for (const uri of uris) {
		const project = parseManifestFile(uri.fsPath);
		if (project) {
			projects.push(project);
		}
	}
	workspaceProjects = projects;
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

function parseManifestFile(manifestPath: string): BabyProjectManifest | undefined {
	try {
		return parseBabyManifest(fs.readFileSync(manifestPath, 'utf8'), manifestPath, path.dirname(manifestPath));
	} catch (_) {
		return undefined;
	}
}

export function nearestManifestPath(filePath: string): string | undefined {
	let dir = path.dirname(filePath);
	for (;;) {
		const manifestPath = path.join(dir, 'skink.toml');
		if (fs.existsSync(manifestPath)) {
			return manifestPath;
		}
		const parent = path.dirname(dir);
		if (parent === dir) {
			return undefined;
		}
		dir = parent;
	}
}

export function findProjectForFile(filePath: string): BabyProjectManifest | undefined {
	const manifestPath = nearestManifestPath(filePath);
	return manifestPath ? parseManifestFile(manifestPath) : undefined;
}

function activeProject(): BabyProjectManifest | undefined {
	const editor = vscode.window.activeTextEditor;
	if (editor && editor.document.uri.scheme === 'file' && editor.document.languageId.toLowerCase() === 'skink') {
		const manifestPath = nearestManifestPath(editor.document.uri.fsPath);
		if (manifestPath) {
			// A nearest host-only manifest is an explicit project boundary. It
			// must not fall back to an outer or workspace-wide Baby-Skink project.
			return parseManifestFile(manifestPath);
		}
	}
	if (workspaceProjects.length === 1) {
		return workspaceProjects[0];
	}
	return undefined;
}

export function babyStatusText(project: BabyProjectManifest): string {
	const board = project.board || 'no board';
	const port = project.port || 'no port';
	return `$(chip) Baby-Skink: ${board} · ${port}`;
}

export function scaffoldMainSource(): string {
	return `module main\n\nimport "std/io"\n\nfn main() -> int {\n    io.PrintLine("hello from baby-skink")\n    return 0\n}\n`;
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
	status.text = babyStatusText(project);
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
		const compileOnly = !info.get('flash_tool');
		const flash = compileOnly ? 'compile-only target' : `flash: ${info.get('flash_tool')}`;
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
	const updated = parseManifestFile(project.manifestPath);
	if (updated) {
		workspaceProjects = workspaceProjects.map((candidate) => candidate.manifestPath === updated.manifestPath ? updated : candidate);
		if (!workspaceProjects.some((candidate) => candidate.manifestPath === updated.manifestPath)) {
			workspaceProjects.push(updated);
		}
	}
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
	const manual = '$(pencil) Enter port path manually…';
	const items = ports.length > 0 ? [...ports, manual] : [manual];
	const picked = await vscode.window.showQuickPick(items, {
		placeHolder: ports.length > 0 ? 'Select the serial port' : 'No serial ports detected; enter a path manually',
	});
	if (!picked) {
		return;
	}
	let port = picked;
	if (picked === manual) {
		const entered = await vscode.window.showInputBox({
			prompt: 'Enter the serial device path',
			placeHolder: '/dev/ttyUSB0',
			validateInput: (value) => value.trim() ? undefined : 'A serial device path is required',
		});
		if (!entered) {
			return;
		}
		port = entered.trim();
	}
	await writeBabyKey(project, 'port', port);
	vscode.window.showInformationMessage(`Baby-Skink serial port set to ${port}.`);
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
	if (buildsInProgress.has(project.root)) {
		vscode.window.showWarningMessage('A Baby-Skink build is already running for this project.');
		return false;
	}
	buildsInProgress.add(project.root);
	output.clear();
	output.show(true);
	output.appendLine(`$ baby-skink   # cwd: ${project.root}`);
	let result: CliResult;
	try {
		result = await runProcess(cli, [], project.root);
	} finally {
		buildsInProgress.delete(project.root);
	}
	if (result.code === 0) {
		vscode.window.showInformationMessage('Baby-Skink firmware build succeeded.');
		return true;
	}
	const action = await vscode.window.showErrorMessage(`Baby-Skink build failed with status ${result.code}.`, 'Show Log');
	if (action) {
		output.show(true);
	}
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
		const action = await vscode.window.showErrorMessage(`Baby-Skink flash failed with status ${result.code}.`, 'Show Log');
		if (action) {
			output.show(true);
		}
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
	const key = `${project.root}\n${project.port}\n${project.baud || 115200}`;
	const existing = monitorTerminals.get(key);
	if (existing) {
		existing.show();
		return;
	}
	const terminal = vscode.window.createTerminal({
		name: `Baby-Skink Monitor (${project.port})`,
		cwd: project.root,
		shellPath: cli,
		shellArgs: ['--monitor'],
	});
	monitorTerminals.set(key, terminal);
	terminal.show();
}


export function projectEntryPath(root: string, entry: string | undefined): string | undefined {
	const resolved = path.resolve(root, entry || 'main.skink');
	if (resolved !== root && !resolved.startsWith(root + path.sep)) {
		return undefined;
	}
	return resolved;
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

	const updatedProject = parseManifestFile(manifestPath);
	const mainPath = projectEntryPath(root, updatedProject?.entry);
	if (mainPath && !fs.existsSync(mainPath)) {
		fs.mkdirSync(path.dirname(mainPath), { recursive: true });
		fs.writeFileSync(mainPath, scaffoldMainSource());
	}
	refreshStatus();
	if (mainPath && fs.existsSync(mainPath)) {
		const doc = await vscode.workspace.openTextDocument(mainPath);
		await vscode.window.showTextDocument(doc);
	}
	vscode.window.showInformationMessage(`Baby-Skink project initialized for ${board}.`);
}
