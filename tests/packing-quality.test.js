import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getCompactionCandidates, getPackingQuality, getLongitudinalSpaceMetrics, PACKING_QUALITY_RULES } from '../src/packing-quality.js';
import { getLoadingOrder } from '../src/loading-order.js';
import { buildTimberBlocking } from '../src/timber.js';

const container={l:11800,w:2300,h:2580,payload:26500};
const box=(uid,changes={})=>({uid,id:uid,containerIndex:0,x:0,y:0,z:0,l:1000,w:1000,h:600,weight:100,cog:.5,friction:.3,...changes});

test('unused doorward length and immovable shape pockets are not packing errors',()=>{
  const rows=[box('A',{l:2000,w:1000}),box('B',{z:1000,w:1300}),box('C',{x:2000,w:2300})];
  const q=getPackingQuality(rows,container);
  assert.equal(q.version,PACKING_QUALITY_RULES.version);
  assert.equal(q.issues.length,0);
  assert.equal(q.containers[0].occupiedLengthMm,3000);
  assert.equal(q.containers[0].tailSpaceMm,8800);
  assert.equal(q.containers[0].continuousLoadedLengthMm,3000);
  assert.deepEqual(q.containers[0].interiorGaps,[]);
});

test('a middle package with slack at both ends moves toward the nose, including an unused 25 mm gap',()=>{
  for(const gap of [10,25,400]){
    const rows=[box('nose',{w:2300}),box('middle',{x:1000+gap,w:2300}),box('doorward',{x:4000,w:2300})];
    const move=getCompactionCandidates(rows,container).find(c=>c.memberUids.length===1&&c.memberUids[0]==='middle');
    assert.ok(move,`a ${gap} mm empty gap is not a blanket board allowance`);
    assert.equal(move.deltaXmm,gap);
    assert.equal(move.placements.find(p=>p.uid==='middle').x,1000);
    assert.ok(getPackingQuality(rows,container).issues.some(i=>i.kind==='packing-quality'));
  }
});

test('partial corridor compaction stops at the real full side-contact window, without creating sliver support',()=>{
  const rows=[box('short-obstacle',{l:3000,w:600,h:600}),box('tall-peer',{x:3000,l:2000,w:600,h:1800}),
    box('low-nose-barrier',{z:600,l:200,w:600,h:100}),
    box('lower',{x:3500,z:600,l:1000,w:600,h:700}),box('upper',{x:3500,z:600,y:700,l:1000,w:600,h:700})];
  const move=getCompactionCandidates(rows,container).find(c=>c.memberUids.length===2&&c.memberUids.includes('lower'));
  assert.ok(move);
  assert.equal(move.deltaXmm,500);
  assert.equal(move.toStartMm,3000);
  assert.equal(buildTimberBlocking(move.placements,container).groups[0].alignment.supports.find(s=>s.face==='z-').coverageRatio,1);
  assert.equal(getPackingQuality(move.placements,container).issues.length,0);
});

test('floor void location uses real ground footprints without double-counting upper boxes',()=>{
  const rows=[box('small',{l:1000,w:700}),box('large',{x:1000,l:1000,w:1600}),box('top',{x:1000,y:600,l:1000,w:1600})];
  const before=getLongitudinalSpaceMetrics(rows,container).containers[0];
  const after=getLongitudinalSpaceMetrics(rows.map(p=>({...p,x:p.uid==='small'?1000:0})),container).containers[0];
  assert.equal(before.floorOccupiedAreaMm2,2300000);
  assert.equal(before.floorInteriorVoidAreaMm2,2300000);
  assert.equal(after.floorInteriorVoidAreaMm2,before.floorInteriorVoidAreaMm2);
  assert.ok(after.floorNoseMomentMm3<before.floorNoseMomentMm3);
  assert.ok(after.floorInteriorVoidCentroidMm>before.floorInteriorVoidCentroidMm);
});

