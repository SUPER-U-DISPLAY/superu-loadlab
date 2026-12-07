import test from 'node:test';
import assert from 'node:assert/strict';
import {getStackAlignment} from '../src/alignment.js';

const container={l:6000,w:2400,h:2600};
const base={uid:'B',id:'B',x:1000,y:0,z:800,l:1000,w:800,h:600,cog:0.5,containerIndex:0};
const upper={uid:'U',id:'U',x:1000,y:600,z:800,l:950,w:600,h:600,cog:0.5,containerIndex:0};
const neighbor={uid:'N',id:'N',x:1000,y:0,z:0,l:1000,w:800,h:1200,cog:0.5,containerIndex:0};

test('supporting neighbor evidence follows actual side overlap across every height',()=>{
  const result=getStackAlignment([upper,base],[base,upper,neighbor],container);
  assert.equal(result.fullySupported,true);
  assert.equal(result.source,'cargo');
  assert.equal(result.selectedFace,'z-');
  assert.deepEqual(result.supportingUids,['N']);
  const face=result.supports.find(s=>s.face==='z-');
  assert.equal(face.atCgCount,2);
  assert.equal(face.coverageRatio,1);
  assert.equal(face.memberContacts[1].neighbors[0].overlapHeightMm,600);
  assert.equal(face.memberContacts[1].neighbors[0].overlapSpanMm,950);
});

test('short neighbors, gaps, corner-only touch and different cabinets cannot create upper support',()=>{
  const mutations=[{h:500},{z:-1},{x:2000},{containerIndex:1}];
  for(const changes of mutations){
    const result=getStackAlignment([base,upper],[base,upper,{...neighbor,...changes}],container);
    assert.equal(result.fullySupported,false);
    assert.equal(result.selectedFace,null);
    assert.equal(result.source,'none');
  }
  const partial=getStackAlignment([base,upper],[base,upper,{...neighbor,h:500}],container).supports.find(s=>s.face==='z-');
  assert.equal(partial.contactCount,1);
  assert.equal(partial.upperContactCount,0);
  assert.equal(partial.memberContacts.find(c=>c.uid==='U').neighbors.length,0);
});

test('wall support is exact geometry and ignores saved support labels or input order',()=>{
  const members=[{...base,z:0,supportUid:'forged',supportAlignment:{selectedFace:'z+'}},{...upper,z:0}];
  const result=getStackAlignment(members,[...members,neighbor],container);
  assert.equal(result.fullySupported,true);
  assert.equal(result.selectedFace,'z-');
  assert.equal(result.source,'wall');
  assert.equal(result.supports.find(s=>s.face==='z-').memberContacts.every(c=>c.wall),true);
  assert.deepEqual(result,getStackAlignment([...members].reverse(),[neighbor,...members].reverse(),container));
  assert.equal(getStackAlignment(members.map(p=>({...p,z:1})),[],container).fullySupported,false);
});

test('the door plane is observed but cannot supply a planning dependency',()=>{
  const members=[{...base,x:container.l-base.l},{...upper,x:container.l-upper.l}];
  const result=getStackAlignment(members,members,container);
  assert.equal(result.fullySupported,false);
  assert.equal(result.selectedFace,null);
  const door=result.supports.find(s=>s.face==='x+');
  assert.equal(door.source,'none');
  assert.equal(door.memberContacts.every(c=>c.door&&!c.wall&&!c.contact),true);
  assert.match(result.issues.join(' '),/柜门不作为规划依靠/);
  const closedEnd=members.map(p=>({...p,x:0}));
  assert.equal(getStackAlignment(closedEnd,closedEnd,container).selectedFace,'x-');
});

test('contact can be partial without inventing full coverage or a CG-height constraint',()=>{
  const a={...neighbor,h:120,x:1000,y:20,l:100};
  const b={...neighbor,uid:'N2',id:'N2',h:120,x:1000,y:620,l:100};
  const result=getStackAlignment([base,upper],[base,upper,a,b],container);
  assert.equal(result.fullySupported,true,'positive real contact is the alignment gate, not certified load capacity');
  const face=result.supports.find(s=>s.face==='z-');
  assert.equal(face.atCgCount,0);
  assert.ok(face.coverageRatio>0&&face.coverageRatio<0.1);
});
