import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { renderDiscovery } from '../../scripts/sync_shared.mjs';
import { browseLibrary, loadLibrary } from '../discovery.mjs';

test('both clients ship the same reference catalogue and browsing rules', () => {
  for (const [path, content] of Object.entries(renderDiscovery())) {
    assert.equal(readFileSync(new URL('../../' + path, import.meta.url), 'utf8'), content);
  }
  const catalog = browseLibrary([]);
  assert.equal(catalog.items.length, 8);
  assert.equal(new Set(catalog.items.map(item => item.id)).size, 8);
  assert.equal(catalog.hasDates, false);
  assert.equal(catalog.hasVideo, false);
  assert.deepEqual(catalog.types.map(t => t.label), ['全部', '力量', '平衡', '柔韧', '协调']);
  for (const item of catalog.items) {
    assert.match(item.sourceUrl, /^https:\/\/www\.nhs\.uk\/live-well\/exercise\/(sitting|balance|strength|flexibility)-exercises\/$/);
    assert.ok(item.description && item.name && !item.record);
    assert.ok(browseLibrary([], { part:item.part, type:item.type, query:item.name }).items.some(e => e.id === item.id));
  }
  assert.equal(browseLibrary([], { query:'neck' }, true).items[0].name, 'Seated neck rotation');
});

test('clinic metadata, legacy Chinese parts, video and ordering share the same result set', () => {
  const rows = [
    { _id:'a', name:'甲', body_part:'肩部', difficulty:'Easy', metadata:{training_type:'力量'}, video_url:'https://example.org/a.mp4', created_at:'2026-01-01' },
    { id:'b', name:'乙', body_part:'手指', created_at:'2026-02-01' },
  ];
  assert.equal(browseLibrary(rows,{latest:true}).items[0].id,'b');
  assert.equal(browseLibrary(rows,{part:'手指'}).items[0].name,'乙');
  const {items} = browseLibrary(rows,{part:'shoulder',level:'easy',type:'strength',video:true,query:'肩部'});
  assert.deepEqual(items.map(i=>i.name),['甲']);
  assert.deepEqual(browseLibrary(rows,{level:'hard'}).items,[]);
});

test('catalogue continues beyond page one and rejects broken pagination', async () => {
  const rows = Array.from({length:101},(_,i)=>({id:String(i),name:'动作'+i}));
  assert.deepEqual(await loadLibrary(({skip,limit})=>rows.slice(skip,skip+limit)),rows);
  await assert.rejects(loadLibrary(()=>rows.slice(0,100)),/Invalid exercise page/);
  await assert.rejects(loadLibrary(()=>null),/Invalid exercise list/);
});
