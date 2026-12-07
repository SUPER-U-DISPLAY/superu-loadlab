import test from 'node:test';
import assert from 'node:assert/strict';
import {runAutomaticWorkflow,getReleaseStatus,selectWorkflowCandidate,fingerprintPlan,fingerprintCase,REQUIRED_SCENARIOS,MOTION_THRESHOLDS} from '../src/workflow.js';
import {planCargo,assessLayout} from '../src/planner.js';
import {PHYSICS_INFO} from '../src/physics.js';
import {STACKING_RULE_VERSION} from '../src/stacking.js';
import {TIMBER_BLOCKING_INFO,buildTimberBlocking} from '../src/timber.js';

const clone=value=>structuredClone(value);
const container={key:'test',label:'测试柜',l:4000,w:2000,h:2000,payload:10000};
const item=(id,changes={})=>({id,name:`箱 ${id}`,l:1000,w:800,h:800,weight:100,qty:1,group:id,rotatable:true,stackable:false,maxTopLoad:0,cog:0.5,friction:0.5,supportType:'flat',fragile:false,...changes});
const connectionsFor=blocking=>blocking.strips.flatMap(board=>board.memberUids.filter(uid=>uid!==board.lowerUid).map(uid=>({boardId:board.id,baseUid:board.lowerUid,memberUid:uid,model:TIMBER_BLOCKING_INFO.connectionModel})));
const resultFor=options=>({
  complete:true,scenario:options.scenario,strength:1,frictionMultiplier:1,engine:PHYSICS_INFO.engine,timestep:PHYSICS_INFO.timestep,
  blockingMode:options.blockingMode||'none',blockingCapacityVerified:false,
  blockingModelVersion:options.blockingMode==='timber-preview'?TIMBER_BLOCKING_INFO.version:null,
  blockingSettings:options.blockingMode==='timber-preview'?{thicknessMm:TIMBER_BLOCKING_INFO.thicknessMm,widthMm:TIMBER_BLOCKING_INFO.widthMm,clearanceMm:TIMBER_BLOCKING_INFO.clearanceMm,connectionModel:TIMBER_BLOCKING_INFO.connectionModel}:null,
  timberBlocking:options.blockingMode==='timber-preview'?buildTimberBlocking(options.placements,options.container):null,
  timberConnections:options.blockingMode==='timber-preview'?connectionsFor(buildTimberBlocking(options.placements,options.container)):[],
  duration:PHYSICS_INFO.settleTime+PHYSICS_INFO.testTime,simulatedTime:PHYSICS_INFO.settleTime+PHYSICS_INFO.testTime,
  metrics:options.placements.map(p=>({uid:p.uid,id:p.id,name:p.name,displacementMm:0,tiltDeg:0,dropMm:0,settlingDropMm:0,maxSpeedMps:0,wallContact:false,status:'within-model'})),events:[],notes:[],
});
const pass=async options=>resultFor(options);
const release=(cargo,c,out)=>getReleaseStatus({cargo,container:c,plan:out.plan,suite:out.suite});
const approved=async(cargo=[item('A')],c=container)=>runAutomaticWorkflow({cargo,container:c,maxAttempts:1,evaluate:pass});

test('a detached doorward group is rejected before physics and cannot be relabelled as a clean tested layout',async()=>{
  const cargo=[item('FRONT',{w:2000,rotatable:false}),item('REAR',{w:2000,rotatable:false})];
  const initial=planCargo(cargo,container,{strategy:'floor-tight'});
  initial.placements.forEach(p=>{p.x=p.id==='FRONT'?0:3000;p.z=0;});
  let calls=0;
  const out=await runAutomaticWorkflow({cargo,container,initialPlan:initial,currentPlanOnly:true,evaluate:async options=>{calls++;return resultFor(options);}});
  assert.equal(calls,0);assert.equal(out.suite.layoutRejected,true);
  assert.equal(out.suite.completedCases,0);assert.equal(out.suite.passedCases,0);
  assert.ok(out.suite.packingIssues.length);
  assert.ok(out.suite.cases.every(entry=>entry.status==='not-run'&&entry.result===null));
  assert.equal(selectWorkflowCandidate({candidate:out.candidateResults[0],cargo,container}).release.ready,false);
  const forged=clone(out);forged.suite.layoutRejected=false;forged.suite.layoutIssues=[];forged.suite.packingIssues=[];
  assert.equal(release(cargo,container,forged).ready,false);
  assert.throws(()=>selectWorkflowCandidate({candidate:{...out.candidateResults[0],suite:forged.suite},cargo,container}),/失败状态/);
});

