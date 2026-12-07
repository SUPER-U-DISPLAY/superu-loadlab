import test from 'node:test';
import assert from 'node:assert/strict';
import { planCargo, assessLayout, alignSupportedStacks, compactSupportedLayout } from '../src/planner.js';
import {commonFlushFaces, STACKING_RULES} from '../src/stacking.js';
import {getStackAlignment} from '../src/alignment.js';
import {getLoadingOrder} from '../src/loading-order.js';
import {getPackingQuality} from '../src/packing-quality.js';
import {buildTimberBlocking} from '../src/timber.js';

const container = { key: 'test', label: 'Test', l: 6000, w: 2400, h: 2600, payload: 10000 };
const item = (id, values = {}) => ({ id, name: `箱 ${id}`, l: 1000, w: 1000, h: 1000, weight: 150, qty: 1, group: id, cog: 0.5, friction: 0.4, supportType: 'flat', rotatable: true, stackable: true, maxTopLoad: 500, ...values });
const boxOverlap = (a, b) => a.x < b.x + b.l - 0.1 && a.x + a.l > b.x + 0.1 && a.y < b.y + b.h - 0.1 && a.y + a.h > b.y + 0.1 && a.z < b.z + b.w - 0.1 && a.z + a.w > b.z + 0.1;

test('all quantities accounted for, deterministic, no collision, within bounds', () => {
  const cargo = [item('01', { qty: 9, l: 1500, w: 900, h: 700 }), item('02', { qty: 7, l: 800, w: 600, h: 1100 }), item('03', { qty: 3, l: 1200, w: 500, h: 2200, stackable: false, maxTopLoad: 0 })];
  for (const strategy of ['stable', 'dense', 'group']) {
    const plan = planCargo(cargo, container, { strategy });
    assert.equal(plan.placements.length + plan.unplaced.length, 19);
    assert.equal(plan.unplaced.length, 0);
    assert.equal(new Set(plan.placements.map(p => p.uid)).size, 19);
    assert.deepEqual(plan, planCargo(cargo, container, { strategy }));
    for (const p of plan.placements) {
      assert.ok(p.x >= 0 && p.y >= 0 && p.z >= 0);
      assert.ok(p.x + p.l <= container.l + 0.1 && p.y + p.h <= container.h + 0.1 && p.z + p.w <= container.w + 0.1);
      for (const other of plan.placements) if (p.uid !== other.uid && p.containerIndex === other.containerIndex) assert.equal(boxOverlap(p, other), false);
    }
    const check = assessLayout(plan.placements, container);
    assert.equal(check.risks.filter(r => ['support', 'stack', 'overlap', 'bounds', 'payload'].includes(r.kind)).length, 0);
  }
});

test('payload limit opens another container; an overweight single package is unplaced', () => {
  const c = { ...container, payload: 400 };
  const p = planCargo([item('A', { qty: 5, weight: 200 }), item('B', { weight: 401 })], c);
  assert.equal(p.placements.length, 5);
  assert.equal(p.containerCount, 3);
  assert.equal(p.unplaced.length, 1);
  assert.match(p.unplaced[0].reason, /单箱毛重/);
  for (const bin of p.metrics.containers) assert.ok(bin.weight <= 400);
});

test('oversize package is never silently rotated onto its side', () => {
  const p = planCargo([item('tall', { l: 500, w: 500, h: 3000 }), item('fit', { l: 2500, w: 1000, h: 1000 })], container);
  assert.equal(p.unplaced.length, 1);
  assert.equal(p.unplaced[0].id, 'tall');
  assert.equal(p.placements[0].h, 1000);
});

test('horizontal rotation permits long side to fit across the other direction', () => {
  const c = { ...container, l: 2400, w: 1200 };
  const p = planCargo([item('rotate', { l: 1000, w: 2000, h: 500 })], c);
  assert.equal(p.unplaced.length, 0);
  assert.equal(p.placements[0].rotated, true);
  const q = planCargo([item('fixed', { l: 1000, w: 2000, rotatable: false })], c);
  assert.equal(q.placements.length, 0);
});

test('nonstackable boxes and propagated bottom load are respected', () => {
  const c = { ...container, l: 1025, w: 1000, h: 3000 };
  const none = planCargo([item('A', { qty: 3, stackable: false, maxTopLoad: 0 })], c);
  assert.equal(none.containerCount, 3);
  const p = planCargo([item('A', { qty: 3, weight: 100, maxTopLoad: 150 })], c);
  assert.equal(p.containerCount, 2);
  assert.ok(p.placements.every(x => x.topLoad <= 150));
  assert.equal(assessLayout(p.placements, c).risks.filter(r => r.kind === 'stack').length, 0);
});

