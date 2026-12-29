const { AUTH_HOME } = require('./navigation');

const TTL_MS = 5 * 60 * 1000;
const PATIENT = 'patient';
const CLINICAL = new Set(['doctor', 'health_manager']);
const PLAN = 'pages/patient/plan-detail/index';
const CONSENT = 'pages/patient/consent-detail/index';
const QUESTIONNAIRE = 'pages/patient/questionnaires/index';
const TRAINING = 'pages/clinical/training/index';
const objectId = value => typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value) ? value.toLowerCase() : '';
const patientId = value => typeof value === 'string' && /^[a-z0-9_-]{1,128}$/i.test(value) ? value : '';
let pending = null;
let restored = null;
let openingLogin = false;

function actorOf(session) {
  const user = session?.user;
  const id = user?.id || user?.actor_id;
  if (!session?.identityConfirmed || typeof id !== 'string' || !id || user.role !== session.role) return '';
  return JSON.stringify([session.role, id]);
}

function taskUrl(page, role) {
  const route = page?.route;
  const options = page?.options || {};
  if (role === PATIENT) {
    if (route === PLAN) {
      const id = objectId(options.plan_id);
      if (!id) return '';
      const feedback = objectId(options.feedback_id);
      const view = feedback ? `&feedback_id=${feedback}` : options.view === 'feedback' ? '&view=feedback' : '';
      return `/${PLAN}?plan_id=${id}${view}`;
    }
    if (route === CONSENT) {
      const id = objectId(options.document_id);
      return id ? `/${CONSENT}?document_id=${id}` : '';
    }
    if (route === QUESTIONNAIRE || route === 'pages/patient/questionnaires/webview/index') {
      const id = objectId(route === QUESTIONNAIRE ? options.task_id : options.taskId);
      // A used launch URL and its one-time credential must stay in the old webview.
      return id ? `/${QUESTIONNAIRE}?task_id=${id}` : '';
    }
  }
  if (CLINICAL.has(role) && route === TRAINING) {
    const patient = patientId(options.patientId);
    if (!patient) return '';
    const plan = objectId(options.planId);
    const feedback = plan ? objectId(options.feedbackId) : '';
    const section = ['home', 'patients', 'followups'].includes(options.section) ? options.section : 'patients';
    return `/${TRAINING}?patientId=${patient}&section=${section}${plan ? '&planId=' + plan : ''}${feedback ? '&feedbackId=' + feedback : ''}`;
  }
  return '';
}

function rememberTask(session, pages) {
  const actor = actorOf(session);
  const url = actor ? taskUrl(pages[pages.length - 1], session.role) : '';
  if (!url) return false;
  const alreadyRestored = restored?.actor === actor && restored.sessionId === session.sessionId
    && restored.url === url && restored.expiresAt > Date.now();
  // If a freshly restored task itself returns 401, the next login opens home.
  pending = alreadyRestored ? null : { actor, url, expiresAt: Date.now() + TTL_MS };
  return true;
}

function recoverExpiredTask(runtime, session, pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []) {
  if (!runtime?.reLaunch || !rememberTask(session, pages)) return false;
  openLogin(runtime);
  return true;
}

function openLogin(runtime) {
  if (openingLogin || !runtime?.reLaunch) return;
  openingLogin = true;
  runtime.disableAlertBeforeUnload?.();
  runtime.reLaunch({
    url: AUTH_HOME,
    fail: () => runtime.showToast?.({ title: '无法打开登录页，请返回后重试。', icon: 'none' }),
    complete: () => { openingLogin = false; },
  });
}

function takeTaskResume(session) {
  const next = pending;
  pending = null;
  if (!next || next.expiresAt <= Date.now() || next.actor !== actorOf(session)) return '';
  restored = { actor: next.actor, url: next.url, sessionId: session.sessionId, expiresAt: Date.now() + TTL_MS };
  return next.url;
}

function hasTaskResume() { return !!pending && pending.expiresAt > Date.now(); }

function clearTaskResume() { pending = null; restored = null; }

module.exports = { rememberTask, recoverExpiredTask, openLogin, takeTaskResume, hasTaskResume, clearTaskResume };
