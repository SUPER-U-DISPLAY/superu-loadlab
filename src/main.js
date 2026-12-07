import './style.css';
import { createIcons, Box, Boxes, List, ChartNoAxesCombined, CircleHelp, HardDrive, Settings2, Upload, Sparkles, FolderOpen, Pencil, FlaskConical, Download, ChevronDown, Scan, Weight, Container, Layers, RotateCcw, Activity, PackageSearch, Play, Pause, Info, Workflow, MousePointer2, ClipboardCheck, FileDown, FileSpreadsheet, Plus, X, Gauge, MoveRight, CornerUpRight, CornerUpLeft, Waves, ArrowDownToLine, Trash2, CheckCircle2, AlertTriangle, Save, Copy, ExternalLink } from 'lucide';
import { CONTAINERS, SCENARIOS, REQUIRED_SCENARIOS, STORAGE_KEY, sampleCargo, stabilityDemo, totals, normalizeCargo, validateContainer, resolveProjectContainer, escapeHtml as esc, round } from './model.js';
import { planCargo, assessLayout } from './planner.js';
import { createScene } from './scene.js';
import { createFallbackScene } from './scene-fallback.js';
import { createSimulation, PHYSICS_INFO } from './physics.js';
import { importCargoFile, downloadTemplate, downloadBlob, makePlanSVG, buildReportHTML, cleanMigrationWarnings, PACKING_MIGRATION_WARNING } from './io.js';
import { validateRestoredPlan } from './validation.js';
import { runAutomaticWorkflow, getReleaseStatus, selectWorkflowCandidate } from './workflow.js';
import { STACKING_RULES } from './stacking.js';
import { buildTimberBlocking, TIMBER_BLOCKING_INFO } from './timber.js';
import { getLoadingOrder, LOADING_ORDER_RULES } from './loading-order.js';
import { getPackingQuality, PACKING_QUALITY_RULES } from './packing-quality.js';

const iconMap={Box,Boxes,List,ChartNoAxesCombined,CircleHelp,HardDrive,Settings2,Upload,Sparkles,FolderOpen,Pencil,FlaskConical,Download,ChevronDown,Scan,Weight,Container,Layers,RotateCcw,Activity,PackageSearch,Play,Pause,Info,Workflow,MousePointer2,ClipboardCheck,FileDown,FileSpreadsheet,Plus,X,Gauge,MoveRight,CornerUpRight,CornerUpLeft,Waves,ArrowDownToLine,Trash2,CheckCircle2,AlertTriangle,Save,Copy,ExternalLink};
const $=s=>document.querySelector(s);
const $$=s=>[...document.querySelectorAll(s)];
const icon=name=>`<i data-lucide="${name}"></i>`;
function refreshIcons(){createIcons({icons:iconMap,attrs:{'aria-hidden':'true'}});}
const sleepFrame=()=>new Promise(r=>setTimeout(r,25));
let toastTimer,saveFailed=false;
function toast(message,error=false){const e=$('#toast');e.textContent=message;e.className=`toast${error?' error':''}`;clearTimeout(toastTimer);toastTimer=setTimeout(()=>e.classList.add('hidden'),error?7000:4000);}
let state={projectName:'零售展柜示例',sample:true,cargo:sampleCargo(),container:{...CONTAINERS['40hq']},scenario:'brake',strength:1,plan:null,results:{},importWarnings:[],activeContainer:0,selected:null,layer:'all',viewTab:'3d',resultTab:'static',simStatus:'idle',suite:null,candidateResults:[],selectedCandidateId:null,defaultCandidateId:null,workflowProgress:null,workflowError:''};
let recoveryNote='';
try{
  const saved=JSON.parse(localStorage.getItem(STORAGE_KEY)||'null');
  if(saved&&saved.version===1){
    const migration=resolveProjectContainer(saved.container);
    state.cargo=normalizeCargo(saved.cargo);state.container=migration.container;state.projectName=String(saved.projectName||'我的装柜项目');state.sample=saved.sample===true;state.scenario=Object.hasOwn(SCENARIOS,saved.scenario)?saved.scenario:'brake';state.strength=Math.min(1.5,Math.max(.5,Number(saved.strength)||1));state.importWarnings=cleanMigrationWarnings(Array.isArray(saved.importWarnings)?saved.importWarnings.filter(w=>typeof w==='string').slice(0,200):[]);
    if(migration.requiresReplan||saved.packingRules?.version!==STACKING_RULES.version||(saved.loadingRules?.version&&saved.loadingRules.version!==LOADING_ORDER_RULES.version)||(saved.packingQualityRules?.version&&saved.packingQualityRules.version!==PACKING_QUALITY_RULES.version)){state.plan=planCargo(state.cargo,state.container);recoveryNote=migration.requiresReplan?migration.warning:PACKING_MIGRATION_WARNING;state.importWarnings.push(recoveryNote);}
    else if(saved.plan){try{state.plan=validateRestoredPlan(saved.plan,state.cargo,state.container);}catch(error){state.plan=planCargo(state.cargo,state.container);recoveryNote=`已保留上次货物清单和柜型；保存布局未通过检查，已重新排柜。${error.message}`;}}
  }
}catch(error){state={...state,cargo:sampleCargo(),container:{...CONTAINERS['40hq']},plan:null,sample:true,importWarnings:[],projectName:'零售展柜示例'};recoveryNote='上次本机数据无法读取或清单无效，当前载入示例。你可以重新导入项目文件。';}
state.scenario=SCENARIOS[state.scenario]?.aliasOf||state.scenario;
if(!state.plan) state.plan=planCargo(state.cargo,state.container);
state.plan.warnings=cleanMigrationWarnings([...new Set([...(state.plan.warnings||[]),...state.importWarnings])]);
let scene=null,simulation=null,simToken=0,sceneError=false;
let workflowController=null,workflowSequence=0,workflowLastPaint=0;
const releaseStatus=()=>state.suite?getReleaseStatus({cargo:state.cargo,container:state.container,plan:state.plan,suite:state.suite}):{ready:false,matchesCurrent:false,reasons:['尚未完成自动全项验证。']};
const blockingMode=()=>state.suite?.blockingMode||'none';
const layoutRiskKinds=new Set(['packing-quality','alignment','loading-order','support','stack','overlap','bounds','payload']);
const layoutRisks=()=>assessLayout(state.plan.placements,state.container,{scenario:'settle'}).risks.filter(r=>layoutRiskKinds.has(r.kind));
function planLabel(){return layoutRisks().length?'排放复核未通过 · 待重排':blockingMode()==='timber-preview'?'齐边木板连接试算 · 强度待核 · 初始箱位':releaseStatus().ready?'模型六项通过 · 初始箱位':state.suite?'未连接基线 · 运输未通过':'排放几何已复核 · 运输待验证';}
function activePlacements(){return state.plan.placements.filter(p=>p.containerIndex===state.activeContainer);}
const directionName={'x-':'柜头侧','x+':'柜门侧','z-':'左侧（z−）','z+':'右侧（z+）'};
function alignmentText(group,label){
  const a=group.alignment;
  if(!a?.fullySupported||!a.selectedFace)return '未找到各层均有依靠的齐平侧 · 待调整';
  const side=directionName[a.selectedFace]||a.selectedFace;
  const wall=a.selectedFace==='x+'?'关闭的柜门端':a.selectedFace==='x-'?'柜头壁':a.selectedFace==='z-'?'左侧柜壁':'右侧柜壁';
  const neighbors=(a.supportingUids||[]).map(label).join(' / ');
  return a.source==='wall'?`靠${wall}齐平`:a.source==='cargo'?`${side}靠邻箱 ${neighbors} 齐平`:`${side}靠柜壁及邻箱 ${neighbors} 齐平`;
}
// Expensive geometry diagnostics are immutable for a plan. Reuse them while
// switching cabinets, layers, inspectors and result tabs; a new plan object
// naturally invalidates the cache.
const planDiagnostics = new WeakMap();
const assessmentDiagnostics = new WeakMap();
function diagnosticsFor(plan=state.plan){
  let value=planDiagnostics.get(plan);
  if(!value){
    value={
      timber:buildTimberBlocking(plan.placements,state.container),
      loading:getLoadingOrder(plan.placements,state.container),
      packing:getPackingQuality(plan.placements,state.container),
      assessments:new Map()
    };
    planDiagnostics.set(plan,value);
  }
  return value;
}
function timberLayout(){return diagnosticsFor().timber;}
function scenePlacements(){
  const ps=activePlacements();if(blockingMode()!=='timber-preview')return ps;
  const byUid=new Map(ps.map(p=>[p.uid,p]));
  return [...ps,...timberLayout().strips.filter(s=>s.containerIndex===state.activeContainer).map(s=>({...s,uid:s.id,isTimber:true,color:'#9c6238',layer:byUid.get(s.upperUid)?.layer||2,supportType:'flat'}))];
}
function renderTimber(){
  const t=timberLayout(),groups=t.groups.filter(g=>g.containerIndex===state.activeContainer),boards=t.strips.filter(s=>s.containerIndex===state.activeContainer);
  $('#timber-section').classList.toggle('hidden',!groups.length);
  const supported=groups.filter(g=>g.alignment?.fullySupported).length;
  $('#timber-summary').textContent=`本柜 ${groups.length} 组叠箱 · ${supported} 组各层有依靠 · ${boards.length} 根连接板可布置`;
  const label=uid=>state.plan.placements.find(p=>p.uid===uid)?.displayId||uid;
  $('#timber-rows').innerHTML=groups.map(g=>`<tr><td>${g.memberUids.map(uid=>esc(label(uid))).join(' / ')}<small>由下至上 · ${g.memberUids.length} 箱</small></td><td>${esc(alignmentText(g,label))}</td><td>${g.connectionPossible?`${esc(directionName[g.selectedFace]||g.selectedFace)}安装一根竖板<small>${blockingMode()==='timber-preview'?'分别钉接每箱 · 强度待核':'连接建议 · 尚未计入基线'}</small>`:esc(g.issues.join('；')||'未找到连续木板安装空间')}</td></tr>`).join('');
  $('#timber-note').textContent=`${blockingMode()==='timber-preview'?'棕色连接板及各箱钉接关系已计入本次试算':'本次为未连接基线，以下为齐边木板连接建议'}。整组向靠柜壁或实际有邻箱接触的一侧齐平，尺寸差留在另一侧；只靠住下层箱，不算整组各层都有依靠。先确定依靠侧，再在实际共面且放得下的位置布置木板，不为放板把箱组移离依靠侧。木板暂按厚 ${TIMBER_BLOCKING_INFO.thicknessMm} × 宽 ${TIMBER_BLOCKING_INFO.widthMm} mm，长度覆盖整组高度，分别钉接每箱。连接试算仍按理想刚性，柜壁、邻箱及木板钉接强度待核，不能据此解锁最终方案。`;
}