test('default selection uses a complete feasible plan before a smaller plan with no actual connecting-board space',()=>{
  const c={...container,l:1000,w:1000,h:3000};
  const p=planCargo([item('full-width',{qty:3,weight:100,maxTopLoad:150})],c);
  assert.equal(p.containerCount,3);
  assert.equal(p.placements.length,3);
  assert.equal(p.unplaced.length,0);
  assert.ok(p.placements.every(p=>p.y===0),'a stack touching all four sides cannot claim room for an external board');
  assert.equal(assessLayout(p.placements,c).risks.filter(r=>r.level==='high').length,0);
});

test('container cap keeps every unplaced package visible', () => {
  const c = { ...container, l: 1000, w: 1000, h: 1000 };
  const p = planCargo([item('A', { qty: 5 })], c, { maxContainers: 2 });
  assert.equal(p.placements.length, 2);
  assert.equal(p.unplaced.length, 3);
  assert.equal(p.metrics.totalPieces, 5);
});

test('missing mass is an explicit unplaced error; missing friction and cog are disclosed', () => {
  const p = planCargo([item('A', { weight: undefined }), item('B', { cog: undefined, friction: undefined })], container);
  assert.equal(p.unplaced.length, 1);
  assert.match(p.unplaced[0].reason, /毛重/);
  assert.ok(p.warnings.some(w => w.includes('重心')));
  const assessment = assessLayout(p.placements, container);
  assert.ok(assessment.risks.some(r => r.kind === 'data'));
});

test('narrow tall package tips earlier than broad low package', () => {
  const makePlacement = (p, z) => ({ ...p, uid: `${p.id}-1`, cargoId: p.id, x: 1000, y: 0, z, layer: 1, containerIndex: 0 });
  const tall = makePlacement(item('tall', { l: 800, w: 400, h: 2000, friction: 0.7 }), 300);
  const broad = makePlacement(item('broad', { l: 800, w: 1400, h: 400, friction: 0.7 }), 900);
  const result = assessLayout([tall, broad], container, { scenario: 'side' });
  assert.ok(result.risks.some(r => r.uid === tall.uid && r.kind === 'tipping' && r.level === 'high'));
  assert.ok(!result.risks.some(r => r.uid === broad.uid && r.kind === 'tipping'));
});

test('contact is not silently treated as a verified restraint', () => {
  const p = { ...item('A', { friction: 0.2 }), uid: 'A-1', cargoId: 'A', x: 0, y: 0, z: 0, containerIndex: 0, layer: 1 };
  const result = assessLayout([p], container, { scenario: 'brake' });
  const risk = result.risks.find(r => r.kind === 'sliding');
  assert.ok(risk);
  assert.equal(risk.contactDependent, true);
  assert.match(risk.message, /尚未验证/);
});

test('malformed manual layout reveals collisions, unsupported cargo and overload', () => {
  const a = { ...item('A', { stackable: false }), uid: 'A-1', x: 0, y: 0, z: 0, containerIndex: 0 };
  const b = { ...item('B'), uid: 'B-1', x: 0, y: 1000, z: 0, containerIndex: 0 };
  const d = { ...item('D'), uid: 'D-1', x: 3500, y: 1000, z: 0, containerIndex: 0 };
  const e = { ...item('E'), uid: 'E-1', x: 3500, y: 1200, z: 0, containerIndex: 0 };
  const result = assessLayout([a, b, d, e], container);
  assert.ok(result.risks.some(r => r.kind === 'stack' && r.uid === a.uid));
  assert.ok(result.risks.some(r => r.kind === 'support' && r.uid === d.uid));
  assert.ok(result.risks.some(r => r.kind === 'overlap'));
});

test('stacked-column tipping accounts for an offset heavy upper package', () => {
  const a = { ...item('A', { l: 1000, w: 2000, h: 300, weight: 20, maxTopLoad: 500 }), uid: 'A-1', x: 1000, y: 0, z: 0, containerIndex: 0 };
  const b = { ...item('B', { l: 1000, w: 400, h: 1000, weight: 400 }), uid: 'B-1', x: 1000, y: 300, z: 1600, containerIndex: 0 };
  const offCentre = assessLayout([a, b], container, { scenario: 'side' });
  assert.ok(offCentre.risks.some(r => r.kind === 'group-tipping' && r.uid === a.uid));
  const centred = assessLayout([a, { ...b, z: 800 }], container, { scenario: 'side' });
  assert.ok(!centred.risks.some(r => r.kind === 'group-tipping'));
});

