import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTimberBlocking, TIMBER_BLOCKING_INFO } from '../src/timber.js';

const container={l:12000,w:5000,h:3000};
const lower={uid:'L',id:'L',containerIndex:0,x:5000,y:0,z:1800,l:1200,w:1000,h:300,weight:300,cog:.5,friction:.3};
const upper={uid:'U',id:'U',containerIndex:0,x:5000,y:300,z:1800,l:1120,w:920,h:200,weight:80,cog:.5,friction:.3};
const third={...upper,uid:'T',id:'T',y:500,l:1080,w:900,weight:40};

test('three flush boxes share one full-height external board nailed to all members',()=>{
  const result=buildTimberBlocking([lower,upper,third],container);
  assert.equal(result.strips.length,1);
  assert.equal(result.groups.length,1);
  const group=result.groups[0],board=result.strips[0];
  assert.deepEqual(group.memberUids,['L','U','T']);
  assert.deepEqual(group.commonFaces,['x-','z-']);
  assert.equal(group.selectedFace,'x-');
  assert.equal(group.connectionPossible,true);
  assert.equal(board.lowerUid,'L');
  assert.equal(board.upperUid,'T');
  assert.deepEqual(board.memberUids,group.memberUids);
  assert.equal(board.x+board.l,lower.x);
  assert.equal(board.l,TIMBER_BLOCKING_INFO.thicknessMm);
  assert.equal(board.w,TIMBER_BLOCKING_INFO.widthMm);
  assert.equal(board.y,0);
  assert.equal(board.h,700);
  assert.ok(result.interfaces.every(i=>i.connected&&i.boardIds[0]===board.id));
  assert.equal(result.capacityVerified,false);
  assert.equal(result.geometryAssumed,true);
  assert.equal(result.connectionModel,'ideal-rigid-nailed-group');
});

test('equal footprints permit an external shared side board without exposed top ledges',()=>{
  const result=buildTimberBlocking([lower,{...upper,x:lower.x,z:lower.z,l:lower.l,w:lower.w}],container);
  assert.equal(result.strips.length,1);
  assert.deepEqual(result.groups[0].commonFaces,['x-','x+','z-','z+']);
  assert.equal(result.groups[0].connectionPossible,true);
  assert.ok(result.strips[0].x<lower.x);
});

test('centered near-size boxes and alternating flush sides never create a fictitious full-column connection',()=>{
  const centered=buildTimberBlocking([lower,{...upper,x:5040,z:1840}],container);
  assert.equal(centered.strips.length,0);
  assert.equal(centered.interfaces.length,0);
  assert.ok(centered.issues.some(i=>i.includes('齐边单箱承托')));
  const alternating=buildTimberBlocking([lower,{...upper,w:600},{...third,x:5040,z:1900,w:300}],container);
  assert.equal(alternating.interfaces.length,2);
  assert.equal(alternating.strips.length,0);
  assert.equal(alternating.groups[0].connectionPossible,false);
  assert.deepEqual(alternating.groups[0].commonFaces,[]);
  assert.ok(alternating.interfaces.every(i=>!i.connected));
});

test('a shared face needs actual exterior space and enough width for the connecting board',()=>{
  const oneFaceUpper={...upper,z:2100,w:400};
  const obstruction={...lower,uid:'N',id:'N',x:4975,l:25,h:500,weight:20};
  const blocked=buildTimberBlocking([lower,oneFaceUpper,obstruction],container);
  assert.equal(blocked.strips.length,0);
  assert.ok(blocked.groups[0].issues.some(i=>i.includes('与包装箱相交')));
  const atWall=buildTimberBlocking([{...lower,x:0},{...oneFaceUpper,x:0}],container);
  assert.equal(atWall.strips.length,0);
  assert.ok(atWall.groups[0].issues.some(i=>i.includes('超出柜内计算边界')));
  const narrow=buildTimberBlocking([{...lower,w:80},{...upper,z:1810,w:50}],container);
  assert.equal(narrow.strips.length,0);
  assert.ok(narrow.groups[0].issues.some(i=>i.includes('共同贴板宽度不足')));
});