function renderLoadingOrder(){
  const layout=diagnosticsFor().loading;
  const cabinet=layout.containers.find(c=>c.containerIndex===state.activeContainer);
  const section=$('#loading-order-section');section.classList.toggle('hidden',!cabinet?.sequence.length);
  if(!cabinet)return;
  const label=uid=>state.plan.placements.find(p=>p.uid===uid)?.displayId||uid;
  const mainCount=cabinet.sequence.filter(unit=>unit.priority===0).length;
  $('#loading-order-summary').textContent=cabinet.violations.length?`装入顺序 · ${cabinet.violations.length} 处需调整`:mainCount?`装入顺序 · ${mainCount} 组高大或近满高货物优先配宽`:'装入顺序 · 从柜底向柜门推进';
  $('#loading-order-note').textContent='柜底指远离柜门的最深处。保证装入率，箱体和真实叠组向柜底靠紧；可合并的空段留在门端，形状余缝尽量后移。高大单箱与成立的叠箱组合优先靠里，两侧联合配宽并尽量由高到低；接近柜顶的高窄箱也优先参与配宽，实际侧缝随排填入。叠组按整体高度和实际占地参与排序，现场仍由下至上逐箱装入并固定。门洞、叉车与人员操作空间仍需现场核对。';
  $('#loading-order-rows').innerHTML=cabinet.sequence.map(unit=>{const members=state.plan.placements.filter(p=>unit.memberUids.includes(p.uid)),height=Math.max(...members.map(p=>p.y+p.h))-Math.min(...members.map(p=>p.y));return `<tr><td>${unit.order}</td><td>${unit.memberUids.map(uid=>esc(label(uid))).join(' / ')}${unit.memberUids.length>1?'<small>由下至上逐箱装入</small>':''}</td><td>${esc(unit.roleLabel)}<small>${unit.memberUids.length>1?'组合高':'箱高'} ${round(height,0)} mm · 距柜底 ${round(unit.xStartMm/1000,2)}–${round(unit.xEndMm/1000,2)} m</small></td></tr>`;}).join('');
  $('#loading-order-issues').textContent=cabinet.violations.map(issue=>issue.message).join('；');
  $('#loading-order-issues').classList.toggle('hidden',!cabinet.violations.length);
}

function renderPackingQuality(){
  const q=diagnosticsFor().packing,c=q.containers.find(row=>row.containerIndex===state.activeContainer),banner=$('#packing-quality-banner');
  if(!c){banner.classList.add('hidden');return;}
  const issues=layoutRisks().filter(issue=>issue.containerIndex===state.activeContainer),gap=(c.interiorGaps||[]).reduce((sum,g)=>sum+(Number(g.lengthMm??g.gapMm??(g.endMm-g.startMm))||0),0);
  const t=timberLayout(),groups=t.groups.filter(g=>g.containerIndex===state.activeContainer),boards=groups.filter(g=>g.connectionPossible).length;
  banner.className=`packing-quality-banner${issues.length?' needs-review':''}`;
  $('#packing-quality-title').textContent=issues.length?`本柜排放需调整 · ${issues.length} 项`:'本柜排放几何已复核';
  $('#packing-quality-metrics').textContent=`箱体至 ${round(c.occupiedLengthMm/1000,2)} m · 门端余长 ${round(Math.max(0,state.container.l-c.occupiedLengthMm)/1000,2)} m · 中间整宽空段 ${round(gap/1000,2)} m · 待向柜底压紧 ${(c.movableGroups||[]).length} 组${groups.length?` · 连接板位 ${boards}/${groups.length} 组`:''}`;
  $('#packing-quality-issues').textContent=issues.map(issue=>issue.message).join('；');
  $('#packing-quality-issues').classList.toggle('hidden',!issues.length);
}