test('a compact stack without board volume is rejected rather than giving unrun cases a motion pass',async()=>{
  const cargo=[item('BLOCK',{qty:2,l:1000,w:800,h:700,rotatable:false,stackable:true,maxTopLoad:null,topLoadAssumed:true})];
  const c={...container,l:1000,w:800,h:1500};
  const initial=planCargo(cargo,{...c,l:1025},{strategy:'stack-tight'});
  initial.placements.forEach(p=>{p.x=0;p.z=0;});
  let calls=0;
  const out=await runAutomaticWorkflow({cargo,container:c,initialPlan:initial,currentPlanOnly:true,evaluate:async options=>{calls++;return resultFor(options);}});
  assert.equal(calls,0);assert.equal(out.suite.layoutRejected,true);
  assert.ok(out.suite.layoutIssues.some(issue=>issue.includes('板')));
  assert.equal(out.suite.failedCases,0);assert.equal(out.suite.passedCases,0);
  assert.equal(release(cargo,c,out).ready,false);
});

test('a non-gap small unit ahead of a tall main box is rejected before physics and retries',async()=>{
  const cargo=[item('BIG',{l:1000,w:1000,h:1900,rotatable:false}),item('SMALL',{l:800,w:1000,h:500,rotatable:false})];
  const initial=planCargo(cargo,container,{strategy:'floor-tight'});
  for(const p of initial.placements){p.x=p.id==='BIG'?1200:0;p.z=0;}
  const diagnostic=await runAutomaticWorkflow({cargo,container,initialPlan:initial,currentPlanOnly:true,evaluate:pass});
  assert.equal(diagnostic.suite.completedCases,0);
  assert.equal(diagnostic.suite.layoutRejected,true);
  assert.ok(diagnostic.suite.cases.every(c=>c.status==='not-run'&&!c.result));
  assert.equal(diagnostic.suite.failedCases,0);
  assert.equal(diagnostic.suite.status,'failed');
  assert.ok(diagnostic.suite.loadingIssues.length);
  assert.equal(diagnostic.suite.termination,undefined);
  assert.equal(selectWorkflowCandidate({candidate:diagnostic.candidateResults[0],cargo,container}).release.ready,false);
  const forged=clone(diagnostic);forged.suite.status='passed';forged.suite.allPassed=true;forged.suite.loadingIssues=[];
  assert.equal(release(cargo,container,forged).ready,false);
  const searched=await runAutomaticWorkflow({cargo,container,initialPlan:initial,evaluate:pass});
  assert.equal(searched.suite.status,'passed');
  assert.ok(searched.candidateResults.length>=2);
  assert.equal(searched.candidateResults[0].suite.status,'failed');
  assert.equal(release(cargo,container,searched).ready,true);
});

test('unsupported stacks are rejected before physics and the automatic search continues',async()=>{
  const cargo=[item('EDGE',{qty:2,rotatable:false,stackable:true,maxTopLoad:500})];
  const initial=planCargo(cargo,{...container,l:1025,w:800,h:1600},{strategy:'stack-tight'});
  assert.equal(initial.placements.filter(p=>p.y>0).length,1);
  for(const p of initial.placements){p.x+=500;p.z+=500;}
  const diagnostic=await runAutomaticWorkflow({cargo,container,initialPlan:initial,currentPlanOnly:true,evaluate:pass});
  assert.equal(diagnostic.suite.completedCases,0);
  assert.equal(diagnostic.suite.layoutRejected,true);
  assert.ok(diagnostic.suite.cases.every(c=>c.status==='not-run'&&!c.result));
  assert.equal(diagnostic.suite.passedCases,0);
  assert.equal(diagnostic.suite.failedCases,0);
  assert.equal(diagnostic.suite.status,'failed');
  assert.ok(diagnostic.suite.alignmentIssues.length);
  assert.equal(diagnostic.suite.termination,undefined);
  assert.equal(release(cargo,container,diagnostic).ready,false);
  assert.equal(selectWorkflowCandidate({candidate:diagnostic.candidateResults[0],cargo,container}).release.ready,false);
  const forged=clone(diagnostic);
  forged.suite.status='passed';forged.suite.allPassed=true;forged.suite.alignmentIssues=[];
  assert.equal(release(cargo,container,forged).ready,false);
  const searched=await runAutomaticWorkflow({cargo,container,initialPlan:initial,evaluate:pass});
  assert.equal(searched.suite.status,'passed');
  assert.ok(searched.candidateResults.length>=2);
  assert.equal(searched.candidateResults[0].suite.status,'failed');
  assert.equal(release(cargo,container,searched).ready,true);
});

