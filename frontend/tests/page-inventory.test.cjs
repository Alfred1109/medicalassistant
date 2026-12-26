const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const cwd = path.resolve(__dirname, '../..');
test('Web menu, routes and generated cross-platform page inventory stay in sync', () => {
  for (const args of [['frontend/tests/navigation-routes.test.mjs'], ['scripts/page-inventory.mjs', '--check']]) {
    execFileSync(process.execPath, ['--experimental-strip-types', ...args], { cwd, stdio: 'inherit' });
  }
});