test('a package stops at the real board-width edge even across a small side gap',()=>{
  const rows=[box('wall-base',{l:1170,w:810,h:1280}),box('wall-top',{y:1280,l:1170,w:810,h:1280}),
    box('next-base',{z:810,l:810,w:1170,h:1280}),box('next-top',{z:810,y:1280,l:810,w:1170,h:1280}),
    box('mixed-base',{x:810,z:810,l:810,w:1170,h:1280}),box('mixed-top',{x:860,z:930,y:1280,l:760,w:1050,h:1120}),
    box('end-blocker',{x:1620,z:550,l:3000,w:1450,h:2330}),box('runner',{x:1170,z:2000,l:1930,w:280,h:1690})];
  const move=getCompactionCandidates(rows,container).find(c=>c.memberUids.length===1&&c.memberUids[0]==='runner');
  assert.ok(move);
  assert.equal(move.deltaXmm,210);
  assert.equal(move.toStartMm,960);
  assert.equal(buildTimberBlocking(move.placements,container).groups.filter(g=>g.connectionPossible).length,3);
});

test('all actual complete support faces expose a movable contact corridor beyond the preferred face graph',()=>{
  // Synthetic: both stacks prefer the wall, but their complete end faces
  // connect them. A nose-anchored low piece touches only the front base, so
  // merging every contact would wrongly pin the whole corridor in place.
  const rows=JSON.parse(readFileSync(new URL('./fixtures/alternate-contact-cluster.json',import.meta.url),'utf8'));
  const old=buildTimberBlocking(rows,container);
  assert.equal(old.groups.length,2);
  assert.ok(old.groups.every(g=>g.alignment.source==='wall'));
  const front=old.groups.find(g=>g.baseUid==='front-base');
  assert.ok(front.alignment.supports.some(s=>s.face==='x+'&&s.fullySupported));
  const partial=front.alignment.supports.find(s=>s.face==='z+');
  assert.equal(partial.fullySupported,false);
  assert.equal(partial.contactCount,1,'the anchored piece touches only the lower box');
  const move=getCompactionCandidates(rows,container).find(c=>c.memberUids.length===4&&c.deltaXmm===300);
  assert.ok(move,'complete alternate contacts must expose both stacks without the partial-height anchor');
  assert.deepEqual([...move.memberUids].sort(),['front-base','front-top','rear-base','rear-top']);
  assert.equal(move.toStartMm,0);
  assert.equal(move.occupiedLengthReductionMm,300);
  assert.deepEqual(move.placements.find(p=>p.uid==='anchor'),rows.find(p=>p.uid==='anchor'));
  const next=buildTimberBlocking(move.placements,container);
  assert.equal(old.strips.length,2);
  assert.equal(next.strips.length,2);
  assert.ok(next.groups.every(g=>g.alignment.fullySupported&&g.connectionPossible));
  assert.equal(getLoadingOrder(move.placements,container).violations.length,0);
});

test('isolated three-box stack exposes a removable full-width hole and retains a real 25 mm board slot',()=>{
  const rows=[box('ahead',{l:2000,w:2300,h:1800}),
    box('lower',{x:4500,l:1730,w:1080,h:700}),
    box('middle',{x:4500,y:700,l:1600,w:1000,h:500}),
    box('upper',{x:4500,y:1200,l:1400,w:900,h:500})];
  const before=JSON.stringify(rows),q=getPackingQuality(rows,container);
  assert.equal(q.issues.length,1);
  assert.equal(q.issues[0].code,'avoidable-longitudinal-gap');
  assert.deepEqual(q.containers[0].interiorGaps,[{startMm:2000,endMm:4500,lengthMm:2500,removableMm:2475}]);
  assert.deepEqual(q.issues[0].memberUids,['lower','middle','upper']);
  const best=getCompactionCandidates(rows,container)[0];
  assert.equal(best.deltaXmm,2475);
  assert.equal(best.toStartMm,2025);
  assert.equal(best.placements.length,rows.length);
  assert.equal(JSON.stringify(rows),before,'inspection must never relocate the source plan');
  const after=getPackingQuality(best.placements,container);
  assert.equal(after.issues.length,0);
  assert.equal(after.containers[0].connectedGroupCount,1);
  const timber=buildTimberBlocking(best.placements,container);
  assert.equal(timber.strips[0].x,2000);
  assert.equal(timber.strips[0].l,25);
  assert.equal(timber.groups[0].alignment.fullySupported,true);
});