test('wall alignment is retained while an alternate shared face accepts the board',()=>{
  const base={...lower,x:0},top={...upper,x:0};
  const placements=[base,top],before=structuredClone(placements);
  const result=buildTimberBlocking(placements,container);
  assert.deepEqual(placements,before,'board search must not move wall-aligned cargo');
  const group=result.groups[0],board=result.strips[0];
  assert.deepEqual(group.commonFaces,['x-','z-']);
  assert.equal(group.alignment.selectedFace,'x-');
  assert.equal(group.selectedFace,'z-','board mounting face is distinct from the supporting wall face');
  assert.equal(board.z+board.w,base.z);
  assert.equal(group.connectionPossible,true);
});

test('a shared side plane is real even when only the other dimension is near',()=>{
  const base={...lower,x:25,z:0,l:2700,w:1700};
  const top={...upper,x:145,z:0,l:2580,w:880};
  const result=buildTimberBlocking([base,top],container);
  const group=result.groups[0];
  assert.deepEqual(group.commonFaces,['x+','z-']);
  assert.equal(group.alignment.selectedFace,'z-');
  assert.equal(group.selectedFace,'x+');
  assert.equal(group.connectionPossible,true);
});

test('a corner-flush group keeps contact and remains unconnected if every board face is blocked',()=>{
  const placements=[{...lower,x:0,z:0},{...upper,x:0,z:0}],before=structuredClone(placements);
  const result=buildTimberBlocking(placements,container);
  assert.deepEqual(placements,before);
  assert.equal(result.groups[0].connectionPossible,false);
  assert.deepEqual(result.groups[0].boardIds,[]);
  assert.deepEqual(result.strips,[]);
  assert.ok(result.interfaces.every(i=>!i.connected));
  assert.ok(result.groups[0].issues.every(i=>i.includes('超出柜内计算边界')));
  assert.ok(result.groups[0].alignment.selectedFace,'support contact is retained even without a feasible board');
});

test('neighbor support is derived at each layer and never inferred from lower-only contact',()=>{
  const neighbor={...lower,uid:'N',id:'N',x:4800,l:200};
  const partial=buildTimberBlocking([lower,{...upper,alignment:{selectedFace:'x-',fullySupported:true}},neighbor],container);
  const alignment=partial.groups.find(g=>g.baseUid==='L').alignment;
  assert.equal(alignment.selectedFace,null);
  assert.equal(alignment.fullySupported,false);
  const face=alignment.supports.find(s=>s.face==='x-');
  assert.ok(face.memberContacts.find(c=>c.uid==='L').contact);
  assert.equal(face.memberContacts.find(c=>c.uid==='U').contact,false);

  const supported=buildTimberBlocking([lower,upper,{...neighbor,h:500}],container);
  const group=supported.groups.find(g=>g.baseUid==='L');
  assert.equal(group.alignment.selectedFace,'x-');
  assert.equal(group.alignment.source,'cargo');
  assert.equal(group.alignment.fullySupported,true);
  assert.deepEqual(group.alignment.supportingUids,['N']);
  assert.equal(group.selectedFace,'z-','board fits on the free shared face without penetrating the neighboring cargo');
});

test('derivation ignores untrusted metadata and is stable across input order and cabinets',()=>{
  const a=[lower,{...upper,supportUid:'WRONG',timberBlocking:{capacityVerified:true}},third];
  assert.deepEqual(buildTimberBlocking(a,container),buildTimberBlocking([...a].reverse(),container));
  assert.equal(buildTimberBlocking(a,container).interfaces[0].lowerUid,'L');
  const b=[...a,{...lower,uid:'L2',containerIndex:1},{...upper,uid:'U2',containerIndex:1}];
  const result=buildTimberBlocking(b,container);
  assert.equal(result.strips.length,2);
  assert.equal(result.interfaces.length,3);
  assert.equal(new Set(result.strips.map(s=>s.id)).size,2);
  assert.deepEqual(result.groups.map(g=>g.containerIndex),[0,1]);
});

test('interface demand uses all supported descendants and never becomes a nail-capacity claim',()=>{
  const result=buildTimberBlocking([lower,upper,third],container);
  const row=result.interfaces.find(r=>r.upperUid==='U');
  assert.equal(row.upperGroupMassKg,120);
  assert.deepEqual(row.upperGroupUids,['U','T']);
  const brake=row.directionalDemand.find(d=>d.direction==='x-').cases.find(c=>c.scenario==='brake');
  assert.ok(Math.abs(brake.requiredForceN-588.6)<.00001);
  assert.equal(row.capacityVerified,false);
  assert.ok(result.issues.some(issue=>issue.includes('承载能力未知')));
});