test('UI turn and settle scenarios use the intended horizontal loads', () => {
  const p = { ...item('A', { l: 800, w: 400, h: 2000, friction: 0.2 }), uid: 'A-1', x: 1000, y: 0, z: 400, containerIndex: 0, rotated: false };
  const side = assessLayout([p], container, { scenario: 'turn' });
  assert.equal(side.summary.horizontalG, 0.5);
  assert.ok(side.risks.some(r => r.kind === 'tipping'));
  const settle = assessLayout([p], container, { scenario: 'settle' });
  assert.equal(settle.summary.horizontalG, 0);
  assert.equal(settle.risks.filter(r => ['sliding', 'tipping', 'group-tipping'].includes(r.kind)).length, 0);
});

test('rotated skids rotate their reduced support span', () => {
  const p = { ...item('A', { l: 2000, w: 800, h: 1500, supportType: 'skids', friction: 0.9 }), uid: 'A-1', x: 1000, y: 0, z: 100, containerIndex: 0, rotated: false };
  const unrotated = assessLayout([p], container, { scenario: 'turn' });
  assert.ok(unrotated.risks.some(r => r.kind === 'tipping'));
  const turned = { ...p, l: 800, w: 2000, rotated: true };
  assert.ok(!assessLayout([turned], container, { scenario: 'turn' }).risks.some(r => r.kind === 'tipping'));
  const forward = assessLayout([turned], container, { scenario: 'brake' });
  const tip = forward.risks.find(r => r.kind === 'tipping');
  assert.ok(tip);
  assert.ok(Math.abs(tip.criticalG - 320 / 750) < 1e-10);
});

test('upper-box sliding uses the lower friction of both contacting materials', () => {
  const lower = { ...item('A', { friction: 0.2, maxTopLoad: 500 }), uid: 'A-1', x: 1000, y: 0, z: 400, containerIndex: 0, rotated: false };
  const upper = { ...item('B', { friction: 0.9, h: 400 }), uid: 'B-1', x: 1000, y: 1000, z: 400, containerIndex: 0, rotated: false };
  const result = assessLayout([lower, upper], container, { scenario: 'turn' });
  const slip = result.risks.find(r => r.kind === 'sliding' && r.uid === upper.uid);
  assert.ok(slip);
  assert.equal(slip.ratio, 2.5);
});

test('sea preview scales vertical excitation with strength as well as horizontal', () => {
  const result = assessLayout([], container, { scenario: 'sea', strength: 1.3 });
  assert.ok(Math.abs(result.summary.horizontalG - 0.65) < 1e-10);
  assert.ok(Math.abs(result.summary.verticalFactor - 0.61) < 1e-10);
  assert.ok(result.summary.assumptions.some(s => s.includes('并非实际同时发生')));
});

test('known numeric defaults keep their explicit assumption flags', () => {
  const p = planCargo([item('A', { cog: 0.5, friction: 0.3, cogAssumed: true, frictionAssumed: true, supportAssumed: true })], container);
  assert.equal(p.placements[0].cogAssumed, true);
  assert.equal(p.placements[0].frictionAssumed, true);
  assert.ok(p.warnings.some(w => w.includes('底部支撑')));
  const result = assessLayout(p.placements, container, { scenario: 'settle' });
  assert.equal(result.risks.filter(r => r.kind === 'data').length, 3);
});

test('authorized unknown capacity permits aligned trial stacking without inventing a limit', () => {
  const c = { ...container, l: 1000, w: 1000, h: 1500 };
  const cargo = [item('base', { h: 1000, weight: 50, rotatable: false, maxTopLoad: null, topLoadAssumed: true }), item('upper', { w: 900, h: 400, weight: 300, rotatable: false, maxTopLoad: 0 })];
  const p = planCargo(cargo, c, { strategy: 'dense', maxContainers: 1 });
  assert.equal(p.unplaced.length, 0);
  const upper = p.placements.find(p => p.id === 'upper'), base = p.placements.find(p => p.id === 'base');
  assert.equal(upper.y, 1000);
  assert.equal(upper.z, 0, 'planner generates a flush corner instead of centring the smaller box');
  assert.equal(base.maxTopLoad, null);
  assert.equal(base.topLoad, 300);
  assert.ok(upper.weight > base.weight, 'upper-heavier is a preference, not a rejection rule');
  assert.deepEqual(upper.supportContact, { x: 0, z: 0, l: 1000, w: 900 });
  const risks = assessLayout(p.placements, c, { scenario: 'settle' }).risks;
  assert.ok(risks.some(r => r.capacityUnverified === true));
  assert.ok(!risks.some(r => ['support', 'stack'].includes(r.kind)));
  const limited = planCargo([{ ...cargo[0], maxTopLoad: 250, topLoadAssumed: false }, cargo[1]], c, { strategy: 'dense', maxContainers: 1 });
  assert.equal(limited.unplaced.length, 1, 'a real capacity remains a hard limit');
});

