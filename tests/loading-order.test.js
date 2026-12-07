import test from 'node:test';
import assert from 'node:assert/strict';
import { LOADING_ORDER_RULES, loadingPriority, loadingSize, deriveLoadingUnits, isLoadingGap, getLoadingOrder, getHeightOrderMetrics } from '../src/loading-order.js';
import { buildTimberBlocking } from '../src/timber.js';

const container={l:11800,w:2300,h:2580,payload:26500};
const box=(uid,changes={})=>({uid,id:uid,containerIndex:0,x:0,y:0,z:0,l:1000,w:1000,h:600,weight:100,cog:.5,...changes});

test('large tall thresholds are provisional and established stacks use their real overall height',()=>{
  assert.equal(LOADING_ORDER_RULES.thresholdsAssumed,true);
  assert.equal(LOADING_ORDER_RULES.minHeightRatio,.7);
  assert.equal(LOADING_ORDER_RULES.nearFullHeightRatio,.9);
  assert.equal(LOADING_ORDER_RULES.minFootprintToWidthSquaredRatio,.15);
  assert.equal(loadingPriority(box('BIG',{l:1380,w:1380,h:2550}),container),0);
  assert.equal(loadingPriority(box('THIN',{l:770,w:490,h:2460}),container),0,'near-full-height packages are not demoted solely by a narrow footprint');
  assert.equal(loadingPriority(box('MID-THIN',{l:770,w:490,h:2200}),container),1);
  assert.equal(loadingPriority(box('LOW',{l:2970,w:1470,h:1120}),container),1);
  assert.equal(loadingPriority({l:1200,w:1200,h:2400,members:[box('A',{h:800}),box('B',{h:800}),box('C',{h:800})]},container),1);
  const lowBoxes=[box('A',{h:800}),box('B',{y:800,h:800}),box('C',{y:1600,h:800})];
  assert.ok(lowBoxes.every(p=>loadingPriority(p,container)===1));
  assert.equal(loadingPriority({l:1,w:1,h:1,members:lowBoxes},container),0,'real supported total height takes priority, wrapper dimensions do not');
  assert.equal(loadingSize({members:lowBoxes}).heightMm,2400);
  const c={l:5000,w:2000,h:2000};
  assert.equal(loadingPriority(box('BOUND',{l:1000,w:600,h:1400}),c),0);
  assert.equal(loadingPriority(box('SHORT',{l:1000,w:600,h:1399}),c),1);
  assert.equal(loadingPriority(box('SMALL',{l:999,w:600,h:1400}),c),1);
});

test('near-full-height is an additive provisional threshold with an exact real-height boundary',()=>{
  const narrow={l:1000,w:300};
  assert.equal(loadingPriority(box('AT',{...narrow,h:2322}),container),0);
  assert.equal(loadingPriority(box('BELOW',{...narrow,h:2321}),container),1);
  assert.equal(loadingPriority(box('ABOVE',{...narrow,h:2400}),container),0);
  const gp={...container,h:2280};
  assert.equal(loadingPriority(box('GP-AT',{...narrow,h:2052}),gp),0);
  assert.equal(loadingPriority(box('GP-BELOW',{...narrow,h:2051}),gp),1);
  assert.equal(loadingPriority(box('LOW-LONG',{l:5500,w:500,h:800}),container),1,'a long low package does not become main from length or footprint alone');
});

test('near-full-height stacks use their actual supported sum, never a forged wrapper or floating member',()=>{
  const lower=box('N-L',{l:1000,w:300,h:1170}),upper=box('N-U',{l:1000,w:300,h:1170,y:1170});
  assert.equal(loadingPriority(lower,container),1);
  assert.equal(loadingPriority(upper,container),1);
  assert.equal(loadingPriority({members:[lower,upper],h:1,l:1,w:1},container),0);
  const real=deriveLoadingUnits([lower,upper])[0];
  assert.equal(loadingSize(real).heightMm,2340);
  assert.equal(loadingPriority(real,container),0);
  assert.equal(loadingPriority({members:[{...lower,h:1000},{...upper,y:1000,h:1000}],h:2580,l:5000,w:2300},container),1);
  assert.equal(loadingPriority({members:[lower,{...upper,y:1400}],h:2580},container),1);
  const fakeSaved=[lower,upper].map(p=>({...p,members:[box('fake',{h:2580})],overallHeightMm:1,priority:1,role:'single'}));
  const actualOrder=getLoadingOrder(fakeSaved,container).containers[0];
  assert.equal(actualOrder.mainUnitCount,1);
  assert.equal(actualOrder.sequence[0].roleLabel,'近满高叠组优先');
});

