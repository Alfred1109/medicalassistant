const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { transformSync } = require('esbuild');

const root = path.resolve(__dirname, '..');
function load(relative, replacements = {}) {
  const file = path.resolve(root, 'src', relative);
  const compiled = new Module(file, module);
  compiled.filename = file;
  compiled.paths = Module._nodeModulePaths(__dirname);
  compiled.require = name => name in replacements ? replacements[name] : require(name);
  compiled._compile(transformSync(fs.readFileSync(file, 'utf8'), { loader: relative.endsWith('tsx') ? 'tsx' : 'ts', format: 'cjs' }).code, file);
  return compiled.exports;
}

test('patient questionnaire tasks use the assigned patient scope and reviewed source candidate', async () => {
  const calls = [];
  const transport = {
    get: async (...args) => { calls.push(['get', ...args]); return { items: [], total: 0, skip: 0, limit: 100 }; },
    post: async (...args) => { calls.push(['post', ...args]); return { id: 'a'.repeat(24) }; },
  };
  const { formIntegrationService } = load('services/formIntegrationService.ts', { './apiClient': transport });
  const signal = new AbortController().signal;
  await formIntegrationService.listFillCandidates(0, 100, signal, 'patient-1');
  await formIntegrationService.listPatientSelfTasks(0, 100, signal, 'patient-1');
  await formIntegrationService.createPatientSelfTask({ patientId: 'patient-1', remoteProjectId: 1,
    remoteCenterId: 2, remoteSubjectId: 3, remoteQuestionnaireId: 4, formBindingId: 'binding-1',
    formPurpose: 'initial_assessment', allowedOrigin: 'https://rehab.example' });
  assert.deepEqual(calls, [
    ['get', '/integrations/forms/fill-candidates', { params: { skip: 0, limit: 100, patient_id: 'patient-1' }, signal }],
    ['get', '/integrations/forms/patient-self/tasks', { params: { skip: 0, limit: 100, patient_id: 'patient-1' }, signal }],
    ['post', '/integrations/forms/patient-self/tasks', { patient_id: 'patient-1', remote_project_id: 1,
      remote_center_id: 2, remote_subject_id: 3, remote_questionnaire_id: 4,
      form_binding_id: 'binding-1', form_purpose: 'initial_assessment', allowed_origin: 'https://rehab.example' }],
  ]);
});

test('questionnaire plan items require a valid assigned task and keep task data out of exercise fields', () => {
  const { validateItems } = load('utils/rehabClinicalWorkbench.ts', {
    './dateTime': { formatAppDate: value => value },
    '../services/patientErrors': { patientDomainErrorCopy: () => '' },
  });
  assert.throws(() => validateItems([{ intervention_type: 'questionnaire', name: '问卷' }]), /请选择有效的患者自填问卷任务/);
  const result = validateItems([{ intervention_type: 'questionnaire', name: ' 基线问卷 ',
    questionnaire_task_id: 'a'.repeat(24), questionnaire_phase: 'before_training',
    questionnaire_status: 'assigned', guidance_video_url: '/bad', schedule: { frequency: 'daily' } }]);
  assert.deepEqual(result[0], { item_id: undefined, intervention_type: 'questionnaire', name: '基线问卷',
    description: null, questionnaire_task_id: 'a'.repeat(24), questionnaire_phase: 'before_training' });
  const legacy = validateItems([{ intervention_type: 'exercise', name: '步行', guidance_video_url: null }]);
  assert.equal(legacy[0].intervention_type, 'exercise');
});

test('clinician can create or switch a questionnaire task and patient questionnaires do not render feedback forms', () => {
  const workbench = fs.readFileSync(path.join(root, 'src/pages/RehabPlan/ClinicianPlanWorkbench.tsx'), 'utf8');
  assert.match(workbench, /PatientSelfTaskCreateDialog/);
  assert.match(workbench, /为此患者新建自填问卷任务/);
  assert.match(workbench, /PatientSelfTaskCreateDialog[^>]*planId=\{plan\._id\}/);
  assert.match(workbench, /患者自填问卷任务/);
  assert.match(workbench, /index === questionnaireTargetIndex/);
  assert.match(workbench, /hasQuestionnaireItems/);
  const patient = fs.readFileSync(path.join(root, 'src/pages/RehabPlan/PatientPlans.tsx'), 'utf8');
  assert.match(patient, /item\.intervention_type === 'questionnaire' \? <QuestionnairePlanItem item=\{item\} \/> : <>/);
  assert.match(patient, /component=\{RouterLink\} to=\{.\$\{patientQuestionnairePath\}\//);
  const scope = fs.readFileSync(path.join(root, 'src/utils/patientRehabScope.ts'), 'utf8');
  assert.match(scope, /plan\.items\.every/);
});
