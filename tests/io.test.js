import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { importCargoFile, makePlanSVG, buildReportHTML, cleanMigrationWarnings, PACKING_MIGRATION_WARNING } from '../src/io.js';
import { CONTAINERS } from '../src/model.js';
import { normalizeCargo } from '../src/model.js';
import { planCargo } from '../src/planner.js';
import { PHYSICS_INFO } from '../src/physics.js';
import { getReleaseStatus, fingerprintPlan, fingerprintCase, REQUIRED_SCENARIOS, MOTION_THRESHOLDS } from '../src/workflow.js';
import { STACKING_RULE_VERSION } from '../src/stacking.js';
import { buildTimberBlocking, TIMBER_BLOCKING_INFO } from '../src/timber.js';
import { LOADING_ORDER_RULES } from '../src/loading-order.js';
import { getPackingQuality, PACKING_QUALITY_RULES } from '../src/packing-quality.js';
import { validateRestoredPlan } from '../src/validation.js';

function file(name, content, type) {
  const blob = new Blob([content], { type });
  return { name, size: blob.size, type: blob.type, text:()=>blob.text(), arrayBuffer:()=>blob.arrayBuffer() };
}
function workbookFile(rows, others = []) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),'清单');
  others.forEach(([name,data])=>XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(data),name));
  return file('test.xlsx',XLSX.write(wb,{type:'array',bookType:'xlsx'}));
}
const header=['箱号','名称','长度(mm)','宽度(mm)','高度(mm)','毛重(kg)','数量'];

test('Excel locates header and retains unknown strength for authorized rule-based trial stacking',async()=>{
  const r=await importCargoFile(workbookFile([['项目标题'],[],header,['01','柜台',1200,600,900,120,2]]));
  assert.equal(r.cargo[0].id,'01');
  assert.equal(r.cargo[0].weight,120);
  assert.equal(r.cargo[0].qty,2);
  assert.equal(r.cargo[0].stackable,true);
  assert.equal(r.cargo[0].maxTopLoad,null);
  assert.equal(r.cargo[0].cog,.5);
  assert.equal(r.cargo[0].friction,.3);
  assert.equal(r.cargo[0].cogAssumed,true);
  assert.equal(r.cargo[0].frictionAssumed,true);
  assert.equal(r.cargo[0].supportAssumed,true);
  assert.equal(r.cargo[0].topLoadAssumed,true);
  assert.ok(r.warnings.length>=4);
  assert.ok(r.warnings.some(w=>w.includes('10%外伸规则试排')));
  assert.equal(r.cargo[0].rotatable,false);
  assert.equal(r.isProject,false);
});

test('missing mass column and blank mass are rejected, never guessed',async()=>{
  await assert.rejects(importCargoFile(workbookFile([header.filter(h=>h!=='毛重(kg)'),['01','柜',1000,600,900,1]])),/毛重/);
  await assert.rejects(importCargoFile(workbookFile([header,['01','柜',1000,600,900,'',1]])),/毛重/);
});

test('carton lists retain source IDs and warn only when explicit numeric marks disagree with box count',async()=>{
  const imported=await importCargoFile(workbookFile([header,
    ['4--7','同规箱',1000,600,900,120,4],
    ['13，14','同规箱',1000,600,900,120,2],
    ['20-22','待核箱',1000,600,900,120,2],
    ['01','产品编码',1000,600,900,120,3],
  ]));
  assert.deepEqual(imported.cargo.map(p=>[p.id,p.qty]),[['4--7',4],['13，14',2],['20-22',2],['01',3]]);
  const labelWarnings=imported.warnings.filter(w=>w.includes('范围或列表与包装箱数不一致'));
  assert.equal(labelWarnings.length,1);
  assert.ok(labelWarnings[0].includes('20-22'));
});

test('V1.9 saved geometry is discarded for nose anchoring while the full inventory and original notes survive',async()=>{
  const previousWarning='排放规则已更新：高大单箱或成立的高大叠箱组合优先靠柜底深处，真实填缝可穿插；两侧连续配宽并优化高度利用，可合并余位集中留在柜门端。柜门不作为规划依靠侧，可消除空段或缺少连续板位的排法须调整。已清除旧箱位，按全清单重新排柜；原有运输测试不能沿用，须重新完成排放复核和全部工况。';
  const data={version:1,cargo:[{id:'4--7',l:1200,w:800,h:600,weight:100,qty:4,notes:previousWarning}],container:CONTAINERS['40hq'],packingRules:{version:'compact-height-modules-v7'},loadingRules:{version:LOADING_ORDER_RULES.version},packingQualityRules:{version:'compact-depth-real-board-v1'},plan:{placements:[{uid:'old-box',x:2000}],unplaced:[]},suite:{status:'passed',allPassed:true},importWarnings:[previousWarning,'原表脚高备注待核对']};
  const imported=await importCargoFile(file('V1.9.json',JSON.stringify(data),'application/json'));
  assert.equal(imported.plan,undefined);
  assert.equal(imported.suite,undefined);
  assert.equal(imported.cargo[0].qty,4);
  assert.equal(imported.cargo[0].notes,previousWarning);
  assert.deepEqual(imported.importWarnings,['原表脚高备注待核对']);
  assert.equal(imported.warnings.filter(w=>w===PACKING_MIGRATION_WARNING).length,1);
  assert.equal(imported.packingQualityRulesMigration.toVersion,PACKING_QUALITY_RULES.version);
});

test('percent centre of gravity, booleans and skid support are interpreted',async()=>{
  const rows=[ [...header,'可旋转','可堆叠','上压限值(kg)','重心高度(%)','摩擦系数','底部支撑'],['A','箱',1000,400,2000,150,1,'否','是',300,'60%',.4,'两条滑木'] ];
  const r=await importCargoFile(workbookFile(rows));
  assert.equal(r.cargo[0].cog,.6);
  assert.equal(r.cargo[0].rotatable,false);
  assert.equal(r.cargo[0].stackable,true);
  assert.equal(r.cargo[0].maxTopLoad,300);
  assert.equal(r.cargo[0].supportType,'skids');
});

test('duplicate IDs and invalid dimensions reject entire import',async()=>{
  await assert.rejects(importCargoFile(workbookFile([header,['A','箱',1000,400,900,150,1],['A','箱',1000,400,900,150,1]])),/重复/);
  await assert.rejects(importCargoFile(workbookFile([header,['A','箱',0,400,900,150,1]])),/长度/);
});

test('CSV supports utf8 headers and decimal masses',async()=>{
  const r=await importCargoFile(file('清单.csv','\uFEFF'+header.join(',')+'\n01,柜子,1000,400,800,123.5,2\n','text/csv'));
  assert.equal(r.cargo[0].name,'柜子');
  assert.equal(r.cargo[0].weight,123.5);
});

