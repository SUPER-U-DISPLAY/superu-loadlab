import { planCargo, assessLayout } from './planner.js';
import { normalizeCargo, validateContainer, REQUIRED_SCENARIOS as MODEL_SCENARIOS, SCENARIOS } from './model.js';
import { validateRestoredPlan } from './validation.js';
import { evaluateSimulation, evaluateSimulationResult, PHYSICS_INFO } from './physics.js';
import { STACKING_RULE_VERSION, STACKING_RULES } from './stacking.js';
import { TIMBER_BLOCKING_INFO, buildTimberBlocking } from './timber.js';
import { getLoadingOrder, LOADING_ORDER_RULES } from './loading-order.js';
import { getPackingQuality, PACKING_QUALITY_RULES } from './packing-quality.js';

export const REQUIRED_SCENARIOS = Object.freeze([...MODEL_SCENARIOS]);
export const MOTION_THRESHOLDS = Object.freeze({ displacementMm: 20, tiltDeg: 5, dropMm: 30, settlingDropMm: 30 });
const VERSION = 1;
const FORCE = 1;
const TIMBER_PENDING = '齐边连接板试算采用暂定板材几何，并假设木板分别钉接全部成员箱、形成理想刚性组合；木板、钉接和各箱安装处承载能力待核实，不能输出最终方案。';
const TIMBER_SCOPE = 'ideal-rigid-nailed-group-preview';
const isTimberScope = scope => ['ideal-rigid-timber-preview',TIMBER_SCOPE].includes(scope);
const DURATION = PHYSICS_INFO.settleTime + PHYSICS_INFO.testTime;
const SOURCE_FIELDS = ['weightAssumed','weightFormula','weightSource','weightDensityKgM3','sourceRow','sourceSheet','notes','itemsPerBox','orderQty'];
const CARGO_FIELDS = ['id','name','qty','l','w','h','weight','group','rotatable','stackable','maxTopLoad','cog','friction','supportType','supportWidth','fragile','cogAssumed','frictionAssumed','supportAssumed','rotatableAssumed','topLoadAssumed',...SOURCE_FIELDS];
const PLACEMENT_FIELDS = ['uid','cargoId','id','l','w','h','weight','x','y','z','containerIndex','rotated','layer','supportUid','cog','friction','supportType','supportWidth','stackable','maxTopLoad','fragile','cogAssumed','frictionAssumed','supportAssumed','rotatableAssumed','topLoadAssumed',...SOURCE_FIELDS];
const CONTAINER_FIELDS = ['l','w','h','payload'];
const METRIC_FIELDS = ['displacementMm','tiltDeg','dropMm','settlingDropMm','maxSpeedMps'];
const clone = value => typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
const finite = value => typeof value === 'number' && Number.isFinite(value);
const close = (a,b) => finite(a) && Math.abs(a-b) < 1e-8;
const unique = values => [...new Set(values)];
const rows = (items,key,fields) => [...(items || [])].sort((a,b)=>String(a?.[key]).localeCompare(String(b?.[key]))).map(item=>fields.map(field=>item?.[field]));