function save(){try{localStorage.setItem(STORAGE_KEY,JSON.stringify({version:1,packingRules:STACKING_RULES,loadingRules:LOADING_ORDER_RULES,packingQualityRules:PACKING_QUALITY_RULES,projectName:state.projectName,sample:state.sample,cargo:state.cargo,container:state.container,scenario:state.scenario,strength:state.strength,plan:state.plan,importWarnings:state.importWarnings}));saveFailed=false;return true;}catch{saveFailed=true;toast('本机保存失败：浏览器存储可能不可用或空间不足，请导出项目 JSON 文件保存。',true);return false;}}
function stopSimulation(){simToken++;simulation?.dispose();simulation=null;state.simStatus='idle';renderSimButton();}
function clearResults(){
  workflowController?.abort();workflowController=null;workflowSequence++;state.suite=null;state.candidateResults=[];state.selectedCandidateId=null;state.defaultCandidateId=null;state.workflowProgress=null;state.workflowError='';
  stopSimulation();state.results={};state.resultTab='static';$('#model-tag').textContent='待验证草案 · 初始箱位';renderMotion();
}
function syncScenarioRecords(){
  state.results={};
  if(state.strength!==1||!state.suite)return;
  const scenario=SCENARIOS[state.scenario]?.aliasOf||state.scenario;
  for(const c of state.suite.cases||[])if(c.scenario===scenario&&c.result&&c.complete===true)state.results[c.containerIndex]={result:c.result,scenario:state.scenario,strength:1,createdAt:state.suite.finishedAt,fromSuite:true};
}
function packingMetrics(plan){
  const ps=plan.placements,n=plan.containerCount,c=state.container;
  const volume=ps.reduce((s,p)=>s+p.l*p.w*p.h,0),floor=ps.filter(p=>p.y<=.1).reduce((s,p)=>s+p.l*p.w,0);
  return {volumeUse:n?volume/(n*c.l*c.w*c.h)*100:0,floorUse:n?floor/(n*c.l*c.w)*100:0,upper:ps.filter(p=>p.y>.1).length,layers:Math.max(0,...ps.map(p=>p.layer||1))};
}
function incompleteLabel(suite){return {cancelled:'已取消','timed-out':'计算超时',error:'计算中断'}[suite?.termination]||'计算未完成';}
function incompleteReason(suite){return `${incompleteLabel(suite)}；请重新运行完整流程，当前草案不能作为最终方案。`;}
function renderCandidates(){
  const candidates=state.candidateResults,section=$('#candidate-comparison');
  section.classList.toggle('hidden',!candidates.length||!!workflowController);
  if(!candidates.length){$('#candidate-rows').innerHTML='';return;}
  const current=packingMetrics(state.plan);
  $('#candidate-summary').textContent=`本次 ${candidates.length} 个测试方案对照 · 正在查看 ${state.plan.containerCount} 柜 / ${current.upper} 箱在上层`;
  $('#candidate-rows').innerHTML=candidates.map(candidate=>{
    const m=packingMetrics(candidate.plan),s=candidate.suite,selected=candidate.id===state.selectedCandidateId;
    const candidateDiagnostics=diagnosticsFor(candidate.plan),quality=candidateDiagnostics.packing,timber=candidateDiagnostics.timber;
    const layoutIssueCount=Math.max(quality.issues.length,s.layoutIssues?.length||0),layoutStatus=layoutIssueCount?`${layoutIssueCount} 项需调整`:'已复核';
    const boardStatus=timber.groups.length?`${timber.groups.filter(g=>g.connectionPossible).length}/${timber.groups.length} 组可放板`:'无叠箱';
    const status=s.layoutRejected?'排放复核淘汰 · 未运行运输测试':s.status==='incomplete'?`完成 ${s.completedCases} / ${s.expectedCases} 项 · ${incompleteLabel(s)}`:s.blockingMode==='timber-preview'?`完成 ${s.completedCases} / ${s.expectedCases} 项 · ${s.failedCases} 项运动超限 · 固定能力待核`:s.status==='passed'?`${s.passedCases} / ${s.expectedCases} 项通过`:s.status==='failed'?`${s.failedCases} / ${s.expectedCases} 项运动超限`:`完成 ${s.completedCases} / ${s.expectedCases} 项 · 未完成`;
    const name=candidate.name==='当前草案'?'输入时的草案':candidate.name;
    return `<tr class="${selected?'candidate-current':''}"><td><button class="candidate-select" data-candidate="${esc(candidate.id)}" aria-pressed="${selected}" aria-label="查看排法 ${candidate.index}：${candidate.plan.containerCount} 柜，${m.upper} 箱在上层">${selected?'正在查看':'查看排法'} ${candidate.index}</button><span class="candidate-name">${esc(name)}${candidate.id===state.defaultCandidateId?' · 默认保留':''}</span></td><td>${candidate.plan.containerCount} 柜${candidate.plan.unplaced.length?`<small>${candidate.plan.unplaced.length} 箱未装</small>`:''}</td><td>${round(m.volumeUse,2)}%</td><td>${round(m.floorUse,2)}%</td><td>${m.upper} 箱</td><td>${esc(layoutStatus)}<small>${esc(boardStatus)}</small></td><td><span class="candidate-status ${s.layoutRejected?'failed':s.blockingMode==='timber-preview'?'incomplete':s.status==='passed'?'passed':s.status==='failed'?'failed':'incomplete'}">${esc(status)}</span></td></tr>`;
  }).join('');
}
function chooseCandidate(id){
  if(workflowController)return;
  const candidate=state.candidateResults.find(c=>c.id===id);if(!candidate)return;
  try{
    const selected=selectWorkflowCandidate({candidate,cargo:state.cargo,container:state.container});
    stopSimulation();state.plan=selected.plan;state.suite=selected.suite;state.selectedCandidateId=id;state.activeContainer=0;state.selected=null;state.layer='all';state.strength=1;
    const failed=state.suite.cases?.find(c=>c.status==='failed');state.scenario=failed?.scenario||'brake';if(failed)state.activeContainer=failed.containerIndex;
    syncScenarioRecords();state.resultTab='dynamic';renderAll();
    toast(`已切换到 ${state.plan.containerCount} 柜排法及对应测试记录。${selected.release.ready?'六项模型测试全部通过。':'当前仍为草案。'}`);
  }catch(error){toast(`无法恢复此候选：${error.message}`,true);}
}
function renderWorkflow(){
  const running=!!workflowController,p=state.workflowProgress,suite=state.suite,release=releaseStatus();
  const hasPassedCandidate=state.candidateResults.some(c=>c.suite.status==='passed');
  const timber=(running?p?.blockingMode:blockingMode())==='timber-preview';
  const cases=running?(p?.cases||[]):suite?.cases||[];
  const attempted=suite?.attempts?.length||0,failed=cases.filter(c=>c.status==='failed'),completed=cases.filter(c=>c.complete===true),passed=cases.filter(c=>c.status==='passed');
  const total=running?(p?.caseCount||state.plan.containerCount*REQUIRED_SCENARIOS.length):state.plan.containerCount*REQUIRED_SCENARIOS.length;
  const overall=running?'running':release.ready?'passed':suite?.status==='failed'?'failed':suite||state.workflowError?'incomplete':'pending';
  const badge=$('#workflow-state');badge.className=`workflow-state ${overall}`;badge.textContent={running:'正在自动排柜与验证',passed:'已生成模型验证方案',failed:hasPassedCandidate?'当前草案未通过':'未找到全项通过方案',incomplete:'未完成 · 不能输出',pending:'待验证草案'}[overall];
  let message='准备好装箱单后，点击「自动排柜并验证」。系统会检查全部集装箱。';
  if(running)message=p?.candidateIndex?`第 ${p.candidateIndex} / ${p.candidateCount} 种排法 · ${p.candidateName}｜${p.message||(p.scenario?`第 ${p.containerIndex+1} 柜 · ${SCENARIOS[p.scenario]?.name} · 已完成 ${p.completedCases} / ${total} 项`:'正在检查全部集装箱。')}`:p?.message||'正在生成排柜候选，并检查全部清单、支撑与承重。';
  else if(release.ready)message=`已比较 ${attempted} 种排法；${state.plan.containerCount} 个柜的 ${total} 项测试全部通过，已生成排柜方案。`;
  else if(suite?.status==='failed')message=state.plan.unplaced.length?`已比较 ${attempted} 种排法，当前草案仍有 ${state.plan.unplaced.length} 箱未装入，不能输出。请检查未装入原因。`:`已比较 ${attempted} 种排法，${hasPassedCandidate?'本次有全项通过的候选，可在对照中选择':'尚无全项通过方案'}。当前查看 ${state.plan.containerCount} 柜草案：${packingMetrics(state.plan).upper} 箱在上层，${failed.length} 项运动超限${suite.alignmentIssues?.length?`，${suite.alignmentIssues.length} 组依靠侧待调整`:""}${suite.loadingIssues?.length?`，${suite.loadingIssues.length} 处装入顺序待调整`:""}。可切换候选对照布局与失败箱号。`;
  else if(suite)message=`本次验证未完成，已完成 ${completed.length} / ${total} 项。${incompleteReason(suite)}`;
  else if(state.workflowError)message=state.workflowError;
  $('#workflow-summary').textContent=message;
  if(!running&&timber&&suite?.status==='failed'&&completed.length===total){badge.textContent='齐边木板连接试算 · 固定能力待核';$('#workflow-summary').textContent=`已完成 ${completed.length} / ${total} 项齐边木板连接试算，${failed.length} 项运动超限${suite.alignmentIssues?.length?`，${suite.alignmentIssues.length} 组依靠侧待调整`:""}${suite.loadingIssues?.length?`，${suite.loadingIssues.length} 处装入顺序待调整`:""}。连续木板分别连接组内每箱；只有存在安装空间的箱组才计入连接。木板和钉接强度尚未核实。可在对照中切回同布局的未连接记录。`;}
  else if(!running&&timber){badge.textContent=`齐边木板连接试算 · ${incompleteLabel(suite)}`;$('#workflow-summary').textContent=`齐边木板连接试算已完成 ${completed.length} / ${total} 项。${incompleteReason(suite)}可在对照中查看已完成的未连接记录。`;}
  if(!running&&suite?.layoutRejected){badge.textContent='排放复核未通过 · 待重排';$('#workflow-summary').textContent=`当前布局有 ${suite.layoutIssues?.length||1} 项排放问题，已淘汰，未运行运输测试。请查看各柜上方的空段、依靠侧与连接板位置提示。`;}
  renderCandidates();
  $('#workflow-section').setAttribute('aria-busy',String(running));
  if(running)$('#model-tag').textContent='草案预览 · 正在后台比较排法';
  const phase=running?(p?.phase||'planning'):overall==='passed'?'output':'idle';
  $$('[data-step]').forEach(e=>{const key=e.dataset.step;e.classList.toggle('active',(key==='plan'&&phase==='planning')||(key==='test'&&phase==='testing')||(key==='retry'&&(phase==='retrying'||(p?.candidateIndex>1&&running)))||(key==='output'&&overall==='passed'));e.classList.toggle('done',overall==='passed'&&key!=='output');});
  $('#workflow-cases').innerHTML=REQUIRED_SCENARIOS.map(key=>{
    const matching=cases.filter(c=>c.scenario===key),done=matching.filter(c=>c.complete===true),bad=matching.filter(c=>c.status==='failed');
    const count=Math.max(1,total/REQUIRED_SCENARIOS.length);
    let status=bad.length?'failed':matching.some(c=>c.status==='incomplete')?'incomplete':done.length===count&&done.every(c=>c.status==='passed')?'passed':'pending';
    if(running&&p?.scenario===key&&!matching.some(c=>c.containerIndex===p.containerIndex&&c.complete===true))status='running';
    let label={passed:timber?`${count} / ${count} 柜运动未超限`:`${count} / ${count} 柜通过`,failed:`${bad.length} 柜未通过`,incomplete:'计算未完成',pending:done.length?`已完成 ${done.length} / ${count} 柜`:'等待自动测试',running:`正在计算 · ${done.length} / ${count} 柜`}[status];
    if(!running&&suite?.layoutRejected)label='未运行 · 排放待调整';
    return `<button class="workflow-case ${status}" data-suite-scenario="${key}" ${running||!matching.some(c=>c.result)?'disabled':''}><strong>${icon(SCENARIOS[key].icon)}${esc(SCENARIOS[key].name)}</strong><small>${label}</small></button>`;
  }).join('');
  $('#workflow-progress').classList.toggle('hidden',!running);$('#workflow-progress-bar').style.width=`${Math.max(0,Math.min(1,p?.progress||0))*100}%`;
  const blockers=$('#workflow-blockers');const reasons=[];
  if(!running&&suite&&!release.ready){
    if(suite.status==='incomplete')reasons.push(incompleteReason(suite));
    reasons.push(...(suite.layoutIssues||[]).slice(0,2));
    for(const c of failed.slice(0,2)){const uid=(c.result?.metrics||[]).find(isMotionRisk)?.uid;const box=state.plan.placements.find(p=>p.uid===uid);reasons.push(`第 ${c.containerIndex+1} 柜 · ${SCENARIOS[c.scenario]?.name||c.scenario}${box?` · 箱 ${box.displayId||uid}`:''}：${(c.issues||[])[0]||'超过模型运动阈值'}`);}
    if(!reasons.length)reasons.push(...(suite.issues?.length?suite.issues:release.reasons||[]).slice(0,2));
  }
  blockers.classList.toggle('hidden',!reasons.length);blockers.innerHTML=reasons.map(r=>`<div>${esc(r)}</div>`).join('')+(reasons.length?'<button data-review-failures>查看逐箱原因</button>':'');
  const warnings=state.cargo.filter(r=>r.weightAssumed||r.cogAssumed||r.frictionAssumed||r.supportAssumed||r.topLoadAssumed).length;
  $('#workflow-scope').textContent=`放行条件：每柜六项全部完成且位移 ≤ 20 mm、倾角 ≤ 5°、下落 ≤ 30 mm。满足这些条件仅表示当前模型阈值通过；柜壁承载、包装和加固强度未验算。${warnings?` ${warnings} 种包装含待核实的默认参数。`:''}`;
  $('#workflow-cancel').classList.toggle('hidden',!running);$('#workflow-cancel').disabled=running&&workflowController.signal.aborted;
  $('#final-plan-button').disabled=!release.ready||running;
  $$('[data-export="plan"]').forEach(e=>{e.disabled=!release.ready||running;e.textContent=release.ready?'最终排柜方案 / 打印 PDF':'最终排柜方案（待全项通过）';});
  $('#pack-button').disabled=running;$('#pack-button').innerHTML=`${icon(running?'activity':'sparkles')}${running?'正在自动验证':'自动排柜并验证'}`;
  $('#optimize-button').disabled=running;$('#optimize-button').innerHTML=`${icon('workflow')}${running?'正在排柜与验证':suite?'重新排柜并全项复测':'排柜并全项验证'}`;
  $('#optimize-note').textContent=running?`第 ${p?.candidateIndex||1} / ${p?.candidateCount||'—'} 种排法 · 本候选 ${p?.completedCases||0} / ${total} 项完成`:'六项自动验证固定使用 100% 基准幅值。';
  $('#inspector-flow-note').textContent=release.ready?'所有柜的六项模型测试均已通过。可下载分层排柜图和装箱清单，或点测试项查看逐箱记录。':suite?'未通过的草案用于查看问题。点击上方测试项，可定位箱号并播放运动过程。':'系统自动检查六项工况，出现超限就继续尝试其他排法。完成后可点击上方测试项查看记录。';
  $$('[data-edit],#import-button,#demo-button,#add-cargo,#settings-button,#container-type,#strength,#simulate-button').forEach(e=>{e.disabled=running;});
  if(!running)$('#simulate-button').disabled=!activePlacements().length;
  refreshIcons();
}
async function runAutomatic(){
  if(workflowController)return;
  clearResults();const generation=workflowSequence,controller=new AbortController();workflowController=controller;
  state.workflowProgress={phase:'planning',message:'正在生成全清单候选方案，随后逐柜运行六项测试。'};renderWorkflow();setInspector('simulation');
  $('#workflow-section').scrollIntoView({behavior:'smooth',block:'start'});await sleepFrame();
  try{
    // Large manifests need time for whole-list candidate generation as well
    // as every cabinet's six cases. Keep the per-case watchdog unchanged.
    const workflowBudgetMs=totals(state.cargo).pieces>120?300000:120000;
    let output=await runAutomaticWorkflow({cargo:structuredClone(state.cargo),container:{...state.container},initialPlan:structuredClone(state.plan),maxTotalMs:workflowBudgetMs,signal:controller.signal,onProgress(progress){
      if(generation!==workflowSequence)return;state.workflowProgress=progress;
      const now=performance.now();if(now-workflowLastPaint>100||progress.phase==='complete'||progress.phase==='retrying'){workflowLastPaint=now;renderWorkflow();}
    }});
    if(generation!==workflowSequence)return;
    if(!controller.signal.aborted&&output.suite.status==='failed'&&!output.suite.layoutRejected&&!output.suite.layoutIssues?.length&&!output.plan.unplaced.length&&output.plan.placements.some(p=>p.y>.1)){
      const base=output;
      const preview=await runAutomaticWorkflow({cargo:structuredClone(state.cargo),container:{...state.container},initialPlan:structuredClone(base.plan),blockingMode:'timber-preview',currentPlanOnly:true,maxAttempts:1,signal:controller.signal,onProgress(progress){
        if(generation!==workflowSequence)return;state.workflowProgress={...progress,blockingMode:'timber-preview',candidateName:`齐边木板连接试算 · ${progress.candidateName||'紧凑草案'}`,message:progress.message?`木板尺寸暂定、钉接强度待核｜${progress.message}`:'正在试算齐边木板连接。'};
        const now=performance.now();if(now-workflowLastPaint>100||progress.phase==='complete'){workflowLastPaint=now;renderWorkflow();}
      }});
      const offset=base.candidateResults.length;
      preview.candidateResults.forEach(c=>{c.id=`timber-${c.id}`;c.index+=offset;c.name='同布局 · 齐边木板连接试算';});
      const attempts=[...base.suite.attempts,...preview.suite.attempts.map(a=>({...a,index:a.index+offset,name:'同布局 · 齐边木板连接试算'}))];
      const candidateResults=[...base.candidateResults,...preview.candidateResults];for(const c of candidateResults)c.suite.attempts=structuredClone(attempts);
      output={...preview,candidateResults,selectedCandidateId:`timber-${preview.selectedCandidateId}`};
    }
    if(generation!==workflowSequence)return;
    state.plan=output.plan;state.suite=output.suite;state.candidateResults=output.candidateResults;state.selectedCandidateId=output.selectedCandidateId;state.defaultCandidateId=output.selectedCandidateId;state.activeContainer=0;state.selected=null;state.layer='all';state.strength=1;
    const failedCase=state.suite.cases?.find(c=>c.status==='failed');state.scenario=failedCase?.scenario||'brake';if(failedCase)state.activeContainer=failedCase.containerIndex;
    syncScenarioRecords();state.resultTab='dynamic';state.simStatus='idle';workflowController=null;state.workflowProgress=null;renderAll();
    if(releaseStatus().ready)toast('全部集装箱的六项模型测试通过，排柜方案已生成。');
    else if(controller.signal.aborted)toast('已停止自动验证；当前方案仍为草案。');
    else toast(state.suite.status==='incomplete'?incompleteReason(state.suite):blockingMode()==='timber-preview'?'已保留齐边木板连接试算和未连接基线。固定能力待核，当前仍为草案。':state.suite.status==='failed'?(state.plan.unplaced.length?'未找到全项通过方案。已保留草案，可对照各候选的未装箱和失败原因。':'未找到全项通过方案。已按完整装入、排放复核、柜数与运动风险保留草案，可切换其他候选。'):'验证未完成，最终方案暂不可输出。',true);
  }catch(error){
    if(generation!==workflowSequence)return;console.error(error);state.suite=null;state.workflowError=controller.signal.aborted?'已停止自动验证；请重新运行完整流程后再输出方案。':`自动验证未完成：${error.message}`;workflowController=null;state.workflowProgress=null;renderAll();toast(state.workflowError,!controller.signal.aborted);
  }finally{if(generation===workflowSequence){workflowController=null;renderWorkflow();}}
}
function reviewSuiteScenario(scenario){
  if(workflowController)return;
  const rows=(state.suite?.cases||[]).filter(c=>c.scenario===scenario&&c.result);if(!rows.length)return;
  const selected=rows.find(c=>c.status==='failed')||rows[0];stopSimulation();state.scenario=scenario;state.strength=1;state.activeContainer=selected.containerIndex;state.selected=null;syncScenarioRecords();state.resultTab='dynamic';
  renderContainer();renderScenarios();renderResults();renderSelected();renderSimButton();setInspector('simulation');$('#manual-details').open=true;scene?.resize();
  $('#workspace-section').scrollIntoView({behavior:'smooth',block:'start'});
}

