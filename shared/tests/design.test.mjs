import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { palettes } from '../design.mjs';
import { renderDesign } from '../../scripts/sync_shared.mjs';

const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');

test('Web, H5 and mini-program consume the same generated semantic values', () => {
  for (const [file, expected] of Object.entries(renderDesign())) assert.equal(read(file), expected, file);
  const root = 'miniprogram-f300/miniprogram/';
  for (const id of JSON.parse(read(root + 'app.json')).pages) {
    const markup = read(root + id + '.wxml');
    assert.match(markup, /{{themeClass}}/, id);
    if (markup.includes('<role-nav')) assert.match(markup, /theme-class="{{themeClass}}"/, id);
    const script = id.endsWith('/webview/index') ? 'services/formWebview' : id;
    assert.match(read(root + script + '.js'), /syncPageTheme/, id);
  }
});

function luminance(color) {
  return color.slice(1).match(/../g).map(n => parseInt(n,16)/255)
    .map(c => c <= 0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4)
    .reduce((sum, c, index) => sum + c*[0.2126,0.7152,0.0722][index],0);
}

for (const [family,modes] of Object.entries(palettes)) {
  for (const [mode,tokens] of Object.entries(modes)) {
    test(family + ' ' + mode + ' semantic foreground and interaction contrast', () => {
      const check = (fg,bg,minimum=4.5) => {
        const [a,b] = [tokens[fg],tokens[bg]].map(luminance);
        const ratio = (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
        assert.ok(ratio >= minimum, fg + ' on ' + bg + ': ' + ratio);
      };
      for (const key of ['accent','danger','mist','butter','sage','lavender']) {
        check(key,key+'-soft');
        check(key,'surface');
        check('on-accent',key);
      }
      for (const key of ['ink','muted','accent']) check(key,'canvas');
      if (tokens.nav) {
        check('accent','nav');
        check('muted','nav');
        assert.notEqual(tokens.danger, tokens.accent);
      }
      check('on-accent','hover');
      check('disabled','disabled-bg');
      for (const key of ['chart','chart-alt','chart-third']) check(key,'surface',3);
    });
  }
}

test('role scenes are local decorative vectors; the same files ship on Web and WeChat', () => {
  const scenes = new Set();
  for (const role of ['admin','doctor','health_manager','patient']) {
    const source = read('frontend/src/shared/' + role + '.svg');
    assert.equal(read('miniprogram-f300/miniprogram/shared/' + role + '.svg'), source);
    assert.doesNotMatch(source, /<script|<text|<image|href=|<foreignObject/i);
    assert.match(source, /viewBox="0 0 400 168"/);
    scenes.add(source);
  }
  assert.equal(scenes.size,4);
});

test('patient illustrations use the same compressed local assets on both clients', () => {
  for (const name of ['walk', 'plan', 'review']) {
    const file = 'shared/renal-' + name + '.webp';
    const web = readFileSync(new URL('../../frontend/src/' + file, import.meta.url));
    const mini = readFileSync(new URL('../../miniprogram-f300/miniprogram/' + file, import.meta.url));
    assert.equal(web.toString('ascii', 8, 12), 'WEBP');
    assert.ok(web.length < 64 * 1024, file);
    assert.deepEqual(mini, web);
  }
});

test('mini-program contour layers fade into the themed canvas, not the native page', () => {
  const css = read('miniprogram-f300/miniprogram/app.wxss');
  const layer = css.split('}').find(rule => rule.includes('background-image: var(--contours)'));
  assert.match(layer, /\.page\.theme-peach/);
  assert.match(layer, /background-color:\s*var\(--canvas\)/);
});

test('all registered mini pages source their text sizes from the shared type scale', () => {
  const root = 'miniprogram-f300/miniprogram/';
  const generated = read(root + 'shared/design.wxss');
  const files = JSON.parse(read(root + 'app.json')).pages.map(id => id + '.wxss');
  files.push('app.wxss','pages/clinical/workbench.wxss','pages/clinical/portal.wxss',
    'pages/patient/patient-theme.wxss','styles/form-webview.wxss','styles/assistant.wxss','components/role-nav/index.wxss');
  for (const file of files) {
    for (const [,size] of read(root + file).matchAll(/font-size:\s*([^;}]+)/g)) {
      assert.match(size.trim(), /^var\(--type-[\w-]+\)$/,file);
      assert.ok(generated.includes(size.trim().slice(4,-1)+':'), file);
    }
  }
});

test('Mini-program decorative art is local, scalable and hidden from screen readers', () => {
  const root = 'miniprogram-f300/miniprogram/';
  const assets = new Set();
  for (const id of JSON.parse(read(root + 'app.json')).pages) {
    const markup = read(root + id + '.wxml');
    for (const [tag, src] of markup.matchAll(/<image\b[^>]*\bsrc="(\/art\/[^"]+)"[^>]*>/g)) {
      assert.match(tag, /aria-hidden="true"/, id);
      assets.add(src);
    }
  }
  assert.ok(assets.size);
  for (const src of assets) {
    const svg = read(root + src.slice(1));
    assert.match(svg, /<svg\b[^>]*viewBox="/, src);
    assert.doesNotMatch(svg, /<script|\bhref=|<foreignObject/i, src);
  }
});