function mergedWorkbook({cachedMass=true}={}) {
  const firstVolume=2280*780*920/1e9,secondVolume=1200*650*950/1e9,density=160;
  const ws=XLSX.utils.aoa_to_sheet([
    ['多层表头与来源测试'],
    ['Item No.','Description Chinese','Description English','CTN NO.','Packing Size (mm)','','','Package Qty. (ctn)','Qty Packed Per (pcs/ctn)','Order Qty. (pcs)','Measurement (CBM/ctn)','Measurement Total CBM','Gross Weight (kg/ctn)','Total Gross Weight (kg)','Items Contained In CTN'],
    ['编号','品名','英文品名','箱号','外包装尺寸（毫米）','','','包装数量（箱）','箱内数量（件）','货物总数（件）','每箱体积','合计方数','毛重（kg/ctn）','总毛重（kg）','箱内配件备注'],
    [null,null,null,null,'L','W','H'],
    ['ITEM-88','合并名称柜','Cabinet','26',2280,780,920,1,7,21,firstVolume,firstVolume,firstVolume*density,99999,'箱脚 70 mm；顶板 9 mm\n螺丝 8 包 <保留>'],
    ['ITEM-89',null,'Cabinet','27',1200,650,950,2,3,6,secondVolume,secondVolume*2,secondVolume*density,88888,'原表备注与箱内数不一致也原样保留'],
    [null,null,null,null,null,null,'货物总数量',3,null,null,'总方数',firstVolume+secondVolume*2,'总重量',(firstVolume+secondVolume*2)*density],
  ]);
  ws['!merges']=[{s:{r:1,c:4},e:{r:1,c:6}},{s:{r:2,c:4},e:{r:2,c:6}},{s:{r:4,c:1},e:{r:5,c:1}},...[0,1,2,3,7,8,9,10,11,12,13,14].map(c=>({s:{r:2,c},e:{r:3,c}}))];
  ws['!rows']=[{}, {hidden:true}];
  ws.K5={t:'n',v:firstVolume,f:'E5*F5*G5/10^9'};
  ws.K6={t:'n',v:secondVolume,f:'E6*F6*G6/10^9'};
  ws.M5={t:'n',f:'K5*160',z:'0',...(cachedMass?{v:firstVolume*density}:{})};
  ws.M6={t:'n',f:'K6*160',v:secondVolume*density,z:'0'};
  // A large formatted sheet range must not be mistaken for data rows.
  ws['!ref']='A1:GW58';
  const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'总表');
  return file('多层清单.xlsx',XLSX.write(wb,{type:'array',bookType:'xlsx'}));
}

test('merged multilingual headers select physical package count and raw per-package formula mass',async()=>{
  const r=await importCargoFile(mergedWorkbook());
  assert.equal(r.cargo.length,2);
  const [a,b]=r.cargo;
  assert.equal(a.id,'26');assert.equal(b.id,'27');
  assert.equal(a.name,'合并名称柜');assert.equal(b.name,a.name);
  assert.equal(a.qty,1);assert.equal(b.qty,2);
  assert.equal(a.itemsPerBox,7);assert.equal(a.orderQty,21);
  assert.equal(a.weight,2280*780*920/1e9*160);
  assert.notEqual(a.weight,Math.round(a.weight));
  assert.equal(a.weightFormula,'K5*160');
  assert.equal(a.weightSource,'volume-density-estimate');
  assert.equal(a.weightDensityKgM3,160);assert.equal(a.weightAssumed,true);
  assert.equal(a.sourceSheet,'总表');assert.equal(a.sourceRow,5);assert.equal(b.sourceRow,6);
  assert.equal(a.notes,'箱脚 70 mm；顶板 9 mm\n螺丝 8 包 <保留>');
  assert.equal(a.supportType,'flat');assert.equal(a.supportAssumed,true);
  assert.equal(a.rotatable,false);assert.equal(a.maxTopLoad,null);
  assert.ok(r.warnings.some(w=>w.includes('非')||w.includes('实称')));
  assert.ok(!r.warnings.some(w=>w.includes('汇总与逐行数据不一致')));
});

test('a formula without cached mass is rejected instead of synthesizing a weight',async()=>{
  await assert.rejects(importCargoFile(mergedWorkbook({cachedMass:false})),/毛重公式没有有效缓存值/);
});

test('all data worksheets are imported and IDs are unique across the complete workbook',async()=>{
  const r=await importCargoFile(workbookFile([header,['A','箱',1000,400,900,150,1]],[['另柜清单',[header,['B','箱',1100,450,950,170,2]]],['填写说明',[['请填写实际重量']]]]));
  assert.deepEqual(r.cargo.map(p=>p.id),['A','B']);
  assert.deepEqual(r.sourceSheets,['清单','另柜清单']);
  assert.ok(r.warnings.some(w=>w.includes('已合并 2 个')));
  await assert.rejects(importCargoFile(workbookFile([header,['A','箱',1000,400,900,150,1]],[['重复',[header,['A','箱',1000,400,900,150,1]]]])),/重复/);
});

test('Chinese and English dimension units are converted to millimetres without rounding raw mass',async()=>{
  const r=await importCargoFile(workbookFile([['箱号','名称','长度（厘米）','widthcm','高度（米）','毛重(kg)','包装数量（箱）'],['U','单位测试',120,65,.95,145.123456,1],['V','单元格带单位','1200 毫米','0.65 m','95 厘米',12.345678,1]]));
  for(const p of r.cargo)assert.deepEqual([p.l,p.w,p.h],[1200,650,950]);
  assert.equal(r.cargo[0].weight,145.123456);
  assert.equal(r.cargo[1].weight,12.345678);
});

test('explicit no-stacking and zero limits remain hard constraints while unknown limits stay null',async()=>{
  const r=await importCargoFile(workbookFile([[...header,'可堆叠','上压限值(kg)'],['A','禁叠',1000,600,500,100,1,'否',''],['B','零承载',1000,600,500,100,1,'是',0],['C','未知',1000,600,500,100,1,'是','']]));
  assert.equal(r.cargo[0].stackable,false);assert.equal(r.cargo[0].maxTopLoad,0);
  assert.equal(r.cargo[1].stackable,true);assert.equal(r.cargo[1].maxTopLoad,0);
  assert.equal(r.cargo[2].stackable,true);assert.equal(r.cargo[2].maxTopLoad,null);assert.equal(r.cargo[2].topLoadAssumed,true);
  const saved=await importCargoFile(file('project.json',JSON.stringify({version:1,cargo:r.cargo}),'application/json'));
  assert.deepEqual(saved.cargo.map(p=>p.maxTopLoad),[0,0,null]);
  assert.equal(saved.cargo[2].topLoadAssumed,true);
  const unflagged={...r.cargo[2]};delete unflagged.topLoadAssumed;
  const restoredUnknown=await importCargoFile(file('unknown.json',JSON.stringify({version:1,cargo:[unflagged]}),'application/json'));
  assert.equal(restoredUnknown.cargo[0].maxTopLoad,null);
  assert.equal(restoredUnknown.cargo[0].topLoadAssumed,true);
});