test('exact ten-percent total overhang is packable, while excess and no near edge are blocked', () => {
  const make = upperWidth => {
    const c = { ...container, l: 1000, w: upperWidth, h: 1500 };
    return planCargo([item('base', { w: 900, h: 1000, rotatable: false, maxTopLoad: null, topLoadAssumed: true }), item('upper', { w: upperWidth, h: 500, rotatable: false, maxTopLoad: 0 })], c, { strategy: 'dense', maxContainers: 1 });
  };
  const exact = make(1000);
  assert.equal(exact.unplaced.length, 0);
  assert.ok(Math.abs(exact.placements.find(p => p.id === 'upper').supportOverhang.z - 0.1) < 1e-10);
  assert.equal(make(1001).unplaced.length, 1);
  const neither = planCargo([item('base', { h: 1000 }), item('upper', { l: 800, w: 800, h: 500 })], { ...container, l: 1000, w: 1000, h: 1500 }, { strategy: 'dense', maxContainers: 1 });
  assert.equal(neither.unplaced.length, 1, 'fully inside is insufficient when neither dimension is near');
});

test('near matching packages are searched as a flush stack with real contact and load',()=>{
  const c={...container,l:1000,w:800,h:1400};
  const cargo=[item('base',{l:1000,w:800,h:700,weight:100,rotatable:false,maxTopLoad:200}),item('upper',{l:950,w:760,h:600,weight:150,rotatable:false,maxTopLoad:0})];
  for(const strategy of ['dense','stack-tight']){
    const plan=planCargo(cargo,c,{strategy,maxContainers:1});
    assert.equal(plan.unplaced.length,0);
    assert.equal(plan.containerCount,1);
    const u=plan.placements.find(p=>p.id==='upper'),b=plan.placements.find(p=>p.id==='base');
    assert.equal(u.y,700);
    assert.ok(commonFlushFaces([b,u]).length>0);
    assert.deepEqual(u.supportContact,{x:u.x,z:u.z,l:950,w:760});
    assert.deepEqual(u.supportOverhang,{x:0,z:0});
    assert.equal(u.supportUid,b.uid);
    assert.equal(b.topLoad,150);
    assert.ok(Math.abs(plan.metrics.packedVolume-(1000*800*700+950*760*600)/1e9)<1e-12,'group bounding volume must not replace real package volume');
    assert.equal(assessLayout(plan.placements,c,{scenario:'settle'}).risks.filter(r=>['support','stack','bounds','overlap','payload'].includes(r.kind)).length,0);
  }
});

test('preassembled three-box columns reserve a real full-height side-board gap',()=>{
  const c={...container,l:2025,w:800,h:1900};
  const cargo=[
    item('bottom',{l:1000,w:800,h:600,weight:100,rotatable:false}),
    item('middle',{l:950,w:760,h:600,weight:100,rotatable:false}),
    item('top',{l:900,w:720,h:600,weight:100,rotatable:false}),
    item('floor',{l:1000,w:800,h:1900,weight:100,rotatable:false}),
  ];
  const plan=planCargo(cargo,c,{strategy:'stack-tight',maxContainers:1});
  assert.equal(plan.unplaced.length,0);
  assert.equal(plan.containerCount,1);
  assert.equal(plan.boardSpaceReserved,true);
  const members=plan.placements.filter(p=>p.id!=='floor'),faces=commonFlushFaces(members);
  assert.equal(members.filter(p=>p.y>0).length,2);
  assert.ok(faces.length);
  const boardFits=faces.some(face=>{
    const axis=face[0],cross=axis==='x'?'z':'x',size=cross==='x'?'l':'w';
    const lo=Math.max(...members.map(p=>p[cross])),hi=Math.min(...members.map(p=>p[cross]+p[size]));
    const coord=members[0][axis]+(face[1]==='+'?members[0][axis==='x'?'l':'w']:0);
    const t=STACKING_RULES.sideBoardThicknessMm,w=STACKING_RULES.sideBoardWidthMm;
    const board={x:axis==='x'?coord-(face[1]==='-'?t:0):(lo+hi-w)/2,z:axis==='z'?coord-(face[1]==='-'?t:0):(lo+hi-w)/2,y:0,l:axis==='x'?t:w,w:axis==='z'?t:w,h:1800};
    return hi-lo>=w&&board.x>=0&&board.z>=0&&board.x+board.l<=c.l&&board.z+board.w<=c.w&&plan.placements.every(p=>!boxOverlap(board,p));
  });
  assert.equal(boardFits,true,'the board must have actual empty volume outside every connected box');
  assert.equal(assessLayout(plan.placements,c,{scenario:'settle'}).risks.filter(r=>['support','stack','bounds','overlap','payload'].includes(r.kind)).length,0);
});

