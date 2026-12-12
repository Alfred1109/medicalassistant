// node --experimental-strip-types scripts/page-inventory.mjs [--check]
import { readdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { APP_ROUTES, APP_ROUTE_PATHS, NAV_BASE, NAV_SECTIONS, navigationGaps } from '../frontend/src/config/appRoutes.ts';

const file = name => new URL('../' + name, import.meta.url);
const read = name => readFileSync(file(name),'utf8');
const routes = read('frontend/src/routes.tsx');
const map = routes.slice(routes.indexOf('const ROUTE_ELEMENTS:'),routes.indexOf('function renderConfiguredRoutes'));
const bindings = new Map([...map.matchAll(/^  '?([\w.-]+)'?:\s*<([\w.]+)/gm)].map(m => [m[1],m[2]]));
const menu = new Set();
function collect(entries) {
  for (const entry of entries) {
    if (entry.routeId) menu.add(entry.routeId);
    if (entry.children) collect(entry.children);
  }
}
collect([...NAV_BASE, ...NAV_SECTIONS]);
const web = [];
function walk(nodes, guard = []) {
  for (const node of nodes) {
    const roles = node.allowedRoles ? [...guard,node.allowedRoles.join(' / ')] : guard;
    const component = bindings.get(node.id);
    if (!component) throw Error('未识别页面绑定：' + node.id);
    bindings.delete(node.id);
    const kind = node.children ? '分区' : menu.has(node.id) ? '菜单' : node.index ? '默认' : '非菜单';
    web.push({kind, row: '| ' + [node.id, '/app/'+APP_ROUTE_PATHS[node.id],kind,component,roles.join(' ∩ ') || '登录'].join(' | ') + ' |'});
    if (node.children) walk(node.children, roles);
  }
}
walk(APP_ROUTES);
if (bindings.size || navigationGaps().length) throw Error('路由与绑定或菜单不一致');
const legacy = [...routes.matchAll(/<Route path="([^"]+)" element=\{<LegacyRedirect to="([^"]+)"/g)];
const root = 'miniprogram-f300/miniprogram/';
const mini = JSON.parse(read(root+'app.json')).pages;
if (new Set(mini).size !== mini.length) throw Error('小程序重复注册');
for (const page of mini) for (const ext of ['js','wxml']) {
  if (!existsSync(file(root+page+'.'+ext))) throw Error('缺少页面文件 '+page+'.'+ext);
}
const counts = ['分区','菜单','默认','非菜单'].map(k => k+' '+web.filter(w=>w.kind===k).length).join('、');
const summary = 'Web 登录区 '+web.length+' 个路由节点（'+counts+'），旧前缀 '+legacy.length+' 个，小程序 '+mini.length+' 页。';
const dialogs = [];
for (const dir of ['frontend/src/components/', 'frontend/src/pages/']) {
  for (const relative of readdirSync(file(dir), { recursive: true }).sort()) {
    if (!relative.endsWith('.tsx')) continue;
    const name = dir + relative.replaceAll('\\', '/');
    const source = read(name);
    if (!/<Dialog\b/.test(source) || !/<(?:TextField|Autocomplete)\b/.test(source)) continue;
    const shared = /\buseFormExit\s*\(/.test(source);
    dialogs.push({ name, shared });
  }
}
const report = [
  '# 页面入口清单', '', summary,'',
  '由 [盘点脚本](../scripts/page-inventory.mjs) 生成。分类依据菜单声明，不含公共首页、登录和站外兜底。分区不是独立业务页；非菜单含详情、快捷入口与兜底。守卫列只表示路由层，不能推断接口授权、菜单可见性或已完成人工验收。','',
  '## Web 登录区','','| ID | 路径 | 入口 | 绑定 | 路由守卫 |','| --- | --- | --- | --- | --- |',
  ...web.map(w=>w.row),'','## 旧地址前缀','',...legacy.map(([,from,to])=>'- '+from+' → '+to+'（保留后缀）'),
  '', '## Web 表单弹窗候选', '',
  '按 pages、components 下同文件出现 Dialog 与 TextField 或 Autocomplete 粗筛，共 ' + dialogs.length +
    ' 个文件，直接调用共享退出保护的有 ' + dialogs.filter(row => row.shared).length + ' 个。不是表单总量或验收率：含只读、筛选与已有专用保护的页面，不含拆到子组件的控件或非弹窗表单。', '',
  '| 组件 | 直接调用 useFormExit |', '| --- | --- |',
  ...dialogs.map(({name, shared}) => '| [' + name.slice('frontend/src/'.length) + '](../' + name + ') | ' + (shared ? '是' : '否') + ' |'),
  '','## 微信小程序','','按注册顺序列出，校验 JS、WXML 文件存在，不代表真机运行。','',
  ...mini.map(p=>'- ['+p+'](../'+root+p+'.js)'), '',
].join('\n');
const output = 'docs/page-inventory.md';
if (process.argv.includes('--check')) {
  if (read(output) !== report) throw Error('页面清单过期，请重新运行盘点脚本');
} else writeFileSync(file(output), report);
console.log(summary);
