import { landscapes, contours } from '../shared/landscapes.mjs';
import { palettes, typography, radii } from '../shared/design.mjs';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourcePath = path.join(rootDir, 'shared/contracts.mjs');
const webOutPath = path.join(rootDir, 'frontend/src/shared/contracts.ts');
const miniOutPath = path.join(rootDir, 'miniprogram-f300/miniprogram/shared/contracts.js');

const source = readFileSync(sourcePath, 'utf8');
const body = source
  .split('\n')
  .filter(line => !line.startsWith('// Canonical cross-platform') && !line.startsWith('// WeChat Miniprogram') && !line.startsWith('// Run `node scripts/sync_shared.mjs`'))
  .join('\n')
  .trim();

export function renderWebTarget() {
  const header = '// GENERATED FROM shared/contracts.mjs — DO NOT EDIT DIRECTLY.\n// Run `node scripts/sync_shared.mjs` to regenerate.\n\n';
  const tsBody = body
    .replace('matchesFollowupReview(saved, record, decision, reviewerId)',
      "matchesFollowupReview(saved: { id: string; patient_id: string; mutation_version: number; review?: Record<string, unknown> | null; status: string }, record: { id: string; patient_id: string; mutation_version: number }, decision: 'approved' | 'returned', reviewerId?: string)")
    .replace('matchesTrainingReview(saved, planId, feedbackId, revision, status)',
      'matchesTrainingReview(saved: { id: string; plan_id: string; clinical_review?: { status: string; revision: number } | null }, planId: string, feedbackId: string, revision: number, status: string)')
    .replace('matchesTrainingCycle(cycle, planId, cycleId, request)',
      'matchesTrainingCycle(cycle: { id: string; plan_id: string; status: string; revision: number; acceptance?: { status: string; note: string } | null; title: string; start_date: string; end_date: string }, planId: string, cycleId: string | null, request: { expected_revision?: number; note?: string; title?: string; start_date?: string; end_date?: string })')
    .replace('export function hasWalkingActivity(plan)', 'export function hasWalkingActivity(plan?: { completion?: unknown; items?: { intervention_type: string; name?: string }[] })')
    .replace('export function validObjectId(value)', 'export function validObjectId(value: unknown): value is string')
    .replace('export function stableJson(value)', 'export function stableJson(value: unknown): string')
    .replace('export function serializePatientSelfSnapshot(evidence)', 'export function serializePatientSelfSnapshot(evidence: Record<string, unknown>): string')
    .replace('const snapshot = {};', 'const snapshot: Record<string, unknown> = {};')
    .replace('    return `{${keys.map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(\',\')}}`;', '    const record = value as Record<string, unknown>;\n    return `{${keys.map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(\',\')}}`;')
    .replace('export function followupManagementActions(item)', 'export function followupManagementActions(item: { status?: string; next_visit_id?: unknown; next_follow_up_id?: unknown; scheduled_date?: string | null })');
  return `${header}${tsBody}\n`;
}

export function renderMiniTarget() {
  const header = '// GENERATED FROM shared/contracts.mjs — DO NOT EDIT DIRECTLY.\n// Run `node scripts/sync_shared.mjs` to regenerate.\n\n';
  return renderCommonJs(header, body);
}

function renderCommonJs(header, body) {
  const exportedNames = [];
  const cjsBody = body
    .replace(/^export const (\w+)/gm, (_, name) => {
      exportedNames.push(name);
      return `const ${name}`;
    })
    .replace(/^export (async )?function (\w+)/gm, (_, prefix, name) => {
      exportedNames.push(name);
      return `${prefix || ""}function ${name}`;
    });
  return `${header}${cjsBody}\n\nmodule.exports = {\n  ${exportedNames.join(',\n  ')},\n};\n`;
}

export function renderDiscovery() {
  const header = '// Generated from shared/discovery.mjs by scripts/sync_shared.mjs\n';
  const code = readFileSync(path.join(rootDir, 'shared/discovery.mjs'), 'utf8');
  return {
    'frontend/src/shared/discovery.js': header + code,
    'miniprogram-f300/miniprogram/shared/discovery.js': renderCommonJs(header, code),
  };
}

export function renderDesign() {
  const header = 'Generated from shared/design.mjs by scripts/sync_shared.mjs';
  const json = JSON.stringify(palettes, null, 2);
  const type = JSON.stringify(typography, null, 2);
  const reading = Object.entries(typography.sizes)
    .map(([name, size]) => '  --type-' + name + ': calc(' + size + 'px * var(--reading-scale, 1));');
  const scales = Object.entries(typography.scales).map(([name, scale]) =>
    '.reading-' + name + ' { --reading-scale: ' + scale + '; }');
  const miniType = [
    ...scales,
    ...Array.from({length: 16}, (_, index) => {
      const size = 17 + index;
      return '.reading-device-' + size + ' { --reading-scale: ' + size / 16 + '; }';
    }),
    'page, .theme-peach, .theme-candy, .theme-professional {',
    '  font-family: ' + typography.family + ';',
    ...reading,
    ...Object.entries(radii).map(([name, size]) => '  --radius-' + name + ': ' + size * 2 + 'rpx;'),
    '}', '',
  ].join('\n');
  const rules = Object.entries(palettes).flatMap(([name, modes]) =>
    Object.entries(modes).map(([mode, values]) => {
      const selector = '.theme-' + name + (mode === 'dark' ? '.mode-dark' : '');
      const vars = Object.entries(values).map(([key, color]) => '  --' + key + ': ' + color + ';');
      const wash = values['accent-soft'].slice(1).match(/../g).map(hex => Number.parseInt(hex,16));
      vars.push('  --wash: rgba(' + wash.join(',') + ',.58);');
      return selector + ' {\n' + vars.join('\n') + '\n}';
    }));
  return {
    ...Object.fromEntries(Object.entries(landscapes).flatMap(([role, svg]) => [
      ['frontend/src/shared/' + role + '.svg', svg + '\n'],
      ['miniprogram-f300/miniprogram/shared/' + role + '.svg', svg + '\n'],
    ])),
    'frontend/src/shared/contours.svg': contours + '\n',
    'backend/app/integrations/design_tokens.py': '# ' + header + '\nPALETTES = ' + json + '\nTYPOGRAPHY = ' + type + '\n',
    'frontend/src/shared/typography.ts': '// ' + header + '\nexport const typography = ' + type + ' as const;\n',
    'frontend/src/shared/design.ts': '// ' + header + '\nexport const palettes = ' + json + ' as const;\nexport const radii = ' + JSON.stringify(radii, null, 2) + ' as const;\n',
    'miniprogram-f300/miniprogram/shared/design.js': '// ' + header + '\nmodule.exports = ' + json + ';\n',
    'miniprogram-f300/miniprogram/shared/design.wxss': '/* ' + header + ' */\n' +
      'page { --contours: url("data:image/svg+xml;base64,' + Buffer.from(contours).toString('base64') + '"); }\n' +
      miniType + rules.join('\n').replace('.theme-peach {', 'page, .theme-peach {') + '\n',
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(path.dirname(webOutPath), { recursive: true });
  mkdirSync(path.dirname(miniOutPath), { recursive: true });
  writeFileSync(webOutPath, renderWebTarget(), 'utf8');
  writeFileSync(miniOutPath, renderMiniTarget(), 'utf8');
  for (const [file, content] of Object.entries({ ...renderDesign(), ...renderDiscovery() })) writeFileSync(path.join(rootDir, file), content);
}