test('whole-layout validation rejects a three-layer chain that alternates its flush side',()=>{
  const boxes=[
    {...item('A',{l:1000,w:800,h:500}),uid:'A-1',x:1000,y:0,z:300,containerIndex:0},
    {...item('B',{l:950,w:760,h:500}),uid:'B-1',x:1050,y:500,z:320,containerIndex:0},
    {...item('C',{l:900,w:720,h:500}),uid:'C-1',x:1050,y:1000,z:340,containerIndex:0},
  ];
  const issues=assessLayout(boxes,container,{scenario:'settle'}).risks;
  assert.ok(issues.some(r=>r.kind==='support'&&r.message.includes('贯通')));
});

test('global stack alignment puts a much narrower upper box against the same real wall as its base',()=>{
  const c={...container,l:11800,w:2300,h:2580};
  const base={...item('lower',{l:2700,w:1700,h:1480}),uid:'lower-1',x:3000,y:0,z:0,containerIndex:0};
  const upper={...item('upper',{l:2580,w:880,h:1000}),uid:'upper-1',x:3120,y:1480,z:820,containerIndex:0};
  const aligned=alignSupportedStacks([base,upper],c);
  const lower=aligned.find(p=>p.uid===base.uid),top=aligned.find(p=>p.uid===upper.uid);
  assert.equal(lower.z,0);
  assert.equal(top.z,0,'820 mm of unused top surface belongs on the open side');
  assert.equal(lower.x,base.x,'an already reachable supporting wall does not require relocating the whole group');
  assert.equal(top.l,upper.l);assert.equal(top.w,upper.w);
  assert.equal(getStackAlignment(aligned,aligned,c).selectedFace,'z-');
  assert.ok(!assessLayout(aligned,c,{scenario:'settle'}).risks.some(r=>r.kind==='alignment'));
});

test('actual neighboring support is retained without attracting a stack to a distant wall',()=>{
  const c={...container,l:11800,w:2300,h:2580};
  const boxes=[
    {...item('neighbor',{l:1000,w:800,h:1200}),uid:'neighbor-1',x:2000,y:0,z:0,containerIndex:0},
    {...item('base',{l:1000,w:800,h:600}),uid:'base-1',x:2000,y:0,z:800,containerIndex:0},
    {...item('upper',{l:950,w:600,h:600}),uid:'upper-1',x:2000,y:600,z:800,containerIndex:0},
  ];
  const aligned=alignSupportedStacks(boxes,c);
  const group=aligned.filter(p=>p.uid!=='neighbor-1');
  assert.ok(group.every(p=>p.x===2000&&p.z===800),'an existing usable neighbor contact needs no wall-seeking relocation');
  assert.equal(getStackAlignment(group,aligned,c).source,'cargo');
});

test('board installation cannot move a side-wall stack metres toward the door',()=>{
  const c={...container,l:11800,w:2300,h:2580};
  const boxes=[
    {...item('front',{l:2000,w:2300,h:2200}),uid:'front-1',x:0,y:0,z:0,containerIndex:0},
    {...item('base',{l:1730,w:1000,h:600}),uid:'base-1',x:2000,y:0,z:0,containerIndex:0},
    {...item('middle',{l:1640,w:900,h:600}),uid:'middle-1',x:2000,y:600,z:0,containerIndex:0},
    {...item('upper',{l:1560,w:800,h:600}),uid:'upper-1',x:2000,y:1200,z:0,containerIndex:0},
  ];
  const aligned=alignSupportedStacks(boxes,c,{preserveLongitudinalOrder:true});
  const group=aligned.filter(p=>p.uid!=='front-1');
  assert.ok(Math.min(...group.map(p=>p.x))<=2025,'at most the real 25 mm board clearance may be added');
  assert.ok(Math.max(...group.map(p=>p.x+p.l))<=3755);
  assert.equal(getStackAlignment(group,aligned,c).selectedFace,'z-');
});

