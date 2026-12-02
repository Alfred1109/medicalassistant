// Stamp the source shipped in a WeChat preview or upload, including uncommitted changes.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '../miniprogram');
const stamp = 'build-id.js';
const files = fs.readdirSync(root, { recursive: true })
  .map(name => name.split(path.sep).join('/'))
  .filter(name => name !== stamp && fs.statSync(path.join(root, name)).isFile())
  .sort();

const hash = createHash('sha256');
for (const name of files) {
  const content = fs.readFileSync(path.join(root, name));
  hash.update(JSON.stringify([name, content.length]));
  hash.update(content);
}
const id = hash.digest('hex').slice(0, 12);
fs.writeFileSync(path.join(root, stamp), `module.exports = '${id}';\n`);
console.log(id);