test('saved JSON preserves normalized cargo and returns layout for separate validation',async()=>{
  const cargo=[{id:'A',name:'箱',l:1000,w:400,h:900,weight:100,qty:1,stackable:false,maxTopLoad:0,cog:.6,friction:.3,rotatable:true,supportType:'flat'}];
  const p={version:1,projectName:'测试项目',cargo,container:CONTAINERS['20gp'],plan:{placements:[]}};
  const r=await importCargoFile(file('项目.json',JSON.stringify(p),'application/json'));
  assert.equal(r.isProject,true);
  assert.equal(r.cargo[0].cog,.6);
  assert.deepEqual(r.plan,{placements:[]});
  await assert.rejects(importCargoFile(file('x.json',JSON.stringify({...p,cargo:[{...cargo[0],weight:null}]}),'application/json')),/毛重/);
});

test('JSON retains scenario, strength, import warnings and assumption flags',async()=>{
  const data={version:1,projectName:'恢复',cargo:[{id:'A',l:1000,w:400,h:900,weight:100,qty:1,stackable:false,maxTopLoad:0,cog:.6,friction:.3,rotatable:true,supportType:'flat',cogAssumed:true}],scenario:'sea',strength:1.2,importWarnings:['原始项目待核对']};
  const r=await importCargoFile(file('x.json',JSON.stringify(data),'application/json'));
  assert.equal(r.scenario,'sea');assert.equal(r.strength,1.2);
  assert.equal(r.cargo[0].cogAssumed,true);
  assert.ok(r.warnings.includes('原始项目待核对'));
  assert.deepEqual(r.importWarnings,['原始项目待核对']);
  await assert.rejects(importCargoFile(file('x.json',JSON.stringify({...data,scenario:'evil'}),'application/json')),/工况/);
  await assert.rejects(importCargoFile(file('x.json',JSON.stringify({...data,strength:5}),'application/json')),/载荷幅值/);
});

test('known legacy container dimensions migrate and invalidate the saved layout while custom dimensions remain',async()=>{
  const cargo=[{id:'A',l:1000,w:600,h:500,weight:100,qty:1,stackable:true,maxTopLoad:null,topLoadAssumed:true}];
  const plan={containerCount:1,placements:[]};
  const data={version:1,cargo,container:{key:'40hq',label:'旧柜',l:12032,w:2352,h:2698,payload:25000},plan};
  const migrated=await importCargoFile(file('legacy.json',JSON.stringify(data),'application/json'));
  assert.deepEqual([migrated.container.l,migrated.container.w,migrated.container.h],[11800,2300,2580]);
  assert.equal(migrated.container.payload,25000);
  assert.equal(migrated.containerMigration.requiresReplan,true);
  assert.equal(migrated.plan,undefined);
  assert.ok(migrated.warnings.some(w=>w.includes('重排')||w.includes('重新')));
  const custom=await importCargoFile(file('custom.json',JSON.stringify({...data,container:{...data.container,key:'custom'}}),'application/json'));
  assert.equal(custom.container.l,12032);
  assert.equal(custom.containerMigration.requiresReplan,false);
  assert.deepEqual(custom.plan,plan);
  const presetWithoutPayload={...data.container};delete presetWithoutPayload.payload;
  const defaultPayload=await importCargoFile(file('preset.json',JSON.stringify({...data,container:presetWithoutPayload}),'application/json'));
  assert.equal(defaultPayload.container.payload,CONTAINERS['40hq'].payload);
});

test('only an explicitly different packing rule version discards saved positions for replan',async()=>{
  const cargo=[{id:'A',l:1000,w:600,h:500,weight:100,qty:1,stackable:true,maxTopLoad:null,topLoadAssumed:true}];
  const container={...CONTAINERS['20gp'],key:'custom',l:6200};
  const plan={containerCount:1,placements:[{...cargo[0],uid:'A-1',cargoId:'A',x:321,y:0,z:111,containerIndex:0,rotated:false,layer:1}],unplaced:[]};
  const data={version:1,cargo,container,plan};
  const read=rules=>importCargoFile(file('rules.json',JSON.stringify({...data,...rules}),'application/json'));
  const old=await read({packingRules:{version:'near-axis-timber-overhang-10pct-v2'}});
  assert.equal(old.plan,undefined);
  assert.equal(old.packingRulesMigration.requiresReplan,true);
  assert.equal(old.packingRulesMigration.toVersion,STACKING_RULE_VERSION);
  assert.ok(old.warnings.includes(PACKING_MIGRATION_WARNING));
  assert.ok(PACKING_MIGRATION_WARNING.includes('柜门不作为规划依靠侧'));
  assert.equal(old.container.l,6200);
  for(const rules of [{},{packingRules:{}},{packingRules:{version:STACKING_RULE_VERSION}}]) {
    const restored=await read(rules);
    assert.deepEqual(restored.plan,plan);
    assert.equal(restored.packingRulesMigration,undefined);
  }
});

test('SVG escapes text and attributes and distinguishes selected upper layers',()=>{
  const p={uid:'a" onclick="evil()',id:'<script>',displayId:'A-1',name:'<img onerror=x>',l:1000,w:400,h:900,weight:100,x:0,y:900,z:0,layer:2};
  const svg=makePlanSVG([p],CONTAINERS['20gp'],'all',p.uid);
  assert.ok(svg.includes('A-1'));
  assert.ok(svg.includes('stroke-dasharray'));
  assert.ok(!svg.includes('<script>'));
  assert.ok(!svg.includes('data-uid="a" onclick='));
  assert.ok(!makePlanSVG([p],CONTAINERS['20gp'],1).includes('A-1'));
});

test('an explicitly outdated loading policy replans even when the stacking version is current',async()=>{
  const cargo=[{id:'A',name:'箱',l:1000,w:800,h:800,weight:100,qty:1}];
  const plan={containerCount:1,placements:[],unplaced:[]};
  const read=rules=>importCargoFile(file('order.json',JSON.stringify({version:1,cargo,container:CONTAINERS['40hq'],packingRules:{version:STACKING_RULE_VERSION},plan,...rules}),'application/json'));
  const old=await read({loadingRules:{version:'outdated-loading-order'}});
  assert.equal(old.plan,undefined);
  assert.equal(old.loadingRulesMigration.requiresReplan,true);
  assert.equal(old.loadingRulesMigration.toVersion,LOADING_ORDER_RULES.version);
  assert.ok(old.warnings.includes(PACKING_MIGRATION_WARNING));
  for(const rules of [{},{loadingRules:{}},{loadingRules:{version:LOADING_ORDER_RULES.version}}]){
    const current=await read(rules);
    assert.deepEqual(current.plan,plan);
    assert.equal(current.loadingRulesMigration,undefined);
  }
});

