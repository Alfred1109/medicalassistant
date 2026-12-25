import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderWebTarget, renderMiniTarget } from '../../scripts/sync_shared.mjs';
import {
  hasWalkingActivity,
  stableJson,
  serializePatientSelfSnapshot,
  validObjectId,
  followupManagementActions,
} from '../contracts.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('frontend and miniprogram shared contracts stay in sync with shared/contracts.mjs', () => {
  const webActual = readFileSync(path.join(rootDir, 'frontend/src/shared/contracts.ts'), 'utf8');
  const miniActual = readFileSync(path.join(rootDir, 'miniprogram-f300/miniprogram/shared/contracts.js'), 'utf8');
  assert.equal(webActual, renderWebTarget());
  assert.equal(miniActual, renderMiniTarget());
});

test('walking art only accompanies a named walking task in an active plan', () => {
  const walk = { intervention_type: 'exercise', name: '室内步行记录' };
  const plan = { items: [walk] };
  assert.equal(hasWalkingActivity(plan), true);
  assert.equal(hasWalkingActivity({ ...plan, completion: {} }), false);
  assert.equal(hasWalkingActivity({ items: [{ ...walk, intervention_type: 'education' }] }), false);
  for (const name of ['不宜步行', '坐姿训练', '步行禁忌', null]) {
    assert.equal(hasWalkingActivity({ items: [{ ...walk, name }] }), false);
  }
  assert.equal(hasWalkingActivity(undefined), false);
});

test('stableJson and serializePatientSelfSnapshot produce canonical deterministic JSON', () => {
  assert.equal(stableJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
  const serialized = serializePatientSelfSnapshot({
    fill_mode: 'patient_self',
    session_uuid: 's-1',
    response_id: 42,
    remote_status: 'submitted',
    submitted_at: '2026-12-11T00:00:00Z',
    updated_at: '2026-12-11T00:00:00Z',
    questionnaire_version_ref: { version: 1, form_id: 2, family_id: 3, definition_sha256: 'a'.repeat(64) },
    answers: [{ question_id: 1, answer_text: 'ok' }],
  });
  assert.ok(serialized.includes('"visit_code":null'));
});

test('validObjectId validates 24-hex ObjectId strings', () => {
  assert.equal(validObjectId('507f1f77bcf86cd799439011'), true);
  assert.equal(validObjectId('invalid-id'), false);
});

test('followupManagementActions derives allowed transitions', () => {
  assert.deepEqual(followupManagementActions({ status: 'overdue' }).map(a => a.key), ['lost']);
  assert.deepEqual(followupManagementActions({ status: 'lost' }).map(a => a.key), ['restore']);
  assert.deepEqual(followupManagementActions({ status: 'completed' }), []);
});
