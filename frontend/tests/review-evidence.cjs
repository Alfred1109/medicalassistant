const path = require('node:path');
const assert = require('node:assert/strict');

module.exports = async function capture(page, label) {
  const dir = process.env.REHAB_REVIEW_SHOTS;
  const original = page.viewportSize();
  for (const width of [1280, 320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(1, 1);
    if (dir) await page.screenshot({ path: path.join(dir, label + width + '.png'), animations: 'disabled' });
    assert.ok(await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('[role=dialog], .MuiDialogContent-root')]
      .every(el => el.scrollWidth <= el.clientWidth + 1)), label + ' ' + width);
  }
  await page.setViewportSize(original);
};
