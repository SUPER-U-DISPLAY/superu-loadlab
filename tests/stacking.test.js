import test from 'node:test';
import assert from 'node:assert/strict';
import {STACKING_RULES,STACKING_RULE_VERSION,stackSupportGeometry,canSupportLoad,commonFlushFaces} from '../src/stacking.js';
import {normalizeCargo,sampleCargo,stabilityDemo} from '../src/model.js';

const lower=(changes={})=>({id:'B',uid:'B-1',x:1000,y:0,z:300,l:1000,w:800,h:600,containerIndex:0,stackable:true,maxTopLoad:300,weight:100,...changes});
const upper=(changes={})=>({id:'A',uid:'A-1',x:1000,y:600,z:300,l:1000,w:800,h:600,containerIndex:0,weight:100,...changes});
const cargo=(changes={})=>({id:'A',name:'包装 A',l:1000,w:800,h:600,weight:100,qty:1,...changes});

test('one versioned rule separates provisional near-edge tolerance from confirmed overhang',()=>{
  assert.equal(STACKING_RULE_VERSION,'compact-nose-door-modules-v8');
  assert.equal(STACKING_RULES.version,STACKING_RULE_VERSION);
  assert.equal(STACKING_RULES.maxTotalOverhangRatio,0.1);
  assert.equal(STACKING_RULES.maxNearEdgeDifferenceRatio,0.1);
  assert.equal(STACKING_RULES.nearEdgeToleranceAssumed,true);
  assert.equal(STACKING_RULES.toleranceMm,0.1);
  assert.equal(STACKING_RULES.supportMode,'single-package');
  assert.equal(STACKING_RULES.weightOrder,'soft-preference');
  assert.equal(STACKING_RULES.stackHeightCountsForOrder,true);
  assert.equal(STACKING_RULES.alignment,'supported-shared-flush-face');
  assert.equal(STACKING_RULES.sideBoardThicknessMm,25);
  assert.equal(STACKING_RULES.sideBoardWidthMm,100);
  assert.equal(STACKING_RULES.sideBoardGeometryAssumed,true);
  assert.ok(Object.isFrozen(STACKING_RULES));
});

test('same specification stacks exactly and different heights with the same base also fit',()=>{
  const exact=stackSupportGeometry(upper(),lower());
  assert.equal(exact.valid,true);
  assert.equal(exact.sameSpec,true);
  assert.equal(exact.sameFootprint,true);
  assert.deepEqual(exact.contact,{x:1000,z:300,l:1000,w:800});
  assert.deepEqual(exact.overhang,{x:0,z:0});
  assert.deepEqual(exact.alignedAxes,['x','z']);
  assert.equal(exact.overlapArea,800000);
  assert.equal(exact.supportRatio,1);
  const shorter=stackSupportGeometry(upper({h:450}),lower());
  assert.equal(shorter.valid,true);
  assert.equal(shorter.sameSpec,false);
  assert.equal(shorter.sameFootprint,true);
});

test('one near corresponding edge permits a nested stack while unrelated small boxes remain excluded',()=>{
  const aligned=stackSupportGeometry(upper({w:700,z:350}),lower());
  assert.equal(aligned.valid,true);
  assert.deepEqual(aligned.alignedAxes,['x']);
  assert.equal(aligned.sameFootprint,false);
  const near=stackSupportGeometry(upper({l:900,w:700,x:1000,z:350}),lower());
  assert.equal(near.valid,true);
  assert.deepEqual(near.alignedAxes,[]);
  assert.deepEqual(near.nearAxes,['x']);
  assert.deepEqual(near.matchingAxes,['x']);
  assert.equal(near.usesNearEdgeMatch,true);
  assert.equal(near.edgeDifferenceRatio.x,0.1);
  assert.deepEqual(near.overhang,{x:0,z:0});
  const unmatched=stackSupportGeometry(upper({l:800,w:600,x:1100,z:400}),lower());
  assert.equal(unmatched.valid,false);
  assert.match(unmatched.reason,/对应边尺寸相近/);
});

test('near-edge tolerance uses the larger corresponding edge and does not waive overhang',()=>{
  assert.equal(stackSupportGeometry(upper({l:900,w:700,x:1000,z:350}),lower()).valid,true);
  assert.equal(stackSupportGeometry(upper({l:899.8,w:700,x:1000,z:350}),lower()).valid,false);
  const oversize=stackSupportGeometry(upper({l:900,w:1000,x:1000,z:200}),lower());
  assert.deepEqual(oversize.matchingAxes,['x']);
  assert.equal(oversize.valid,false);
  assert.equal(oversize.overhang.z,0.2);
  assert.match(oversize.reason,/两端合计外伸/);
});

test('near edges require one flush end and reject a centred or drifting near match',()=>{
  for(const x of [1000,1050]){
    const g=stackSupportGeometry(upper({l:950,w:600,x,z:400}),lower());
    assert.equal(g.valid,true);
    assert.deepEqual(g.nearAxes,['x']);
  }
  assert.equal(stackSupportGeometry(upper({l:950,w:600,x:1025,z:400}),lower()).valid,false);
  assert.equal(stackSupportGeometry(upper({l:950,w:600,x:1010,z:400}),lower()).valid,false);
  assert.equal(stackSupportGeometry(upper({l:950,w:760,x:1025,z:320}),lower()).valid,false,'centring both near dimensions creates no shared side');
});

