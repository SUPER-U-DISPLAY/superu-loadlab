import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRestoredPlan } from '../src/validation.js';
import { planCargo, assessLayout } from '../src/planner.js';
import { sampleCargo, stabilityDemo, CONTAINERS, normalizeCargo } from '../src/model.js';
import { buildTimberBlocking } from '../src/timber.js';
import { runAutomaticWorkflow } from '../src/workflow.js';

const clone = v => JSON.parse(JSON.stringify(v));
const c = CONTAINERS['40hq'];
const cargo = sampleCargo();
const plan = planCargo(cargo, c);

test('real sample JSON roundtrip preserves every box position and metrics', () => {
  const restored = validateRestoredPlan(clone(plan), cargo, c);
  assert.equal(restored.placements.length + restored.unplaced.length, cargo.reduce((s, r) => s + r.qty, 0));
  assert.equal(restored.containerCount, plan.containerCount);
  for (const p of restored.placements) {
    const old = plan.placements.find(q => q.uid === p.uid);
    for (const key of ['x', 'y', 'z', 'containerIndex', 'l', 'w', 'h', 'weight', 'layer', 'topLoad']) assert.equal(p[key], old[key], key);
  }
  assert.deepEqual(restored.metrics, plan.metrics);
});

test('teaching demo layout also restores without being automatically repacked', () => {
  const demo = stabilityDemo();
  const restored = validateRestoredPlan(clone(demo), demo.cargo, c);
  assert.equal(restored.placements[0].x, 900);
  assert.equal(restored.placements[2].x, 4300);
});

test('unknown, repeated and missing physical UID are rejected', () => {
  let bad = clone(plan); bad.placements[0].uid = 'FAKE-1';
  assert.throws(() => validateRestoredPlan(bad, cargo, c), /清单以外/);
  bad = clone(plan); bad.placements[1].uid = bad.placements[0].uid;
  assert.throws(() => validateRestoredPlan(bad, cargo, c), /重复/);
  bad = clone(plan); bad.placements.pop();
  assert.throws(() => validateRestoredPlan(bad, cargo, c), /遗漏/);
});

test('dimensions, mass, rotation and cargo identity cannot be forged', () => {
  for (const field of ['l', 'w', 'h', 'weight']) {
    const bad = clone(plan); bad.placements[0][field] += 100;
    assert.throws(() => validateRestoredPlan(bad, cargo, c), /尺寸或毛重/);
  }
  const bad = clone(plan); bad.placements[0].cargoId = 'wrong';
  assert.throws(() => validateRestoredPlan(bad, cargo, c), /标识/);
});

test('saved physical flags, labels, support graph and metrics are rebuilt', () => {
  const bad = clone(plan), first = bad.placements[0];
  first.cog = 0.01; first.friction = 100; first.name = 'forged'; first.maxTopLoad = 1e9; first.supportUid = 'anything'; first.layer = -50; first.topLoad = -99;
  bad.metrics.utilization = 1; bad.containerCount = 10000;
  const restored = validateRestoredPlan(bad, cargo, c);
  const fixed = restored.placements[0], row = cargo.find(r => r.id === fixed.id);
  assert.equal(fixed.cog, row.cog); assert.equal(fixed.friction, row.friction); assert.equal(fixed.name, row.name);
  assert.ok(fixed.layer >= 1); assert.ok(fixed.topLoad >= 0); assert.notEqual(fixed.supportUid, 'anything');
  assert.equal(restored.containerCount, plan.containerCount); assert.equal(restored.metrics.utilization, plan.metrics.utilization);
});

test('invalid coordinates, indices, overlap and unsupported layouts are rejected', () => {
  for (const value of [-1, Infinity, NaN, '0', null]) {
    const bad = clone(plan); bad.placements[0].x = value;
    assert.throws(() => validateRestoredPlan(bad, cargo, c), /位置/);
  }
  for (const value of [-1, 20, 1.5, '0']) {
    const bad = clone(plan); bad.placements[0].containerIndex = value;
    assert.throws(() => validateRestoredPlan(bad, cargo, c), /柜号/);
  }
  let bad = clone(plan); Object.assign(bad.placements[1], { x: bad.placements[0].x, y: bad.placements[0].y, z: bad.placements[0].z, containerIndex: bad.placements[0].containerIndex });
  assert.throws(() => validateRestoredPlan(bad, cargo, c), /核对/);
  bad = clone(plan); bad.placements[0].y += 50;
  assert.throws(() => validateRestoredPlan(bad, cargo, c), /核对/);
});

test('unplaced packages remain exact inventory members and are counted in totals', () => {
  const small = { ...c, l: 1000, w: 1000, h: 1000 };
  const p = planCargo(cargo, small, { maxContainers: 1 });
  const restored = validateRestoredPlan(clone(p), cargo, small);
  assert.equal(restored.unplaced.length, p.unplaced.length);
  assert.equal(restored.metrics.totalPieces, cargo.reduce((s, r) => s + r.qty, 0));
  const bad = clone(p); bad.unplaced.push(clone(bad.unplaced[0]));
  assert.throws(() => validateRestoredPlan(bad, cargo, small), /超过|重复/);
});

