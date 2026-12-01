// Real Chromium with the actual clinical workbench and an isolated synthetic API.
// Run with Playwright installed, or REHAB_PLAYWRIGHT_MODULE=/path/to/playwright.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { build } = require('esbuild');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); }
catch { /* Optional browser dependency; report skipped instead of faking acceptance. */ }
const chrome = process.env.CHROME_BIN || ['google-chrome', 'chromium', 'chromium-browser']
  .map(name => spawnSync('which', [name], { encoding: 'utf8' }).stdout.trim()).find(Boolean);

async function applicationBundle() {
  return (await build({
    stdin: { resolveDir: path.resolve(__dirname, '../src'), loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { configureStore } from '@reduxjs/toolkit';
      import { Provider } from 'react-redux';
      import { BrowserRouter, Route, Routes } from 'react-router-dom';
      import ClinicalWorkbench from './pages/Clinical/ClinicalWorkbench';
      const role = new URLSearchParams(location.search).get('role') || 'admin';
      const store = configureStore({ reducer: { auth: (state = { user: { id: 'operator', role } }) => state } });
      localStorage.setItem('token', 'synthetic-clinical-token');
      createRoot(document.getElementById('root')).render(<Provider store={store}><BrowserRouter basename="/medical">
        <Routes><Route path="/app/:workspace/clinical" element={<ClinicalWorkbench />} /></Routes>
      </BrowserRouter></Provider>);
    ` },
    bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'silent',
    plugins: [{ name: 'mui-icon-esm', setup(build) {
      build.onResolve({ filter: /^@mui\/icons-material\/[^/]+$/ }, args => ({
        path: path.join(path.dirname(require.resolve('@mui/icons-material/package.json')),
          'esm', `${args.path.split('/').at(-1)}.js`),
      }));
    } }],
    define: { 'import.meta.env.VITE_API_URL': 'undefined', 'import.meta.env.VITE_API_PREFIX': '"/medical"',
      'process.env.NODE_ENV': '"development"' },
  })).outputFiles[0].text;
}

function syntheticServer(bundle) {
  const calls = [];
  let releaseSlow;
  const json = (res, status, payload) => {
    if (res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(payload));
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/medical/api/auth/config') return json(res, 200, { mode: 'legacy' });
    if (url.pathname === '/medical/api/health-records/patient-context') {
      calls.push({ resource: 'patient-context' }); return json(res, 200, { patient_id: 'canonical-patient' });
    }
    const portrait = url.pathname.match(/^\/medical\/api\/clinical\/patients\/([^/]+)\/portrait$/);
    if (portrait) {
      const id = decodeURIComponent(portrait[1]); calls.push({ resource: 'portrait', id });
      if (id === 'patient-slow') return new Promise(resolve => { releaseSlow = () => { json(res, 200, {
        patient: { id, name: '迟到患者不得显示' }, recorded_at: 'now', followups: [], plans: [], timeline: [],
        missing_followup_time: 0, overdue_followups: 0,
      }); resolve(); }; });
      return json(res, 200, { patient: { id, name: `合成患者 ${id}` }, recorded_at: 'now', followups: [], plans: [], timeline: [],
        missing_followup_time: 0, overdue_followups: 0 });
    }
    if (/^\/medical\/api\/clinical\/patients\/[^/]+\/voice$/.test(url.pathname)) {
      calls.push({ resource: 'voice' }); return json(res, 503, { detail: 'synthetic voice failure' });
    }
    if (/^\/medical\/api\/clinical\/patients\/[^/]+\/reports$/.test(url.pathname)) {
      calls.push({ resource: 'reports' }); return json(res, 200, { reports: [] });
    }
    if (url.pathname.endsWith('/scope')) {
      calls.push({ resource: 'scope' });
      return json(res, 200, { clinical_access: false, share_granted: false, message: '需要跨中心授权' });
    }
    if (url.pathname.endsWith('/shares')) {
      calls.push({ resource: 'shares' }); return json(res, 403, {});
    }
    if (url.pathname === '/medical/harness.js') { res.writeHead(200, { 'Content-Type': 'application/javascript' }); return res.end(bundle); }
    if (/^\/medical\/app\/(admin|patient)\/clinical$/.test(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/medical/harness.js"></script>');
    }
    if (url.pathname.endsWith('favicon.ico')) { res.writeHead(204); return res.end(); }
    res.writeHead(404); res.end();
  });
  return { server, calls, releaseSlow: () => releaseSlow?.() };
}

test('admin clinical workbench loads tabs independently and ignores stale patient responses in Chromium',
  { skip: !chromium || !chrome ? 'Playwright module and Chromium are required for real browser acceptance' : false,
    timeout: 45000 }, async t => {
    const app = syntheticServer(await applicationBundle());
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
    t.after(async () => {
      app.releaseSlow(); await browser.close();
      app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve));
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${origin}/medical/app/admin/clinical?role=admin&patientId=patient-a`);
    await page.getByText(/合成患者 patient-a/).waitFor().catch(async error => {
      t.diagnostic(JSON.stringify({ calls: app.calls, errors, body: await page.locator('body').innerText() })); throw error;
    });
    assert.deepEqual(app.calls, [{ resource: 'portrait', id: 'patient-a' }], 'only the visible overview is requested initially');

    await page.getByRole('tab', { name: '报告', exact: true }).click();
    await page.getByText('带文字的报告会摘录数值', { exact: false }).waitFor();
    assert.equal(app.calls.filter(call => call.resource === 'reports').length, 1);
    await page.getByRole('tab', { name: '语音', exact: true }).click();
    await page.getByText(/这份患者资料暂时无法打开/).waitFor();
    await page.getByRole('tab', { name: '报告', exact: true }).click();
    await page.getByText('带文字的报告会摘录数值', { exact: false }).waitFor();
    assert.equal(await page.getByText(/这份患者资料暂时无法打开/).count(), 0, 'voice failure does not hide the healthy reports tab');
    await page.getByRole('tab', { name: '语音', exact: true }).click();
    await page.getByRole('button', { name: '重试' }).click();
    await page.getByRole('tab', { name: '画像', exact: true }).click();

    const patientInput = page.getByRole('textbox', { name: '患者编号' });
    const slowRequest = page.waitForRequest(request => request.url().includes('/clinical/patients/patient-slow/portrait'));
    await patientInput.fill('patient-slow');
    await page.waitForFunction(() => new URLSearchParams(location.search).get('patientId') === 'patient-slow');
    await slowRequest;
    await page.waitForFunction(() => document.body.innerText.includes('正在加载所选患者资料'));
    await patientInput.fill('patient-b');
    await page.getByText(/合成患者 patient-b/).waitFor();
    app.releaseSlow();
    await page.waitForTimeout(100);
    assert.equal(await page.getByText('迟到患者不得显示', { exact: true }).count(), 0);
    assert.equal(new URL(page.url()).searchParams.get('patientId'), 'patient-b');
    await page.getByRole('tab', { name: '项目范围', exact: true }).click();
    await page.getByText('需要跨中心授权').waitFor();
    assert.ok(!app.calls.some(call => call.resource === 'shares'), 'a denied scope stays visible without fetching protected shares');
    assert.deepEqual(errors, []);

    const selfPage = await browser.newPage();
    selfPage.setDefaultTimeout(8000);
    await selfPage.goto(`${origin}/medical/app/patient/clinical?role=patient&patientId=untrusted-query-id`);
    await selfPage.getByText(/合成患者 canonical-patient/).waitFor();
    assert.ok(app.calls.some(call => call.resource === 'patient-context'));
    assert.ok(app.calls.some(call => call.resource === 'portrait' && call.id === 'canonical-patient'));
    assert.ok(!app.calls.some(call => call.resource === 'portrait' && call.id === 'untrusted-query-id'));
    await selfPage.close();
  });