test('floating, duplicated, cross-cabinet and disconnected members cannot manufacture a high main module',()=>{
  const low=box('L',{h:700}),floating=box('U',{y:1900,h:600});
  assert.equal(loadingSize({members:[low,floating]}).valid,false);
  assert.equal(loadingPriority({members:[low,floating],h:2500},container),1);
  assert.equal(loadingPriority({members:[low,{...low,y:700}],h:2500},container),1,'duplicate UIDs are not a real group');
  assert.equal(loadingPriority({members:[low,box('U',{y:700,h:1500,containerIndex:1})]},container),1);
  assert.equal(loadingPriority({members:[low,box('U',{x:2000,y:700,h:1500})]},container),1);
  assert.equal(loadingPriority({members:[low,box('U',{y:700,h:500})],h:9999,l:9999,w:9999},container),1,'forged bounding labels do not promote a low group');
});

test('group footprint is the actual horizontal union, not the empty corners of its enclosing rectangle',()=>{
  const members=[box('L',{h:700}),box('M',{l:1100,y:700,h:700}),box('U',{w:1100,y:1400,h:700})];
  const size=loadingSize({members,h:9999,l:9999,w:9999});
  assert.equal(size.valid,true);
  assert.equal(size.heightMm,2100);
  assert.equal(size.l,1100);assert.equal(size.w,1100);
  assert.equal(size.footprintMm2,1200000);
  assert.ok(size.footprintMm2<size.l*size.w);
});

test('virtual and reconstructed real groups have the same size, priority and true gap fill',()=>{
  const lower=box('L',{l:1200,h:1000}),upper=box('U',{l:1200,h:1000,y:1000});
  const filler=box('G',{z:1000,l:800,w:1300,h:500}),later=box('S',{x:1225,l:600,h:600});
  const rows=[upper,later,filler,lower];
  const units=deriveLoadingUnits(rows),unit=units.find(u=>u.memberUids.includes('L'));
  assert.deepEqual(loadingSize(unit),loadingSize({members:[lower,upper],h:999}));
  assert.equal(loadingPriority(unit,container),0);
  const result=getLoadingOrder(rows,container),co=result.containers[0];
  assert.deepEqual(co.mainUids,['L','U']);
  assert.equal(co.mainUnitCount,1);
  assert.deepEqual(co.mainGroupUids,[['L','U']]);
  assert.deepEqual(co.mainSingleUids,[]);
  assert.deepEqual(co.sequence.map(u=>u.memberUids),[['L','U'],['G'],['S']]);
  assert.deepEqual(co.sequence.map(u=>u.role),['main','gap-fill','single']);
  assert.equal(co.sequence[0].roleLabel,'大高叠组优先');
  assert.equal(co.sequence[0].overallHeightMm,2000);
  assert.equal(result.violations.length,0);
  const tampered=rows.map(p=>({...p,members:[box('fake',{h:2500})],overallHeightMm:9999,supportUid:'forged',priority:0,role:'main',layer:99}));
  assert.deepEqual(getLoadingOrder(tampered,container),result,'saved group members and computed labels are ignored');
});

test('a filler fits a whole existing side-gap span even when a later row will close that lane',()=>{
  const main=[{x:0,z:0,l:2000,w:1300},{x:0,z:1300,l:1200,w:1000},{x:2000,z:0,l:2000,w:2300}];
  assert.equal(isLoadingGap({x:1200,z:1300,l:800,w:1000},main),true);
  assert.equal(isLoadingGap({x:1200,z:1300,l:801,w:1000},main),false,'cannot advance into the following full-width row');
  assert.equal(isLoadingGap({x:1200,z:1200,l:800,w:1100},main),false,'overlapping the big box is not a side gap');
});

test('coverage may join adjacent big-box spans but cannot bridge an empty longitudinal band',()=>{
  const filler={x:500,z:1500,l:1500,w:800};
  const contiguous=[{x:0,z:0,l:1000,w:1500},{x:1000,z:0,l:1000,w:1500}];
  assert.equal(isLoadingGap(filler,contiguous),true);
  assert.equal(isLoadingGap(filler,[contiguous[0],{...contiguous[1],x:1001}]),false);
  assert.equal(isLoadingGap(filler,[{x:0,z:0,l:1000,w:1500},{x:2500,z:0,l:1000,w:1500}]),false);
  assert.equal(isLoadingGap(filler,[{x:2000,z:0,l:1000,w:1500}]),false,'point contact does not cover the filler');
});