test('all containers finish all six mandatory cases at fixed parameters before release',async()=>{
  const c={...container,l:1000,w:1000,h:1000},cargo=[item('A',{qty:2})],calls=[],progress=[];
  const out=await runAutomaticWorkflow({cargo,container:c,strength:0.5,maxAttempts:1,onProgress:p=>progress.push(p),evaluate:async options=>{calls.push(options);return resultFor(options);}});
  assert.equal(out.plan.containerCount,2);
  assert.equal(out.suite.cases.length,12);
  assert.equal(calls.length,12);
  assert.deepEqual(new Set(calls.map(o=>o.scenario)),new Set(REQUIRED_SCENARIOS));
  assert.ok(calls.every(o=>o.strength===1&&o.frictionMultiplier===1&&o.placements.length===1));
  assert.equal(out.suite.status,'passed');
  assert.equal(release(cargo,c,out).ready,true);
  assert.equal(progress.at(-1).phase,'complete');
  assert.equal(progress.at(-1).completedCases,12);
});

test('failed initial layout causes whole-plan retry, with previous failure retained in attempts',async()=>{
  const cargo=[item('A')],initial=planCargo(cargo,container);
  initial.placements[0].z=500;
  const out=await runAutomaticWorkflow({cargo,container,initialPlan:initial,evaluate:async options=>{
    const r=resultFor(options);if(options.placements[0].z===500&&options.scenario==='brake')r.metrics[0].displacementMm=50;return r;
  }});
  assert.equal(out.suite.status,'passed');
  assert.equal(out.suite.attempts.length,2);
  assert.equal(out.suite.attempts[0].status,'failed');
  assert.equal(out.suite.attempts[0].completedCases,6);
  assert.equal(out.plan.placements[0].z,0);
  assert.equal(release(cargo,container,out).ready,true);
});

test('all failing candidates remain failed drafts; no best-of-failures is released',async()=>{
  const cargo=[item('A')],initial=planCargo(cargo,container);initial.placements[0].z=500;
  const out=await runAutomaticWorkflow({cargo,container,initialPlan:initial,evaluate:async options=>{
    const r=resultFor(options);if(options.scenario==='turnRight')r.metrics[0].tiltDeg=10;return r;
  }});
  assert.equal(out.suite.status,'failed');assert.equal(out.suite.allPassed,false);
  assert.ok(out.suite.attempts.length>=2);
  assert.equal(release(cargo,container,out).ready,false);
  const forged=clone(out);forged.suite.status='passed';forged.suite.allPassed=true;forged.suite.cases.forEach(c=>c.status='passed');
  assert.equal(release(cargo,container,forged).ready,false);
});

test('all failed candidates retain the fewer-container stacked draft and each paired test history',async()=>{
  const cargo=[item('A',{qty:2,stackable:true,maxTopLoad:null,topLoadAssumed:true})],c={...container,l:1025,w:800,h:1600};
  const out=await runAutomaticWorkflow({cargo,container:c,evaluate:async options=>{
    const r=resultFor(options);r.frames=[{positions:['not retained']}];
    if(options.scenario==='brake'){
      if(options.placements.some(p=>p.y>0))r.metrics.at(-1).dropMm=40;
      else r.metrics[0].displacementMm=50;
    }
    return r;
  }});
  assert.equal(out.plan.containerCount,1);
  assert.equal(out.plan.placements.filter(p=>p.y>0).length,1);
  assert.equal(out.suite.status,'failed');assert.equal(release(cargo,c,out).ready,false);
  assert.deepEqual(out.candidateResults.map(candidate=>candidate.plan.containerCount),[1,2]);
  const selected=out.candidateResults.find(candidate=>candidate.id===out.selectedCandidateId);
  assert.equal(selected.plan,out.plan);assert.equal(selected.suite,out.suite);
  for(const candidate of out.candidateResults){
    const expected=candidate.plan.containerCount*REQUIRED_SCENARIOS.length;
    assert.ok(candidate.suite.finishedAt);
    assert.equal(candidate.suite.expectedCases,expected);assert.equal(candidate.suite.completedCases,expected);
    assert.equal(candidate.suite.attempts.length,out.candidateResults.length);
    assert.ok(candidate.suite.cases.every(entry=>entry.result.frames===undefined));
    assert.equal(candidate.suite.candidateResults,undefined);
    const restored=selectWorkflowCandidate({candidate,cargo,container:c});
    assert.equal(restored.release.ready,false);
    assert.notEqual(restored.plan,candidate.plan);assert.notEqual(restored.suite,candidate.suite);
    restored.plan.placements[0].x+=1;restored.suite.cases[0].result.metrics[0].tiltDeg=99;
    assert.equal(candidate.plan.placements[0].x,0);assert.equal(candidate.suite.cases[0].result.metrics[0].tiltDeg,0);
  }
  assert.doesNotThrow(()=>JSON.stringify(out));
});

