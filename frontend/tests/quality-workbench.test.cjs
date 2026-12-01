const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {buildSync, transformSync} = require('esbuild');
const XLSX = require('xlsx');
const root = path.resolve(__dirname, '..');
const code = buildSync({entryPoints:[path.join(root,'src/utils/quality.ts')],bundle:true,platform:'node',format:'cjs',write:false}).outputFiles[0].text;
const loaded = {exports:{}};
vm.runInNewContext(code,{module:loaded,exports:loaded.exports,require,Date,crypto,Uint8Array});
const domain=loaded.exports;
const summary = {selected_total:1,scope_total:3,missing_date_count:1,invalid_date_count:1,unresolved_patient_count:0,by_status:[{status:'draft',count:1}]};

test('process filters include the selected local end day and preserve DST calendar boundaries',()=>{
  const previous=process.env.TZ;
  try {
    process.env.TZ='America/New_York';
    const spring=domain.qualityFilters(' patient ','2026-03-08','2026-03-08');
    assert.equal(spring.patient_id,'patient');
    assert.equal(new Date(spring.end_date)-new Date(spring.start_date),23*60*60*1000);
    const autumn=domain.qualityFilters('','2026-11-01','2026-11-01');
    assert.equal(new Date(autumn.end_date)-new Date(autumn.start_date),25*60*60*1000);
    assert.throws(()=>domain.qualityFilters('','2026-02-30',''),/日期无效/);
    assert.throws(()=>domain.qualityFilters('','2026-11-02','2026-11-01'),/结束日期/);
  } finally {if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
});

test('overview and facts validate exact scope and reject corrupt or foreign data',()=>{
  const overview={generated_at:'2026-11-09T00:00:00Z',scope_kind:'selected_patient',read_consistency:'independent_live_reads',publication_validation:'reference_and_required_structure',window:{},followups:{...summary,in_review_count:1},plans:{...summary,publication_states:[{state:'published',count:1}]}};
  assert.equal(domain.validQualityOverview(overview),true);
  assert.equal(domain.validQualityOverview({...overview,scope_kind:'implicit_all'}),false);
  assert.equal(domain.validQualityOverview({...overview,plans:{...overview.plans,selected_total:-1}}),false);
  const fact={source_type:'rehab_plan',source_id:'a'.repeat(24),source_reference_state:'valid',patient_id:'patient',status:'draft',date:null,date_quality:'missing',patient_reference_state:'valid',issue_eligible:true};
  const page={items:[fact],total:1,skip:0,limit:20};
  assert.equal(domain.validQualityFactPage(page,'rehab_plan',{patient_id:'patient'},0,20),true);
  assert.equal(domain.validQualityFactPage(page,'followup',{},0,20),false);
  assert.equal(domain.validQualityFactPage(page,'rehab_plan',{patient_id:'other'},0,20),false);
  assert.equal(domain.validQualityFactPage({...page,items:[{...fact,status:{private:'data'}}]},'rehab_plan',{},0,20),false);
});

test('evidence is mandatory and limited, operation identity is safe on HTTP, and navigation is allowlisted',()=>{
  assert.deepEqual(Array.from(domain.evidenceReferences(' ref-1 \nref-1\nref-2 ')),['ref-1','ref-2']);
  assert.throws(()=>domain.evidenceReferences(' \n '),/证据引用/);
  assert.throws(()=>domain.evidenceReferences('x'.repeat(257)),/证据引用/);
  assert.throws(()=>domain.evidenceReferences(Array.from({length:21},(_,i)=>String(i)).join('\n')),/证据引用/);
  assert.match(domain.qualityOperationId(),/^[0-9a-f]{32}$/);
  assert.notEqual(domain.qualityOperationId(),domain.qualityOperationId());
  assert.equal(domain.qualitySourcePath('followup','a'.repeat(24)),`/app/follow-ups/${'a'.repeat(24)}`);
  assert.equal(domain.qualitySourcePath('external','a'.repeat(24)),null);
  assert.equal(domain.qualitySourcePath('rehab_plan','https://example.com'),null);
  assert.match(domain.qualityError({response:{status:409}},'fallback'),/重新加载核对/);
});

test('quality transport sends scoped paginated reads, evidence, CAS and fixed CSV endpoint',async()=>{
  const calls=[];
  const transport=Object.fromEntries(['get','post'].map(method=>[method,async(...args)=>{calls.push({method,args});return{data:{}};} ]));
  const source=transformSync(fs.readFileSync(path.join(root,'src/services/quality.ts'),'utf8'),{loader:'ts',format:'cjs'}).code;
  const module={exports:{}};
  vm.runInNewContext(source,{module,exports:module.exports,require:()=>transport,encodeURIComponent});
  const api=module.exports.qualityApi;
  await api.facts('rehab_plan',{patient_id:'patient'},20,20,'signal');
  assert.equal(calls[0].args[0],'/quality-monitoring/plans');assert.equal(calls[0].args[1].params.patient_id,'patient');assert.equal(calls[0].args[1].params.skip,20);
  await api.report({start_date:'explicit',patient_id:'patient'},'export-signal');
  assert.equal(calls[1].args[0],'/quality-monitoring/report.csv');assert.equal(calls[1].args[1].responseType,'blob');
  assert.equal(calls[1].args[1].params.patient_id,'patient');assert.equal(calls[1].args[1].signal,'export-signal');
  await api.resolve('id',{request_id:'same-key',expected_version:3,resolution:'manual',evidence_refs:['ref']});
  assert.equal(calls[2].args[1].expected_version,3);assert.equal(calls[2].args[1].request_id,'same-key');
  await api.review('id',{request_id:'review-key',expected_version:4,decision:'return',note:'manual',evidence_refs:['ref']});
  assert.equal(calls[3].args[1].decision,'return');
});

test('Excel process report preserves authorized data and writes numeric counts without formulas', () => {
  const source = transformSync(fs.readFileSync(path.join(root, 'src/pages/Quality/processReportExcel.ts'), 'utf8'),
    { loader: 'ts', format: 'cjs' }).code;
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, require });
  const csv = [
    '\uFEFFsection,metric,value,context',
    'report,title,康复过程统计报告,仅过程事实',
    'scope,patient_id,000124,已授权患者',
    'scope,scope_kind,selected_patient,选定患者',
    'scope,start_date,2026-11-01T16:00:00+00:00,包含起点',
    'scope,followup_source,followup_records,计划时间',
    'scope,plan_source,rehab_plans,方案创建时间',
    'followups,missing_date_count,1,"无法归入时间窗口,覆盖完整范围"',
    'followups,completion:value,0.75,待临床确认',
    'plans,publication:published,12,当前状态',
    'plans,status:untrusted,=1+1,文本',
  ].join('\r\n');
  const bytes = Buffer.from(module.exports.processReportExcel(csv));
  assert.equal(bytes.subarray(0, 2).toString(), 'PK');
  const output = XLSX.read(bytes, { type: 'buffer' });
  const sheet = output.Sheets['康复过程统计'];
  const values = XLSX.utils.sheet_to_json(sheet);
  const byMetric = Object.fromEntries(values.map(row => [row.metric, row.value]));
  assert.equal(byMetric.patient_id, '000124');
  assert.equal(byMetric.start_date, '2026-11-01T16:00:00+00:00');
  assert.equal(byMetric.followup_source, 'followup_records');
  assert.equal(byMetric.plan_source, 'rehab_plans');
  assert.equal(byMetric.missing_date_count, 1);
  assert.equal(byMetric['completion:value'], 0.75);
  assert.equal(byMetric['publication:published'], 12);
  assert.equal(byMetric['status:untrusted'], '=1+1');
  assert.equal(sheet.C11.t, 's');
  assert.equal(sheet.C11.f, undefined);
  assert.throws(() => module.exports.processReportExcel('<html>failed</html>'), /Invalid process report/);
});