const boardGapFixture=()=>[
  box('L',{h:1000}),box('U',{y:1000,h:1000}),
  box('M',{x:1025,h:2100}),
  box('G',{x:500,z:1000,l:1500,w:1300,h:500}),
];

test('a real main-group end board covers its occupied 25 mm band beside a complete filler',()=>{
  const rows=boardGapFixture(),timber=buildTimberBlocking(rows,container);
  assert.equal(timber.strips.length,1);
  assert.deepEqual([timber.strips[0].x,timber.strips[0].l],[1000,25]);
  const filler=rows.find(p=>p.uid==='G');
  assert.equal(isLoadingGap(filler,rows.filter(p=>p.uid!=='G')),false,'cargo alone leaves a real 25 mm interruption');
  const result=getLoadingOrder(rows,container),entry=result.containers[0].sequence.find(u=>u.uid==='G');
  assert.equal(entry.role,'gap-fill');
  assert.equal(result.violations.length,0);
  assert.match(entry.notes[0],/连续木板/);
  assert.equal(LOADING_ORDER_RULES.version,'nose-first-large-tall-modules-v4');
});

test('an empty 25 mm band and forged board metadata do not manufacture a true filler',()=>{
  const rows=boardGapFixture().filter(p=>p.uid!=='U').map(p=>p.uid==='L'?{...p,h:2000}:p);
  const result=getLoadingOrder(rows,container);
  assert.equal(result.containers[0].sequence.find(u=>u.uid==='G').role,'single');
  assert.deepEqual(result.violations.map(v=>v.uid),['G']);
  const forged=rows.map(p=>({...p,connectionPossible:true,boardIds:['fake'],strips:[{x:1000,z:0,l:25,w:100,h:2000,memberUids:['L']}],isGapFiller:true}));
  assert.deepEqual(getLoadingOrder(forged,container),result);
});

test('only an actual board of the entire high main group can bridge the filler band',()=>{
  const noBoard=boardGapFixture().map(p=>p.uid==='U'?{...p,l:900,w:900}:p);
  const timber=buildTimberBlocking(noBoard,container);
  assert.equal(timber.groups[0].connectionPossible,false,'the only common x− and z− faces both meet walls');
  assert.equal(getLoadingOrder(noBoard,container).containers[0].sequence.find(u=>u.uid==='G').role,'single');
  const unrelated=[
    box('A',{h:2100}),box('B',{x:1025,h:2100}),
    box('C',{z:2000,w:300,h:500}),box('CU',{z:2000,w:300,h:500,y:500}),
    box('G',{x:500,z:1000,w:500,l:1500,h:500}),
  ];
  const otherTimber=buildTimberBlocking(unrelated,container);
  assert.ok(otherTimber.strips.some(b=>b.x===1000&&b.l===25),'an unrelated low group really occupies that longitudinal band');
  assert.equal(getLoadingOrder(unrelated,container).containers[0].sequence.find(u=>u.uid==='G').role,'single','the low group board cannot extend the main loading section');
});

test('a filler occupying the proposed end-board volume cannot rely on that hypothetical board',()=>{
  const rows=boardGapFixture().filter(p=>p.uid!=='G');
  rows.push(box('G',{x:1000,z:0,l:25,w:2300,h:500}));
  const timber=buildTimberBlocking(rows,container);
  assert.ok(timber.strips.every(b=>b.direction!=='x+'),'the actual board builder must route away from the filler');
  assert.equal(getLoadingOrder(rows,container).containers[0].sequence.find(u=>u.uid==='G').role,'single');
  const direct=[{x:0,z:0,l:1000,w:1000},{x:1025,z:0,l:1000,w:1000},{x:1000,z:450,l:25,w:100}];
  assert.equal(isLoadingGap(rows.at(-1),direct),false,'a rectangle overlapping the filler across width is not an alongside span');
});