test('a larger fully passing candidate still wins over the fewer-container failed draft',async()=>{
  const cargo=[item('A',{qty:2,stackable:true,maxTopLoad:null,topLoadAssumed:true})],c={...container,l:1025,w:800,h:1600};
  const out=await runAutomaticWorkflow({cargo,container:c,evaluate:async options=>{
    const r=resultFor(options);if(options.scenario==='brake'&&options.placements.some(p=>p.y>0))r.metrics.at(-1).dropMm=40;return r;
  }});
  assert.equal(out.plan.containerCount,2);assert.equal(release(cargo,c,out).ready,true);
  assert.equal(out.candidateResults.length,2);
  const [failed,passed]=out.candidateResults;
  assert.equal(out.selectedCandidateId,passed.id);
  assert.equal(selectWorkflowCandidate({candidate:failed,cargo,container:c}).release.ready,false);
  assert.equal(selectWorkflowCandidate({candidate:passed,cargo,container:c}).release.ready,true);
  assert.throws(()=>selectWorkflowCandidate({candidate:{...failed,suite:passed.suite},cargo,container:c}));
  assert.equal(getReleaseStatus({cargo,container:c,plan:failed.plan,suite:passed.suite}).ready,false);
});

test('failed candidates with equal cabinet counts still prefer lower motion risk',async()=>{
  const cargo=[item('A')],initial=planCargo(cargo,container);initial.placements[0].z=500;
  const out=await runAutomaticWorkflow({cargo,container,initialPlan:initial,evaluate:async options=>{
    const r=resultFor(options);if(options.scenario==='brake'){
      if(options.placements[0].z===500)r.metrics[0].dropMm=40;
      else r.metrics[0].displacementMm=50;
    }return r;
  }});
  assert.equal(out.plan.placements[0].z,0);assert.equal(out.suite.status,'failed');
});

test('candidate switching rejects changed inputs, duplicate cases and mixed old case records',async()=>{
  const cargo=[item('A')],initial=planCargo(cargo,container);initial.placements[0].z=500;
  const out=await runAutomaticWorkflow({cargo,container,initialPlan:initial,evaluate:async options=>{
    const r=resultFor(options);if(options.placements[0].z===500&&options.scenario==='brake')r.metrics[0].displacementMm=50;return r;
  }});
  const [failed,passed]=out.candidateResults;
  assert.throws(()=>selectWorkflowCandidate({candidate:passed,cargo:[{...cargo[0],friction:0.3}],container}));
  assert.throws(()=>selectWorkflowCandidate({candidate:passed,cargo,container:{...container,payload:9999}}));
  const mixed=clone(passed);mixed.suite.cases[0]=clone(failed.suite.cases[0]);
  assert.equal(release(cargo,container,mixed).matchesCurrent,true);
  assert.equal(release(cargo,container,mixed).ready,false);
  assert.throws(()=>selectWorkflowCandidate({candidate:mixed,cargo,container}),/工况记录.*不匹配/);
  for(const mutate of [
    candidate=>{candidate.plan.placements[0].x+=20;},
    candidate=>{candidate.suite.cases[1]=clone(candidate.suite.cases[0]);},
    candidate=>{candidate.suite.cases[0].containerIndex=5;},
    candidate=>candidate.suite.cases.pop(),
    candidate=>{candidate.suite.completedCases-=1;},
    candidate=>{candidate.suite.cases[0].result.complete=false;},
    candidate=>{candidate.suite.thresholds.tiltDeg=100;},
  ]){
    const changed=clone(passed);mutate(changed);
    assert.throws(()=>selectWorkflowCandidate({candidate:changed,cargo,container}));
  }
});

test('cancellation retains completed failed candidates and the incomplete current candidate without approval',async()=>{
  const cargo=[item('A')],initial=planCargo(cargo,container),controller=new AbortController();initial.placements[0].z=500;
  const out=await runAutomaticWorkflow({cargo,container,initialPlan:initial,signal:controller.signal,evaluate:async options=>{
    const r=resultFor(options);
    if(options.placements[0].z===500){if(options.scenario==='brake')r.metrics[0].displacementMm=50;}
    else controller.abort();
    return r;
  }});
  assert.equal(out.candidateResults.length,2);
  const [failed,incomplete]=out.candidateResults;
  assert.equal(failed.suite.status,'failed');assert.equal(failed.suite.completedCases,6);
  assert.equal(incomplete.suite.status,'incomplete');assert.equal(incomplete.suite.termination,'cancelled');
  assert.equal(incomplete.suite.completedCases,0);assert.equal(out.selectedCandidateId,incomplete.id);
  assert.ok(incomplete.suite.finishedAt);
  for(const candidate of out.candidateResults){
    const restored=selectWorkflowCandidate({candidate,cargo,container});
    assert.equal(restored.release.ready,false);
    assert.equal(restored.suite.status,candidate.suite.status);
  }
});

test('identical candidate geometry is tested only once',async()=>{
  const cargo=[item('A',{l:1000,w:1000})];let calls=0;
  const out=await runAutomaticWorkflow({cargo,container,evaluate:async options=>{calls++;const r=resultFor(options);r.metrics[0].tiltDeg=7;return r;}});
  assert.equal(out.suite.attempts.length,1);
  assert.equal(calls,6);
});

