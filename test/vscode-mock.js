// Minimal mock of the 'vscode' module for unit testing pure helpers in files
// that also import the extension API surface.
module.exports = {
    workspace: {
        getConfiguration: function() {
            return { get: function(_key, defaultValue) { return defaultValue; } };
        },
        createFileSystemWatcher: function() {
            return {
                onDidCreate: function() { return { dispose: function() {} }; },
                onDidChange: function() { return { dispose: function() {} }; },
                onDidDelete: function() { return { dispose: function() {} }; },
                dispose: function() {},
            };
        },
        findFiles: function() { return Promise.resolve([]); },
    },
    window: {
        createOutputChannel: function() {
            return { clear: function() {}, show: function() {}, append: function() {}, appendLine: function() {}, dispose: function() {} };
        },
        createStatusBarItem: function() {
            return { show: function() {}, hide: function() {}, dispose: function() {} };
        },
    },
    StatusBarAlignment: { Left: 1, Right: 2 },
    Uri: {
        file: function(p) { return { fsPath: p, scheme: 'file' }; },
    },
};