test('sequence is derived from depth and actual stack parents, with fillers interleaved at their row',()=>{
  const t=box('T',{l:1200,w:1400,h:2100});
  const g=box('G',{z:1400,l:800,w:900,h:500});
  const lower=box('L',{x:1200}),upper=box('U',{x:1200,y:600});
  const result=getLoadingOrder([upper,g,t,lower],container);
  assert.deepEqual(result.containers[0].mainUids,['T']);
  assert.equal(result.containers[0].frontierMm,1200);
  assert.deepEqual(result.containers[0].sequence.map(s=>s.memberUids),[['T'],['G'],['L','U']]);
  assert.deepEqual(result.containers[0].sequence.map(s=>s.role),['main','gap-fill','stack']);
  assert.deepEqual(result.containers[0].sequence.map(s=>s.order),[1,2,3]);
  assert.equal(result.violations.length,0);
  const tampered=[t,g,lower,upper].reverse().map(p=>({...p,loadingPriority:0,loadingOrder:1,isGapFiller:true,layer:99,supportUid:'forged'}));
  assert.deepEqual(getLoadingOrder(tampered,container),result);
});

test('an earlier stack that consumes a new full-width band is a release-blocking order issue',()=>{
  const mainA=box('A',{l:1690,w:930,h:2020,x:3280});
  const lower=box('L',{l:1340,w:1020,h:820,x:4780,z:1280});
  const upper=box('U',{...lower,uid:'U',id:'U',y:820});
  const mainB=box('B',{l:1380,w:1380,h:2550,x:6120,z:730});
  const result=getLoadingOrder([mainA,lower,upper,mainB],container);
  assert.equal(result.violations.length,1);
  assert.equal(result.violations[0].kind,'loading-order');
  assert.deepEqual(result.violations[0].memberUids,['L','U']);
  assert.equal(result.violations[0].xStartMm,4780);
  assert.equal(result.violations[0].xEndMm,6120);
});

test('different cabinets cannot manufacture gap coverage and no-main inventories have no false priority violations',()=>{
  const main=box('M',{l:1200,w:1400,h:2100,containerIndex:1});
  const small=box('S',{z:1400,l:800,w:900,h:500});
  const result=getLoadingOrder([main,small],container);
  assert.equal(result.containers.length,2);
  assert.equal(result.containers[0].frontierMm,0);
  assert.equal(result.containers[0].sequence[0].role,'single');
  assert.equal(result.violations.length,0);
});

test('height ordering measures whole supported groups below the main threshold without declaring a hard failure',()=>{
  const rows=[box('L1',{h:700}),box('U1',{y:700,h:600}),box('L2',{x:1000,h:800}),box('U2',{x:1000,y:800,h:800})];
  const order=getLoadingOrder(rows,container),metrics=getHeightOrderMetrics(rows,container);
  assert.equal(order.containers[0].mainUnitCount,0);
  assert.equal(order.violations.length,0);
  assert.equal(metrics.softPreference,true);
  assert.equal(metrics.inversionsCount,1);
  assert.equal(metrics.score,300*1000*1000);
  assert.equal(metrics.inversions[0].frontHeightMm,1300);
  assert.equal(metrics.inversions[0].backHeightMm,1600);
  assert.equal('violations' in metrics,false);
  assert.equal(getHeightOrderMetrics(rows.map(p=>({...p,role:'gap-fill',overallHeightMm:9999})),container).score,metrics.score);
});

test('true fillers are exempt against main modules but retain height order among themselves',()=>{
  const mainA=box('A',{l:1000,w:1300,h:1900}),mainB=box('B',{l:3000,z:1300,w:1000,h:2100});
  const tallThin=box('T',{x:1000,l:1000,w:700,h:2200});
  const metric=getHeightOrderMetrics([mainA,mainB,tallThin],container);
  assert.equal(metric.containers[0].units.find(u=>u.uid==='T').role,'gap-fill');
  assert.equal(metric.score,0,'a tall thin item really fitted beside a main is not penalized against an earlier main');
  const low=box('G1',{x:1000,l:500,w:700,h:500}),high=box('G2',{x:1500,l:500,w:700,h:800});
  const compared=getHeightOrderMetrics([mainA,mainB,low,high],container);
  assert.equal(compared.inversionsCount,1);
  assert.equal(compared.score,300*700*500);
  assert.deepEqual(compared.inversions[0].frontMemberUids,['G1']);
});

test('height metrics do not compare separate corridors or cabinets',()=>{
  const front=box('F',{h:500}),otherLane=box('L',{x:1000,z:1000,h:1800}),otherCab=box('C',{x:1000,containerIndex:1,h:1800});
  assert.equal(getHeightOrderMetrics([front,otherLane,otherCab],container).score,0);
});