test('unplaced inventory blocks all final release without running fake partial tests',async()=>{
  const cargo=[item('A',{h:3000})];let calls=0;
  const out=await runAutomaticWorkflow({cargo,container,evaluate:async options=>{calls++;return resultFor(options);}});
  assert.equal(out.plan.unplaced.length,1);assert.equal(calls,0);
  assert.equal(out.suite.status,'failed');assert.equal(release(cargo,container,out).ready,false);
});

test('cancellation before and during a case cannot release even a complete returned result',async()=>{
  const cargo=[item('A')],before=new AbortController();before.abort();let calls=0;
  const first=await runAutomaticWorkflow({cargo,container,signal:before.signal,evaluate:async options=>{calls++;return resultFor(options);}});
  assert.equal(calls,0);assert.equal(first.suite.termination,'cancelled');assert.equal(release(cargo,container,first).ready,false);
  assert.equal(selectWorkflowCandidate({candidate:first.candidateResults[0],cargo,container}).release.ready,false);
  const during=new AbortController();
  const second=await runAutomaticWorkflow({cargo,container,signal:during.signal,evaluate:async options=>{during.abort();return resultFor(options);}});
  assert.equal(second.suite.status,'incomplete');assert.equal(second.suite.termination,'cancelled');assert.equal(release(cargo,container,second).ready,false);
});

test('non-resolving and incomplete evaluation are blocked by wall-clock and completeness guards',async()=>{
  const cargo=[item('A')];
  const timeout=await runAutomaticWorkflow({cargo,container,maxScenarioMs:15,maxTotalMs:100,evaluate:()=>new Promise(()=>{})});
  assert.equal(timeout.suite.termination,'timed-out');assert.equal(timeout.suite.status,'incomplete');assert.equal(release(cargo,container,timeout).ready,false);
  assert.equal(selectWorkflowCandidate({candidate:timeout.candidateResults[0],cargo,container}).release.ready,false);
  const partial=await runAutomaticWorkflow({cargo,container,evaluate:async options=>({...resultFor(options),complete:false,simulatedTime:1})});
  assert.equal(partial.suite.status,'incomplete');assert.equal(release(cargo,container,partial).ready,false);
  assert.equal(selectWorkflowCandidate({candidate:partial.candidateResults[0],cargo,container}).suite.completedCases,0);
});

test('incomplete UID coverage, duplicated metrics and nonfinite numbers stop automatic approval',async()=>{
  const cargo=[item('A',{qty:2})];
  for(const mutate of [r=>r.metrics.pop(),r=>{r.metrics[1].uid=r.metrics[0].uid;},r=>{r.metrics[0].displacementMm=NaN;},r=>{r.metrics[0].tiltDeg=Infinity;},r=>{r.metrics[0].maxSpeedMps=undefined;}]){
    const out=await runAutomaticWorkflow({cargo,container,evaluate:async options=>{const r=resultFor(options);mutate(r);return r;}});
    assert.equal(out.suite.status,'incomplete');assert.equal(release(cargo,container,out).ready,false);
  }
});

test('release gate rejects stale geometry, cargo, policy and mixed old case records',async()=>{
  const cargo=[item('A')],out=await approved(cargo);
  const moved=clone(out);moved.plan.placements[0].x+=20;
  assert.equal(release(cargo,container,moved).ready,false);
  assert.equal(release(cargo,{...container,payload:9999},out).ready,false);
  assert.equal(release([{...cargo[0],friction:0.3}],container,out).ready,false);
  for(const mutate of [s=>s.cases.pop(),s=>s.cases.push(clone(s.cases[0])),s=>s.requiredScenarios.pop(),s=>{s.thresholds.tiltDeg=100;},s=>{s.cases[0].result.strength=0.5;},s=>{s.cases[0].result.scenario='wrong';},s=>{s.cases[0].result.duration=0;}]){
    const changed=clone(out);mutate(changed.suite);assert.equal(release(cargo,container,changed).ready,false);
  }
  // Merely relabelling a suite fingerprint must not bind its old case records.
  moved.suite.fingerprint=fingerprintPlan({cargo,container,plan:moved.plan});
  assert.equal(release(cargo,container,moved).ready,false);
});

test('fingerprints preserve missing and invalid values, ignore display warnings and are order-independent',async()=>{
  const cargo=[item('A'),item('B')],out=await approved(cargo),base=fingerprintPlan({cargo,container,plan:out.plan});
  const reordered={...out.plan,placements:[...out.plan.placements].reverse(),warnings:['new explanation'],metrics:{utilization:123}};
  assert.equal(fingerprintPlan({cargo:[...cargo].reverse(),container,plan:reordered}),base);
  const unknown=clone(cargo);unknown[0].friction=undefined;
  const zero=clone(cargo);zero[0].friction=0;
  const nan=clone(cargo);nan[0].friction=NaN;
  assert.notEqual(fingerprintPlan({cargo:unknown,container,plan:out.plan}),fingerprintPlan({cargo:zero,container,plan:out.plan}));
  assert.notEqual(fingerprintPlan({cargo:nan,container,plan:out.plan}),fingerprintPlan({cargo:zero,container,plan:out.plan}));
});

