#!/usr/bin/env node
// Verify generated cross-platform files match canonical sources in shared/.
// Exits non-zero if any generated file has drifted.

import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderWebTarget, renderMiniTarget, renderDiscovery } from './sync_shared.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [
  ['frontend/src/shared/contracts.ts', renderWebTarget()],
  ['miniprogram-f300/miniprogram/shared/contracts.js', renderMiniTarget()],
  ...Object.entries(renderDiscovery()),
];

let drifted = 0;
for (const [relPath, expected] of checks) {
  const absPath = path.join(rootDir, relPath);
  if (!existsSync(absPath)) {
    console.error(`MISSING: ${relPath}`);
    drifted += 1;
    continue;
  }
  const actual = readFileSync(absPath, 'utf8');
  if (actual !== expected) {
    console.error(`DRIFTED: ${relPath}`);
    drifted += 1;
  }
}

if (drifted > 0) {
  console.error(`\n${drifted} shared artifact(s) out of sync. Run: node scripts/sync_shared.mjs`);
  process.exit(1);
}
console.log(`All ${checks.length} checked shared artifacts are in sync.`);