function assessment(index=state.activeContainer){
  const plan=state.plan,cache=diagnosticsFor(plan);
  const key=`${index}|${state.scenario}|${state.strength}|${state.container.l}|${state.container.w}|${state.container.h}|${state.container.payload}`;
  if(!cache.assessments.has(key))cache.assessments.set(key,assessLayout(plan.placements.filter(p=>p.containerIndex===index),state.container,{scenario:state.scenario,strength:state.strength}));
  return cache.assessments.get(key);
}
function topLoadLabel(p){return !p.stackable?'禁止上方堆放':p.maxTopLoad===null?'可试叠 · 承载待核':`上压 ≤ ${round(p.maxTopLoad,0)} kg`;}
function renderStats(){
  const t=totals(state.cargo),estimated=state.cargo.filter(p=>p.weightAssumed).length;
  $('#stat-pieces').innerHTML=`${round(t.pieces,0)}<small>箱</small>`;$('#stat-types').textContent=`${state.cargo.length} 种包装`;
  $('#stat-volume').innerHTML=`${round(t.volume,2)}<small>m³</small>`;$('#stat-weight').innerHTML=`${round(t.weight,0)}<small>kg</small>`;
  $('#stat-weight-label').textContent=estimated===state.cargo.length?'原表估算毛重':estimated?'毛重（含估算）':'总毛重';
  $('#stat-containers').innerHTML=`${state.plan.containerCount}<small>个集装箱</small>`;$('#stat-packed').textContent=`已装 ${state.plan.placements.length} 箱`;
  const m=packingMetrics(state.plan);
  $('#overall-volume-use').textContent=`${round(m.volumeUse,2)}%`;$('#overall-floor-use').textContent=`${round(m.floorUse,2)}%`;$('#overall-stacked').textContent=`${m.upper} / ${state.plan.placements.length} 箱`;$('#overall-layers').textContent=`${m.layers} 层`;
  $('#project-name-button').innerHTML=`${esc(state.projectName)} ${icon('pencil')}`;
  $('#data-badge').textContent=state.sample?'示例数据，不对应真实订单':estimated?'本机项目 · 含估算毛重':'本机项目 · 包装参数需与实物核对';
  const unknown=state.cargo.filter(p=>p.stackable&&p.maxTopLoad===null).length;
  const adjacency=state.plan.adjacencyMetrics;
  $('#packing-rules-summary').textContent=`从柜内深处向柜门紧凑排放，余位集中在门端，柜门不作为规划依靠侧。保证完整装入和利用率，高大单箱与成立叠组共同优先靠里；两侧联合配宽、尽量由高到低，同排真实余缝可穿插。新增四面贴靠优化：优先让箱子前后两端都与其他货物接触；无法两端都接触时，必须尽量靠柜底深处一侧，避免中段两头留空；左右侧也尽量与货物或柜壁接触，无法做到的少数余位尽量留在柜门端。${adjacency?`本次排布：${adjacency.packages.filter(p=>p.count===0).length} 箱四面均未贴靠，${adjacency.packages.filter(p=>p.deepOpen).length} 箱深端未贴靠，${adjacency.packages.filter(p=>p.bothLongitudinalEnds).length} 箱前后两端均贴靠。`:''}同箱规优先组合叠放；整组向靠柜壁或实际邻箱的依靠侧齐平，尺寸差留在另一侧。至少一条对应边尺寸相近，整组保持共同侧面。相近边暂按差异 ≤ 10%（以较长边为分母）试排；各方向两端总外伸仍须 ≤ 上箱该方向的 10%。上轻下重是偏好；确定依靠侧后，检查一根竖板分别钉接每箱的安装空间。${unknown?` ${unknown} 项允许试叠，包装承载待核。`:''}`;
  const assumptions=[];
  if(estimated){const densities=[...new Set(state.cargo.filter(p=>p.weightAssumed&&Number.isFinite(p.weightDensityKgM3)).map(p=>p.weightDensityKgM3))];assumptions.push(`${estimated} 项毛重为估算${densities.length===1?`（原表体积 × ${densities[0]} kg/m³）`:''}`);}
  if(state.cargo.some(p=>p.cogAssumed))assumptions.push('重心按箱高 50%');
  if(state.cargo.some(p=>p.frictionAssumed))assumptions.push('摩擦系数按 0.30');
  if(state.cargo.some(p=>p.supportAssumed))assumptions.push('未知底座暂按整底接触');
  const note=$('#input-assumptions');note.classList.toggle('hidden',!assumptions.length);note.textContent=assumptions.length?`当前试算假设：${assumptions.join('；')}。参数会随项目与报告保留。`:'';
  const b=$('#unplaced-banner');b.classList.toggle('hidden',!state.plan.unplaced.length);if(state.plan.unplaced.length)b.innerHTML=`<strong>${state.plan.unplaced.length} 箱未装入</strong>　${state.plan.unplaced.slice(0,6).map(p=>`${esc(p.displayId||p.uid)}：${esc(p.reason)}`).join('；')}${state.plan.unplaced.length>6?'。完整清单见导出报告。':''}`;
}
function renderContainer(){
  if(state.activeContainer>=state.plan.containerCount)state.activeContainer=0;
  $('#container-type').value=CONTAINERS[state.container.key]&&['l','w','h','payload'].every(k=>state.container[k]===CONTAINERS[state.container.key][k])?state.container.key:'custom';
  $('#container-tabs').innerHTML=Array.from({length:state.plan.containerCount},(_,i)=>`<button class="container-tab ${i===state.activeContainer?'active':''}" data-container="${i}">${String(i+1).padStart(2,'0')} 柜<span>${state.plan.placements.filter(p=>p.containerIndex===i).length} 箱</span></button>`).join('')||'<span class="sample-tag">没有可装入的箱体</span>';
  const c=state.container,ps=activePlacements(),v=ps.reduce((s,p)=>s+p.l*p.w*p.h/1e9,0),weight=ps.reduce((s,p)=>s+p.weight,0),cg=weight?ps.reduce((s,p)=>s+p.weight*(p.y+p.h*p.cog),0)/weight:0,util=v/(c.l*c.w*c.h/1e9)*100;
  $('#container-dimensions').textContent=`计算尺寸 ${c.l} × ${c.w} × ${c.h} mm`;
  $('#metric-util').textContent=`${round(util,1)}%`;$('#util-bar').style.width=`${Math.min(100,util)}%`;$('#metric-weight').textContent=`${round(weight,0)} / ${round(c.payload,0)} kg${ps.some(p=>p.weightAssumed)?'（含估算）':''}`;$('#metric-cog').textContent=`${round(cg,0)} mm`;
  const floor=ps.filter(p=>p.y<=.1).reduce((s,p)=>s+p.l*p.w,0)/(c.l*c.w)*100;
  const adjacency=state.plan.adjacencyMetrics?.containers?.find(v=>v.containerIndex===state.activeContainer);
  $('#container-stacking').textContent=`本柜初始箱位：地面利用率 ${round(floor,2)}% · ${ps.filter(p=>p.y>.1).length} 箱在上层 · 最高 ${Math.max(0,...ps.map(p=>p.layer||1))} 层${adjacency?` · 深端未贴靠 ${adjacency.deepUnanchoredCount} 箱 · 前后两端均贴靠 ${adjacency.bothEndsClosedCount} 箱 · 开放侧面 ${adjacency.openSideCount} 面`:''}`;
  const layers=[...new Set(ps.map(p=>p.layer||1))].sort((a,b)=>a-b);if(state.layer!=='all'&&!layers.includes(Number(state.layer)))state.layer='all';$('#layer-select').innerHTML='<option value="all">全部层位</option>'+layers.map(l=>`<option value="${l}">第 ${l} 层</option>`).join('');$('#layer-select').value=state.layer;
  scene?.setLayout(scenePlacements(),c);scene?.setLayer(state.layer);scene?.setLabels($('#label-toggle').checked);if(state.selected)scene?.select(state.selected);
  renderTimber();renderLoadingOrder();renderPackingQuality();
  $('#model-tag').textContent=planLabel();renderPlan();renderMotion();
}
const planSvgCache=new WeakMap();
function renderPlan(){
  const plan=state.plan,ps=activePlacements(),layers=state.layer==='all'?[...new Set(ps.map(p=>p.layer||1))].sort((a,b)=>a-b):[Number(state.layer)];
  let cache=planSvgCache.get(plan);if(!cache){cache=new Map();planSvgCache.set(plan,cache);}
  const key=`${state.activeContainer}|${state.layer}|${state.selected||''}`;
  let html=cache.get(key);
  if(!html){html=layers.map(l=>`<div class="plan-layer-label">第 ${l} 层 · ${ps.filter(p=>(p.layer||1)===l).length} 箱</div>${makePlanSVG(ps,state.container,l,state.selected)}`).join('')||'<p class="empty-result">当前没有可显示的箱体。</p>';cache.set(key,html);}
  $('#plan-host').innerHTML=html;
}
function renderScenarios(){
  $('#scenario-grid').innerHTML=Object.entries(SCENARIOS).filter(([,v])=>!v.hidden).map(([key,v])=>`<button class="scenario-button ${state.scenario===key?'active':''}" data-scenario="${key}" aria-pressed="${state.scenario===key}">${icon(v.icon)}<strong>${v.name}</strong><small>${v.short}</small></button>`).join('');
  $('#scenario-note').textContent=SCENARIOS[state.scenario].description;$('#scenario-note').title=SCENARIOS[state.scenario].description;$('#strength').value=state.strength*100;$('#strength-label').textContent=`${Math.round(state.strength*100)}%`;refreshIcons();
}
function renderSimButton(){const running=state.simStatus==='running',paused=state.simStatus==='paused';$('#simulate-button').innerHTML=`${icon(running?'pause':'play')}${running?'暂停模拟':paused?'继续模拟':'开始模拟'}`;$('#simulate-button').disabled=!activePlacements().length;refreshIcons();}
function renderMotion(result){const r=result||state.results[state.activeContainer]?.result;const d=r?.maxDisplacementMm??(r?.metrics?Math.max(0,...r.metrics.map(m=>m.displacementMm)):null),a=r?.maxTiltDeg??(r?.metrics?Math.max(0,...r.metrics.map(m=>m.tiltDeg)):null);$('#motion-displacement').innerHTML=`${d==null?'—':round(d,0)} <small>mm</small>`;$('#motion-tilt').innerHTML=`${a==null?'—':round(a,1)} <small>°</small>`;if(state.simStatus==='idle'){$('#simulation-status').textContent=r?'已有计算记录':'等待开始';$('#simulation-time').textContent=r?`${round(r.simulatedTime||r.duration||6.8,1)} s`:'0.0 s';$('#simulation-progress-bar').style.width=r?'100%':'0%';}}
function renderInventory(){
  $('#inventory-body').innerHTML=state.cargo.map(r=>`<tr><td><div class="product-cell"><span class="cargo-swatch" style="background:${r.color}">${esc(r.id)}</span><button class="cargo-edit" data-edit="${esc(r.id)}"><strong>${esc(r.name)}</strong><small>${r.supportType==='skids'?'双滑木底座':'平底包装'} · 重心 ${Math.round(r.cog*100)}%${r.cogAssumed?'（假设）':''}</small></button></div></td><td>${round(r.l,0)} × ${round(r.w,0)} × ${round(r.h,0)}</td><td>${round(r.weight,1)} kg${r.weightAssumed?'<small class="estimate-tag">估算</small>':''}</td><td>${r.qty} 箱</td><td>${esc(r.group)}</td><td><span class="stack-tag ${r.stackable?'':'no'}">${topLoadLabel(r)}</span></td><td><button class="icon-btn" data-edit="${esc(r.id)}" aria-label="编辑 ${esc(r.name)}">${icon('pencil')}</button></td></tr>`).join('');
  $('#inventory-count').textContent=`${state.cargo.length} 项`;const t=totals(state.cargo);$('#inventory-footer').textContent=`共 ${state.cargo.length} 种包装 · ${t.pieces} 箱 · ${round(t.volume,2)} m³`;refreshIcons();
}
function dynamicRisks(record){if(!record?.result)return [];const result=record.result,byUid=new Map(state.plan.placements.map(p=>[p.uid,p]));const risks=[];
  for(const m of result.metrics||[]){const p=byUid.get(m.uid);if(!p)continue;
    if(Math.max(m.dropMm||0,m.settlingDropMm||0)>30)risks.push({uid:m.uid,level:'high',kind:'支撑与下落',message:`${p.displayId||p.uid} 最大高度下降 ${round(Math.max(m.dropMm||0,m.settlingDropMm||0),0)} mm`,recommendation:'复核下方支撑与堆叠关系；可能发生失支撑、滑落或倾覆。30 mm 为模型观察阈值。'});
    if(m.tiltDeg>PHYSICS_INFO.tiltThresholdDeg)risks.push({uid:m.uid,level:m.tiltDeg>20?'high':'medium',kind:'动态倾角',message:`${p.displayId||p.uid} 最大倾角 ${round(m.tiltDeg,1)}°`,recommendation:'复核重心、有效底宽与侧向约束。5° 为本版观察阈值，不是运输合格标准。'});
    if(m.displacementMm>PHYSICS_INFO.displacementThresholdMm)risks.push({uid:m.uid,level:m.displacementMm>100?'high':'medium',kind:'动态滑移',message:`${p.displayId||p.uid} 最大水平位移 ${round(m.displacementMm,0)} mm`,recommendation:'复核摩擦、货组间隙与加固方式。20 mm 为本版观察阈值，不代表允许移动量。'});
    if(m.wallContact)risks.push({uid:m.uid,level:'info',kind:'柜壁接触',message:`${p.displayId||p.uid} 与柜壁接触`,recommendation:'运动受柜壁约束。柜壁强度及局部接触压力未验算，不能据此判定固定合格。'});
  }
  return risks;
}
function renderResults(){
  $$('.small-tabs [data-result]').forEach(e=>e.classList.toggle('active',e.dataset.result===state.resultTab));
  const record=state.results[state.activeContainer],a=assessment(),risks=state.resultTab==='dynamic'?dynamicRisks(record):a.risks;
  $('#results-count').textContent=state.resultTab==='dynamic'&&!record?'未运行':`${risks.length} 项`;
  $('#results-summary').textContent=`第 ${state.activeContainer+1} 柜 · ${SCENARIOS[state.scenario].name} · ${Math.round(state.strength*100)}%`;
  const relative=record?.result?.relativeMetrics||[];$('#relative-summary').classList.toggle('hidden',!relative.length);if(relative.length)$('#relative-summary').textContent=`${record.result.blockingMode==='timber-preview'?'理想木板连接试算 · ':''}上箱相对下箱：最大横向位移 ${round(Math.max(0,...relative.map(m=>m.relativeDisplacementMm)),1)} mm · 最大相对中心抬升 ${round(Math.max(0,...relative.map(m=>m.relativeLiftMm)),1)} mm。下方逐箱位移仍相对集装箱统计。`;
  if(state.resultTab==='dynamic'&&!record){$('#results-list').innerHTML=`<div class="empty-result">${icon('activity')}当前工况尚未运行模拟，开始后显示逐箱运动记录。</div>`;}
  else if(!risks.length){$('#results-list').innerHTML=`<div class="empty-result">${icon('check-circle-2')}${state.resultTab==='dynamic'?'当前设定下未超过运动观察阈值。柜壁、包装和加固强度仍需另外复核。':'当前设定下未发现所列几何与等效载荷问题；结果不等于运输安全认证。'}</div>`;}
  else{$('#results-list').innerHTML=risks.map(r=>{const p=state.plan.placements.find(p=>p.uid===r.uid);return `<div class="risk-row" data-risk-uid="${esc(r.uid)}"><span class="risk-level ${r.level}">${r.level==='high'?'需处理':r.level==='medium'?'需复核':'模型提示'}</span><div class="risk-content"><strong>${esc(r.message)}</strong><p>${esc(r.recommendation)}</p></div><span class="risk-location">${esc(p?.displayId||r.uid)}</span></div>`;}).join('');}
  if(state.resultTab==='dynamic')scene?.setRisks(risks.filter(r=>r.level!=='info'));else scene?.setRisks([]);
  refreshIcons();
}
function selectCargo(uid){const p=state.plan.placements.find(p=>p.uid===uid);if(!p)return;if(p.containerIndex!==state.activeContainer){stopSimulation();state.activeContainer=p.containerIndex;renderContainer();renderResults();}state.selected=uid;scene?.select(uid);setInspector('cargo');renderSelected();renderPlan();}
function renderSelected(){
  const p=state.plan.placements.find(p=>p.uid===state.selected),e=$('#selected-cargo');
  if(!p){e.className='selection-empty';e.innerHTML=`${icon('mouse-pointer-2')}<h3>点击一只箱子</h3><p>查看位置、重量和支撑参数，也可以在下方装箱单中编辑。</p>`;refreshIcons();return;}
  e.className='';
  const support=state.plan.placements.find(b=>b.uid===p.supportUid);
  const group=timberLayout().groups.find(g=>g.memberUids.includes(p.uid));
  const groupNote=group?`<div class="source-note"><strong>齐边箱组：${group.memberUids.map(uid=>esc(state.plan.placements.find(b=>b.uid===uid)?.displayId||uid)).join(' / ')}</strong><p>${esc(alignmentText(group,uid=>state.plan.placements.find(b=>b.uid===uid)?.displayId||uid))}。</p><p>${group.connectionPossible?`${esc(directionName[group.selectedFace]||group.selectedFace)}可安装一根竖向木板，分别钉接 ${group.memberUids.length} 箱。${blockingMode()==='timber-preview'?'本次按理想刚性连接试算。':'当前基线未计入连接作用。'}钉接强度待核。`:esc(group.issues.join('；')||'连续木板位置待调整。')}</p></div>`:'';
  e.innerHTML=`<div class="selected-heading"><span class="selected-badge" style="background:${p.color}">${esc(p.displayId||p.id)}</span><div><h3>${esc(p.name)}</h3><p>第 ${p.containerIndex+1} 柜 · 第 ${p.layer||1} 层</p></div></div><div class="detail-grid"><div><span>外包装尺寸</span><strong>${p.l} × ${p.w} × ${p.h}</strong></div><div><span>${p.weightAssumed?'估算毛重':'毛重'}</span><strong>${round(p.weight,2)} kg</strong></div><div><span>重心离箱底${p.cogAssumed?'（假设）':''}</span><strong>${round(p.h*p.cog,0)} mm</strong></div><div><span>摩擦系数${p.frictionAssumed?'（假设）':''}</span><strong>${p.friction}</strong></div><div><span>初始位置 X / Y / Z</span><strong>${round(p.x,0)} / ${round(p.y,0)} / ${round(p.z,0)}</strong></div><div><span>上方已承重量</span><strong>${round(p.topLoad||0,1)} kg</strong></div><div><span>上压能力</span><strong>${topLoadLabel(p)}</strong></div><div><span>底部支撑</span><strong>${support?`箱 ${esc(support.displayId||support.id)}`:'柜底'} · ${p.supportType==='skids'?'双滑木模板':'整底'}</strong></div></div>${p.weightFormula?`<p class="detail-note">原表重量公式：${esc(p.weightFormula)}${p.weightDensityKgM3?`（体积 × ${p.weightDensityKgM3} kg/m³）`:''}；源表 ${esc(p.sourceSheet||'')} 第 ${esc(p.sourceRow||'—')} 行。</p>`:''}${p.notes?`<div class="source-note"><strong>原箱单备注</strong><p>${esc(p.notes)}</p></div>`:''}${groupNote}<p class="detail-note">位置和尺寸单位均为 mm。X 从柜头向柜门，Y 竖直向上，Z 沿柜宽。未知承载不作压溃验算；水平重心暂按居中。</p><button class="btn primary fullwidth" data-edit="${esc(p.cargoId)}">${icon('pencil')}编辑包装参数</button>`;refreshIcons();
}
function setInspector(tab){$$('[data-inspector]').forEach(b=>b.classList.toggle('active',b.dataset.inspector===tab));$('#simulation-panel').classList.toggle('hidden',tab!=='simulation');$('#cargo-panel').classList.toggle('hidden',tab!=='cargo');}
function renderAll(){state.plan.warnings=cleanMigrationWarnings([...new Set([...(state.plan.warnings||[]),...state.importWarnings])]);renderStats();renderContainer();renderScenarios();renderInventory();renderSelected();renderResults();renderSimButton();renderWorkflow();save();refreshIcons();}
async function busy(title,description,fn){$('#busy-title').textContent=title;$('#busy-description').textContent=description;$('#busy-overlay').classList.remove('hidden');await sleepFrame();try{return await fn();}catch(e){console.error(e);toast(e.message||'操作未完成，请检查数据。',true);}finally{$('#busy-overlay').classList.add('hidden');}}
function replan({verify=true}={}){clearResults();state.plan=planCargo(state.cargo,state.container);state.activeContainer=0;state.selected=null;state.layer='all';renderAll();if(verify)queueMicrotask(runAutomatic);}
async function simulate(){
  if(workflowController)return;
  if(simulation&&state.simStatus==='running'){simulation.pause();state.simStatus='paused';$('#simulation-status').textContent='已暂停';renderSimButton();return;}
  if(simulation&&state.simStatus==='paused'){simulation.resume();state.simStatus='running';renderSimButton();return;}
  stopSimulation();const token=simToken;const index=state.activeContainer;state.results[index]=undefined;state.resultTab='dynamic';renderResults();scene?.reset();state.layer='all';$('#layer-select').value='all';scene?.setLayer('all');setInspector('simulation');setViewTab('3d');$('#simulation-status').textContent='正在准备物理模型';$('#simulate-button').disabled=true;
  try{
    const controller=await createSimulation({placements:activePlacements(),container:state.container,scenario:state.scenario,strength:state.strength,blockingMode:blockingMode(),
      onFrame(frame){if(token!==simToken)return;scene?.setTransforms(frame.transforms);$('#simulation-status').textContent=frame.time<.8?'重力静置':'运输工况运行中';$('#simulation-time').textContent=`${frame.time.toFixed(1)} / ${frame.duration.toFixed(1)} s`;$('#simulation-progress-bar').style.width=`${frame.progress*100}%`;renderMotion({metrics:frame.metrics});$('#model-tag').textContent=scene?`${blockingMode()==='timber-preview'?'齐边木板连接试算 · ':''}${SCENARIOS[state.scenario].name} · 实际计算轨迹`:'模拟计算中 · 当前显示初始平面图';},
      onComplete(result){if(token!==simToken)return;validateResult(result,activePlacements());state.simStatus='completed';state.results[index]={result,scenario:state.scenario,strength:state.strength,createdAt:new Date().toISOString()};$('#simulation-status').textContent='模拟完成';state.resultTab='dynamic';renderMotion(result);renderResults();renderSimButton();toast(`模拟完成：${result.metrics.filter(isMotionRisk).length} 箱超过观察阈值。`);},
      onError(error){if(token!==simToken)return;stopSimulation();renderResults();$('#simulation-status').textContent='模拟未完成';toast(`模拟中断：${error.message}`,true);}
    });
    if(token!==simToken){controller.dispose();return;}simulation=controller;state.simStatus='running';renderSimButton();simulation.start();
  }catch(error){if(token!==simToken)return;stopSimulation();renderResults();$('#simulation-status').textContent='模拟未完成';toast(error.message,true);}
}
function isMotionRisk(m){return m.tiltDeg>5||m.displacementMm>20||Math.max(m.dropMm||0,m.settlingDropMm||0)>30;}
function validateResult(result,placements){
  if(result?.complete!==true)throw new Error('物理计算未完成，已保留原方案。请减少箱数后重试。');
  const expected=new Set(placements.map(p=>p.uid)),seen=new Set();
  if(!Array.isArray(result.metrics)||result.metrics.length!==placements.length)throw new Error('模拟结果箱数不完整，未采用该结果。');
  for(const m of result.metrics){if(!expected.has(m.uid)||seen.has(m.uid)||!['tiltDeg','displacementMm','dropMm','settlingDropMm'].every(k=>typeof m[k]==='number'&&Number.isFinite(m[k])&&m[k]>=0))throw new Error('模拟结果包含无效指标，未采用该结果。');seen.add(m.uid);}
}