test('outdated packing quality discards saved positions and collapses known migration history without changing user notes',async()=>{
  const obsolete='组合规则已更新：已按相近边与外伸条件重新排柜，旧的测试状态不沿用。';
  const oldSupport='项目使用旧版叠放规则，已清除旧箱位；将按靠柜壁或实际相邻货物的一侧齐平重新排柜，核对连接板安装位置、外伸规则并重新测试。';
  const note=`现场备注：${obsolete} 此句为原始记录，仍须保留。`;
  const warning={message:'包装板材待实物核对'};
  assert.deepEqual(cleanMigrationWarnings([obsolete,oldSupport,note,warning,PACKING_MIGRATION_WARNING]),[note,warning,PACKING_MIGRATION_WARNING]);
  const cargo=[{id:'A',l:1200,w:800,h:600,weight:100,qty:1,notes:obsolete}];
  const plan={containerCount:1,placements:[],unplaced:[],warnings:[obsolete,note,warning]};
  const data={version:1,cargo,container:CONTAINERS['20gp'],packingRules:{version:STACKING_RULE_VERSION},loadingRules:{version:LOADING_ORDER_RULES.version},plan,importWarnings:[obsolete,oldSupport,note]};
  const read=rules=>importCargoFile(file('quality.json',JSON.stringify({...data,...rules}),'application/json'));
  const old=await read({packingQualityRules:{version:'obsolete-quality'},packingRules:{version:'obsolete-stacking'}});
  assert.equal(old.plan,undefined);
  assert.equal(old.packingQualityRulesMigration.toVersion,PACKING_QUALITY_RULES.version);
  assert.equal(old.packingQualityRulesMigration.requiresReplan,true);
  assert.equal(old.warnings.filter(value=>value===PACKING_MIGRATION_WARNING).length,1);
  assert.deepEqual(old.importWarnings,[note]);
  assert.equal(old.cargo[0].notes,obsolete);
  for(const rules of [{},{packingQualityRules:{}},{packingQualityRules:{version:PACKING_QUALITY_RULES.version}}]){
    const restored=await read(rules);
    assert.equal(restored.packingQualityRulesMigration,undefined);
    assert.deepEqual(restored.plan.warnings,[note,warning]);
  }
  const html=buildReportHTML({cargo,container:CONTAINERS['20gp'],plan,importWarnings:[oldSupport]});
  const warnings=html.match(/<details class="warnings">([\s\S]*?)<\/details>/)?.[1];
  assert.ok(warnings.includes(note));
  assert.ok(!warnings.includes(oldSupport));
  assert.ok(!warnings.includes(`<li>${obsolete}</li>`));
  assert.ok(html.includes(`<td>${obsolete}</td>`),'the original cargo note remains in the source table');
});

test('V1.8 projects retain the complete cargo list but clear the old layout and transport claims for module-based replanning',async()=>{
  const previousWarning='排放规则已更新：大高箱优先靠柜底深处；柜门不作为规划依靠侧，可消除的中间空段、孤立叠组和缺少连续板位的排法须调整。已清除旧箱位，按当前规则重新排柜；原有运输测试不能沿用，须重新完成排放复核和全部工况。';
  const cargo=[{id:'L',name:'下箱',l:1200,w:1000,h:1000,weight:200,qty:1,notes:previousWarning},{id:'U',name:'上箱',l:1200,w:1000,h:1000,weight:100,qty:1,notes:'保留现场箱板备注'}];
  const data={version:1,projectName:'V1.8 原项目',cargo,container:CONTAINERS['40hq'],packingRules:{version:'compact-supported-deep-first-v6'},loadingRules:{version:'nose-first-large-tall-v1'},packingQualityRules:{version:PACKING_QUALITY_RULES.version},plan:{containerCount:1,placements:[{uid:'OLD-SAVED-POSITION',x:10000}],unplaced:[]},suite:{allPassed:true,status:'passed'},importWarnings:[previousWarning,'现场核对备注']};
  const imported=await importCargoFile(file('V1.8.json',JSON.stringify(data),'application/json'));
  assert.notEqual(STACKING_RULE_VERSION,data.packingRules.version);
  assert.notEqual(LOADING_ORDER_RULES.version,data.loadingRules.version);
  assert.equal(imported.plan,undefined);
  assert.equal(imported.suite,undefined);
  assert.equal(imported.packingRulesMigration.toVersion,STACKING_RULE_VERSION);
  assert.equal(imported.loadingRulesMigration.toVersion,LOADING_ORDER_RULES.version);
  assert.deepEqual(imported.cargo.map(p=>p.id),['L','U']);
  assert.equal(imported.cargo[0].notes,previousWarning);
  assert.equal(imported.cargo[1].notes,'保留现场箱板备注');
  assert.deepEqual(imported.importWarnings,['现场核对备注']);
  assert.equal(imported.warnings.filter(w=>w===PACKING_MIGRATION_WARNING).length,1);
  assert.ok(!imported.warnings.includes(previousWarning));
  assert.ok(PACKING_MIGRATION_WARNING.includes('成立的高大叠箱组合'));
  assert.ok(PACKING_MIGRATION_WARNING.includes('按全清单重新排柜'));
  assert.ok(PACKING_MIGRATION_WARNING.includes('原有运输测试不能沿用'));
});

test('report lists every container and layer and says not run for missing simulation',()=>{
  const p={uid:'A-1',id:'A',displayId:'A-1',name:'箱',l:1000,w:400,h:900,weight:100,x:0,y:0,z:0,layer:1,containerIndex:0};
  const plan={containerCount:2,placements:[p,{...p,uid:'B-1',id:'B',displayId:'B-1',containerIndex:1},{...p,uid:'C-1',id:'C',displayId:'C-1',containerIndex:1,layer:2,y:900}],unplaced:[]};
  const report=buildReportHTML({projectName:'<script>bad</script>',cargo:[],container:CONTAINERS['20gp'],plan,results:new Map(),scenario:'sea'});
  assert.ok(report.includes('第 1 柜'));
  assert.ok(report.includes('第 2 柜'));
  assert.ok(report.includes('第 2 层'));
  assert.ok(report.includes('未运行动态模拟'));
  assert.ok(report.includes('示意性波形'));
  assert.ok(!report.includes('<script>bad</script>'));
});