test('final compaction closes a distant stack gap while retaining the actual 25 mm board volume',()=>{
  const c={...container,l:6000,w:2300,h:2580};
  const boxes=[
    {...item('front',{l:1000,w:2300,h:2200}),uid:'front-1',x:0,y:0,z:0,containerIndex:0},
    {...item('base',{l:1000,w:800,h:600}),uid:'base-1',x:4000,y:0,z:0,containerIndex:0},
    {...item('upper',{l:950,w:600,h:600}),uid:'upper-1',x:4000,y:600,z:0,containerIndex:0},
  ];
  assert.ok(assessLayout(boxes,c,{scenario:'settle'}).risks.some(r=>r.kind==='packing-quality'&&r.code==='avoidable-longitudinal-gap'));
  const compacted=compactSupportedLayout(boxes,c),group=compacted.filter(p=>p.uid!=='front-1');
  assert.ok(group.every(p=>p.x===1025));
  assert.equal(getStackAlignment(group,compacted,c).selectedFace,'z-');
  const blocking=buildTimberBlocking(compacted,c);
  assert.equal(blocking.groups.length,1);
  assert.equal(blocking.strips.length,1);
  assert.equal(blocking.strips[0].x,1000);
  assert.equal(blocking.strips[0].l,25);
  assert.equal(getPackingQuality(compacted,c).issues.length,0);
  assert.deepEqual(compactSupportedLayout(compacted,c),compacted,'the final pass has reached the same geometric fixed point');
  assert.ok(boxes.filter(p=>p.uid!=='front-1').every(p=>p.x===4000),'the saved input is not modified');
});

test('a bottom-only neighbor does not certify the side support of a restored two-box stack',()=>{
  const lower={...item('lower',{l:1000,w:800,h:600}),uid:'lower-1',x:1000,y:0,z:800,containerIndex:0};
  const upper={...item('upper',{l:950,w:600,h:600}),uid:'upper-1',x:1000,y:600,z:800,containerIndex:0};
  const shortNeighbor={...item('neighbor',{l:1000,w:800,h:500}),uid:'neighbor-1',x:1000,y:0,z:0,containerIndex:0};
  const risks=assessLayout([lower,upper,shortNeighbor],container,{scenario:'settle'}).risks;
  const issue=risks.find(r=>r.kind==='alignment');
  assert.ok(issue);
  assert.deepEqual(issue.memberUids,[lower.uid,upper.uid]);
  assert.equal(issue.supportAlignment.fullySupported,false);
  assert.ok(!risks.some(r=>r.kind==='support'),'valid vertical geometry remains inspectable as a diagnostic draft');
});

test('column search uses a width-side board when a longitudinal board would exceed the container',()=>{
  const c={...container,l:950,w:1025,h:1500};
  const plan=planCargo([item('A',{l:950,w:1000,h:600,qty:2,rotatable:false})],c,{strategy:'stack-tight',maxContainers:1});
  assert.equal(plan.unplaced.length,0);
  assert.equal(plan.boardSpaceReserved,true);
  assert.equal(plan.placements.filter(p=>p.y>0).length,1);
  assert.equal(Math.max(...plan.placements.map(p=>p.z+p.w)),1000);
  assert.equal(c.w-Math.max(...plan.placements.map(p=>p.z+p.w)),25,'there is actual side-board space inside the usable width');
});

test('upper-box tipping uses the actual contact patch, not the overhanging full footprint', () => {
  const base = { ...item('base', { w: 900, h: 100 }), uid: 'base-1', x: 1000, y: 0, z: 650, containerIndex: 0 };
  const upper = { ...item('upper', { w: 1000, h: 1900, friction: 0.9 }), uid: 'upper-1', x: 1000, y: 100, z: 600, containerIndex: 0 };
  const risk = assessLayout([base, upper], container, { scenario: 'turnLeft' }).risks.find(r => r.uid === upper.uid && r.kind === 'tipping');
  assert.ok(risk, '0.5g would pass a fictitious 500mm lever but fail the real 450mm lever');
  assert.equal(risk.contactSpanMm, 900);
  assert.equal(risk.leverArmMm, 450);
  assert.ok(Math.abs(risk.criticalG - 450 / 950) < 1e-10);
});

test('gravity checks both horizontal axes of a cumulatively offset supported stack', () => {
  const boxes = Array.from({ length: 10 }, (_, i) => ({ ...item(String(i), { l: 1000, w: 800, h: 100, weight: i === 9 ? 10000 : 1, maxTopLoad: null, topLoadAssumed: true }), uid: `${i}-1`, x: 1000 + i * 100, y: i * 100, z: 500, containerIndex: 0 }));
  const risks = assessLayout(boxes, { ...container, payload: 20000 }, { scenario: 'settle' }).risks;
  assert.ok(!risks.some(r => r.kind === 'support'));
  assert.ok(risks.some(r => r.kind === 'group-tipping' && r.gravityUnstable && r.outsideAxes.includes('x')));
});