function setViewTab(tab){if(tab==='3d'&&sceneError)tab='plan';state.viewTab=tab;$$('[data-viewtab]').forEach(b=>b.classList.toggle('active',b.dataset.viewtab===tab));$('#scene-host').classList.toggle('hidden',tab!=='3d');$('#plan-host').classList.toggle('hidden',tab!=='plan');if(tab==='plan')renderPlan();else scene?.resize();}
function showModal(title,html){$('#modal-title').textContent=title;$('#modal-content').innerHTML=html;$('#modal').showModal();refreshIcons();}
function closeModal(){$('#modal').close();}
function inputField(label,name,value,type='text',extra=''){return `<label class="form-field">${label}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}/></label>`;}
function editCargo(id){const existing=state.cargo.find(c=>c.id===id);const nextNum=String(Math.max(0,...state.cargo.map(c=>parseInt(c.id,10)||0))+1).padStart(2,'0');const r=existing||{id:nextNum,name:'',l:1000,w:800,h:1000,weight:'',weightAssumed:true,qty:1,group:'未分组',rotatable:false,rotatableAssumed:true,stackable:true,maxTopLoad:null,topLoadAssumed:true,cog:.5,cogAssumed:true,friction:.3,frictionAssumed:true,supportType:'flat',supportAssumed:true,fragile:false};
  showModal(existing?'编辑包装参数':'添加货物',`<form id="cargo-form"><div class="form-grid">${inputField('箱号 / 产品编号','id',r.id,'text','required maxlength="24"')}${inputField('产品名称','name',r.name,'text','required maxlength="80"')}${inputField('包装长度（mm）','l',r.l,'number','required min="1" step="1"')}${inputField('包装宽度（mm）','w',r.w,'number','required min="1" step="1"')}${inputField('包装高度（mm）','h',r.h,'number','required min="1" step="1"')}${inputField('每箱毛重（kg）','weight',r.weight,'number','required min="0.000001" step="any"')}${inputField('数量','qty',r.qty,'number','required min="1" max="500" step="1"')}${inputField('关联分组','group',r.group,'text','maxlength="40"')}${inputField('重心高度 / 箱高（%）','cog',Math.round(r.cog*100),'number','required min="10" max="90" step="1"')}${inputField('接触摩擦系数','friction',r.friction,'number','required min="0.05" max="0.9" step="0.01"')}${inputField('允许上压重量（kg，未知留空）','maxTopLoad',r.maxTopLoad??'','number','min="0" step="any" placeholder="未设限值 · 承载待核"')}<label class="form-field">底部支撑<select name="supportType"><option value="flat" ${r.supportType==='flat'?'selected':''}>平底</option><option value="skids" ${r.supportType==='skids'?'selected':''}>双滑木模板（需核对跨度）</option></select></label><label class="form-check"><input name="rotatable" type="checkbox" ${r.rotatable?'checked':''}/>允许水平旋转 90°</label><label class="form-check"><input name="stackable" type="checkbox" ${r.stackable?'checked':''}/>允许上方堆放</label><label class="form-check"><input name="weightVerified" type="checkbox" ${r.weightAssumed?'':'checked'}/>毛重已实称或经厂家核实</label><label class="form-check"><input name="fragile" type="checkbox" ${r.fragile?'checked':''}/>易碎包装标记</label></div><p class="form-hint">上压重量留空表示承载待核，可按当前规则试叠；填 0 表示不允许增加上压。明确数值按硬限值执行。重量大小只影响叠放优先级。重心和摩擦需校准；修改后自动重新排柜并运行六项测试。</p><div id="form-error" class="form-error"></div><div class="modal-actions">${existing?'<button class="btn delete-btn" type="button" id="delete-cargo">删除此项</button>':''}<button class="btn" type="button" data-close>取消</button><button class="btn primary" type="submit">保存并自动验证</button></div></form>`);
  $('#cargo-form').onsubmit=async e=>{e.preventDefault();try{const f=new FormData(e.target);const rawTop=String(f.get('maxTopLoad')??'').trim();const row={...r,...Object.fromEntries(f),cog:Number(f.get('cog'))/100,rotatable:f.has('rotatable'),stackable:f.has('stackable'),fragile:f.has('fragile'),maxTopLoad:rawTop===''?null:Number(rawTop),topLoadAssumed:rawTop==='',weightAssumed:!f.has('weightVerified')};delete row.weightVerified;if(f.has('weightVerified')){row.weightSource='provided';delete row.weightFormula;delete row.weightDensityKgM3;}else if(Number(row.weight)!==r.weight){row.weightSource='user-estimate';delete row.weightFormula;delete row.weightDensityKgM3;}const rows=existing?state.cargo.map(c=>c.id===id?row:c):[...state.cargo,row];const normalized=normalizeCargo(rows);closeModal();await busy('更新包装与排柜','重新检查数量、支撑和柜内载重。',()=>{state.cargo=normalized;replan();});}catch(err){$('#form-error').textContent=err.message;}};
  if(existing)$('#delete-cargo').onclick=()=>{if(state.cargo.length===1){$('#form-error').textContent='请至少保留一种货物，或导入新的清单。';return;}state.cargo=state.cargo.filter(c=>c.id!==id);closeModal();replan();toast('已删除此项并重新排柜。');};
}
function showSettings(){const c=state.container;showModal('柜型计算尺寸',`<form id="settings-form"><div class="form-grid">${inputField('内长（mm）','l',c.l,'number','required min="1000" max="18000"')}${inputField('内宽（mm）','w',c.w,'number','required min="500" max="4000"')}${inputField('内高（mm）','h',c.h,'number','required min="500" max="4000"')}${inputField('允许载货重量（kg）','payload',c.payload,'number','required min="100" max="100000"')}</div><p class="form-hint">本项目固定预设：40HQ 11800 × 2300 × 2580；40GP 11800 × 2300 × 2280；20GP 5800 × 2300 × 2280 mm。载重上限为独立参数，须按实际柜体铭牌核对。本版按箱体在柜内的可容纳尺寸排布，尚未验证叉车路径及每箱穿过门洞的操作过程。</p><div id="form-error" class="form-error"></div><div class="modal-actions"><button class="btn" type="button" data-close>取消</button><button class="btn primary" type="submit">应用并自动验证</button></div></form>`);$('#settings-form').onsubmit=e=>{e.preventDefault();try{state.container=validateContainer({...Object.fromEntries(new FormData(e.target)),key:'custom',label:'自定义柜型'});closeModal();replan();}catch(err){$('#form-error').textContent=err.message;}};}
function showMethod(){showModal('使用说明与模型范围',`<div class="method-content"><h3>从装箱单到运输复核</h3><p>导入 Excel / CSV，或在表格添加包装。系统把整份清单展开成独立箱号，按实际外包装尺寸、重量和堆叠限制排柜。点击模型可以查看每箱参数。</p><h3>排柜规则</h3><p>在保证完整装入与空间利用率的前提下，高大单箱与已成立的高大叠箱组合优先安排在远离柜门的深处，组合按整体高度和实际占地参与排序；两侧联合配宽并尽量由高到低，可合并的空余集中到门端。同排真实余缝可以穿插填充。组合跨过旁侧箱子的端部时，检查其整个长度范围内的实际余宽；允许同高箱交换先后，让后续箱位连续衔接。高大识别阈值为暂定搜索参数，详见每柜装入顺序；箱组现场仍按下到上逐箱装入，未验证叉车路径或操作净空。允许在整份清单内跨柜分配；只允许水平旋转。先检查空间、限高和载重。优先同箱规叠放；异规格至少一条对应边接近且一端齐平；整组多层向柜壁或实际有邻箱接触的一侧齐平，尺寸差留在另一侧，不采用居中叠放；依靠侧每一层都须有实际接触，仅邻箱碰到下层不能算整组有依靠。尺寸匹配与侧面共面分别检查，即使宽度不同，长度接近的箱组也可沿共同的长侧面齐平；相近边暂按差异不超过较长边的 10% 试排，各方向外伸单独按上箱尺寸的 10% 上限检查。重量按上轻下重或同重排序，属于偏好。组合紧凑搜索优先保留已配成的叠箱组，其他低位策略作为对照；支撑仅认可单个下箱，不认可跨多个箱子的桥接。未知上压限值允许参与试排并标记承载待核；明确上压数值按整个支撑链累计检查。</p><h3>模拟如何计算</h3><p>使用 Rapier 刚体动力学，固定步长 1/120 秒；先静置 0.8 秒，再施加工况 6 秒。急刹前向 0.8g，加速后向和转弯侧向 0.5g 为基准幅值；脉冲时长是演示设定。海运采用示意性水平与竖向加速度，不是实测海况或完整船舶六自由度模拟。</p><h3>如何理解结果</h3><p>力学筛查按未绑扎条件给出风险；动态模拟记录箱体实际计算轨迹。本版把 20 mm 水平位移和 5° 倾角作为观察阈值，便于定位问题，并以 30 mm 下落量定位失支撑；这些是模型观察阈值，不是运输验收标准。点击自动排柜后，系统按 100% 基准幅值检查每柜的静置、急刹、起步、左右转弯与海运摇摆。失败后尝试其他排法，找到六项全部完成且通过的布局才生成模型验证排柜方案；先淘汰排放复核不合格的候选，其运输测试保持未运行。搜索仍未通过时，优先保留已装齐且排放合格的草案，再比较柜数与运动风险；可以在候选对照中切换各排法及对应测试记录。候选保留至本次页面关闭或重新计算。取消、超时、漏箱或参数变更都会阻止最终输出。若基线均未通过，且选中的完整草案排放合格，自动补跑同箱位的齐边木板连接试算。一根连续竖向木板分别钉在组内每只箱子上，先按实际依靠侧齐边，再检查其他共同面能否安装连接板；不为放板把箱子移离靠墙侧。缺少真实板位时先重排，该候选不进入自动运输试算。试算暂按理想刚性连接，保留各箱实际重量并检查整组滑动与倾覆；木板变形、钉接松脱和箱板强度尚未验证，试算不解锁最终方案。不会给出运输安全概率或认证结论。</p><h3>当前建模范围</h3><ul>${PHYSICS_INFO.notes.map(n=>`<li>${esc(n)}</li>`).join('')}<li>双滑木采用默认模板，实际支撑跨度需要现场测量。水平重心按居中。</li><li>未验证装柜路径、门洞通过性、工人操作空间和车辆轴荷。</li></ul><h3>数据与保存</h3><p>你的清单和项目在当前浏览器本机保存，不会上传到共享数据库。更换电脑或浏览器前，请导出项目 JSON 文件；导入可恢复清单和经验证的布局。全项结果和失败原因可另存 HTML 报告。项目文件恢复后须重新运行全项验证，不沿用旧的通过状态。</p><h3>技术依据</h3><p><a href="https://www.imo.org/en/ourwork/safety/pages/ctu-code.aspx" target="_blank" rel="noopener">IMO / ILO / UNECE CTU Code</a> · <a href="https://rapier.rs/docs/" target="_blank" rel="noopener">Rapier 官方说明</a></p></div>`);}
function importDialog(){showModal('导入装箱单',`<div class="import-drop">${icon('file-spreadsheet')}<h3>选择 Excel、CSV 或项目文件</h3><p>至少包含箱号、名称、长、宽、高、毛重和数量。<br/>尺寸单位为 mm，重量单位为 kg。</p><button class="btn primary" id="choose-file">${icon('upload')}选择文件并自动验证</button></div><p class="form-hint">导入会替换当前项目。建议先导出当前项目文件。缺少重量会停止导入；缺少上压数值时允许按当前叠放规则试排，并标记承载待核；明确禁止叠放或上压为 0 的箱子仍不可上压。原表估算重量、重心和摩擦的假设会明确列出。</p><div class="modal-actions"><button class="btn" id="download-import-template">下载 Excel 模板</button><button class="btn" data-close>取消</button></div>`);$('#choose-file').onclick=()=>$('#file-input').click();$('#download-import-template').onclick=downloadTemplate;}
function importAndPlanInWorker(file,currentContainer){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./import-worker.js',import.meta.url),{type:'module'});
    let settled=false;
    const finish=(fn,value)=>{if(settled)return;settled=true;worker.terminate();fn(value);};
    worker.onmessage=event=>event.data?.ok
      ? finish(resolve,event.data)
      : finish(reject,new Error(event.data?.error||'装箱单读取失败。'));
    worker.onerror=event=>finish(reject,new Error(event.message||'后台读取装箱单失败，请检查文件格式后重试。'));
    worker.postMessage({file,currentContainer});
  });
}
async function handleFile(file){
  if(!file||workflowController)return;
  let importedOk=false;
  closeModal();
  await busy('读取装箱单','正在后台线程检查工作表、尺寸、毛重、数量并生成初始排柜；页面仍可响应。',async()=>{
    if(file.size>10*1024*1024)throw new Error('文件大于 10 MB，请使用精简的装箱清单。');
    const imported=await importAndPlanInWorker(file,state.container);
    clearResults();
    state.cargo=imported.cargo;
    state.container=imported.container;
    state.plan=imported.plan;
    state.importWarnings=imported.warnings;
    state.projectName=imported.projectName;
    state.sample=false;
    state.activeContainer=0;
    state.selected=null;
    state.layer='all';
    if(imported.scenario&&Object.hasOwn(SCENARIOS,imported.scenario))state.scenario=SCENARIOS[imported.scenario]?.aliasOf||imported.scenario;
    if(Number.isFinite(imported.strength))state.strength=imported.strength;
    renderAll();
    importedOk=true;
    if(imported.warnings.length)toast(`已导入 ${totals(state.cargo).pieces} 箱；${imported.warnings.length} 项参数假设已保留在报告中，将按当前输入自动验证。`,true);
  });
  $('#file-input').value='';
  if(importedOk)await runAutomatic();
}