test('threshold boundary is inclusive and settlement drop is never hidden',async()=>{
  const cargo=[item('A')];
  const exact=await runAutomaticWorkflow({cargo,container,maxAttempts:1,evaluate:async options=>{const r=resultFor(options);Object.assign(r.metrics[0],MOTION_THRESHOLDS);return r;}});
  assert.equal(release(cargo,container,exact).ready,true);
  const failed=await runAutomaticWorkflow({cargo,container,maxAttempts:1,evaluate:async options=>{const r=resultFor(options);r.metrics[0].settlingDropMm=30.1;return r;}});
  assert.equal(failed.suite.status,'failed');assert.equal(release(cargo,container,failed).ready,false);
});

test('case fingerprints bind physical parameters and exact required direction',async()=>{
  const cargo=[item('A')],out=await approved(cargo),placements=out.plan.placements;
  assert.notEqual(fingerprintCase({placements,container,scenario:'turnLeft'}),fingerprintCase({placements,container,scenario:'turnRight'}));
  const a=assessLayout(placements,container,{scenario:'turnLeft'}),b=assessLayout(placements,container,{scenario:'turnRight'});
  assert.equal(a.summary.horizontalG,0.5);assert.equal(b.summary.horizontalG,0.5);
  assert.notEqual(a.summary.caseLabel,b.summary.caseLabel);
});

test('geometry and inventory are rechecked even when every suite headline says passed',async()=>{
  const cargo=[item('A',{qty:2})],out=await approved(cargo),bad=clone(out);
  Object.assign(bad.plan.placements[1],{x:bad.plan.placements[0].x,y:bad.plan.placements[0].y,z:bad.plan.placements[0].z});
  bad.suite.fingerprint=fingerprintPlan({cargo,container,plan:bad.plan});
  assert.equal(release(cargo,container,bad).ready,false);
  const missing=clone(out);missing.plan.placements.pop();missing.suite.fingerprint=fingerprintPlan({cargo,container,plan:missing.plan});
  assert.equal(release(cargo,container,missing).ready,false);
});

test('a complete fewer-container candidate is tested before a larger passing initial draft',async()=>{
  const cargo=[item('A',{qty:2})],initial=planCargo(cargo,container,{strategy:'floor-tight'});
  initial.placements[1].containerIndex=1;initial.placements[1].x=0;initial.containerCount=2;
  let calls=0;
  const out=await runAutomaticWorkflow({cargo,container,initialPlan:initial,maxAttempts:1,evaluate:async options=>{calls++;return resultFor(options);}});
  assert.equal(out.plan.containerCount,1);
  assert.equal(calls,6);
  assert.equal(release(cargo,container,out).ready,true);
});

test('release fingerprints bind stacking rules, explicit unknown capacity and source assumptions',async()=>{
  const cargo=[item('A',{qty:2,stackable:true,maxTopLoad:null,topLoadAssumed:true,weightAssumed:true,weightFormula:'K9*150',weightSource:'volume-density-estimate',weightDensityKgM3:150,sourceSheet:'总表',sourceRow:9,notes:'同规箱',itemsPerBox:2,orderQty:4})];
  const c={...container,l:1025,w:800,h:1600};
  const out=await approved(cargo,c),base=fingerprintPlan({cargo,container:c,plan:out.plan});
  assert.ok(base.includes(STACKING_RULE_VERSION));
  assert.equal(out.plan.placements.find(p=>p.y===0).maxTopLoad,null);
  for(const [field,value] of [['weightAssumed',false],['weightFormula','other'],['weightSource','measured'],['weightDensityKgM3',160],['sourceRow',10],['sourceSheet','other'],['notes','变更规则备注'],['itemsPerBox',3],['orderQty',6],['maxTopLoad',0]]){
    const changed=clone(cargo);changed[0][field]=value;
    assert.notEqual(fingerprintPlan({cargo:changed,container:c,plan:out.plan}),base,field);
    assert.equal(release(changed,c,out).ready,false,field);
  }
});