test('a positive load smaller than 0.1kg still violates a zero capacity', () => {
  const base = { ...item('base', { maxTopLoad: 0 }), uid: 'base-1', x: 0, y: 0, z: 0, containerIndex: 0 };
  const upper = { ...item('upper', { weight: 0.05, h: 100 }), uid: 'upper-1', x: 0, y: 1000, z: 0, containerIndex: 0 };
  assert.ok(assessLayout([base, upper], container, { scenario: 'settle' }).risks.some(r => r.kind === 'stack'));
  const tiny = planCargo([item('tiny', { qty: 2, weight: 0.06 })], { ...container, payload: 0.1 }, { strategy: 'floor-tight' });
  assert.equal(tiny.containerCount, 2, 'geometric tolerance must not become a kg allowance');
});

test('stack-tight preserves a useful same-spec group even when the same cabinet has spare floor', () => {
  const p = planCargo([item('A', { qty: 2, h: 500, maxTopLoad: null, topLoadAssumed: true })], { ...container, l: 2000, w: 1000, h: 1500 }, { strategy: 'stack-tight' });
  assert.equal(p.containerCount, 1);
  assert.equal(p.placements.filter(p=>p.y>0).length,1);
  assert.equal(p.placements.find(p=>p.y>0).supportSameSpec,true);
  const floor=planCargo([item('A',{qty:2,h:500,maxTopLoad:null,topLoadAssumed:true})],{...container,l:2000,w:1000,h:1500},{strategy:'floor-tight'});
  assert.ok(floor.placements.every(p=>p.y===0),'single-layer comparison remains available');
});

test('same-spec partners are preferred before a near-match mixed stack consumes one',()=>{
  const c={...container,l:2200,w:800,h:1500};
  const cargo=[item('mixed',{l:1100,w:790,h:1000,weight:250,rotatable:false}),item('A',{l:1000,w:800,h:500,qty:2,rotatable:false})];
  const plan=planCargo(cargo,c,{strategy:'stack-tight'});
  assert.equal(plan.unplaced.length,0);
  assert.equal(plan.containerCount,1);
  const upper=plan.placements.find(p=>p.supportSameSpec);
  assert.ok(upper,'same cabinet count permits the exact pair to stay together');
  assert.equal(upper.id,'A');
  assert.equal(plan.placements.find(p=>p.uid===upper.supportUid).id,'A');
});

// Regression dimensions from the 49-package shipment. Internal product counts
// are deliberately absent: each row is exactly one physical shipping package.
const shipmentDimensions = [
  [2280,780,920],[1150,1100,2260],[1150,940,2550],[1130,900,2480],[770,490,2460],[940,580,620],
  [2700,1700,1480],[1500,770,1070],[1960,680,880],[2970,1470,1120],[2970,1470,1120],[2380,1080,1270],
  [2330,1080,1270],[2180,660,800],[1920,830,680],[2230,1710,1000],[1380,1380,2550],[1380,1380,2550],
  [1360,730,1080],[1360,730,1080],[1360,680,1180],[2180,1180,1220],[2150,1180,1220],[2150,840,770],
  [2750,1020,1460],[2250,1280,2550],[2250,1280,2550],[1730,840,1070],[2250,700,1010],[1340,1020,820],
  [1340,1020,820],[1340,1020,820],[1730,1020,820],[880,1020,820],[2220,710,670],[2270,710,1880],
  [2270,710,1920],[1690,930,2020],[2740,930,2020],[1640,1640,2550],[1640,1640,2550],[1720,880,910],
  [1720,880,910],[1720,880,910],[1080,1080,910],[2120,960,670],[2580,880,1000],[2580,1070,1280],[2580,930,1200],
];
const shipment = stacking => shipmentDimensions.map(([l,w,h], i) => item(String(i+1), { name: `同规 ${l}×${w}×${h}`, group: '未分组', l,w,h, weight: l*w*h/1e9*150, rotatable: false, stackable: stacking, maxTopLoad: stacking ? null : 0, topLoadAssumed: stacking, weightAssumed: true }));

