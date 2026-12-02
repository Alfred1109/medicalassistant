const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');

const source = readFileSync(join(__dirname, '../miniprogram/pages/admin/devices/index.js'), 'utf8');
const admin = { role: 'admin', identityConfirmed: true };

function mockInventory(respond, initialSession = admin) {
  let page;
  let session = initialSession;
  const requests = [];
  runInNewContext(source, {
    Page(definition) { page = definition; },
    require() {
      return {
        getSession: () => session,
        request(url) {
          requests.push(new URL('https://rehab.example' + url));
          return Promise.resolve(respond(requests.at(-1)));
        },
      };
    },
  });
  page.setData = patch => Object.assign(page.data, patch);
  page.onLoad();
  return { page, requests, setSession: value => { session = value; } };
}

test('device inventory searches and filters before server paging, preserving history and unknown upload times', async () => {
  const { page, requests } = mockInventory(url => {
    const older = url.searchParams.get('skip') === '1';
    return { items: [{
      id: older ? 'older' : 'first', binding_status: 'unbound',
      patient_name: '测试患者', last_uploaded_at: older ? null : '2026-12-01T12:00:00Z',
    }], has_more: !older };
  });
  await page.onShow();
  page.onSearchInput({ detail: { value: '  患者 [甲]  ' } });
  await page.search();
  await page.selectBinding({ currentTarget: { dataset: { binding: 'unbound' } } });
  await page.loadMore();
  assert.equal(requests[3].searchParams.get('skip'), '1');
  assert.equal(requests[3].searchParams.get('q'), '患者 [甲]');
  assert.equal(requests[3].searchParams.get('binding'), 'unbound');
  assert.match(page.data.items[0].uploadedLabel, /^2026-12-01 \d\d:00$/);
  assert.equal(page.data.items[1].uploadedLabel, '暂无上传记录');
  assert.equal(page.data.items[0].binding_status, 'unbound');
  assert.equal(page.data.hasMore, false);
});

test('device inventory drops a pending result after a different query and clears on role change', async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const { page, requests, setSession } = mockInventory(url => url.searchParams.has('q') && url.searchParams.get('q')
    ? { items: [{ id: 'newer' }], has_more: false }
    : pending);
  const initial = page.onShow();
  page.onSearchInput({ detail: { value: '新设备' } });
  await page.search();
  finish({ items: [{ id: 'stale' }], has_more: false });
  await initial;
  assert.equal(page.data.items[0].id, 'newer');
  setSession({ role: 'doctor', identityConfirmed: true });
  await page.onShow();
  assert.equal(page.data.permitted, false);
  assert.equal(page.data.items.length, 0);
  assert.equal(requests.length, 2);
});
