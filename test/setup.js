// Redirect require('vscode') to the lightweight unit-test mock.
const Module = require('module');
const path = require('path');

const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function(request, parent, isMain, options) {
    if (request === 'vscode') {
        return path.join(__dirname, 'vscode-mock.js');
    }
    return originalResolveFilename.apply(this, arguments);
};