test('report derives deep-to-door loading order, real side fillers and bottom-first groups from coordinates',()=>{
  const container={...CONTAINERS['40hq']};
  const cargo=normalizeCargo([
    {id:'T',l:1200,w:1400,h:2100,weight:250},
    {id:'G',l:800,w:900,h:500,weight:50},
    {id:'L',l:1000,w:1000,h:600,weight:150},
    {id:'U',l:1000,w:1000,h:600,weight:100},
  ].map(p=>({...p,qty:1,rotatable:false,stackable:true,maxTopLoad:null,topLoadAssumed:true,cog:.5,friction:.3,supportType:'flat'})));
  const positions={T:[0,0,0],G:[0,0,1400],L:[1200,0,0],U:[1200,600,0]};
  const placements=cargo.map(p=>({...p,uid:`${p.id}-1`,cargoId:p.id,rotated:false,containerIndex:0,x:positions[p.id][0],y:positions[p.id][1],z:positions[p.id][2]}));
  const plan=validateRestoredPlan({containerCount:1,unplaced:[],placements:[placements[3],placements[1],placements[0],placements[2]]},cargo,container);
  plan.loadingOrder=['U-1','FAKE-SAVED-ORDER','G-1','T-1','L-1'];
  for(const p of plan.placements){p.loadingRole='FAKE-SAVED-ORDER';p.loadingSequence=1;}
  const html=buildReportHTML({cargo,container,plan});
  const section=html.match(/<section class="loading-order">([\s\S]*?)<\/section>/)?.[1];
  assert.ok(section);
  assert.ok(section.includes('建议装入顺序（柜内深处 → 柜门）'));
  assert.ok(section.indexOf('<td>T#</td>')<section.indexOf('<td>G#</td>'));
  assert.ok(section.indexOf('<td>G#</td>')<section.indexOf('<td>L# → U#</td>'));
  assert.ok(section.includes('已有区段真实填缝'));
  assert.ok(section.includes('下箱先就位'));
  assert.ok(section.includes('门洞通过性、叉车行驶及转向路径'));
  assert.ok(!section.includes('当前布局仍有装入优先级问题'));
  assert.ok(!html.includes('FAKE-SAVED-ORDER'));
  assert.ok(html.includes('高度 ≥ 柜内高度的 70%'));
  assert.ok(html.includes('不是用户确认的尺寸标准'));
  assert.ok(makePlanSVG(plan.placements,container).includes('柜底（深处）'));
});

test('report treats a valid tall stacked module as priority using actual combined height and preserves unrun transport status',()=>{
  const container={...CONTAINERS['40hq']};
  const cargo=normalizeCargo([
    {id:'L',l:1200,w:1000,h:1000,weight:200},
    {id:'U',l:1200,w:1000,h:1000,weight:100},
    {id:'G',l:800,w:1300,h:500,weight:50},
    {id:'S',l:600,w:1000,h:600,weight:50},
  ].map(p=>({...p,qty:1,rotatable:false,stackable:true,maxTopLoad:null,topLoadAssumed:true,cog:.5,friction:.3,supportType:'flat'})));
  const positions={L:[0,0,0],U:[0,1000,0],G:[0,0,1000],S:[1225,0,0]};
  const plan=validateRestoredPlan({containerCount:1,unplaced:[],placements:[...cargo].reverse().map(p=>({...p,uid:`${p.id}-1`,cargoId:p.id,rotated:false,containerIndex:0,x:positions[p.id][0],y:positions[p.id][1],z:positions[p.id][2],loadingRole:'single',overallHeightMm:1}))},cargo,container);
  plan.loadingOrder=['S-1','G-1','U-1','L-1'];
  plan.loadingRulesPassed=false;
  assert.ok(buildTimberBlocking(plan.placements,container).groups[0].connectionPossible);
  const html=buildReportHTML({cargo,container,plan});
  const section=html.match(/<section class="loading-order">([\s\S]*?)<\/section>/)?.[1];
  assert.ok(section.includes('大高叠组优先'));
  assert.ok(section.includes('整组高 2000 mm · 2 箱'));
  assert.ok(section.indexOf('<td>L# → U#</td>')<section.indexOf('<td>G#</td>'));
  assert.ok(section.indexOf('<td>G#</td>')<section.indexOf('<td>S#</td>'));
  assert.ok(section.includes('已有区段真实填缝'));
  assert.ok(!section.includes('当前布局仍有装入优先级问题'));
  assert.ok(!html.includes('再安排小件和叠箱组合'));
  assert.ok(!html.includes('小件和叠箱组随后'));
  assert.ok(!html.includes('不把多箱叠起后的总高度当成一个大高箱'));
  assert.ok(html.includes('两侧连续配宽'));
  assert.ok(html.includes('未运行运输测试（0 / 6 项完成）'));
  assert.ok(html.includes('草案（未全部通过）'));
});

test('report exposes a real loading-order inversion even when saved sequence claims it is resolved',()=>{
  const container={...CONTAINERS['40hq']};
  const cargo=normalizeCargo([
    {id:'S',l:600,w:1000,h:600,weight:50},
    {id:'T',l:1200,w:1400,h:2100,weight:250},
  ].map(p=>({...p,qty:1,rotatable:false,stackable:true,maxTopLoad:null,topLoadAssumed:true,cog:.5,friction:.3,supportType:'flat'})));
  const plan=validateRestoredPlan({containerCount:1,unplaced:[],placements:cargo.map((p,i)=>({...p,uid:`${p.id}-1`,cargoId:p.id,rotated:false,containerIndex:0,x:i?600:0,y:0,z:0}))},cargo,container);
  plan.loadingRulesPassed=true;
  const html=buildReportHTML({cargo,container,plan,suite:{loadingIssues:['装入顺序待调整 <现场>']}});
  assert.ok(html.includes('当前布局仍有装入优先级问题'));
  assert.ok(html.includes('当前提前占位未满足填缝条件'));
  assert.ok(html.includes('未满足的装入优先级规则'));
  assert.ok(html.includes('装入顺序待调整 &lt;现场&gt;'));
  assert.ok(!html.includes('<现场>'));
});

test('incomplete or mismatching simulation never becomes a passed result',()=>{
  const p={uid:'A-1',id:'A',l:1000,w:400,h:900,weight:100,x:0,y:0,z:0,layer:1,containerIndex:0};
  const base={container:CONTAINERS['20gp'],plan:{containerCount:1,placements:[p]},scenario:'turn',strength:1};
  const missing=buildReportHTML({...base,results:{0:{complete:false,scenario:'turn',strength:1}}});
  assert.ok(missing.includes('模拟未完成'));
  const other=buildReportHTML({...base,results:{0:{complete:true,scenario:'brake',strength:1}}});
  assert.ok(other.includes('与所选工况或强度不一致'));
  const complete=buildReportHTML({...base,results:{0:{complete:true,scenario:'turn',strength:1,duration:6,metrics:[{uid:'A-1',displacementMm:1,tiltDeg:.1,status:'within-model'}],events:[]}}});
  assert.ok(complete.includes('本次未触发阈值'));
  assert.ok(!complete.includes('判定通过'));
});

test('report supports wrapped result records and elevates settlement drop risk',()=>{
  const p={uid:'A-1',id:'A',l:1000,w:400,h:900,weight:100,x:0,y:0,z:0,layer:1,containerIndex:0};
  const report=buildReportHTML({cargo:[{...p,qty:1,cogAssumed:true}],container:CONTAINERS['20gp'],plan:{containerCount:1,placements:[p]},scenario:'turn',strength:1,results:{0:{scenario:'turn',strength:1,createdAt:'2026-12-04',result:{complete:true,duration:6,metrics:[{uid:'A-1',displacementMm:1,tiltDeg:.1,settlingDropMm:45,status:'within-model'}]}}}});
  assert.ok(report.includes('静置下沉 mm'));
  assert.ok(report.includes('触发风险阈值'));
  assert.ok(report.includes('重心高度待核对'));
});

