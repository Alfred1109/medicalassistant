const assert = require('node:assert/strict');
const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try {
  ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright'));
} catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const shots = process.env.REHAB_TASK_SHOTS;
const origin = 'https://clinical-tasks.example.test';
const pid = 'a'.repeat(24),
  planId = 'b'.repeat(24),
  feedbackId = 'c'.repeat(24),
  visitId = 'd'.repeat(24);
const now = '2026-12-12T06:30:00Z';
const patient = { id: pid, name: '林女士（合成病例）' };
const plan = { _id: planId, patient_id: pid, name: '步行与日常生活活动训练 · 第二阶段', status: 'active' };

test(
  'clinician verifies a checklist, training and follow-up independently from live task queues',
  {
    timeout: 45000,
    skip: !chromium || !existsSync(path.join(dist, 'index.html')),
  },
  async (t) => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' });
    t.after(() => browser.close());
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(5500);
    const errors = [],
      writes = [],
      reviews = [];
    let wrongPatient = true,
      wrongFeedback = true,
      wrongVisit = true;
    const visit = {
      id: visitId,
      patient_id: pid,
      patient_name: patient.name,
      status: 'in_review',
      created_by: 'doc',
      provider_id: 'doc',
      follow_up_type: 'phone',
      scheduled_date: now,
      mutation_version: 4,
      description: '核对居家练习反馈',
      current_evidence: { source: 'manual_entry' },
      follow_up_result: '合成随访记录',
    };
    let videoBody;
    const feedback = {
      id: feedbackId,
      plan_id: planId,
      intervention_type: 'exercise',
      performed_at: now,
      execution_status: 'partial',
      feelings: '未附视频',
      clinical_review: { status: 'pending', revision: 0 },
    };
    const task = {
      plan_id: planId,
      patient_id: pid,
      patient_name: patient.name,
      name: plan.name,
      checked_at: now,
      due: '2026-12-10',
      revision: 1,
      digest: '1'.repeat(64),
      tasks: ['有训练反馈待核验'],
      stages: ['progress', 'progress', 'invalid'],
    };
    const facts = { revision: 1, reports: 1, verified: 0, expired_cycles: 0 };
    let analysis, changed = false, resumedPatient = pid;
    page.on('pageerror', (e) => errors.push(e.message));
    await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'token', url: origin, secure: true }]);
    await page.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url()),
        p = url.pathname.replace(/^\/medical/, '');
      if (url.origin !== origin) return route.abort();
      if (p.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, p) });
      if (!p.startsWith('/api/')) return route.fulfill({ path: path.join(dist, 'index.html') });
      const query = url.searchParams;
      let json = [];
      if (req.method() !== 'GET' && !p.endsWith('/exercises/list')) writes.push({ p, body: req.postDataJSON() });
      if (p.endsWith('/auth/config')) json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
      if (p.endsWith('/auth/session'))
        json = {
          authenticated: true,
          identity_state: 'bound',
          clinical_access: true,
          user: { id: 'doc', role: 'doctor', name: '演示医生', is_active: true },
        };
      if (p.endsWith('/doctors/statistics')) json = { patientCount: 1 };
      if (p.endsWith('/health-records/' + pid)) json = patient;
      if (p.endsWith('/episode-inbox')) json = { items: reviews.length ? [] : [task], after: null };
      if (p.endsWith('/plans/' + planId + '/episode'))
        json = {
          plan_id: planId,
          context: { patient_id: wrongPatient ? 'other' : pid },
          pending_analysis: analysis && { run: analysis.run, at: now },
          closed: false,
          facts,
          assignment: {
            revision: 1,
            goal: { target: '步行', due: task.due, measure: '日常记录' },
            evidence: [],
            monitoring: 'active',
            outcome: 'tracking',
          },
          reviews,
          visits: [],
          courses: [],
        };
      if (p.endsWith('/episode/agent'))
        json = analysis = {
          run: '1'.repeat(24),
          source: 'rules',
          references: [],
          items: ['execution', 'assessment', 'chart', 'plan', 'followup', 'quality'].map((code, i) => ({
            code,
            title: ['执行', '评估', '病历', '方案', '随访', '质控'][i],
            attention: !i,
            evidence: '已保存的记录',
            action: '核对依据',
          })),
        };
      if (analysis && p.endsWith('/episode/agent/' + analysis.run))
        json = changed ? { status: 'changed', stages: ['病历'] }
          : { status: 'current', plan_id: planId, patient_id: resumedPatient, advice: analysis };
      if (p.endsWith('/episode/brief'))
        json = {
          source: 'rules',
          facts,
          reviewed: false,
          digest: '7'.repeat(64),
          items: [{ code: 'review', text: task.tasks[0] }],
        };
      if (p.endsWith('/episode/brief/review')) {
        reviews.push({ current: true, at: now, note: req.postDataJSON().note });
        json = { reviewed: true };
      }
      if (p.endsWith('/training-review-queue')) {
        const items =
          feedback.clinical_review.status === 'pending'
            ? [{ ...task, id: feedbackId, plan_name: plan.name, item_name: '步行记录', performed_at: now }]
            : [];
        json = { items, total: items.length };
      }
      if (p.endsWith('/rehabilitation/plans/' + planId)) json = plan;
      if (p.endsWith('/plans/' + planId + '/draft'))
        json = {
          plan_id: planId,
          publication_revision: 1,
          draft: null,
          published_version_id: 'v',
          published: { content: plan, items: [], version_id: 'v', published_at: now },
        };
      if (p.endsWith('/patient-feedback/media/test-video')) {
        return route.fulfill({contentType:'video/webm',body:videoBody || Buffer.from('invalid video')});
      }
      if (p.endsWith('/patient-feedback')) json = { items: [feedback], total: 1 };
      if (p.endsWith('/patient-feedback/' + feedbackId + '/review')) {
        const saved = {
          ...feedback,
          clinical_review: {
            status: 'return_for_supplement',
            revision: 1,
            note: req.postDataJSON().note,
            reviewed_at: now,
          },
        };
        if (!wrongFeedback) Object.assign(feedback, saved);
        json = { feedback: wrongFeedback ? { ...saved, id: 'other' } : saved };
      }
      if (p.endsWith('/followup-workbench')) {
        const items = query.get('status') === visit.status ? [visit] : [];
        json = { items, total: items.length, limit: Number(query.get('limit')), skip: 0 };
      }
      if (p.endsWith('/followups/' + visitId)) json = visit;
      if (p.endsWith('/followups/' + visitId + '/review')) {
        const saved = {
          ...visit,
          mutation_version: 5,
          status: 'completed',
          review: { decision: 'approved', reviewer_id: 'doc' },
        };
        if (!wrongVisit) Object.assign(visit, saved);
        json = wrongVisit ? { ...saved, patient_id: 'other' } : saved;
      }
      return route.fulfill({ json });
    });

    const shot = async (label, width) => {
      await page.setViewportSize({ width, height: width > 1000 ? 960 : 844 });
      await page.waitForLoadState('networkidle');
      // A viewport change can leave the old navigation and autocomplete widths until ResizeObserver runs.
      await page.evaluate(async () => {
        await document.fonts.ready;
        for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
      });
      assert.ok(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            [...document.querySelectorAll('[role=dialog]')].every((el) => el.scrollWidth <= el.clientWidth),
        ),
        label,
      );
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: path.join(shots, label + width + '.png'), animations: 'disabled' });
      }
    };
    const button = (name) => page.getByRole('button', { name, exact: true });
    const link = (name) => page.getByRole('link', { name, exact: true });
    await page.goto(origin + '/medical/app/doctor');
    await button('AI 协作与清单核对').waitFor();
    for (const width of [1440, 390, 320]) await shot('work', width);
    await link('全部疗程待办').click();
    const stages = page.getByRole('group', { name: '待核对环节' });
    await stages.waitFor();
    assert.equal(await stages.getByRole('link').count(), 1);
    await stages.getByRole('link', { name: '训练执行' }).press('Enter');
    await page.waitForURL('**?patientId=' + pid + '&planId=' + planId + '&stage=progress');
    await link('返回任务中心').click();
    assert.equal(writes.length, 0);
    await button('AI 协作与清单核对').press('Enter');
    await page.getByText(/操作失败，请重试或刷新疗程/).waitFor();
    assert.equal(await button('分析全程依据').count(), 0);
    wrongPatient = false;
    await button('刷新疗程').click();
    await button('分析全程依据').waitFor();
    assert.equal(writes.length, 0);
    await button('分析全程依据').click();
    await page.getByText(/规则核对 · 未使用模型排序/).waitFor();
    await shot('advice', 320);
    await button('核验训练').click();
    await page.waitForURL('**&stage=progress');
    await button('AI 协作 · 分析训练执行').press('Enter');
    await page.getByText(/已接续.*未再次调用模型/).waitFor();
    await page.getByText('当前环节 · 训练执行').waitFor();
    await shot('continued', 390);
    await page.keyboard.press('Escape');
    await link('返回任务中心').click();
    await button('AI 协作与清单核对').click();
    await button('核对依据并继续').waitFor();
    await shot('pending', 320);
    resumedPatient = 'another';
    await button('核对依据并继续').press('Enter');
    await page.getByText(/操作失败，请重试或刷新疗程/).waitFor();
    assert.equal(await button('核验训练').count(), 0);
    resumedPatient = pid;
    await button('刷新疗程').click();
    await page.getByRole('button', { name: '核对依据并继续', disabled: false }).waitFor();
    changed = true;
    await button('核对依据并继续').press('Enter');
    await page.getByText(/病历已变化，旧分析已停用/).waitFor();
    assert.equal(await button('核验训练').count(), 0);
    await shot('changed', 320);
    assert.equal(writes.length, 1, JSON.stringify(writes));
    await button('准备随访清单').click();
    await page.getByLabel('随访准备记录（仅医护）').fill('核对清单，另需核验视频');
    await button('记录清单核对，不代替反馈核验').click();
    await page.getByText(/当前清单已核对/).waitFor();
    assert.deepEqual(writes.at(-1).body, { digest: '7'.repeat(64), note: '核对清单，另需核验视频' });
    await page.keyboard.press('Escape');
    await page.getByText(/已核实本次清单记录/).waitFor();
    await page.getByText('本页没有可查看的待办。').waitFor();
    await shot('reviewed', 390);

    const categories = page.getByRole('navigation', { name: '任务分类' });
    await categories.getByText('训练核验').click();
    await link('核验').click();
    await page.getByLabel('本次核验意见').fill('请补充视频');
    assert.equal(await button('核验通过').isEnabled(), false);
    assert.equal(await button('退回补充').isEnabled(), true);
    await button('核验通过').scrollIntoViewIfNeeded();
    await shot('no-video',390);
    await link('返回任务中心').click();
    await page.getByText('有未提交的核验意见').waitFor();
    await button('继续编辑').press('Enter');
    assert.equal(await page.getByLabel('本次核验意见').inputValue(), '请补充视频');
    await button('退回补充').click();
    await page.getByText(/未能核实训练核验回执/).waitFor();
    wrongFeedback = false;
    feedback.supplements = [{id:'supplement',attachments:[{id:'test-video',name:'补充.webm',content_type:'video/webm'}]}];
    await button('刷新反馈').click();
    await button('加载附件').click();
    await button('重试加载视频').waitFor();
    assert.ok(await button('核验通过').isDisabled());
    // Generate a short, decodable local WebM so readiness is a real media event.
    videoBody = Buffer.from(await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const stream = canvas.captureStream(20);
      const recorder = new MediaRecorder(stream, {mimeType:'video/webm'});
      const result = new Promise(resolve => { recorder.ondataavailable = async e =>
        resolve(Array.from(new Uint8Array(await e.data.arrayBuffer()))); });
      recorder.start();
      // Supply multiple frames: a one-frame WebM may end at t=0 before play() resolves.
      const ctx = canvas.getContext('2d');
      for (let frame = 0; frame < 12; frame++) {
        ctx.fillStyle = frame % 2 ? 'navy' : 'white';
        ctx.fillRect(0, 0, 64, 64);
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      recorder.stop();
      stream.getTracks().forEach(track => track.stop());
      return result;
    }));
    await button('重试加载视频').press('Enter');
    const reviewVideo = page.locator('video[aria-label="补充.webm"]');
    await reviewVideo.waitFor();
    assert.ok(await button('核验通过').isDisabled(), 'loading alone is not playback');
    await reviewVideo.evaluate(video => video.play());
    await page.getByText('视频可播放，请观看后进行人工核验。').waitFor();
    assert.ok(await button('核验通过').isEnabled());
    await reviewVideo.evaluate(video => video.scrollIntoView({block: 'center'}));
    await shot('playing',320);
    await page.getByLabel('本次核验意见').fill('');
    assert.ok(await button('核验通过').isEnabled(), 'verification note is optional');
    assert.ok(await button('退回补充').isDisabled(), 'return reason is required');
    await page.getByLabel('本次核验意见').fill('请补充视频');
    await button('退回补充').click();
    await page.getByText(/训练视频人工核验：已退回补充/).waitFor();
    await link('返回任务中心').click();
    await page.getByText('暂无待核验训练。').waitFor();

    await categories.getByText('随访处理').click();
    await link('审阅').click();
    await button('审阅通过').click();
    await page.getByText(/无法核实审阅回执/).waitFor();
    assert.ok(await button('审阅通过').isDisabled());
    wrongVisit = false;
    await button('重新加载').click();
    await button('审阅通过').click();
    await page.getByText('审阅结果已保存').waitFor();
    await link('返回任务中心').click();
    await page.getByText('暂无待审阅或逾期随访。').waitFor();
    assert.deepEqual(errors, []);
  },
);