test('timber preview completes all cabinet scenarios but cannot release a motion-clean result',async()=>{
  const c={...container,l:1000,w:1000,h:1000},cargo=[item('A',{qty:2})],calls=[];
  const out=await runAutomaticWorkflow({cargo,container:c,maxAttempts:1,blockingMode:'timber-preview',evaluate:async options=>{calls.push(options);return resultFor(options);}});
  assert.equal(calls.length,12);
  assert.ok(calls.every(options=>options.blockingMode==='timber-preview'));
  assert.equal(out.suite.completedCases,12);assert.equal(out.suite.passedCases,12);assert.equal(out.suite.failedCases,0);
  assert.equal(out.suite.motionWithinThresholds,true);
  assert.equal(out.suite.status,'failed');assert.equal(out.suite.allPassed,false);assert.equal(out.suite.termination,undefined);
  assert.equal(out.suite.blockingMode,'timber-preview');assert.equal(out.suite.blockingModelVersion,TIMBER_BLOCKING_INFO.version);
  assert.ok(out.suite.issues.some(issue=>issue.includes('承载能力待核实')));
  const gate=release(cargo,c,out);assert.equal(gate.ready,false);assert.equal(gate.completedCases,12);assert.equal(gate.passedCases,12);
  assert.match(gate.reason,/承载能力待核实/);
  const restored=selectWorkflowCandidate({candidate:out.candidateResults[0],cargo,container:c});
  assert.equal(restored.release.ready,false);assert.equal(restored.suite.passedCases,12);
  const falselyApproved=clone(out);falselyApproved.suite.status='passed';falselyApproved.suite.allPassed=true;
  assert.equal(release(cargo,c,falselyApproved).ready,false);
  assert.throws(()=>selectWorkflowCandidate({candidate:{...out.candidateResults[0],suite:falselyApproved.suite},cargo,container:c}),/最终完整性复核/);
});

test('unknown timber capacity keeps testing alternative layouts instead of treating a clean diagnostic as an engine error',async()=>{
  const cargo=[item('A')],initial=planCargo(cargo,container);initial.placements[0].z=500;
  const out=await runAutomaticWorkflow({cargo,container,initialPlan:initial,blockingMode:'timber-preview',evaluate:pass});
  assert.ok(out.candidateResults.length>=2);
  assert.ok(out.candidateResults.every(candidate=>candidate.suite.completedCases===6&&candidate.suite.failedCases===0&&candidate.suite.status==='failed'&&!candidate.suite.termination));
  assert.equal(out.suite.allPassed,false);assert.equal(release(cargo,container,out).ready,false);
  const missingReason=clone(out.candidateResults[0]);missingReason.suite.issues=[];
  assert.throws(()=>selectWorkflowCandidate({candidate:missingReason,cargo,container}),/失败状态/);
});

test('blocking mode and derived model settings bind plan, case and restored candidate records',async()=>{
  const cargo=[item('A')],baseline=await approved(cargo);
  const preview=await runAutomaticWorkflow({cargo,container,maxAttempts:1,blockingMode:'timber-preview',evaluate:pass});
  assert.notEqual(baseline.suite.fingerprint,preview.suite.fingerprint);
  assert.notEqual(baseline.suite.cases[0].fingerprint,preview.suite.cases[0].fingerprint);
  assert.equal(preview.suite.fingerprint,fingerprintPlan({cargo,container,plan:preview.plan,blockingMode:'timber-preview'}));
  assert.equal(preview.suite.cases[0].fingerprint,fingerprintCase({placements:preview.plan.placements,container,scenario:REQUIRED_SCENARIOS[0],blockingMode:'timber-preview'}));
  assert.ok(preview.suite.fingerprint.includes(TIMBER_BLOCKING_INFO.version));
  for(const mutate of [
    c=>{c.suite.blockingMode='none';},
    c=>{c.suite.blockingSettings.widthMm+=1;},
    c=>{c.suite.blockingModelVersion='old-timber-model';},
    c=>{c.suite.blockingSettings.connectionModel='lower-box-stop-strips';},
    c=>{c.suite.cases[0].result.blockingSettings.thicknessMm+=1;},
    c=>{c.suite.cases[0].result.timberBlocking.issues.push('invented installation');},
    c=>{c.suite.cases[0].result=clone(baseline.suite.cases[0].result);},
  ]){
    const changed=clone(preview.candidateResults[0]);mutate(changed);
    assert.throws(()=>selectWorkflowCandidate({candidate:changed,cargo,container}));
    assert.equal(release(cargo,container,changed).ready,false);
  }
});

test('timber results cannot be passed into baseline evaluation or relabelled by removing only mode tags',async()=>{
  const cargo=[item('A')],preview=await runAutomaticWorkflow({cargo,container,maxAttempts:1,blockingMode:'timber-preview',evaluate:pass});
  for(const eraseMode of [false,true]){
    const out=await runAutomaticWorkflow({cargo,container,maxAttempts:1,evaluate:async options=>{
      const result=clone(preview.suite.cases.find(entry=>entry.scenario===options.scenario).result);
      if(eraseMode)delete result.blockingMode;
      return result;
    }});
    assert.equal(out.suite.status,'incomplete');assert.equal(out.suite.completedCases,0);
    assert.equal(release(cargo,container,out).ready,false);
    assert.ok(out.suite.issues.some(issue=>issue.includes('不能作为无加固基线')));
  }
  const forged=clone(preview);forged.suite.blockingMode='none';forged.suite.blockingModelVersion=null;forged.suite.blockingSettings=null;forged.suite.scope='specified-model-only';forged.suite.status='passed';forged.suite.allPassed=true;
  forged.suite.fingerprint=fingerprintPlan({cargo,container,plan:forged.plan});
  for(const entry of forged.suite.cases)entry.fingerprint=fingerprintCase({placements:forged.plan.placements,container,scenario:entry.scenario});
  assert.equal(release(cargo,container,forged).ready,false);
});

