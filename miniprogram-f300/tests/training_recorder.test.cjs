const test = require('node:test');
const assert = require('node:assert/strict');
const { track, guidance } = require('../miniprogram/pages/patient/plan-detail/tracking');
const body = { points: Array.from({length:5}, (_,i) => ({x:.2+i/10, y:.5})), confidence:[1,1,1,1,.1] };

test('guidance uses reliable points and never grades the patient', () => {
  assert.equal(guidance([body]).dots.length, 4);
  assert.match(guidance([]).hint, /未检测/);
  assert.match(guidance([body,body]).hint, /多人/);
  assert.match(guidance([{...body, confidence:[]}]).hint, /遮挡/);
  assert.match(guidance([{...body, origin:{x:.01,y:.2}, size:{width:.5,height:.5}}]).hint, /边缘/);
});

test('one camera frame in flight, no stale callbacks and ordinary recording fallback', t => {
  const old = global.wx;
  t.after(() => { global.wx = old; });
  let frame, update, mode, stopped = 0, destroyed = 0;
  const inputs = [], states = [];
  global.wx = { createVKSession(opts) {
    mode = opts.track.body.mode;
    return { start: cb => cb(), on(name, cb) { if (name === 'updateAnchors') update = cb; },
      detectBody: input => inputs.push(input), stop() {}, destroy() { destroyed++; } };
  }};
  const close = track({onCameraFrame(cb) {
    frame = cb;
    return {start() {},stop(){ stopped++; }};
  }}, state => states.push(state));
  const sample = {data:new ArrayBuffer(16),width:2,height:2};
  frame(sample); frame(sample);
  assert.equal(mode, 2);
  assert.deepEqual(inputs, [{frameBuffer:sample.data,width:2,height:2,sourceType:0}]);
  update([body]);
  close(); close();
  update([]);
  assert.equal(stopped,1);
  assert.equal(destroyed,1);
  assert.equal(states.length,1);
  global.wx = {};
  track({}, state => states.push(state));
  assert.equal(states[1].live,false);
});

let component;
global.Component = def => { component = def; };
require('../miniprogram/pages/patient/plan-detail/recorder');
delete global.Component;

function recorder(t, size) {
  const old = global.wx;
  t.after(() => { global.wx = old; });
  const events = [];
  global.wx = { createCameraContext: () => ({
    startRecord(args) { args.success(); },
    stopRecord(args) { args.success?.({tempVideoPath:'wxfile://demo.mp4'}); },
  }), getFileSystemManager: () => ({getFileInfo: opts => opts.success({size})}) };
  const instance = { ...component.methods, data:{...component.data}, setData(patch){Object.assign(this.data,patch);},
    triggerEvent(name, data) { events.push({name,data}); }, events };
  t.after(() => instance.dispose());
  instance.ready();
  instance.begin();
  return instance;
}
test('only an explicit selection returns the original local clip', t => {
  const page = recorder(t, 100);
  assert.equal(page.data.phase,'recording');
  page.stop();
  assert.equal(page.data.phase,'review');
  assert.equal(page.events.length,0);
  page.useVideo();
  assert.deepEqual(page.events,[{name:'accept',data:{path:'wxfile://demo.mp4'}}]);
});
test('oversized video is never selected', t => {
  const page = recorder(t, 21000000);
  page.stop();
  page.useVideo();
  assert.equal(page.data.phase,'error');
  assert.equal(page.events.length,0);
});
test('backgrounding drops recording and ignores a late completion', t => {
  const page = recorder(t, 100);
  component.pageLifetimes.hide.call(page);
  page.finish({tempVideoPath:'stale.mp4'});
  assert.deepEqual(page.events.map(e=>e.name),['dismiss']);
});