test('report shows source estimates, unchanged remarks, support chain, current top load and unknown capacity',async()=>{
  const imported=await importCargoFile(mergedWorkbook());
  const lower={...imported.cargo[0],uid:'26-1',displayId:'26',cargoId:'26',qty:1,l:1000,w:900,h:600,x:100,y:0,z:100,containerIndex:0,layer:1};
  const upper={...imported.cargo[1],uid:'27-1',displayId:'27',cargoId:'27',qty:1,l:1000,w:1000,h:600,x:100,y:600,z:50,containerIndex:0,layer:2,supportUid:lower.uid};
  const report=buildReportHTML({projectName:'来源/叠放测试',cargo:imported.cargo,container:CONTAINERS['20gp'],plan:{containerCount:1,placements:[lower,upper],unplaced:[]},importWarnings:imported.warnings});
  assert.ok(report.includes('总毛重（原表估算）'));
  assert.ok(report.includes('498.90048 kg'));
  assert.ok(report.includes('毛重（原表估算） kg'));
  assert.ok(report.includes('K5*160'));
  assert.ok(report.includes('160 kg/m³'));
  assert.ok(report.includes('箱脚 70 mm；顶板 9 mm\n螺丝 8 包 &lt;保留&gt;'));
  assert.ok(report.includes('箱内数量（原表）'));assert.ok(report.includes('订单数量（原表）'));
  assert.ok(report.includes('总表 / 第 5 行'));
  assert.ok(report.includes('26# → 27#'));
  assert.ok(report.includes('<td>26#</td><td>26#</td><td>118.56</td>'));
  assert.ok(report.includes('x 0% / z 10%'));
  assert.ok(report.includes('未知（规则试排，承载未验证）'));
  assert.ok(report.includes('刚体模型内通过'));
  assert.ok(report.includes('草案（未全部通过）'));
  assert.ok(!report.includes('允许 / 0 kg'));
  const label=makePlanSVG([{...lower,l:2000,w:1000,h:2550}],CONTAINERS['20gp'],1);
  assert.ok(label.includes('26# H2550'));
});

function verifiedFixture() {
  const cargo=normalizeCargo([{id:'A',name:'模型试样',l:1000,w:800,h:500,weight:100,qty:1,rotatable:true,stackable:false,maxTopLoad:0,cog:.4,friction:.8,supportType:'flat'}]);
  const container={...CONTAINERS['20gp']};
  const plan=planCargo(cargo,container);
  const cases=[];
  for(let containerIndex=0;containerIndex<plan.containerCount;containerIndex++) {
    const placements=plan.placements.filter(p=>p.containerIndex===containerIndex);
    for(const scenario of REQUIRED_SCENARIOS) {
      const result={complete:true,scenario,strength:1,frictionMultiplier:1,engine:PHYSICS_INFO.engine,duration:PHYSICS_INFO.settleTime+PHYSICS_INFO.testTime,simulatedTime:PHYSICS_INFO.settleTime+PHYSICS_INFO.testTime,timestep:PHYSICS_INFO.timestep,metrics:placements.map(p=>({uid:p.uid,id:p.id,displacementMm:1,tiltDeg:.1,dropMm:0,settlingDropMm:0,maxSpeedMps:.01,wallContact:false,status:'within-model'})),events:[],notes:[]};
      cases.push({containerIndex,scenario,status:'passed',complete:true,result,issues:[],fingerprint:fingerprintCase({placements,container,scenario})});
    }
  }
  const suite={version:1,strength:1,status:'passed',allPassed:true,fingerprint:fingerprintPlan({cargo,container,plan}),requiredScenarios:[...REQUIRED_SCENARIOS],thresholds:{...MOTION_THRESHOLDS},engine:PHYSICS_INFO.engine,cases,attempts:[{index:1,name:'测试候选',status:'passed',containerCount:plan.containerCount,unplacedCount:0,completedCases:cases.length,passedCases:cases.length,failedCases:0,summary:'全部必测完成'}]};
  return {cargo,container,plan,suite};
}

function spacedDraftFixture() {
  const cargo=normalizeCargo(['A','B'].map(id=>({id,name:'箱',l:1200,w:1000,h:600,weight:100,qty:1,rotatable:false,stackable:false,maxTopLoad:0,cog:.4,friction:.8,supportType:'flat'})));
  const container={...CONTAINERS['20gp']};
  const plan=validateRestoredPlan({containerCount:1,unplaced:[],placements:cargo.map((p,i)=>({...p,uid:`${p.id}-1`,cargoId:p.id,rotated:false,containerIndex:0,x:i?4000:0,y:0,z:0}))},cargo,container);
  const suite=structuredClone(verifiedFixture().suite);
  suite.fingerprint=fingerprintPlan({cargo,container,plan});
  suite.attempts=[];
  suite.cases=suite.cases.map(entry=>({...entry,fingerprint:fingerprintCase({placements:plan.placements,container,scenario:entry.scenario}),result:{...entry.result,metrics:plan.placements.map(p=>({...entry.result.metrics[0],uid:p.uid,id:p.id}))}}));
  return {cargo,container,plan,suite};
}

test('report recalculates avoidable gaps and cannot release a layout with forged quality labels',()=>{
  const data=spacedDraftFixture();
  const quality=getPackingQuality(data.plan.placements,data.container);
  assert.ok(quality.issues.some(issue=>issue.code==='avoidable-longitudinal-gap'));
  data.plan.packingQuality={issues:[],containers:[{tailSpaceMm:0,connectedGroupCount:999}]};
  data.plan.layoutPassed=true;
  data.suite.layoutRejected=false;
  data.suite.layoutIssues=[];
  assert.throws(()=>buildReportHTML({...data,planOnly:true}),/最终输出条件/);
  const html=buildReportHTML(data);
  const section=html.match(/<section class="packing-quality">([\s\S]*?)<\/section>/)?.[1];
  assert.ok(section.includes('排放复核未通过'));
  assert.ok(section.includes('1200–4000 mm（长 2800 mm'));
  assert.ok(section.includes('<td>2400 / 5200</td><td>600</td>'));
  assert.ok(!section.includes('999'));
  assert.ok(html.includes('草案（未全部通过）'));
});

test('layout rejection reports zero transport runs distinctly from motion failures and retains all required cases',()=>{
  const data=spacedDraftFixture();
  const layoutIssues=getPackingQuality(data.plan.placements,data.container).issues.map(issue=>issue.message);
  data.suite={...data.suite,status:'failed',allPassed:false,layoutRejected:true,layoutIssues,completedCases:0,passedCases:0,failedCases:0,
    cases:data.suite.cases.map(entry=>({...entry,status:'not-run',complete:false,result:null,issues:['排放复核未通过，本项未运行。']})),
    attempts:[{index:1,name:'有空段的排法',status:'failed',containerCount:1,unplacedCount:0,layoutRejected:true,layoutIssueCount:layoutIssues.length,completedCases:0,passedCases:0,failedCases:0,summary:'排放复核未通过，未运行运输测试。'}],
  };
  const html=buildReportHTML(data);
  assert.ok(html.includes('本候选在排放复核阶段已淘汰，未运行运输测试'));
  assert.ok(html.includes('未运行运输测试（0 / 6 项完成）'));
  assert.ok(html.includes('排放淘汰 · 未运行运输测试'));
  assert.ok(html.includes('未通过 0 项 · 未完成 / 未运行 6 项'));
  assert.ok(html.includes('未满足的排放复核要求'));
  assert.equal((html.match(/<td>未运行<\/td>/g)||[]).length,REQUIRED_SCENARIOS.length);
  assert.throws(()=>buildReportHTML({...data,planOnly:true}),/最终输出条件/);
});

