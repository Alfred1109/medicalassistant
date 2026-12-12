const Module = require('node:module');
const path = require('node:path');
const { buildSync } = require('esbuild');

// Compile project TypeScript in memory; resolve installed packages normally.
module.exports = function loadSource(relativePath) {
  const entry = path.resolve(__dirname, '../src', relativePath);
  const { outputFiles } = buildSync({
    entryPoints: [entry], bundle: true, packages: 'external',
    platform: 'node', format: 'cjs', write: false,
  });
  const loaded = new Module(entry, module);
  loaded.filename = entry;
  loaded.paths = Module._nodeModulePaths(path.dirname(entry));
  loaded._compile(outputFiles[0].text, entry);
  return loaded.exports;
};