function reportData(planOnly=false){return {suite:state.suite,projectName:state.projectName,cargo:state.cargo,container:state.container,plan:state.plan,scenario:state.scenario,strength:state.strength,results:state.results,importWarnings:state.importWarnings,assessments:Array.from({length:state.plan.containerCount},(_,i)=>({containerIndex:i,...assessment(i)})),image:planOnly?null:scene?.capture(),planOnly};}
function safeFilename(s){return String(s).replace(/[\\/:*?"<>|\s]+/g,'_').slice(0,70);}
function exportAction(type){$('#export-menu').classList.add('hidden');const name=safeFilename(state.projectName);if(type==='template'){downloadTemplate();return;}if(type==='project'){downloadBlob(`${name}_装柜项目.json`,new Blob([JSON.stringify({version:1,packingRules:STACKING_RULES,loadingRules:LOADING_ORDER_RULES,packingQualityRules:PACKING_QUALITY_RULES,projectName:state.projectName,sample:state.sample,cargo:state.cargo,container:state.container,plan:state.plan,scenario:state.scenario,strength:state.strength,importWarnings:state.importWarnings},null,2)],{type:'application/json'}));toast('已导出项目，可重新导入恢复布局和工况。');return;}if(type==='plan'&&!releaseStatus().ready){toast('当前方案尚未完成全部基准测试，不能输出最终排柜方案。',true);return;}const html=buildReportHTML(reportData(type==='plan'));if(type==='plan'){const blob=new Blob([html],{type:'text/html'}),url=URL.createObjectURL(blob),win=window.open(url,'_blank');if(win)win.opener=null;if(!win)downloadBlob(`${name}_模型验证排柜方案.html`,blob);setTimeout(()=>URL.revokeObjectURL(url),120000);toast('已输出模型验证排柜方案，含分层图、箱位清单和全部工况记录，可打印或另存 PDF。');}else{downloadBlob(`${name}_稳定性复核报告.html`,new Blob([html],{type:'text/html'}));toast('已导出报告，含全项验证状态、失败原因、参数假设与逐箱记录。');}}

// Delegate dynamic controls once, including dialog actions.
document.addEventListener('click',async e=>{
  const candidate=e.target.closest('[data-candidate]');if(candidate){chooseCandidate(candidate.dataset.candidate);return;}
  const suiteCase=e.target.closest('[data-suite-scenario]');if(suiteCase){reviewSuiteScenario(suiteCase.dataset.suiteScenario);return;}
  if(e.target.closest('[data-review-failures]')){const failed=state.suite?.cases?.find(c=>c.status==='failed'&&c.result);if(failed)reviewSuiteScenario(failed.scenario);else $('#inventory-section').scrollIntoView({behavior:'smooth'});return;}
  if(workflowController&&e.target.closest('[data-edit],#import-button,#demo-button,#settings-button,#add-cargo,[data-scenario]'))return;
  const edit=e.target.closest('[data-edit]');if(edit){editCargo(edit.dataset.edit);return;}
  const close=e.target.closest('[data-close]');if(close){closeModal();return;}
  const c=e.target.closest('[data-container]');if(c){stopSimulation();state.activeContainer=Number(c.dataset.container);state.selected=null;renderContainer();renderSelected();renderResults();return;}
  const s=e.target.closest('[data-scenario]');if(s){stopSimulation();state.scenario=s.dataset.scenario;syncScenarioRecords();scene?.reset();renderScenarios();renderResults();renderMotion();save();return;}
  const i=e.target.closest('[data-inspector]');if(i){setInspector(i.dataset.inspector);return;}
  const vt=e.target.closest('[data-viewtab]');if(vt){setViewTab(vt.dataset.viewtab);return;}
  const camera=e.target.closest('[data-camera]');if(camera){setViewTab('3d');scene?.setView(camera.dataset.camera);$$('[data-camera]').forEach(b=>b.classList.toggle('active',b===camera));return;}
  const r=e.target.closest('[data-result]');if(r){state.resultTab=r.dataset.result;renderResults();return;}
  const uid=e.target.closest('[data-risk-uid],[data-uid]');if(uid){selectCargo(uid.dataset.riskUid||uid.dataset.uid);$('#workspace-section').scrollIntoView({behavior:'smooth',block:'start'});return;}
  const ex=e.target.closest('[data-export]');if(ex){try{exportAction(ex.dataset.export);}catch(error){toast(error.message,true);}return;}
  const nav=e.target.closest('[data-nav]');if(nav){$$('[data-nav]').forEach(b=>b.classList.toggle('active',b===nav));$(`#${{workspace:'workspace',inventory:'inventory',report:'results'}[nav.dataset.nav]}-section`).scrollIntoView({behavior:'smooth',block:'start'});return;}
  if(!e.target.closest('.dropdown'))$('#export-menu').classList.add('hidden');
});
$('#pack-button').onclick=runAutomatic;$('#optimize-button').onclick=runAutomatic;
$('#simulate-button').onclick=simulate;
$('#workflow-cancel').onclick=()=>{workflowController?.abort();if(state.workflowProgress)state.workflowProgress.message='正在停止计算；未完成的验证不会生成最终方案。';renderWorkflow();};
$('#final-plan-button').onclick=()=>{try{exportAction('plan');}catch(error){toast(error.message,true);}};
$('#manual-details').ontoggle=()=>scene?.resize();
$('#reset-simulation').onclick=()=>{stopSimulation();scene?.reset();renderResults();renderMotion();$('#model-tag').textContent=planLabel();$('#simulation-status').textContent='已恢复初始位置';$('#simulation-time').textContent='0.0 s';$('#simulation-progress-bar').style.width='0%';};
$('#strength').oninput=e=>{$('#strength-label').textContent=`${e.target.value}%`;};$('#strength').onchange=e=>{stopSimulation();state.strength=Number(e.target.value)/100;syncScenarioRecords();scene?.reset();renderResults();renderMotion();save();};
$('#container-type').onchange=e=>{if(e.target.value==='custom'){showSettings();return;}state.container={...CONTAINERS[e.target.value]};replan();};
$('#layer-select').onchange=e=>{state.layer=e.target.value==='all'?'all':Number(e.target.value);scene?.setLayer(state.layer);renderPlan();};
$('#label-toggle').onchange=e=>scene?.setLabels(e.target.checked);
$('#view-reset').onclick=()=>{scene?.setView('iso');$$('[data-camera]').forEach(b=>b.classList.toggle('active',b.dataset.camera==='iso'));};
$('#import-button').onclick=importDialog;$('#file-input').onchange=e=>handleFile(e.target.files[0]);
$('#template-button').onclick=downloadTemplate;$('#add-cargo').onclick=()=>editCargo();$('#settings-button').onclick=showSettings;$('#method-button').onclick=showMethod;
$('#export-button').onclick=()=>$('#export-menu').classList.toggle('hidden');$('#report-button').onclick=()=>exportAction('report');$('#modal-close').onclick=closeModal;
$('#modal').addEventListener('click',e=>{if(e.target===$('#modal')){const r=$('#modal').getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeModal();}});
$('#project-name-button').onclick=()=>{showModal('项目名称',`<form id="name-form">${inputField('名称','name',state.projectName,'text','required maxlength="70"')}<div class="modal-actions"><button class="btn" type="button" data-close>取消</button><button class="btn primary" type="submit">保存</button></div></form>`);$('#name-form').onsubmit=e=>{e.preventDefault();state.projectName=new FormData(e.target).get('name').trim()||'我的装柜项目';renderStats();save();closeModal();refreshIcons();};};
$('#demo-button').onclick=()=>showModal('选择体验项目',`<div class="method-content"><p>体验项目会替换当前页面的清单。已有项目可以先导出 JSON 保存。</p><div class="form-grid"><button class="btn" id="retail-demo">${icon('boxes')}零售展柜 · 多箱排柜</button><button class="btn" id="stability-demo">${icon('flask-conical')}细高箱与低摩擦对照</button><button class="btn primary" id="workflow-demo">${icon('clipboard-check')}单箱通过 · 流程演示</button></div><p>失稳对照包含细高箱、宽底箱和低摩擦箱。流程演示采用单只宽底低重心箱，摩擦系数假设为 0.90，用于体验全项通过后的输出；这些均不是实际订单。</p></div>`);
$('#modal-content').addEventListener('click',e=>{if(e.target.closest('#workflow-demo')){closeModal();clearResults();state.importWarnings=[];state.cargo=normalizeCargo([{id:'P1',name:'宽底箱 · 流程验证示例',l:1400,w:1200,h:500,weight:250,qty:1,group:'通过流程示例',rotatable:true,stackable:false,maxTopLoad:0,cog:.3,friction:.9,supportType:'flat',fragile:false}]);state.container={...CONTAINERS['20gp']};state.projectName='单箱全项验证示例';state.sample=true;state.scenario='brake';state.strength=1;replan();return;}if(e.target.closest('#retail-demo')){closeModal();clearResults();state.importWarnings=[];state.cargo=sampleCargo();state.container={...CONTAINERS['40hq']};state.projectName='零售展柜示例';state.sample=true;replan();}if(e.target.closest('#stability-demo')){closeModal();clearResults();const demo=stabilityDemo();state.importWarnings=[];state.cargo=demo.cargo;state.plan=demo;state.container={...CONTAINERS['20gp']};state.projectName='稳定性对照示例';state.sample=true;state.scenario='turnLeft';state.strength=1;state.activeContainer=0;state.selected=null;setInspector('simulation');renderAll();queueMicrotask(runAutomatic);if(!saveFailed)toast('已载入对照案例，系统将自动验证当前排法并尝试重排。');}});
window.addEventListener('beforeunload',()=>{save();workflowController?.abort();simulation?.dispose();scene?.dispose();});

let displayNote='';
try{scene=createScene($('#scene-host'),{onSelect:selectCargo});}catch(error){
  console.warn('WebGL 场景不可用，尝试兼容三维视图。',error);$('#scene-host').replaceChildren();
  try{scene=createFallbackScene($('#scene-host'),{onSelect:selectCargo});displayNote='已启用兼容三维视图，物理计算功能保持可用。';}
  catch(fallbackError){console.error(fallbackError);sceneError=true;scene=null;displayNote='当前浏览器无法创建三维视图，已切换分层平面图；仍可运行计算。';setViewTab('plan');}
}
$('#scene-loading').classList.add('hidden');
renderAll();if(!saveFailed){if(recoveryNote)toast(recoveryNote,true);else if(displayNote)toast(displayNote);}