function verifiedTimberFixture() {
  const cargo=normalizeCargo([
    {id:'A',l:1200,w:1000,h:600,weight:200},
    {id:'B',l:1150,w:960,h:500,weight:80},
    {id:'C',l:1120,w:920,h:400,weight:50},
    {id:'D',l:1200,w:700,h:500,weight:180},
    {id:'E',l:1120,w:400,h:400,weight:60},
  ].map(p=>({...p,qty:1,rotatable:false,stackable:true,maxTopLoad:null,topLoadAssumed:true,cog:.5,friction:.3,supportType:'flat'})));
  const container={...CONTAINERS['20gp']};
  const coordinates=[[200,0,200],[200,600,200],[200,1100,200],[0,0,1500],[0,500,1600]];
  const plan=validateRestoredPlan({containerCount:1,unplaced:[],placements:cargo.map((p,i)=>({...p,uid:`${p.id}-1`,cargoId:p.id,rotated:false,containerIndex:0,x:coordinates[i][0],y:coordinates[i][1],z:coordinates[i][2]}))},cargo,container);
  const blockingMode='timber-preview';
  const blockingSettings={thicknessMm:TIMBER_BLOCKING_INFO.thicknessMm,widthMm:TIMBER_BLOCKING_INFO.widthMm,clearanceMm:TIMBER_BLOCKING_INFO.clearanceMm,connectionModel:TIMBER_BLOCKING_INFO.connectionModel};
  const timberBlocking=buildTimberBlocking(plan.placements,container);
  const timberConnections=timberBlocking.strips.flatMap(board=>board.memberUids.filter(uid=>uid!==board.lowerUid).map(uid=>({boardId:board.id,baseUid:board.lowerUid,memberUid:uid,model:TIMBER_BLOCKING_INFO.connectionModel})));
  const base=verifiedFixture().suite;
  const cases=REQUIRED_SCENARIOS.map(scenario=>{
    const result={...base.cases[0].result,scenario,blockingMode,blockingCapacityVerified:false,blockingModelVersion:TIMBER_BLOCKING_INFO.version,blockingSettings,timberBlocking,timberConnections,
      metrics:plan.placements.map(p=>({uid:p.uid,id:p.id,displacementMm:1,tiltDeg:.1,dropMm:0,settlingDropMm:0,maxSpeedMps:.01,wallContact:false,status:'within-model'}))};
    return {containerIndex:0,scenario,status:'conditional',complete:true,result,issues:[],fingerprint:fingerprintCase({placements:plan.placements,container,scenario,blockingMode})};
  });
  const suite={...base,status:'conditional',allPassed:false,motionWithinThresholds:true,blockingMode,blockingCapacityVerified:false,blockingModelVersion:TIMBER_BLOCKING_INFO.version,blockingSettings,
    fingerprint:fingerprintPlan({cargo,container,plan,blockingMode}),cases,attempts:[{index:1,name:'齐边连接板试算',status:'conditional',blockingMode,containerCount:1,unplacedCount:0,completedCases:6,conditionalCases:6,passedCases:0,failedCases:0}]};
  return {cargo,container,plan,suite};
}

test('completed nailed-board previews report a three-box group, missing board space and conditional status',()=>{
  const data=verifiedTimberFixture();
  const release=getReleaseStatus(data);
  assert.equal(release.matchesCurrent,true,release.reasons.join('; '));
  assert.equal(release.ready,false);
  assert.throws(()=>buildReportHTML({...data,planOnly:true}),/最终输出条件/);
  const blocking=data.suite.cases[0].result.timberBlocking;
  assert.equal(blocking.groups.length,2);
  assert.equal(blocking.strips.length,1);
  const board=blocking.strips[0];assert.deepEqual(board.memberUids,['A-1','B-1','C-1']);
  assert.ok(blocking.groups.some(group=>!group.connectionPossible));
  const html=buildReportHTML(data);
  assert.ok(html.includes('1 组没有可安装的连续连接板，未建立木板连接'));
  assert.ok(html.includes('排放复核未通过'));
  assert.ok(html.includes('运动未超限 · 固定能力待核'));
  assert.ok(html.includes('运动未超限 / 固定能力待核 6 项'));
  assert.ok(html.includes('通过 0 项'));
  assert.ok(html.includes('未通过 0 项 · 未完成 / 未运行 0 项'));
  assert.ok(html.includes('本柜全部必测工况的理想刚性连接试算'));
  assert.ok(html.includes('木板厚 25 mm、宽 100 mm 暂定'));
  assert.ok(html.includes('A# [A-1] → B# [B-1] → C# [C-1]'));
  assert.ok(html.includes(board.id));
  assert.ok(html.includes(`<td>${board.x} / ${board.y} / ${board.z}</td><td>${board.l} × ${board.w} × ${board.h}</td>`));
  assert.ok(html.includes('共同齐平面'));
  assert.ok(html.includes('未建立连接；保留依靠侧齐平，另行设计连接方式'));
  assert.ok(html.includes('所需水平约束力 N'));
  assert.ok(html.includes('木板、钉子、箱板及各连接点承载能力未知'));
  assert.ok(html.includes('分别钉在同组每只箱子上'));
  assert.ok(!html.includes('只固定在下箱'));
  assert.ok(!html.includes('理想刚性碰撞预览'));
  const baseline=buildReportHTML({...data,suite:null});
  assert.ok(baseline.includes('连续木板仅为当前箱位的连接建议，未计入本次无连接板基线模拟'));
  for(const mutate of [
    r=>{r.timberBlocking.strips[0].x+=1;},
    r=>{r.timberBlocking.strips[0].memberUids.pop();},
    r=>{r.timberBlocking.groups[0].memberUids.pop();},
    r=>{r.blockingSettings.widthMm+=1;},
    r=>{r.blockingSettings.connectionModel='loose-contact';},
    r=>{r.timberConnections.pop();},
  ]){
    const tampered=structuredClone(data);
    // Each synthetic case shares the pristine geometry object; isolate the case
    // being changed just as independently recorded simulator results would be.
    tampered.suite.cases[0].result=structuredClone(tampered.suite.cases[0].result);
    mutate(tampered.suite.cases[0].result);
    const invalid=buildReportHTML(tampered);
    assert.ok(invalid.includes('运动未超限 / 固定能力待核 5 项'));
    assert.ok(invalid.includes('未完成 / 未运行 1 项'));
    assert.ok(invalid.includes('连接板模式、暂定几何、连接假设或成员箱与本次工况记录不匹配'));
  }
});