test('a contact-connected cluster can compact together when moving either stack loses upper side support',()=>{
  const rows=[box('obstacle',{l:1000,w:2000,h:400}),
    box('A',{x:5000}),box('AU',{x:5000,y:600}),
    box('B',{x:5000,z:1000}),box('BU',{x:5000,y:600,z:1000})];
  const candidates=getCompactionCandidates(rows,container);
  const pair=candidates.find(c=>c.memberUids.length===4);
  assert.ok(pair,'jointly moving the real contact component must be considered');
  assert.equal(pair.deltaXmm,4000);
  assert.ok(candidates.every(c=>c.memberUids.length!==2),'an isolated stack cannot leave the other upper unsupported');
  const after=buildTimberBlocking(pair.placements,container);
  assert.equal(after.groups.filter(g=>g.alignment.fullySupported).length,2);
  assert.equal(after.strips.length,2);
  assert.equal(getPackingQuality(pair.placements,container).issues.length,0);
});

test('compaction stops at the large-box frontier when an ordinary item does not fit the real side gap',()=>{
  const rows=[box('main',{l:2000,w:1300,h:2100}),box('ordinary',{x:4000,z:1300,l:2500,w:1000})];
  const candidate=getCompactionCandidates(rows,container).find(c=>c.memberUids.includes('ordinary'));
  assert.ok(candidate);
  assert.equal(candidate.deltaXmm,2000);
  assert.equal(candidate.placements.find(p=>p.uid==='ordinary').x,2000);
  assert.equal(getLoadingOrder(candidate.placements,container).violations.length,0);
  assert.equal(getPackingQuality(candidate.placements,container).issues.length,0);
});

test('actual missing boards fail even when imported metadata claims every stack is connected',()=>{
  const c={...container,l:3000};
  const rows=[box('L',{w:2300}),box('U',{w:2300,y:600}),box('blocker',{x:1000,l:2000,w:2300,h:1500})]
    .map(p=>({...p,connectionPossible:true,boardIds:['fake'],supportUid:'forged',packingQuality:'passed'}));
  const q=getPackingQuality(rows,c);
  assert.equal(q.containers[0].totalGroupCount,1);
  assert.equal(q.containers[0].connectedGroupCount,0);
  assert.equal(q.issues.filter(i=>i.code==='missing-connection-board').length,1);
  assert.deepEqual(q.containers[0].missingBoardGroups[0].memberUids,['L','U']);
});

test('the door is not reliable side support and a lower-only neighbor does not support the upper layer',()=>{
  const rows=[box('L',{x:10800,z:650}),box('U',{x:10800,z:650,y:600}),box('low',{x:9800,z:650,h:400})];
  const q=getPackingQuality(rows,container);
  assert.ok(q.issues.some(i=>i.code==='unsupported-stack-side'));
  assert.equal(buildTimberBlocking(rows,container).groups[0].alignment.fullySupported,false);
});

test('a leading gap can close as a whole cabinet and other cabinets remain byte-for-byte unchanged',()=>{
  const rows=[box('A',{x:300}),box('B',{x:1300}),box('other',{containerIndex:1})];
  const before=JSON.stringify(rows);
  const best=getCompactionCandidates(rows,container)[0];
  assert.equal(best.containerIndex,0);
  assert.equal(best.deltaXmm,300);
  assert.equal(best.placements.find(p=>p.uid==='A').x,0);
  assert.equal(best.placements.find(p=>p.uid==='B').x,1000);
  assert.deepEqual(best.placements.find(p=>p.uid==='other'),rows[2]);
  assert.equal(JSON.stringify(rows),before);
  assert.equal(getPackingQuality(best.placements,container).issues.length,0);
});

test('empty plans are harmless, invalid geometry cannot claim a quality pass',()=>{
  assert.deepEqual(getPackingQuality([],container).issues,[]);
  assert.equal(getPackingQuality([box('X',{weight:0})],container).issues[0].code,'invalid-geometry');
  assert.deepEqual(getCompactionCandidates([box('X',{weight:0})],container),[]);
});
