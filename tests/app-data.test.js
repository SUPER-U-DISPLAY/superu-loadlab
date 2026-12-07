import test from 'node:test';
import assert from 'node:assert/strict';
import { importCargoFile, buildReportHTML } from '../src/io.js';
import { planCargo, assessLayout } from '../src/planner.js';
import { validateRestoredPlan } from '../src/validation.js';
import { CONTAINERS } from '../src/model.js';

const file = (name, text) => ({ name, size: new TextEncoder().encode(text).length, text: async () => text, arrayBuffer: async () => new TextEncoder().encode(text).buffer });

test('default assumptions survive CSV import, packing, project JSON restore and report', async () => {
  const first = await importCargoFile(file('missing-parameters.csv', '箱号,名称,长度(mm),宽度(mm),高度(mm),毛重(kg),数量\n01,待核对木箱,1200,650,950,145,2'));
  const container = CONTAINERS['20gp'];
  const plan = planCargo(first.cargo, container);
  const exported = { version: 1, cargo: first.cargo, container, plan, scenario: 'turn', strength: 1.3, importWarnings: first.warnings };
  const second = await importCargoFile(file('roundtrip.json', JSON.stringify(exported)));
  const restored = validateRestoredPlan(second.plan, second.cargo, second.container);
  assert.equal(second.scenario, 'turn');
  assert.equal(second.strength, 1.3);
  for (const p of restored.placements) {
    assert.equal(p.cogAssumed, true);
    assert.equal(p.frictionAssumed, true);
    assert.equal(p.supportAssumed, true);
    assert.equal(p.rotatableAssumed, true);
    assert.equal(p.topLoadAssumed, true);
    assert.equal(p.rotatable, false);
    assert.equal(p.stackable, true);
    assert.equal(p.maxTopLoad, null);
  }
  const assessment = assessLayout(restored.placements, container, { scenario: 'settle' });
  assert.equal(new Set(assessment.risks.filter(r => r.kind === 'data').map(r => r.uid)).size, 2);
  assert.ok(restored.warnings.some(w => w.includes('重心')));
  assert.ok(restored.warnings.some(w => w.includes('摩擦')));
  const report = buildReportHTML({ cargo: second.cargo, container, plan: restored, scenario: second.scenario, strength: second.strength, importWarnings: second.importWarnings, assessments: [{ containerIndex: 0, ...assessment }] });
  assert.match(report, /重心高度待核对/);
  assert.match(report, /摩擦系数待校准/);
  assert.match(report, /未知（规则试排，承载未验证）/);
});

test('estimate provenance and original notes survive plan validation and project restore', async () => {
  const source={id:'26',name:'原表包装',l:1200,w:650,h:950,weight:111.15,qty:2,stackable:true,maxTopLoad:null,topLoadAssumed:true,rotatable:false,cog:.5,friction:.3,supportType:'flat',cogAssumed:true,frictionAssumed:true,supportAssumed:true,rotatableAssumed:true,weightAssumed:true,weightSource:'volume-density-estimate',weightDensityKgM3:150,weightFormula:'K9*150',sourceSheet:'总表',sourceRow:9,notes:'木箱脚 70 mm；顶板 9 mm。配件 8 包。',itemsPerBox:7,orderQty:21};
  const first=await importCargoFile(file('source.json',JSON.stringify({version:1,cargo:[source],container:CONTAINERS['40hq']})));
  const plan=planCargo(first.cargo,first.container);
  const second=await importCargoFile(file('saved.json',JSON.stringify({version:1,cargo:first.cargo,container:first.container,plan,importWarnings:first.warnings})));
  const restored=validateRestoredPlan(second.plan,second.cargo,second.container);
  assert.equal(restored.placements.length,2);
  for(const p of restored.placements) {
    for(const key of ['weightAssumed','weightSource','weightDensityKgM3','weightFormula','sourceSheet','sourceRow','notes','itemsPerBox','orderQty'])assert.equal(p[key],source[key],key);
    assert.equal(p.maxTopLoad,null);
    assert.equal(p.topLoadAssumed,true);
  }
  const report=buildReportHTML({cargo:second.cargo,container:second.container,plan:restored});
  assert.match(report,/原表体积 × 密度估算（150 kg\/m³）/);
  assert.match(report,/K9\*150/);
  assert.match(report,/木箱脚 70 mm；顶板 9 mm。配件 8 包。/);
  assert.match(report,/总毛重（原表估算）/);
  assert.match(report,/允许 \/ 未知（规则试排，承载未验证）/);
});
