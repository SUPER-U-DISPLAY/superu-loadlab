import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTAINERS, normalizeCargo, resolveProjectContainer, validateContainer } from '../src/model.js';
import { planCargo } from '../src/planner.js';
import { validateRestoredPlan } from '../src/validation.js';
import { fingerprintPlan } from '../src/workflow.js';

const dimensions=c=>[c.l,c.w,c.h];
const legacy={
  '40hq':{key:'40hq',label:'40HQ 高柜',l:12032,w:2352,h:2698,payload:26500},
  '40gp':{key:'40gp',label:'40GP 普柜',l:12032,w:2352,h:2393,payload:26500},
  '20gp':{key:'20gp',label:'20GP 小柜',l:5898,w:2352,h:2393,payload:28000},
};
const item=(id,changes={})=>({id,name:`箱 ${id}`,l:1000,w:800,h:800,weight:100,qty:1,group:'test',rotatable:false,stackable:false,maxTopLoad:0,cog:0.5,friction:0.3,supportType:'flat',...changes});

test('all three presets use the user-specified usable packing dimensions',()=>{
  assert.deepEqual(dimensions(CONTAINERS['40hq']),[11800,2300,2580]);
  assert.deepEqual(dimensions(CONTAINERS['40gp']),[11800,2300,2280]);
  assert.deepEqual(dimensions(CONTAINERS['20gp']),[5800,2300,2280]);
});

test('saved legacy presets migrate explicitly and invalidate every prior layout',()=>{
  for(const [key,input] of Object.entries(legacy)){
    const before=structuredClone(input);
    const resolved=resolveProjectContainer(JSON.parse(JSON.stringify(input)));
    assert.deepEqual(resolved.container,CONTAINERS[key]);
    assert.equal(resolved.migrated,true);
    assert.equal(resolved.requiresReplan,true);
    assert.deepEqual(resolved.previousDimensions,{l:input.l,w:input.w,h:input.h});
    assert.match(resolved.warning,/旧布局和验证结果须重新计算/);
    assert.deepEqual(input,before,'caller state is not mutated');
    const cargo=normalizeCargo([item('A')]);
    const plan=planCargo(cargo,input);
    assert.equal(validateRestoredPlan(plan,cargo,resolved.container).placements.length,1);
    // Even a fitting old arrangement has a stale physical-test fingerprint.
    assert.notEqual(fingerprintPlan({cargo,container:input,plan}),fingerprintPlan({cargo,container:resolved.container,plan}));
  }
});

test('current presets are stable across repeated resolution and numeric JSON strings',()=>{
  for(const input of Object.values(CONTAINERS)){
    const resolved=resolveProjectContainer({...input,key:input.key.toUpperCase(),l:String(input.l),w:String(input.w),h:String(input.h),payload:String(input.payload)});
    assert.deepEqual(resolved.container,input);
    assert.equal(resolved.migrated,false);
    assert.equal(resolved.requiresReplan,false);
    assert.equal(resolved.warning,'');
    assert.deepEqual(resolveProjectContainer(resolved.container).container,resolved.container);
  }
});

test('custom and unrecognized containers retain explicit dimensions and payload',()=>{
  for(const key of ['custom','warehouse','']){
    const input={...legacy['40hq'],key,payload:23000};
    const resolved=resolveProjectContainer(input);
    assert.deepEqual(resolved.container,input);
    assert.equal(resolved.migrated,false);
    assert.equal(resolved.requiresReplan,false);
  }
  const limited=resolveProjectContainer({...legacy['20gp'],payload:12000});
  assert.equal(limited.container.payload,12000);
  assert.equal(resolveProjectContainer({key:'40hq'}).container.payload,CONTAINERS['40hq'].payload);
  assert.throws(()=>resolveProjectContainer({...legacy['20gp'],payload:-1}),/正数/);
  for(const input of [null,undefined,[],{key:'custom'}, {...legacy['40hq'],key:'custom',w:0}]) assert.throws(()=>resolveProjectContainer(input),/正数/);
  assert.throws(()=>validateContainer(null),/正数/);
});

test('reduced width and height prevent reuse of geometry that only fitted old presets',()=>{
  for(const [key,oldContainer] of Object.entries(legacy)){
    const c=CONTAINERS[key];
    for(const changes of [{w:c.w+10},{h:c.h+10},{l:c.l+10}]){
      const cargo=normalizeCargo([item('A',changes)]);
      const oldPlan=planCargo(cargo,oldContainer);
      assert.equal(oldPlan.placements.length,1);
      assert.throws(()=>validateRestoredPlan(oldPlan,cargo,c),/几何和承载/);
      const newPlan=planCargo(cargo,c);
      assert.equal(newPlan.placements.length,0);
      assert.equal(newPlan.unplaced.length,1);
    }
  }
});

test('synthetic tall packaging fits only 40HQ through its exact height boundary',()=>{
  const heightLimit=CONTAINERS['40hq'].h;
  for(const h of [heightLimit-1,heightLimit,heightLimit+1]){
    const cargo=normalizeCargo([item('tall-boundary',{l:900,w:1100,h,weight:125})]);
    for(const [key,c] of Object.entries(CONTAINERS)){
      const fits=key==='40hq'&&h<=heightLimit;
      const plan=planCargo(cargo,c);
      assert.equal(plan.placements.length,fits?1:0,`${key}: ${h} mm`);
      assert.equal(plan.unplaced.length,fits?0:1,`${key}: ${h} mm`);
    }
  }
});

test('formula weight and unknown physical inputs retain provenance through normalization',()=>{
  const source=item('estimated-carton',{
    l:1200,w:500,h:600,weight:54,
    weightAssumed:true,weightFormula:'D4*150',sourceRow:4,sourceSheet:'Synthetic input',
    notes:'Synthetic carton with estimated mass; test metadata only.',cogAssumed:true,frictionAssumed:true,
    topLoadAssumed:true,supportAssumed:true,rotatableAssumed:true,
  });
  const first=normalizeCargo([source])[0];
  const restored=normalizeCargo(JSON.parse(JSON.stringify([first])))[0];
  for(const key of ['weight','weightAssumed','weightFormula','sourceRow','sourceSheet','notes','cogAssumed','frictionAssumed','topLoadAssumed','supportAssumed','rotatableAssumed']) assert.equal(restored[key],source[key],key);
  assert.equal(restored.weightAssumed,true,'a valid numeric mass remains an estimate');
});