test('nose-first searches retain all 49 packages and the three-HQ authorized-stack solution', () => {
  const c = { ...container, l: 11800, w: 2300, h: 2580, payload: 26500 };
  for (const [stacking, strategy, expected] of [[false, 'floor-tight', 5], [true, 'stack-tight', 3]]) {
    const cargo = shipment(stacking), p = planCargo(cargo, c, { strategy });
    if(stacking)assert.equal(p.containerCount, expected);
    else assert.ok(p.containerCount<=expected,'the explicit floor-only comparison remains complete within five containers under the new ordering rule');
    assert.equal(p.placements.length, 49);
    assert.equal(p.unplaced.length, 0);
    assert.equal(new Set(p.placements.map(p => p.uid)).size, 49);
    assert.ok(p.placements.every(p => !p.rotated));
    assert.ok(p.placements.every(p => p.weightAssumed && p.maxTopLoad === (stacking ? null : 0)));
    if (!stacking) assert.ok(p.placements.every(p => p.y === 0));
    assert.ok(Math.abs(p.metrics.packedVolume - 135.036276) < 1e-8);
    assert.equal(assessLayout(p.placements, c, { scenario: 'settle' }).risks.filter(r => ['support', 'alignment', 'loading-order', 'packing-quality', 'stack', 'overlap', 'bounds', 'payload'].includes(r.kind)).length, 0);
    assert.equal(getPackingQuality(p.placements,c).issues.length,0);
    assert.ok(buildTimberBlocking(p.placements,c).groups.every(g=>g.connectionPossible));
  }
});

test('every packing strategy keeps real big tall packages ahead of ordinary rows and permits only proven side gaps',()=>{
  const c={...container,l:7000,w:2300,h:2580};
  const cargo=[
    item('small',{l:600,w:500,h:400,rotatable:false}),
    item('pair',{l:1800,w:1300,h:1050,qty:2,rotatable:false}),
    item('tall',{l:1200,w:1400,h:2300,rotatable:false,stackable:false,maxTopLoad:0}),
    item('other-tall',{l:1100,w:1100,h:2200,rotatable:false,stackable:false,maxTopLoad:0}),
  ];
  for(const strategy of ['stable','dense','group','floor-tight','stack-tight']){
    const plan=planCargo(cargo,c,{strategy,maxContainers:1});
    assert.equal(plan.unplaced.length,0,strategy);
    const order=getLoadingOrder(plan.placements,c);
    assert.equal(order.violations.length,0,strategy);
    const units=order.containers[0].units;
    assert.equal(units.find(u=>u.priority===0).xStartMm,0,strategy);
    assert.ok(units.filter(u=>u.priority!==0&&u.xStartMm<order.containers[0].frontierMm-.1).every(u=>u.role==='gap-fill'),strategy);
    assert.equal(assessLayout(plan.placements,c,{scenario:'settle'}).risks.filter(r=>['overlap','bounds','support','loading-order','stack','payload'].includes(r.kind)).length,0,strategy);
  }
});

test('a real high stack joins high single packages and the larger equal-height module stays deep',()=>{
  const c={...container,l:7000,w:2300,h:2580};
  const plan=planCargo([
    item('low-pair',{l:2000,w:1300,h:1100,qty:2,rotatable:false}),
    item('real-tall',{l:1100,w:1100,h:2200,rotatable:false,stackable:false,maxTopLoad:0}),
  ],c,{strategy:'stack-tight'});
  assert.equal(plan.unplaced.length,0);
  const top=plan.placements.find(p=>p.y>0);
  assert.ok(top,'the packing priority retains useful lower-box stacking');
  const order=getLoadingOrder(plan.placements,c),units=order.containers[0].units;
  const single=units.find(u=>u.memberUids.includes('real-tall-1')),stack=units.find(u=>u.memberUids.includes('low-pair-1'));
  assert.equal(single.priority,0);
  assert.equal(stack.priority,0,'a geometrically valid 2200 mm stack participates as a high module');
  assert.equal(stack.memberUids.length,2);
  assert.equal(stack.overallHeightMm,2200);
  assert.equal(stack.xStartMm,0,'the larger equal-height module has nose priority');
  assert.ok(single.xStartMm>=stack.xEndMm);
  assert.equal(order.violations.length,0);
});

test('a manually saved small-first row is exposed without discarding its valid physical geometry',()=>{
  const c={...container,l:5000,w:2300,h:2580};
  const small={...item('small',{l:1000,w:1000,h:500}),uid:'small-1',x:0,y:0,z:0,containerIndex:0};
  const tall={...item('tall',{l:1200,w:1200,h:2300}),uid:'tall-1',x:1000,y:0,z:0,containerIndex:0};
  const risks=assessLayout([small,tall],c,{scenario:'settle'}).risks;
  assert.ok(risks.some(r=>r.kind==='loading-order'&&r.uid==='small-1'));
  assert.ok(!risks.some(r=>['bounds','overlap','support'].includes(r.kind)));
});
