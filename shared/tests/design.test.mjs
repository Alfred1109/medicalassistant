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
      for (const key of ['accent','danger','mist','butter','sage']) {
        check(key,key+'-soft');
        check(key,'surface');
        check('on-accent',key);
      }
      for (const key of ['ink','muted','accent']) check(key,'canvas');
      check('on-accent','hover');
      check('disabled','disabled-bg');
      for (const key of ['chart','chart-alt','chart-third']) check(key,'surface',3);
    });
  }
}