test('a three-box board requires the same flush face throughout and ignores support metadata',()=>{
  const root=lower(),middle=upper({l:950,w:760,x:1050,z:320}),top=upper({uid:'C-1',l:900,w:720,x:1100,y:1200,z:340});
  assert.deepEqual(commonFlushFaces([root,middle,top]),['x+']);
  assert.deepEqual(commonFlushFaces([top,{...root,supportUid:'forged'},middle]),['x+']);
  const switched={...top,x:1050};
  assert.equal(stackSupportGeometry(middle,root).valid,true);
  assert.equal(stackSupportGeometry(switched,middle).valid,true);
  assert.deepEqual(commonFlushFaces([root,middle,switched]),[],'valid pairs cannot alternate right and left alignment');
  assert.deepEqual(commonFlushFaces([root,middle,{...top,containerIndex:1}]),[]);
  assert.deepEqual(commonFlushFaces([root,middle,{...top,y:1400}]),[]);
});

test('a shared wall-facing plane is independent of which dimension establishes near-edge eligibility',()=>{
  const b=lower({x:3000,z:0,l:2700,w:1700,h:1480});
  const u=upper({x:3120,z:0,y:1480,l:2580,w:880,h:1000});
  const support=stackSupportGeometry(u,b);
  assert.equal(support.valid,true);
  assert.deepEqual(support.matchingAxes,['x']);
  assert.ok(support.edgeDifferenceRatio.z>0.1,'widths need not be near when lengths already match');
  assert.deepEqual(commonFlushFaces([b,u]),['x+','z-']);
  assert.equal(stackSupportGeometry({...u,l:2100},b).valid,false,'a coplanar side does not waive near-size eligibility');
});

test('total overhang uses upper dimensions, includes both ends, and permits exactly ten percent',()=>{
  const base=lower({l:900});
  const oneEnd=stackSupportGeometry(upper(),base);
  assert.equal(oneEnd.valid,true);
  assert.equal(oneEnd.overhang.x,0.1);
  assert.equal(oneEnd.supportRatio,0.9);
  assert.deepEqual(oneEnd.alignedAxes,['z']);
  const twoEnds=stackSupportGeometry(upper({x:950}),base);
  assert.equal(twoEnds.valid,true);
  assert.equal(twoEnds.overhang.x,0.1);
  assert.deepEqual(twoEnds.contact,{x:1000,z:300,l:900,w:800});
  const tooMuch=stackSupportGeometry(upper({l:1200,x:850}),lower());
  assert.equal(tooMuch.valid,false);
  assert.ok(tooMuch.overhang.x>0.1);
  assert.match(tooMuch.reason,/两端合计外伸/);
  const axisZ=stackSupportGeometry(upper({w:1000,z:250}),lower({w:900}));
  assert.equal(axisZ.valid,true);
  assert.equal(axisZ.overhang.z,0.1);
});

test('equal dimensions alone do not permit drifting along both matching axes',()=>{
  const shifted=stackSupportGeometry(upper({x:1010,z:310}),lower());
  assert.equal(shifted.sameFootprint,true);
  assert.equal(shifted.sameSpec,true);
  assert.equal(shifted.valid,false);
  assert.deepEqual(shifted.alignedAxes,[]);
  assert.match(shifted.reason,/对齐/);
});

test('support requires coplanar faces, same container, and positive single-box contact',()=>{
  for(const delta of [-0.11,0.11,1,100]){
    const result=stackSupportGeometry(upper({y:600+delta}),lower());
    assert.equal(result.valid,false);
    assert.match(result.reason,/同一标高/);
  }
  assert.equal(stackSupportGeometry(upper({y:600.1}),lower()).valid,true);
  assert.equal(stackSupportGeometry(upper({containerIndex:1}),lower()).valid,false);
  assert.equal(stackSupportGeometry(upper({x:2000}),lower()).valid,false);
  assert.equal(stackSupportGeometry(upper({x:1990}),lower()).valid,false);
});

test('the 0.1 mm geometry tolerance does not grant another percentage of overhang',()=>{
  const base=lower({l:900});
  assert.equal(stackSupportGeometry(upper({x:1000.09}),base).valid,true);
  assert.equal(stackSupportGeometry(upper({x:1000.11}),base).valid,false);
  assert.equal(stackSupportGeometry(upper({z:300.09}),lower()).valid,true);
  assert.equal(stackSupportGeometry(upper({x:1000.11,z:300.11}),lower()).valid,false);
});

test('two undersized supports cannot be merged into an arbitrary bridge',()=>{
  const u=upper({l:2000});
  const left=lower(),right=lower({x:2000,uid:'C-1'});
  assert.equal(stackSupportGeometry(u,left).valid,false);
  assert.equal(stackSupportGeometry(u,right).valid,false);
  assert.equal(stackSupportGeometry(u,[left,right]).valid,false);
});