test('unknown blocking modes reject early and baseline approval remains available',async()=>{
  await assert.rejects(runAutomaticWorkflow({cargo:[item('A')],container,blockingMode:'welded',evaluate:pass}),/未知连接板试算模式/);
  const cargo=[item('A')],out=await approved(cargo);
  assert.equal(out.suite.blockingMode,'none');assert.equal(out.suite.status,'passed');assert.equal(release(cargo,container,out).ready,true);
});

test('current-plan-only diagnostic verifies the exact supplied layout without replacing it',async()=>{
  const cargo=[item('A')],initial=(await approved(cargo)).plan,calls=[];initial.placements[0].z=500;
  const out=await runAutomaticWorkflow({cargo,container,initialPlan:initial,currentPlanOnly:true,blockingMode:'timber-preview',evaluate:async options=>{calls.push(options);return resultFor(options);}});
  assert.equal(out.candidateResults.length,1);assert.equal(calls.length,6);
  assert.ok(calls.every(options=>options.placements[0].z===500));
  assert.equal(out.plan.placements[0].z,500);
  assert.equal(out.suite.fingerprint,fingerprintPlan({cargo,container,plan:initial,blockingMode:'timber-preview'}));
  await assert.rejects(runAutomaticWorkflow({cargo,container,currentPlanOnly:true,evaluate:pass}),/必须提供/);
  const invalid=clone(initial);invalid.placements[0].x=container.l;
  await assert.rejects(runAutomaticWorkflow({cargo,container,initialPlan:invalid,currentPlanOnly:true,evaluate:pass}),/未通过.*检查/);
});


test('nailed three-box group records bind every member and board geometry without granting release',async()=>{
  const cargo=[item('A',{qty:3,l:1000,w:800,h:500,rotatable:false,stackable:true,maxTopLoad:null,topLoadAssumed:true})];
  const initial=planCargo(cargo,container,{strategy:'floor-tight'});
  initial.placements.forEach((p,i)=>Object.assign(p,{x:0,y:i*500,z:0,containerIndex:0}));initial.containerCount=1;
  const out=await runAutomaticWorkflow({cargo,container,initialPlan:initial,currentPlanOnly:true,maxAttempts:1,blockingMode:'timber-preview',evaluate:pass});
  assert.equal(out.suite.scope,'ideal-rigid-nailed-group-preview');
  assert.equal(out.suite.completedCases,6);assert.equal(out.suite.status,'failed');
  const blocking=out.suite.cases[0].result.timberBlocking;
  assert.equal(blocking.groups.length,1);assert.equal(blocking.groups[0].connectionPossible,true);
  assert.equal(blocking.strips.length,1);assert.equal(blocking.strips[0].memberUids.length,3);
  assert.equal(release(cargo,container,out).ready,false);
  for(const mutate of [
    c=>{c.suite.cases[0].result.blockingSettings.widthMm+=1;},
    c=>{c.suite.cases[0].result.blockingSettings.connectionModel='contact-stops';},
    c=>{c.suite.cases[0].result.timberBlocking.strips[0].memberUids.pop();},
    c=>{c.suite.cases[0].result.timberBlocking.groups[0].memberUids.pop();},
    c=>{c.suite.cases[0].result.timberBlocking.strips[0].h+=1;},
    c=>{c.suite.cases[0].result.timberConnections.pop();},
  ]){
    const changed=clone(out.candidateResults[0]);mutate(changed);
    assert.throws(()=>selectWorkflowCandidate({candidate:changed,cargo,container}),/实际计算记录/);
    assert.equal(release(cargo,container,changed).ready,false);
  }
});


test('an actual connection record cannot be attached to a supposedly unbraced baseline',async()=>{
  const cargo=[item('A')];
  const out=await runAutomaticWorkflow({cargo,container,maxAttempts:1,evaluate:async options=>({...resultFor(options),timberConnections:[{boardId:'forged',baseUid:'A-1',memberUid:'B-1',model:TIMBER_BLOCKING_INFO.connectionModel}]})});
  assert.equal(out.suite.status,'incomplete');assert.equal(out.suite.completedCases,0);
  assert.ok(out.suite.issues.some(issue=>issue.includes('不能作为无加固基线')));
});
