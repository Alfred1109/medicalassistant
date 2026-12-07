const {test} = require('node:test');
const assert = require('node:assert/strict');
const {existsSync, readFileSync} = require('node:fs');
const path = require('node:path');
let chromium;
try { ({chromium} = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
test('researcher imports a manifest and exports only the independently reviewed fields', {
  skip: !chromium || !existsSync(path.join(dist,'index.html')), timeout: 30000,
}, async t => {
  const browser = await chromium.launch({headless:true, executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome', args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page = await browser.newPage();
  const origin = 'https://research.test';
  await page.context().addCookies([{name:'__Host-rehab_csrf',value:'test',url:origin}]);
  let listed = false;
  const entry = {id:'a'.repeat(64),name:'研究样例',round:2,rounds:2,status:'review',centers:['A','B'],
    sites:[{center:'A',n:10,correct:8,limitations:'样本少'},{center:'B',n:10,correct:9,limitations:'单一设备'}],
    created_by:'other', features:['x'],label:'y',received:[],version:6,allow_evaluation:true,decisions:[],
    receipts:[{kind:'federated-result-v1',weights:[1,2],correct:15,n:20},{kind:'federated-evaluation-v1',correct:17,n:20}],publication:null};
  await page.route('**/*', async route=>{
    const req=route.request(), url=new URL(req.url()).pathname.replace(/^\/medical/,'');
    if(url==='/api/auth/config') return route.fulfill({json:{mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'}});
    if(url==='/api/auth/session') return route.fulfill({json:{authenticated:true,clinical_access:true,identity_state:'bound',user:{id:'researcher',role:'doctor',name:'测试',is_active:true}}});
    if(url==='/api/research/access') return route.fulfill({json:{allowed:true}});
    if(url==='/api/research/tasks' && req.method()==='POST'){
      assert.deepEqual(req.postDataJSON(),{body:{kind:'example'},signature:'test'});
      listed=true; return route.fulfill({json:entry});
    }
    if(url==='/api/research/tasks')return route.fulfill({json:{actor:'researcher',items:listed?[entry]:[],more:false}});
    if(url.endsWith('/review')){
      assert.deepEqual(req.postDataJSON(),{action:'approve',note:'各中心已核对',version:6,outputs:['metrics']});
      entry.status='published';entry.publication={metrics:{n:20,correct:17}};
      return route.fulfill({json:entry});
    }
    if(url==='/api/research/tasks/'+entry.id) return route.fulfill({json:entry});
    if(url.startsWith('/api/'))return route.fulfill({json:{}});
    if(url.startsWith('/assets/'))return route.fulfill({path:path.join(dist,url)});
    return route.fulfill({path:path.join(dist,'index.html')});
  });
  await page.goto(origin+'/medical/app/research');
  await page.locator('input[type=file]').setInputFiles({name:'manifest.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({body:{kind:'example'},signature:'test'}))});
  await page.getByRole('button',{name:'停止任务',exact:true}).click();
  await page.getByLabel('停止原因').fill('独立停止说明');
  await page.getByRole('button',{name:'继续任务'}).click();
  assert.equal(await page.getByLabel('审核意见').inputValue(),'');
  assert.equal(new URL(page.url()).searchParams.get('task'),entry.id);
  await page.reload();
  await page.getByLabel('审核意见').fill('各中心已核对');
  await page.getByLabel('联合评价',{exact:true}).check();
  await page.getByRole('button',{name:'批准所选内容'}).click();
  const downloaded=page.waitForEvent('download');
  await page.getByRole('button',{name:'下载已批准的研究结果'}).click();
  assert.deepEqual(JSON.parse(readFileSync(await (await downloaded).path(),'utf8')),{metrics:{n:20,correct:17}});
});