test('report distinguishes the wall alignment face from the actual timber mounting face',()=>{
  const cargo=normalizeCargo([
    {id:'L',l:1200,w:1000,h:600,weight:200},
    {id:'U',l:1120,w:400,h:400,weight:80},
  ].map(p=>({...p,qty:1,rotatable:false,stackable:true,maxTopLoad:null,topLoadAssumed:true,cog:.5,friction:.3,supportType:'flat'})));
  const container={...CONTAINERS['20gp']};
  const plan=validateRestoredPlan({containerCount:1,unplaced:[],placements:cargo.map((p,i)=>({...p,uid:`${p.id}-1`,cargoId:p.id,rotated:false,containerIndex:0,x:200+(i?80:0),y:i?600:0,z:0}))},cargo,container);
  const group=buildTimberBlocking(plan.placements,container).groups[0];
  assert.equal(group.alignment.selectedFace,'z-');
  assert.equal(group.alignment.source,'wall');
  assert.equal(group.selectedFace,'x+');
  const html=buildReportHTML({cargo,container,plan});
  assert.ok(html.includes('依靠侧 / 实际接触'));
  assert.ok(html.includes('木板安装面 / 连接板 ID'));
  assert.ok(html.includes('z− 左侧 · 柜壁'));
  assert.ok(html.includes('x+ 柜门'));
  assert.ok(html.includes('柜壁覆盖本箱高度 400 mm'));
  assert.ok(html.includes('依靠侧与木板安装面可以不同'));
  assert.ok(html.includes('各层均有侧面接触（几何核对）'));
});

test('report identifies bottom-only neighbor contact without claiming the upper box has support',()=>{
  const cargo=normalizeCargo([
    {id:'L',l:1200,w:1000,h:600,weight:200},
    {id:'U',l:1120,w:400,h:400,weight:80},
    {id:'N',l:1200,w:200,h:500,weight:100},
  ].map(p=>({...p,qty:1,rotatable:false,stackable:true,maxTopLoad:null,topLoadAssumed:true,cog:.5,friction:.3,supportType:'flat'})));
  const container={...CONTAINERS['20gp']};
  const coordinates=[[200,0,200],[200,600,200],[200,0,0]];
  const plan=validateRestoredPlan({containerCount:1,unplaced:[],placements:cargo.map((p,i)=>({...p,uid:`${p.id}-1`,cargoId:p.id,rotated:false,containerIndex:0,x:coordinates[i][0],y:coordinates[i][1],z:coordinates[i][2]}))},cargo,container);
  const group=buildTimberBlocking(plan.placements,container).groups[0];
  assert.equal(group.alignment.selectedFace,null);
  assert.equal(group.alignment.fullySupported,false);
  const side=group.alignment.supports.find(s=>s.face==='z-');
  assert.equal(side.memberContacts.find(c=>c.uid==='L-1').contact,true);
  assert.equal(side.memberContacts.find(c=>c.uid==='U-1').contact,false);
  const html=buildReportHTML({cargo,container,plan,suite:{alignmentIssues:['上层 U# 的依靠侧待核对 <保留>']}});
  assert.ok(html.includes('未找到各层均有实际接触的依靠侧'));
  assert.ok(html.includes('N# [N-1]：高 500 × 横向 1200 mm'));
  assert.ok(html.includes('无同高度侧面接触'));
  assert.ok(html.includes('只有下箱接触矮邻箱时，不算整列各层都有依靠'));
  assert.ok(html.includes('未满足的齐平依靠规则'));
  assert.ok(html.includes('上层 U# 的依靠侧待核对 &lt;保留&gt;'));
  assert.ok(!html.includes('各层均有侧面接触（几何核对）'));
});

test('final plan export rejects manual-only results and missing suite',()=>{
  const data=verifiedFixture();
  assert.throws(()=>buildReportHTML({...data,suite:null,planOnly:true,results:{0:data.suite.cases[0]}}),/最终输出条件/);
  const draft=buildReportHTML({...data,suite:null,results:{0:data.suite.cases[0]}});
  assert.ok(draft.includes('草案（未全部通过）'));
  assert.ok(draft.includes('单项调试结果不计入最终放行'));
  for(const name of ['静置重力','陆运急刹','起步加速'])assert.ok(draft.includes(name));
});

test('only a current complete six-case suite unlocks the model-verified plan',()=>{
  const data=verifiedFixture();
  const release=getReleaseStatus(data);
  assert.equal(release.ready,true,release.reasons.join('; '));
  const html=buildReportHTML({...data,planOnly:true});
  assert.ok(html.includes('模型验证排柜方案'));
  assert.ok(html.includes('通过 6 项'));
  assert.ok(html.includes('运输下落'));
  assert.ok(html.includes('自动换排尝试'));
  assert.ok(html.includes('海运项目为示意性'));
  assert.ok(!html.includes('草案（未全部通过）'));
});

test('missing, failed, nonfinite and stale suites cannot export a final plan',()=>{
  const missing=verifiedFixture();missing.suite.cases.pop();
  assert.throws(()=>buildReportHTML({...missing,planOnly:true}),/最终输出条件/);
  const failed=verifiedFixture();failed.suite.cases[1].result.metrics[0].displacementMm=50;failed.suite.cases[1].status='failed';failed.suite.status='failed';failed.suite.allPassed=false;
  assert.throws(()=>buildReportHTML({...failed,planOnly:true}),/最终输出条件/);
  const draft=buildReportHTML(failed);
  assert.ok(draft.includes('未通过箱体定位'));
  assert.ok(draft.includes('草案（未全部通过）'));
  const nonfinite=verifiedFixture();nonfinite.suite.cases[0].result.metrics[0].dropMm=NaN;
  assert.throws(()=>buildReportHTML({...nonfinite,planOnly:true}),/最终输出条件/);
  const stale=verifiedFixture();stale.plan.placements[0].x+=10;
  assert.throws(()=>buildReportHTML({...stale,planOnly:true}),/最终输出条件/);
  assert.ok(buildReportHTML(stale).includes('记录已失效'));
});

test('forged allPassed, partial inventory and wrong case fingerprint do not unlock output',()=>{
  const forged=verifiedFixture();forged.suite.cases=[];
  assert.throws(()=>buildReportHTML({...forged,planOnly:true}),/最终输出条件/);
  const partial=verifiedFixture();partial.cargo[0].qty=2;
  assert.throws(()=>buildReportHTML({...partial,planOnly:true}),/最终输出条件/);
  const wrong=verifiedFixture();wrong.suite.cases[0].fingerprint='old-case';
  assert.throws(()=>buildReportHTML({...wrong,planOnly:true}),/最终输出条件/);
  assert.ok(buildReportHTML(wrong).includes('无法核对'));
});