// Exact canonical serialization, not a short collision-prone display hash.
// Missing, null, NaN and numeric zero must never share a physical fingerprint.
function exact(value) {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'number') return Number.isNaN(value) ? 'number:NaN' : !Number.isFinite(value) ? `number:${value}` : `number:${Object.is(value,-0)?'-0':String(value)}`;
  if (typeof value === 'string') return `string:${JSON.stringify(value)}`;
  if (typeof value === 'boolean') return value ? 'boolean:true' : 'boolean:false';
  if (Array.isArray(value)) return `[${value.map(exact).join(',')}]`;
  if (typeof value === 'object') return `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${exact(value[key])}`).join(',')}}`;
  return `${typeof value}:${String(value)}`;
}
function normalizeBlockingMode(value='none') {
  if(!['none','timber-preview'].includes(value)) throw new Error('未知连接板试算模式。');
  return value;
}
const timberSettings = () => ({thicknessMm:TIMBER_BLOCKING_INFO.thicknessMm,widthMm:TIMBER_BLOCKING_INFO.widthMm,clearanceMm:TIMBER_BLOCKING_INFO.clearanceMm,connectionModel:TIMBER_BLOCKING_INFO.connectionModel});
const timberConnectionsFor = blocking => blocking.strips.flatMap(board=>board.memberUids.filter(uid=>uid!==board.lowerUid).map(uid=>({boardId:board.id,baseUid:board.lowerUid,memberUid:uid,model:TIMBER_BLOCKING_INFO.connectionModel})));
const alignmentIssuesFor = (placements,container) => unique(assessLayout(placements,container,{scenario:'settle'}).risks.filter(r=>r.kind==='alignment').map(r=>`第 ${r.containerIndex+1} 柜 · 箱组 ${r.id||r.uid}：${r.message}`));
const loadingIssuesFor = (placements,container) => unique(getLoadingOrder(placements,container).violations.map(r=>`第 ${r.containerIndex+1} 柜 · 箱组 ${r.id||r.uid}：${r.message}`));
const packingIssuesFor = (placements,container) => unique(getPackingQuality(placements,container).issues.map(r=>`第 ${r.containerIndex+1} 柜：${r.message}`));
const inspectLayout = (placements,container) => {
  const alignmentIssues=alignmentIssuesFor(placements,container),loadingIssues=loadingIssuesFor(placements,container),packingIssues=packingIssuesFor(placements,container);
  return {alignmentIssues,loadingIssues,packingIssues,layoutIssues:unique([...packingIssues,...alignmentIssues,...loadingIssues])};
};
const policyInput = (blockingMode='none') => [VERSION,STACKING_RULE_VERSION,STACKING_RULES,LOADING_ORDER_RULES,PACKING_QUALITY_RULES,PHYSICS_INFO.engine,PHYSICS_INFO.timestep,DURATION,FORCE,REQUIRED_SCENARIOS,MOTION_THRESHOLDS,normalizeBlockingMode(blockingMode),TIMBER_BLOCKING_INFO];

export function fingerprintPlan({ cargo, container, plan, blockingMode='none' }) {
  return exact([policyInput(blockingMode),CONTAINER_FIELDS.map(k=>container?.[k]),rows(cargo,'id',CARGO_FIELDS),plan?.containerCount,rows(plan?.placements,'uid',PLACEMENT_FIELDS),rows(plan?.unplaced,'uid',['uid','cargoId','id'])]);
}

export function fingerprintCase({ placements, container, scenario, blockingMode='none' }) {
  return exact([policyInput(blockingMode),scenario,CONTAINER_FIELDS.map(k=>container?.[k]),rows(placements,'uid',PLACEMENT_FIELDS)]);
}

function checkResult(result, placements, scenario, blockingMode='none', container) {
  const issues = [], expected = new Set(placements.map(p=>p.uid)), seen = new Set();
  if(blockingMode==='timber-preview'){
    const blocking=buildTimberBlocking(placements,container);
    if(result?.blockingMode!==blockingMode || result?.blockingCapacityVerified!==false || result?.blockingModelVersion!==TIMBER_BLOCKING_INFO.version || exact(result?.blockingSettings)!==exact(timberSettings())) issues.push('连接板试算模式、暂定几何、连接假设或模型版本与本次验证不匹配。');
    if(exact(result?.timberBlocking)!==exact(blocking)) issues.push('连接板试算的实际板材布置或成员箱与当前箱位不匹配。');
    if(exact(result?.timberConnections)!==exact(timberConnectionsFor(blocking))) issues.push('实际建立的连接记录与连接板和成员箱不匹配。');
  }else if((result?.blockingMode!==undefined && result?.blockingMode!=='none') || result?.blockingModelVersion!=null || result?.blockingSettings!=null || result?.timberBlocking!=null || (result?.timberConnections!=null&&(!Array.isArray(result.timberConnections)||result.timberConnections.length>0)) || isTimberScope(result?.scope)){
    issues.push('含连接板约束的试算记录不能作为无加固基线验证。');
  }
  if (!result || result.complete !== true || result.aborted || result.timedOut) issues.push('模拟未完整完成，或已取消/超时。');
  if (result?.scenario !== scenario) issues.push('模拟工况与必测项不一致。');
  if (!close(result?.strength,FORCE) || !close(result?.frictionMultiplier,1)) issues.push('必测项必须使用 100% 幅值及原始摩擦参数。');
  if (result?.engine !== PHYSICS_INFO.engine || !close(result?.timestep,PHYSICS_INFO.timestep)) issues.push('物理引擎或计算步长与当前验证规则不一致。');
  if (!close(result?.duration,DURATION) || !close(result?.simulatedTime,DURATION)) issues.push('模拟时长不完整或与必测时长不一致。');
  if (!Array.isArray(result?.metrics) || result.metrics.length !== expected.size) issues.push('模拟结果没有完整覆盖本柜全部箱号。');
  for (const m of Array.isArray(result?.metrics) ? result.metrics : []) {
    if (!expected.has(m.uid) || seen.has(m.uid)) issues.push('模拟结果包含重复或未知箱号。');
    seen.add(m.uid);
    if (!METRIC_FIELDS.every(key=>finite(m[key]) && m[key]>=0)) issues.push(`${String(m.uid)} 的运动指标缺失或不是有限非负数。`);
  }
  if (expected.size !== seen.size || [...expected].some(uid=>!seen.has(uid))) issues.push('模拟结果遗漏了本柜货物。');
  if (issues.length) return { status:'incomplete',complete:false,issues:unique(issues),failedUids:[] };
  const evaluation = evaluateSimulationResult(result);
  const failed = result.metrics.filter(m=>Object.entries(MOTION_THRESHOLDS).some(([field,limit])=>m[field]>limit));
  const motionPassed=blockingMode==='timber-preview'?evaluation.motionWithinThresholds:evaluation.passed;
  if (!motionPassed || failed.length) {
    for (const m of failed) {
      const failures = Object.entries(MOTION_THRESHOLDS).filter(([field,limit])=>m[field]>limit).map(([field])=>({displacementMm:'水平位移',tiltDeg:'倾角',dropMm:'运输阶段下落',settlingDropMm:'静置阶段下落'}[field]));
      issues.push(`${m.uid}：${failures.join('、')}超过模型观察阈值。`);
    }
    if (!issues.length) issues.push('物理模块未通过统一结果校验。');
    return { status:'failed',complete:true,issues,failedUids:failed.map(m=>m.uid) };
  }
  return { status:'passed',complete:true,issues:[],failedUids:[] };
}

function countCases(cases) {
  return {
    completedCases:cases.filter(c=>c.complete===true).length,
    passedCases:cases.filter(c=>c.status==='passed').length,
    failedCases:cases.filter(c=>c.status==='failed').length,
  };
}

/** Shared release gate. Never trust a saved allPassed flag or headline alone. */
export function getReleaseStatus({ cargo, container, plan, suite }) {
  const reasons = [];
  let fingerprint, canonical, matchesCurrent = false,blockingMode='none';
  try{blockingMode=normalizeBlockingMode(suite?.blockingMode);}catch(error){reasons.push(error.message);}
  if(blockingMode==='timber-preview')reasons.push(TIMBER_PENDING);
  try {
    if (!Array.isArray(cargo) || !cargo.length) throw new Error('没有待装货物。');
    canonical=validateRestoredPlan(plan,cargo,container);
    reasons.push(...inspectLayout(canonical.placements,container).layoutIssues);
    if (canonical.unplaced.length) reasons.push(`仍有 ${canonical.unplaced.length} 箱未装入。`);
    if (!canonical.placements.length) reasons.push('没有完整装入的货物。');
    if (canonical.containerCount !== plan.containerCount) reasons.push('保存的柜数与实际箱位不一致。');
    fingerprint=fingerprintPlan({cargo,container,plan,blockingMode});
    matchesCurrent=typeof suite?.fingerprint==='string' && fingerprint===suite.fingerprint;
    if (!matchesCurrent) reasons.push('验证记录与当前清单、箱位、柜型或物理参数不匹配。');
  } catch(error) { reasons.push(`当前方案无效：${error.message}`); }
  const expectedCases=(canonical?.containerCount||0)*REQUIRED_SCENARIOS.length;
  const cases=Array.isArray(suite?.cases)?suite.cases:[];
  let completedCases=0,passedCases=0,failedCases=0;
  if (!suite) reasons.push('尚未完成自动全工况验证。');
  else {
    if(suite.layoutRejected)reasons.push('排放复核未通过，本布局已淘汰，不能输出最终方案。');
    if (suite.version!==VERSION || suite.engine!==PHYSICS_INFO.engine || !close(suite.strength,FORCE)) reasons.push('验证版本、引擎或载荷幅值不匹配。');
    if(blockingMode==='timber-preview' && (suite.blockingModelVersion!==TIMBER_BLOCKING_INFO.version || exact(suite.blockingSettings)!==exact(timberSettings()) || suite.blockingCapacityVerified!==false)) reasons.push('连接板试算版本、暂定安装参数或连接假设与当前规则不匹配。');
    if(blockingMode==='none' && (suite.blockingModelVersion!=null || suite.blockingSettings!=null || isTimberScope(suite.scope))) reasons.push('连接板试算记录不能重标为无加固基线。');
    if (exact(suite.requiredScenarios)!==exact(REQUIRED_SCENARIOS)) reasons.push('必测工况清单缺失或已改变。');
    if (exact(suite.thresholds)!==exact(MOTION_THRESHOLDS)) reasons.push('验证阈值与当前固定规则不一致。');
    if (suite.status!=='passed' || suite.allPassed!==true || suite.termination) reasons.push('自动验证尚未全部通过，或执行已取消/中断。');
    if (cases.length!==expectedCases) reasons.push('验证记录没有覆盖全部集装箱和全部必测工况。');
    if (canonical) for (let index=0;index<canonical.containerCount;index++) for (const scenario of REQUIRED_SCENARIOS) {
      const matching=cases.filter(c=>c.containerIndex===index && c.scenario===scenario);
      const label=`第 ${index+1} 柜 · ${SCENARIOS[scenario]?.name||scenario}`;
      if (matching.length!==1) { reasons.push(`${label}：记录缺失或重复。`); continue; }
      const entry=matching[0], placements=canonical.placements.filter(p=>p.containerIndex===index);
      const checked=checkResult(entry.result,placements,scenario,blockingMode,container);
      // Input binding is per case too, preventing old cases being attached to a
      // newly fingerprinted suite after changing an unrelated UI selection.
      const caseMatches=entry.fingerprint===fingerprintCase({placements:plan.placements.filter(p=>p.containerIndex===index),container,scenario,blockingMode});
      if (checked.complete && entry.complete===true) completedCases++;
      if (checked.status==='failed') failedCases++;
      if (checked.status==='passed' && entry.status==='passed' && entry.complete===true && caseMatches) passedCases++;
      else reasons.push(`${label}：${!caseMatches?'输入指纹不匹配':checked.issues[0]||'未完成或未通过'}。`);
    }
  }
  const ready=reasons.length===0 && expectedCases>0 && passedCases===expectedCases;
  return {ready,reasons:unique(reasons),reason:reasons[0]||'',matchesCurrent,requiredScenarios:[...REQUIRED_SCENARIOS],thresholds:{...MOTION_THRESHOLDS},expectedCases,completedCases,passedCases,failedCases,blockingMode,scope:blockingMode==='timber-preview'?TIMBER_SCOPE:'specified-model-only'};
}

/** Restore one tested candidate as a bound plan/result pair, never a new approval. */
export function selectWorkflowCandidate({ candidate, cargo, container }) {
  const plan=validateRestoredPlan(candidate?.plan,cargo,container),suite=clone(candidate?.suite);
  const blockingMode=normalizeBlockingMode(suite?.blockingMode);
  if(!suite || candidate.plan.containerCount!==plan.containerCount || suite.fingerprint!==fingerprintPlan({cargo,container,plan,blockingMode})) throw new Error('候选草案与当前清单、箱位、柜型或物理参数不匹配，请重新验证。');
  if(suite.version!==VERSION || suite.engine!==PHYSICS_INFO.engine || !close(suite.strength,FORCE) || exact(suite.requiredScenarios)!==exact(REQUIRED_SCENARIOS) || exact(suite.thresholds)!==exact(MOTION_THRESHOLDS)) throw new Error('候选记录的验证规则已变化，请重新验证。');
  if(blockingMode==='timber-preview' && (suite.blockingModelVersion!==TIMBER_BLOCKING_INFO.version || exact(suite.blockingSettings)!==exact(timberSettings()) || suite.blockingCapacityVerified!==false)) throw new Error('候选连接板试算设置与当前规则不匹配，请重新验证。');
  if(blockingMode==='none' && (suite.blockingModelVersion!=null || suite.blockingSettings!=null || isTimberScope(suite.scope))) throw new Error('候选连接板试算不能重标为无加固基线。');
  if(!['passed','failed','incomplete'].includes(suite.status) || suite.allPassed!==(suite.status==='passed') || (suite.termination && suite.status!=='incomplete')) throw new Error('候选验证状态不一致，请重新验证。');
  const expectedCases=plan.containerCount*REQUIRED_SCENARIOS.length,seen=new Set();
  if(!Array.isArray(suite.cases) || suite.cases.length!==expectedCases) throw new Error('候选记录没有覆盖本方案的全部柜号和必测工况。');
  for(const entry of suite.cases){
    const key=`${entry?.containerIndex}:${entry?.scenario}`;
    if(!entry || !Number.isInteger(entry.containerIndex) || entry.containerIndex<0 || entry.containerIndex>=plan.containerCount || !REQUIRED_SCENARIOS.includes(entry.scenario) || seen.has(key)) throw new Error('候选记录包含重复或无效的柜号与工况。');
    seen.add(key);
    const placements=plan.placements.filter(p=>p.containerIndex===entry.containerIndex);
    if(entry.fingerprint!==fingerprintCase({placements,container,scenario:entry.scenario,blockingMode})) throw new Error('候选工况记录与当前箱位或物理参数不匹配，请重新验证。');
    if(entry.result){
      const checked=checkResult(entry.result,placements,entry.scenario,blockingMode,container);
      if(entry.status!==checked.status || entry.complete!==checked.complete) throw new Error('候选工况状态与实际计算记录不一致，请重新验证。');
    }else if(!['not-run','incomplete'].includes(entry.status) || entry.complete!==false) throw new Error('候选工况缺少计算记录，不能标记为完成。');
  }
  const counts=countCases(suite.cases);
  if(suite.expectedCases!==expectedCases || Object.entries(counts).some(([key,value])=>suite[key]!==value)) throw new Error('候选记录的完成数量不一致，请重新验证。');
  const pendingTimber=blockingMode==='timber-preview' && Array.isArray(suite.issues) && suite.issues.includes(TIMBER_PENDING);
  // Reconstruct lateral dependency from coordinates; a saved label cannot
  // manufacture a wall or a tall enough neighboring box.
  Object.assign(suite,inspectLayout(plan.placements,container));
  if(suite.layoutRejected===true){
    if(suite.status!=='failed'||!suite.layoutIssues.length||counts.completedCases!==0||suite.cases.some(entry=>entry.result||entry.status!=='not-run'||entry.complete))throw new Error('排放复核淘汰标记与实际箱位或测试记录不一致，请重新验证。');
  }else if(suite.status==='failed' && !plan.unplaced.length && (counts.completedCases!==expectedCases || (!counts.failedCases && !pendingTimber && !suite.layoutIssues.length))) throw new Error('候选失败状态与已完成的工况不一致，请重新验证。');
  const release=getReleaseStatus({cargo,container,plan,suite});
  if(suite.status==='passed' && !release.ready) throw new Error(`候选方案未通过最终完整性复核：${release.reason}`);
  return {plan,suite,release};
}

function makeSuite(cargo,container,plan,blockingMode='none') {
  const cases=[];
  for (let index=0;index<plan.containerCount;index++) for (const scenario of REQUIRED_SCENARIOS) cases.push({containerIndex:index,scenario,status:'not-run',complete:false,result:null,issues:[],fingerprint:fingerprintCase({placements:plan.placements.filter(p=>p.containerIndex===index),container,scenario,blockingMode})});
  return {version:VERSION,status:'incomplete',allPassed:false,fingerprint:fingerprintPlan({cargo,container,plan,blockingMode}),blockingMode,blockingModelVersion:blockingMode==='timber-preview'?TIMBER_BLOCKING_INFO.version:null,blockingSettings:blockingMode==='timber-preview'?timberSettings():null,blockingCapacityVerified:false,requiredScenarios:[...REQUIRED_SCENARIOS],thresholds:{...MOTION_THRESHOLDS},engine:PHYSICS_INFO.engine,strength:FORCE,cases,attempts:[],issues:[],startedAt:new Date().toISOString(),finishedAt:null,scope:blockingMode==='timber-preview'?TIMBER_SCOPE:'specified-model-only'};
}

function diagnosticScore(candidate) {
  const drops=new Set(),tilts=new Set(),slides=new Set();
  for (const entry of candidate.suite.cases) for (const m of entry.result?.metrics||[]) {
    if (Math.max(m.dropMm||0,m.settlingDropMm||0)>30) drops.add(m.uid);
    if (m.tiltDeg>5) tilts.add(m.uid);
    if (m.displacementMm>20) slides.add(m.uid);
  }
  // An actually packable, connected layout takes precedence over a smaller
  // draft with avoidable voids or missing board space. Only then compare bins
  // and transport motion; no failed candidate receives final approval.
  return [candidate.plan.unplaced.length,Number(!!candidate.suite.layoutIssues?.length),candidate.plan.containerCount,candidate.suite.layoutIssues?.length||0,drops.size,tilts.size,slides.size,candidate.suite.cases.filter(c=>c.status==='incomplete').length];
}
function compare(a,b) {for(let i=0;i<Math.max(a.length,b.length);i++){const d=(a[i]||0)-(b[i]||0);if(d)return d;}return 0;}

async function boundedEvaluation(evaluate,options,signal,timeoutMs) {
  const controller=new AbortController();let timer,onAbort;
  const interrupted=new Promise(resolve=>{
    onAbort=()=>{controller.abort();resolve({interrupted:'cancelled'});};
    if(signal?.aborted)onAbort();else signal?.addEventListener('abort',onAbort,{once:true});
    timer=setTimeout(()=>{controller.abort();resolve({interrupted:'timed-out'});},Math.max(1,timeoutMs));
  });
  try{
    const calculation=Promise.resolve().then(()=>evaluate({...options,signal:controller.signal,maxWallTimeMs:timeoutMs})).then(result=>({result}),error=>({error}));
    return await Promise.race([calculation,interrupted]);
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);}
}

/**
 * Fresh candidate generation -> every container x every required case -> retry.
 * Returned plan is a draft unless getReleaseStatus(...).ready is true. Motion
 * failures try another layout; cancellation, invalid results and timeouts stop.
 */
export async function runAutomaticWorkflow({cargo,container:containerInput,initialPlan,signal,onProgress,evaluate=evaluateSimulation,maxAttempts=7,maxTotalMs=120000,maxScenarioMs=15000,blockingMode:requestedBlockingMode='none',currentPlanOnly=false}={}) {
  const blockingMode=normalizeBlockingMode(requestedBlockingMode);
  const inventory=normalizeCargo(clone(cargo)),container=validateContainer(clone(containerInput));
  const started=Date.now(),attempts=[],candidates=[],candidateResults=[],seen=new Set();
  const cap=Number.isInteger(maxAttempts)?Math.min(10,Math.max(1,maxAttempts)):7;
  const totalBudget=finite(maxTotalMs)&&maxTotalMs>0?maxTotalMs:120000;
  const scenarioBudget=finite(maxScenarioMs)&&maxScenarioMs>0?maxScenarioMs:15000;
  const notify=event=>{if(typeof onProgress==='function')onProgress(event);};
  notify({phase:'planning',candidateIndex:0,candidateCount:0,candidateName:currentPlanOnly?'核对当前箱位':'生成全清单候选',caseIndex:0,caseCount:0,completedCases:0,progress:0,cases:[],message:currentPlanOnly?'核对当前完整清单和箱位后，逐柜运行六项测试。':'按完整清单、支撑和载重生成新排法。'});
  const add=(name,raw)=>{
    try{
      const plan=validateRestoredPlan(raw,inventory,container),fp=fingerprintPlan({cargo:inventory,container,plan,blockingMode});
      if(!seen.has(fp)){seen.add(fp);candidates.push({name,plan});}
    }catch(error){/* Invalid saved layouts never become candidates; fresh packing follows. */}
  };
  if(currentPlanOnly){
    if(!initialPlan)throw new Error('仅验证当前箱位时必须提供有效的初始布局。');
    add(blockingMode==='timber-preview'?'当前箱位 · 齐边连接板试算':'当前箱位验证',initialPlan);
    if(!candidates.length)throw new Error('当前箱位未通过清单、支撑或几何检查，不能运行对应测试。');
  }else{
    if(initialPlan)add('当前草案',initialPlan);
    add('叠放组合紧凑搜索',planCargo(inventory,container,{strategy:'stack-tight'}));
    add('单层紧凑搜索',planCargo(inventory,container,{strategy:'floor-tight',maxLayers:1}));
    const strategies=[['stable','低层优先'],['dense','紧凑优先'],['group','关联分组']];
    for(const [strategy,name] of strategies) add(name,planCargo(inventory,container,{strategy}));
    for(const [strategy,name] of strategies) add(`${name} · 单层重排`,planCargo(inventory,container,{strategy,maxLayers:1}));
  }
  // Test complete, smaller whole-list plans before larger ones. A five-bin
  // candidate passing first must not prevent an available four-bin candidate
  // from being tested. Motion failure still blocks release of either layout.
  candidates.sort((a,b)=>a.plan.unplaced.length-b.plan.unplaced.length||a.plan.containerCount-b.plan.containerCount);
  candidates.splice(cap);
  if(!candidates.length)throw new Error('没有可核验的候选布局，请检查清单与柜型。');
  let best=null,last=null;
  const snapshotCases=suite=>suite.cases.map(({containerIndex,scenario,status,complete,issues})=>({containerIndex,scenario,status,complete,issues:[...issues]}));
  const emit=(phase,index,candidate,suite,extra={})=>{
    const counts=countCases(suite.cases);
    notify({phase,candidateIndex:index+1,candidateCount:candidates.length,candidateName:candidate.name,caseIndex:counts.completedCases,caseCount:suite.cases.length,completedCases:counts.completedCases,progress:suite.cases.length?counts.completedCases/suite.cases.length:0,cases:snapshotCases(suite),...extra});
  };
  const summarize=(candidate,index)=>{
    const counts=countCases(candidate.suite.cases);
    return {index:index+1,name:candidate.name,status:candidate.suite.status,blockingMode,layoutRejected:candidate.suite.layoutRejected===true,layoutIssueCount:candidate.suite.layoutIssues?.length||0,containerCount:candidate.plan.containerCount,unplacedCount:candidate.plan.unplaced.length,...counts,summary:candidate.suite.status==='passed'?'全部柜体与必测工况完成且通过':candidate.suite.issues[0]||`${counts.failedCases} 项触发观察阈值；本方案未通过。`};
  };
  const recordCandidate=(candidate,index)=>{
    candidate.suite.finishedAt ||= new Date().toISOString();
    Object.assign(candidate.suite,countCases(candidate.suite.cases),{expectedCases:candidate.suite.cases.length});
    const previous=attempts.findIndex(attempt=>attempt.index===index+1),summary=summarize(candidate,index);
    if(previous<0)attempts.push(summary);else attempts[previous]=summary;
    if(!candidateResults.some(result=>result.id===candidate.id))candidateResults.push(candidate);
  };
  const finish=(candidate,index,termination)=>{
    if(termination){candidate.suite.status='incomplete';candidate.suite.allPassed=false;candidate.suite.termination=termination;candidate.suite.issues=unique([...candidate.suite.issues,termination==='cancelled'?'执行已取消；当前草案不得作为最终方案。':termination==='timed-out'?'执行超时；未完成的验证不得放行。':'验证执行中断，当前草案未通过。']);}
    recordCandidate(candidate,index);
    // History stays outside suites. Only small summaries are repeated; physics
    // frames are not retained, and callers decide which paired result to display.
    for(const result of candidateResults)result.suite.attempts=clone(attempts);
    emit('complete',index,candidate,candidate.suite,{message:candidate.suite.status==='passed'?'全部工况通过，可输出模型验证排柜方案。':candidate.suite.issues[0]||'候选排法均未通过，已保留诊断草案。'});
    return {plan:candidate.plan,suite:candidate.suite,candidateResults,selectedCandidateId:candidate.id};
  };

  for(let index=0;index<candidates.length;index++){
    const source=candidates[index],candidate={id:`candidate-${index+1}`,index:index+1,...source,suite:makeSuite(inventory,container,source.plan,blockingMode)};last=candidate;
    if(signal?.aborted)return finish(candidate,index,'cancelled');
    if(Date.now()-started>=totalBudget)return finish(candidate,index,'timed-out');
    emit(index?'retrying':'testing',index,candidate,candidate.suite,{message:index?'上个排法未通过，正在重新验证下一种排法。':'开始验证所有柜体与固定必测工况。'});
    if(candidate.plan.unplaced.length){
      candidate.suite.status='failed';candidate.suite.issues=[`${candidate.plan.unplaced.length} 箱未装入，不能进入最终验证。`];
      candidate.suite.cases.forEach(entry=>{entry.issues=['清单未完整装入，本项未运行。'];});
      recordCandidate(candidate,index);if(!best||compare(diagnosticScore(candidate),diagnosticScore(best))<0)best=candidate;continue;
    }
    Object.assign(candidate.suite,inspectLayout(candidate.plan.placements,container));
    candidate.suite.layoutRejected=candidate.suite.layoutIssues.length>0;
    if(candidate.suite.layoutRejected){
      candidate.suite.status='failed';candidate.suite.motionWithinThresholds=false;
      candidate.suite.issues=['排放复核未通过，未运行运输测试。',...candidate.suite.layoutIssues];
      candidate.suite.cases.forEach(entry=>{entry.issues=['先修正中间空段、依靠侧、装入顺序及连接板安装问题，再运行本项。'];});
      recordCandidate(candidate,index);
      if(!best||compare(diagnosticScore(candidate),diagnosticScore(best))<0)best=candidate;
      emit('retrying',index,candidate,candidate.suite,{message:'排放复核未通过，已淘汰此布局；继续比较下一种排法。'});
      continue;
    }
    for(let n=0;n<candidate.suite.cases.length;n++){
      const entry=candidate.suite.cases[n],placements=candidate.plan.placements.filter(p=>p.containerIndex===entry.containerIndex);
      const remaining=totalBudget-(Date.now()-started);
      if(signal?.aborted)return finish(candidate,index,'cancelled');
      if(remaining<=0)return finish(candidate,index,'timed-out');
      emit('testing',index,candidate,candidate.suite,{scenario:entry.scenario,containerIndex:entry.containerIndex,caseIndex:n+1,message:`第 ${entry.containerIndex+1} 柜 · ${SCENARIOS[entry.scenario]?.name||entry.scenario}`});
      const outcome=await boundedEvaluation(evaluate,{placements:clone(placements),container:clone(container),scenario:entry.scenario,blockingMode,strength:FORCE,frictionMultiplier:1,timestep:PHYSICS_INFO.timestep,recordFrames:false},signal,Math.min(remaining,scenarioBudget));
      if(signal?.aborted||outcome.interrupted){entry.status='incomplete';entry.issues=[signal?.aborted||outcome.interrupted==='cancelled'?'计算已取消。':'计算超时。'];return finish(candidate,index,signal?.aborted?'cancelled':outcome.interrupted);}
      if(outcome.error){entry.status='incomplete';entry.issues=[`计算失败：${outcome.error.message||String(outcome.error)}`];candidate.suite.issues=[...entry.issues];return finish(candidate,index,'error');}
      if(Date.now()-started>=totalBudget){entry.status='incomplete';entry.issues=['整体计算时间已耗尽。'];return finish(candidate,index,'timed-out');}
      const checked=checkResult(outcome.result,placements,entry.scenario,blockingMode,container);
      Object.assign(entry,checked,{result:{...outcome.result,frames:undefined}});
      emit('testing',index,candidate,candidate.suite,{scenario:entry.scenario,containerIndex:entry.containerIndex,caseIndex:n+1});
      if(checked.status==='incomplete'){
        candidate.suite.issues=[...checked.issues];
        return finish(candidate,index,outcome.result?.timedOut?'timed-out':outcome.result?.aborted?'cancelled':'error');
      }
    }
    if(signal?.aborted)return finish(candidate,index,'cancelled');
    candidate.suite.motionWithinThresholds=candidate.suite.cases.length>0&&candidate.suite.cases.every(c=>c.status==='passed'&&c.complete===true);
    Object.assign(candidate.suite,inspectLayout(candidate.plan.placements,container));
    candidate.suite.allPassed=candidate.suite.motionWithinThresholds&&blockingMode==='none'&&!candidate.suite.layoutIssues.length;
    candidate.suite.status=candidate.suite.allPassed?'passed':'failed';
    candidate.suite.issues=candidate.suite.cases.filter(c=>c.status!=='passed').map(c=>`第 ${c.containerIndex+1} 柜 · ${SCENARIOS[c.scenario]?.name||c.scenario}：${c.issues[0]||'未通过'}`);
    candidate.suite.issues.unshift(...candidate.suite.layoutIssues);
    if(blockingMode==='timber-preview')candidate.suite.issues.unshift(TIMBER_PENDING);
    recordCandidate(candidate,index);
    if(candidate.suite.allPassed){
      const gate=getReleaseStatus({cargo:inventory,container,plan:candidate.plan,suite:candidate.suite});
      if(!gate.ready){candidate.suite.issues=['最终完整性复核未通过。',...gate.reasons];return finish(candidate,index,'error');}
      return finish(candidate,index);
    }
    if(!best||compare(diagnosticScore(candidate),diagnosticScore(best))<0)best=candidate;
  }
  const chosen=best||last;
  chosen.suite.issues=unique([blockingMode==='timber-preview'?`已完成 ${attempts.length} 种排法的齐边连接板试算；未知强度的连接约束不能用于最终放行。`:`已完成 ${attempts.length} 种不同排法，仍没有全部通过的方案；当前仅为诊断草案。`,...chosen.suite.issues]);
  return finish(chosen,Math.max(0,candidates.findIndex(c=>c.plan===chosen.plan)));
}