test('all sample strategies preserve structural constraints and packing diagnostics stop physics', async () => {
  for (const container of Object.values(CONTAINERS)) for (const strategy of ['stable', 'dense', 'group']) {
    const p = planCargo(normalizeCargo(sampleCargo()), container, { strategy });
    const restored = validateRestoredPlan(clone(p), cargo, container);
    assert.equal(restored.placements.length, 31);
    assert.equal(restored.unplaced.length, 0);
    const high=assessLayout(restored.placements, container, { scenario: 'settle' }).risks.filter(r => r.level === 'high');
    assert.ok(high.every(r=>r.kind==='loading-order'||(r.kind==='packing-quality'&&r.code==='missing-connection-board')),'inventory, support, capacity, side alignment, bounds and collisions stay valid');
    const missing=buildTimberBlocking(restored.placements,container).groups.filter(g=>!g.connectionPossible);
    assert.equal(high.filter(r=>r.kind==='packing-quality').length,missing.length);
    if(['40hq','40gp'].includes(container.key)&&strategy!=='group')assert.equal(high.length,0);
    if(strategy==='group'&&['40hq','40gp'].includes(container.key)){
      assert.equal(missing.length,1);assert.deepEqual([...missing[0].memberUids].sort(),['06-1','06-3']);
    }
    // A sequential exploratory strategy can form a high stack late. The new
    // real-module rule must expose its earlier ordinary rows, not silently
    // reuse the old single-only pass. Such drafts never reach simulation.
    if(high.length){
      let physicsCalls=0;
      const out=await runAutomaticWorkflow({cargo,container,initialPlan:restored,currentPlanOnly:true,evaluate:async()=>{physicsCalls++;throw new Error('Rejected layout must not reach physics');}});
      assert.equal(physicsCalls,0);assert.equal(out.suite.layoutRejected,true);assert.equal(out.suite.status,'failed');
      assert.equal(out.suite.completedCases,0);assert.ok(out.suite.cases.every(c=>c.status==='not-run'&&!c.result));
    }
  }
});

test('unknown capacity and source provenance roundtrip while saved support data is rebuilt', () => {
  const base = { id:'base',name:'底箱',group:'组',l:1000,w:1000,h:1000,weight:50,qty:1,rotatable:false,stackable:true,maxTopLoad:null,topLoadAssumed:true,cog:0.5,friction:0.3,supportType:'flat',weightAssumed:true,weightFormula:'K9*150',weightSource:'volume-density-estimate',weightDensityKgM3:150,sourceRow:9,sourceSheet:'总表',notes:'原始包装备注',itemsPerBox:2,orderQty:2 };
  const upper = { ...base,id:'upper',name:'上箱',h:500,weight:200,sourceRow:10,weightFormula:'K10*150',maxTopLoad:0,topLoadAssumed:false };
  const rows = [base,upper], box = { ...c,l:1000,w:1000,h:1500 };
  const draft = planCargo(rows,box,{strategy:'dense',maxContainers:1});
  assert.equal(draft.unplaced.length,0);
  const forged = clone(draft);
  forged.strategy='stack-tight';
  for(const p of forged.placements){p.weightAssumed=false;p.weightFormula='forged';p.notes='forged';p.itemsPerBox=999;p.topLoad=-1;p.supportContact={x:0,z:0,l:1e9,w:1e9};}
  const restored=validateRestoredPlan(forged,rows,box);
  assert.equal(restored.strategy,'stack-tight');
  assert.equal(restored.placements.find(p=>p.id==='base').maxTopLoad,null);
  assert.equal(restored.placements.find(p=>p.id==='base').topLoad,200);
  for(const p of restored.placements){const source=rows.find(r=>r.id===p.id);for(const field of ['weightAssumed','weightFormula','weightSource','weightDensityKgM3','sourceRow','sourceSheet','notes','itemsPerBox','orderQty'])assert.equal(p[field],source[field]);}
  assert.deepEqual(restored.placements.find(p=>p.id==='upper').supportContact,{x:0,z:0,l:1000,w:1000});
  assert.throws(()=>validateRestoredPlan(forged,[{...base,maxTopLoad:199,topLoadAssumed:false},upper],box),/承载|上压/);
});

test('restoring a zero-capacity stack rejects even a 0.05kg upper load', () => {
  const rows=normalizeCargo([{id:'A',l:1000,w:1000,h:1000,weight:10,qty:1,maxTopLoad:0},{id:'B',l:1000,w:1000,h:100,weight:0.05,qty:1,maxTopLoad:0}]);
  const draft=planCargo(rows,c,{strategy:'floor-tight'});
  const a=draft.placements.find(p=>p.id==='A'),b=draft.placements.find(p=>p.id==='B');
  Object.assign(b,{x:a.x,y:a.y+a.h,z:a.z,containerIndex:a.containerIndex});
  assert.throws(()=>validateRestoredPlan(draft,rows,c),/承载|上压/);
});

test('restoring explicit carton lists rebuilds physical display labels without changing inventory UIDs', () => {
  const rows=normalizeCargo([
    {id:'004--006',l:500,w:500,h:300,weight:10,qty:3,rotatable:false,stackable:false,maxTopLoad:0},
    {id:'99,100',l:500,w:500,h:300,weight:10,qty:2,rotatable:false,stackable:false,maxTopLoad:0},
  ]);
  let position=0;
  const placements=rows.flatMap(row=>Array.from({length:row.qty},(_,i)=>({
    ...row,qty:1,uid:`${row.id}-${i+1}`,cargoId:row.id,pieceIndex:i+1,displayId:'forged',
    x:position++*500,y:0,z:0,containerIndex:0,rotated:false,
  })));
  const restored=validateRestoredPlan({placements,unplaced:[]},rows,c);
  assert.deepEqual(restored.placements.map(p=>p.displayId),['004','005','006','99','100']);
  assert.deepEqual(restored.placements.map(p=>p.uid),placements.map(p=>p.uid));
  assert.deepEqual(restored.placements.map(p=>p.cargoId),placements.map(p=>p.cargoId));
  const unplaced=validateRestoredPlan({placements:[],unplaced:placements},rows,c);
  assert.deepEqual(unplaced.unplaced.map(p=>p.displayId),['004','005','006','99','100']);
});