test('malformed geometry is rejected without returning nonfinite contact data',()=>{
  for(const changes of [{x:NaN},{y:Infinity},{l:0},{w:-1},{h:'600'}]){
    const result=stackSupportGeometry(upper(changes),lower());
    assert.equal(result.valid,false);
    assert.ok(Object.values(result.contact).every(Number.isFinite));
  }
});

test('known load limits are hard while upper versus lower weight ordering stays soft',()=>{
  assert.equal(canSupportLoad(lower({weight:10}),250),true);
  assert.equal(canSupportLoad(lower(),300),true);
  assert.equal(canSupportLoad(lower(),300.0001),false);
  assert.equal(canSupportLoad(lower({maxTopLoad:0}),0),true);
  assert.equal(canSupportLoad(lower({maxTopLoad:0}),0.001),false);
  assert.equal(canSupportLoad(lower({stackable:false,maxTopLoad:1000}),0),false);
  assert.equal(canSupportLoad(lower({maxTopLoad:0.3}),0.1+0.2),true);
});

test('unknown capacity requires explicit null, assumption flag, and permission to stack',()=>{
  const trial=lower({maxTopLoad:null,topLoadAssumed:true});
  assert.equal(canSupportLoad(trial,500),true);
  assert.equal(trial.maxTopLoad,null);
  assert.equal(canSupportLoad({...trial,topLoadAssumed:false},1),false);
  assert.equal(canSupportLoad({...trial,stackable:false},1),false);
  assert.equal(canSupportLoad({...trial,stackable:undefined},1),false);
  for(const cap of [undefined,Infinity,NaN,-1,'500']) assert.equal(canSupportLoad({...trial,maxTopLoad:cap},1),false);
  for(const load of [-1,Infinity,NaN,'100']) assert.equal(canSupportLoad(trial,load),false);
});

test('normalization preserves an explicitly unknown capacity and all estimated input provenance',()=>{
  const source=cargo({stackable:true,maxTopLoad:null,topLoadAssumed:true,weightAssumed:true,weightFormula:'K9*150',sourceSheet:'总表',sourceRow:9,cogAssumed:true,frictionAssumed:true,notes:'原始备注'});
  const normalized=normalizeCargo([source])[0];
  const roundtrip=normalizeCargo(JSON.parse(JSON.stringify([normalized])))[0];
  assert.equal(roundtrip.maxTopLoad,null);
  assert.equal(roundtrip.stackable,true);
  assert.equal(canSupportLoad(roundtrip,200),true);
  for(const key of ['topLoadAssumed','weightAssumed','weightFormula','sourceSheet','sourceRow','cogAssumed','frictionAssumed','notes']) assert.equal(roundtrip[key],source[key]);
  assert.equal(normalizeCargo([cargo({maxTopLoad:0,topLoadAssumed:true})])[0].maxTopLoad,0);
  assert.equal(normalizeCargo([cargo({stackable:false,maxTopLoad:null,topLoadAssumed:true})])[0].maxTopLoad,0);
  assert.throws(()=>normalizeCargo([cargo({maxTopLoad:null})]),/未知上压/);
  for(const value of [-1,Infinity,NaN]) assert.throws(()=>normalizeCargo([cargo({maxTopLoad:value})]),/上压限值/);
});

test('direct API and JSON input without an upper-load limit becomes an explicitly unknown trial',()=>{
  for(const source of [cargo(),cargo({maxTopLoad:undefined}),cargo({maxTopLoad:''}),cargo({maxTopLoad:'   ',topLoadAssumed:false})]){
    const row=normalizeCargo([source])[0];
    assert.equal(row.stackable,true);
    assert.equal(row.maxTopLoad,null);
    assert.equal(row.topLoadAssumed,true);
    assert.equal(canSupportLoad(row,500),true,'trial permission keeps the unknown flag');
    const restored=normalizeCargo(JSON.parse(JSON.stringify([row])))[0];
    assert.equal(restored.maxTopLoad,null);
    assert.equal(restored.topLoadAssumed,true);
  }
});

test('explicit prohibition, zero and numeric capacity are not replaced with unknown defaults',()=>{
  const forbidden=normalizeCargo([cargo({stackable:false})])[0];
  assert.equal(forbidden.stackable,false);
  assert.equal(forbidden.maxTopLoad,0);
  assert.equal(canSupportLoad(forbidden,1),false);
  for(const value of [0,'0',250,'250']){
    const row=normalizeCargo([cargo({maxTopLoad:value})])[0];
    assert.equal(row.maxTopLoad,Number(value));
    assert.notEqual(row.topLoadAssumed,true);
    assert.equal(canSupportLoad(row,Number(value)+1),false);
  }
  for(const source of [sampleCargo(),stabilityDemo().cargo]){
    const rows=normalizeCargo(source);
    rows.forEach((row,i)=>assert.equal(row.maxTopLoad,source[i].maxTopLoad,'explicit demo capacity is preserved'));
  }
});
