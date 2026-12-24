const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('我的 → 使用帮助：展开、正文搜索、空结果和清空', () => {
  assert.ok(require('../miniprogram/app.json').pages.includes('pages/help/index/index'));
  assert.match(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/profile/index/index.wxml'), 'utf8'), /url="\/pages\/help\/index\/index"/);
  let page;
  global.Page = definition => { page = definition; };
  try { require('../miniprogram/pages/help/index/index'); } finally { delete global.Page; }
  page.setData = patch => Object.assign(page.data, patch);
  const topics = page.data.topics;
  page.toggle({currentTarget:{dataset:{title:'训练与饮食'}}});
  assert.equal(page.data.expanded, '训练与饮食');
  page.search({detail:{value:'草稿'}});
  assert.equal(page.data.topics.length, 1);
  assert.match(page.data.topics[0].entries[0], /离开本页后不保存/);
  page.search({detail:{value:'不存在的词'}});
  assert.equal(page.data.topics.length, 0);
  page.clear();
  assert.deepEqual(page.data.topics, topics);
});
