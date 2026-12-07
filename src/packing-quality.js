import { STACKING_RULES, stackSupportGeometry } from './stacking.js';
import { getStackAlignment } from './alignment.js';
import { buildTimberBlocking } from './timber.js';
import { getLoadingOrder } from './loading-order.js';

/** Practical geometric acceptance, separate from transport strength/dynamics. */
export const PACKING_QUALITY_RULES = Object.freeze({
  version: 'compact-nose-door-pockets-v3-four-side-adjacency',
  boardAllowanceMm: STACKING_RULES.sideBoardThicknessMm,
  description: '箱位从柜内深处连续向门端推进；在柜数、利用率和紧凑度不下降的前提下，最大化每箱前后左右四面与其他货物或柜壁的实际接触；无法四面贴靠的箱子优先靠柜底深处一侧，少量不可避免的开放侧集中留在柜门端。叠箱须逐层有实际依靠，并有真实连续木板安装位置。',
  notes: Object.freeze([
    '只把经过实际几何复核、可向柜内深处压紧的间隙列为错误；形状造成且不能这样消除的局部余位不据此判错。',
    '只有实际木板位置需要的间隙才保留；小于或等于 25 mm 的可移动余量也须压紧，不能统一当作木板预留。尾部剩余柜长不算错误。',
    '逐箱组检查同一纵向通道内的实际前端空隙；相邻依靠关系允许时整组向柜底靠紧，不能只检查横贯整柜宽度的大空段。',
    '在装入量、柜数和有效占用长度不变的可行方案间，比较真实落地箱体的面积与纵向位置，尽量将形状造成的余隙留到门端；此项是排放偏好，不是运输安全评分。',
    '压紧时保持各箱尺寸、旋转、所属柜、承托关系和大高箱顺序，并重新检查逐层侧面依靠及实际木板位置。',
    '压紧保留每层已有侧面接触覆盖和重心高度处接触证据，不把原有宽面接触缩成极窄擦边；这是保留现有几何依靠，不是新增经过认证的最小接触宽度。',
    '在保持柜数、装入量、有效占用长度和叠放/木板约束的候选间，逐箱最大化前后左右四个水平侧面与其他箱体或柜壁的实际接触；柜门开口不算墙。两端都可贴靠的箱优先形成双端接触；不能双端接触时，深处一端必须优先靠箱或深端壁，避免中段箱两头留空；左右侧接触也尽量最大化。',
    '直线箱体平移可行不等于已验证叉车路径、门洞通过性、人工装配空间或运输固定强度。',
  ]),
});

const EPS = STACKING_RULES.toleranceMm;
const ALLOWANCE = PACKING_QUALITY_RULES.boardAllowanceMm;
const finite = n => typeof n === 'number' && Number.isFinite(n);
const validContainer = c => c && ['l','w','h'].every(k => finite(c[k]) && c[k] > 0);
const validPlacement = p => p && p.uid && ['x','y','z','l','w','h','weight'].every(k => finite(p[k])) && ['l','w','h','weight'].every(k => p[k] > 0);
const cab = p => Number(p.containerIndex) || 0;
const compareUid = (a,b) => String(a).localeCompare(String(b),'en',{numeric:true});
const rounded = n => Math.round(n * 1e6) / 1e6;
const overlap1 = (a,al,b,bl) => Math.min(a+al,b+bl)-Math.max(a,b) > EPS;
const overlap3 = (a,b) => overlap1(a.x,a.l,b.x,b.l) && overlap1(a.y,a.h,b.y,b.h) && overlap1(a.z,a.w,b.z,b.w);
const memberKey = uids => [...uids].sort(compareUid).join('|');

function projection(rows) {
  const spans=rows.map(p=>[p.x,p.x+p.l]).sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  const merged=[];
  for(const [a,b] of spans){
    if(!merged.length || a>merged.at(-1)[1]+EPS)merged.push([a,b]);
    else merged.at(-1)[1]=Math.max(merged.at(-1)[1],b);
  }
  const leadingGapMm=merged.length?Math.max(0,merged[0][0]):0;
  const gaps=merged.slice(1).map((s,i)=>({startMm:merged[i][1],endMm:s[0],lengthMm:rounded(s[0]-merged[i][1])}));
  return {merged,leadingGapMm,interiorGaps:gaps.filter(g=>g.lengthMm>ALLOWANCE+EPS),
    occupiedLengthMm:merged.length?merged.at(-1)[1]:0,
    continuousLoadedLengthMm:merged.reduce((sum,[a,b])=>sum+b-a,0)};
}

function context(placements,container){
  if(!validContainer(container) || !Array.isArray(placements) || placements.some(p=>!validPlacement(p)) || new Set(placements.map(p=>p.uid)).size!==placements.length)return null;
  const order=getLoadingOrder(placements,container),timber=buildTimberBlocking(placements,container);
  const byUid=new Map(placements.map(p=>[p.uid,p]));
  const units=order.containers.flatMap(c=>c.units.map(u=>({...u,containerIndex:c.containerIndex,
    members:u.memberUids.map(uid=>byUid.get(uid)),x:u.xStartMm,z:u.zStartMm,l:u.xEndMm-u.xStartMm,w:u.zEndMm-u.zStartMm})));
  const unitByMember=new Map(units.flatMap(u=>u.memberUids.map(uid=>[uid,u])));
  const parents=new Map();
  for(const p of placements.filter(p=>p.y>EPS)){
    const matches=placements.filter(q=>q.uid!==p.uid&&cab(q)===cab(p)&&stackSupportGeometry(p,q).valid);
    if(matches.length===1)parents.set(p.uid,matches[0].uid);
  }
  return {placements,container,order,timber,byUid,units,unitByMember,parents};
}

function candidateSets(ctx,containerIndex){
  const units=ctx.units.filter(u=>u.containerIndex===containerIndex),rows=ctx.placements.filter(p=>cab(p)===containerIndex);
  const sets=new Map();
  const add=members=>{const ids=[...new Set(members)].sort((a,b)=>ctx.byUid.get(a).y-ctx.byUid.get(b).y||compareUid(a,b));if(ids.length)sets.set(memberKey(ids),ids);};
  for(const u of units)add(u.memberUids);
  // A dependent neighbor may have to move with its supported stack. Only
  // actual contacts on the selected complete support face create this graph.
  const edges=new Map(units.map(u=>[u.unitId,new Set()]));
  for(const g of ctx.timber.groups.filter(g=>g.containerIndex===containerIndex)){
    if(!g.alignment.fullySupported || g.alignment.source==='wall')continue;
    const owner=ctx.unitByMember.get(g.memberUids[0]);
    for(const uid of g.alignment.supportingUids){
      const peer=ctx.unitByMember.get(uid);
      if(peer&&owner&&peer.unitId!==owner.unitId){edges.get(owner.unitId)?.add(peer.unitId);edges.get(peer.unitId)?.add(owner.unitId);}
    }
  }
  const seen=new Set(),byId=new Map(units.map(u=>[u.unitId,u]));
  for(const u of units){
    if(seen.has(u.unitId))continue;
    const queue=[u.unitId];seen.add(u.unitId);
    for(let i=0;i<queue.length;i++)for(const id of edges.get(queue[i])||[])if(!seen.has(id)){seen.add(id);queue.push(id);}
    if(queue.length>1)add(queue.flatMap(id=>byId.get(id).memberUids));
  }
  const supportEdges=new Map(units.map(u=>[u.unitId,new Set()]));
  for(const g of ctx.timber.groups.filter(g=>g.containerIndex===containerIndex)){
    const owner=ctx.unitByMember.get(g.memberUids[0]);
    if(!owner)continue;
    for(const face of g.alignment.supports.filter(s=>s.fullySupported))for(const contact of face.memberContacts)for(const neighbor of contact.neighbors){
      const peer=ctx.unitByMember.get(neighbor.uid);
      if(peer&&peer.unitId!==owner.unitId){supportEdges.get(owner.unitId).add(peer.unitId);supportEdges.get(peer.unitId).add(owner.unitId);}
    }
  }
  const supportSeen=new Set();
  for(const u of units){
    if(supportSeen.has(u.unitId))continue;
    const queue=[u.unitId];supportSeen.add(u.unitId);
    for(let i=0;i<queue.length;i++)for(const id of supportEdges.get(queue[i])||[])if(!supportSeen.has(id)){supportSeen.add(id);queue.push(id);}
    if(queue.length>1)add(queue.flatMap(id=>byId.get(id).memberUids));
  }
  // Alternate actual contact faces can connect a movable corridor even when
  // the preferred support face happens to be a wall or another neighbor. Keep
  // both this full-contact graph and the smaller preferred-face components.
  const allEdges=new Map(units.map(u=>[u.unitId,new Set()]));
  for(let i=0;i<units.length;i++)for(let j=0;j<i;j++){
    const a=units[i],b=units[j];
    if(!a.members.some(p=>b.members.some(q=>{
      if(!overlap1(p.y,p.h,q.y,q.h))return false;
      return (overlap1(p.z,p.w,q.z,q.w)&&(Math.abs(p.x+p.l-q.x)<=EPS||Math.abs(q.x+q.l-p.x)<=EPS))
        ||(overlap1(p.x,p.l,q.x,q.l)&&(Math.abs(p.z+p.w-q.z)<=EPS||Math.abs(q.z+q.w-p.z)<=EPS));
    })))continue;
    allEdges.get(a.unitId).add(b.unitId);allEdges.get(b.unitId).add(a.unitId);
  }
  const allSeen=new Set();
  for(const u of units){
    if(allSeen.has(u.unitId))continue;
    const queue=[u.unitId];allSeen.add(u.unitId);
    for(let i=0;i<queue.length;i++)for(const id of allEdges.get(queue[i])||[])if(!allSeen.has(id)){allSeen.add(id);queue.push(id);}
    if(queue.length>1)add(queue.flatMap(id=>byId.get(id).memberUids));
  }
  const gaps=projection(rows);
  if(gaps.leadingGapMm>EPS)add(rows.map(p=>p.uid));
  for(const gap of gaps.interiorGaps)add(units.filter(u=>u.x>=gap.endMm-EPS).flatMap(u=>u.memberUids));
  return [...sets.values()];
}

/** Maximum continuous straight movement of these boxes toward x=0, using
 * actual 3D volumes. Final board locations are independently rebuilt below. */
function straightClearance(moving,stationary){
  let delta=Math.min(...moving.map(p=>p.x));
  for(const p of moving)for(const q of stationary){
    if(!overlap1(p.y,p.h,q.y,q.h)||!overlap1(p.z,p.w,q.z,q.w))continue;
    if(overlap1(p.x,p.l,q.x,q.l))return 0;
    if(q.x+q.l<=p.x+EPS)delta=Math.min(delta,p.x-q.x-q.l);
  }
  return Math.max(0,delta);
}

function candidatePreserves(ctx,next,movedIds){
  const rows=next.filter(p=>cab(p)===cab(ctx.byUid.get([...movedIds][0])));
  for(let i=0;i<rows.length;i++){
    const p=rows[i];
    if(p.x<-EPS||p.y<-EPS||p.z<-EPS||p.x+p.l>ctx.container.l+EPS||p.y+p.h>ctx.container.h+EPS||p.z+p.w>ctx.container.w+EPS)return false;
    for(let j=0;j<i;j++)if(overlap3(p,rows[j]))return false;
    if(p.y>EPS){
      const parents=rows.filter(q=>q.uid!==p.uid&&stackSupportGeometry(p,q).valid);
      if(parents.length!==1||parents[0].uid!==ctx.parents.get(p.uid))return false;
    }
  }
  const originalOrderIssues=new Set(ctx.order.violations.map(v=>memberKey(v.memberUids)));
  if(getLoadingOrder(rows,ctx.container).violations.some(v=>!originalOrderIssues.has(memberKey(v.memberUids))))return false;
  const byUid=new Map(next.map(p=>[p.uid,p]));
  const localGroups=ctx.timber.groups.filter(g=>g.containerIndex===cab(rows[0]));
  for(const g of localGroups){
    const moved=g.memberUids.some(uid=>movedIds.has(uid));
    if(!moved&&!g.alignment.fullySupported)continue;
    const alignment=getStackAlignment(g.memberUids.map(uid=>byUid.get(uid)),rows,ctx.container);
    if(!alignment.fullySupported)return false;
    const previous=g.alignment.supports.find(s=>s.face===g.alignment.selectedFace);
    // Keep the existing side-support evidence. A move which replaces a broad
    // real contact by an epsilon sliver is not an acceptable compaction proof.
    // This preserves measured contact; it does not invent a certified minimum.
    if(previous&&!alignment.supports.some(s=>s.fullySupported&&s.memberContacts.every(c=>{
      const old=previous.memberContacts.find(q=>q.uid===c.uid);
      return !old||(c.coverageRatio+1e-8>=old.coverageRatio&&(!old.atCg||c.atCg));
    })))return false;
  }
  const timber=buildTimberBlocking(rows,ctx.container),nextGroups=new Map(timber.groups.map(g=>[memberKey(g.memberUids),g]));
  for(const g of localGroups){
    if((g.connectionPossible||g.memberUids.some(uid=>movedIds.has(uid)))&&!nextGroups.get(memberKey(g.memberUids))?.connectionPossible)return false;
  }
  return true;
}

function compactionCandidates(ctx){
  const candidates=[];
  for(const containerOrder of ctx.order.containers){
    const containerIndex=containerOrder.containerIndex,rows=ctx.placements.filter(p=>cab(p)===containerIndex),before=projection(rows);
    const gaps=[...(before.leadingGapMm>EPS?[{startMm:0,endMm:before.leadingGapMm,lengthMm:before.leadingGapMm}]:[]),...before.interiorGaps];
    for(const memberUids of candidateSets(ctx,containerIndex)){
      const ids=new Set(memberUids),moving=rows.filter(p=>ids.has(p.uid)),stationary=rows.filter(p=>!ids.has(p.uid));
      const maxDelta=straightClearance(moving,stationary);
      if(maxDelta<=EPS)continue;
      const events=[maxDelta,...gaps.map(g=>g.lengthMm)];
      // The end of the unobstructed corridor is not always a valid side
      // support position. Include actual neighbor/contact and board-width
      // boundaries so a supported group can stop earlier inside that corridor.
      // These are exact geometry events, not a millimetre sampling loop.
      const realBoards=ctx.timber.strips.filter(b=>b.containerIndex===containerIndex&&!b.memberUids.some(uid=>ids.has(uid)));
      for(const p of moving)for(const q of [...stationary,...realBoards]){
        if(!overlap1(p.y,p.h,q.y,q.h))continue;
        const sideTouch=Math.abs(p.z+p.w-q.z)<=EPS||Math.abs(q.z+q.w-p.z)<=EPS;
        const boardAdjacent=Math.abs(p.z+p.w-q.z)<=ALLOWANCE+EPS||Math.abs(q.z+q.w-p.z)<=ALLOWANCE+EPS;
        const sideOverlap=overlap1(p.z,p.w,q.z,q.w);
        if(!boardAdjacent&&!sideOverlap)continue;
        events.push(p.x-q.x,p.x+p.l-q.x-q.l,p.x-q.x-q.l);
        if(sideTouch){
          const contact=Math.max(0,Math.min(p.x+p.l,q.x+q.l)-Math.max(p.x,q.x));
          if(contact>EPS)events.push(p.x+p.l-q.x-contact);
        }
      }
      for(const u of ctx.units.filter(u=>u.containerIndex===containerIndex&&u.memberUids.some(uid=>ids.has(uid)))){
        if(u.priority!==0)events.push(u.x-containerOrder.frontierMm);
        // A whole side gap can start/end within a main box's span, without
        // demanding the nonpriority unit pass the main frontier.
        for(const m of ctx.units.filter(m=>m.containerIndex===containerIndex&&m.priority===0&&!m.memberUids.some(uid=>ids.has(uid)))){
          events.push(u.x-m.x,u.x-(m.x+m.l-u.l));
        }
      }
      const deltas=[...new Set(events.flatMap(d=>[d,d-ALLOWANCE,d-2*ALLOWANCE,d-STACKING_RULES.sideBoardWidthMm]).map(rounded))]
        .filter(d=>d>EPS&&d<=maxDelta+EPS).sort((a,b)=>b-a);
      for(const deltaXmm of deltas){
        const next=ctx.placements.map(p=>ids.has(p.uid)?{...p,x:rounded(p.x-deltaXmm)}:p);
        if(!candidatePreserves(ctx,next,ids))continue;
        const after=projection(next.filter(p=>cab(p)===containerIndex));
        const fromStartMm=Math.min(...moving.map(p=>p.x));
        candidates.push({containerIndex,memberUids:[...memberUids],deltaXmm,fromStartMm,toStartMm:rounded(fromStartMm-deltaXmm),
          occupiedLengthReductionMm:rounded(before.occupiedLengthMm-after.occupiedLengthMm),placements:next});
        break;
      }
    }
  }
  return candidates.sort((a,b)=>b.occupiedLengthReductionMm-a.occupiedLengthReductionMm||b.deltaXmm*b.memberUids.length-a.deltaXmm*a.memberUids.length||a.containerIndex-b.containerIndex||a.fromStartMm-b.fromStartMm||memberKey(a.memberUids).localeCompare(memberKey(b.memberUids)));
}

/** Each candidate is a complete new placements array. deltaXmm is positive
 * and is SUBTRACTED from x for memberUids. Recompute after applying one. */
export function getCompactionCandidates(placements,container){
  const ctx=context(placements,container);
  return ctx?compactionCandidates(ctx):[];
}

/** Floor-area moments are an exact geometric preference for putting spare
 * space toward the doors. With the same ground boxes and occupied length,
 * minimizing cargo's nose moment is equivalent to moving the void centroid
 * doorward. Upper boxes are not counted twice and a group's bounding rectangle
 * is never substituted for its actual floor footprint. */
export function getLongitudinalSpaceMetrics(placements,container){
  const indices=[...new Set(placements.map(cab))].sort((a,b)=>a-b);
  const containers=indices.map(containerIndex=>{
    const rows=placements.filter(p=>cab(p)===containerIndex),floor=rows.filter(p=>p.y<=EPS);
    const occupiedLengthMm=Math.max(0,...rows.map(p=>p.x+p.l));
    const floorOccupiedAreaMm2=floor.reduce((sum,p)=>sum+p.l*p.w,0);
    const floorNoseMomentMm3=floor.reduce((sum,p)=>sum+p.l*p.w*(p.x+p.l/2),0);
    const floorInteriorVoidAreaMm2=Math.max(0,container.w*occupiedLengthMm-floorOccupiedAreaMm2);
    const floorInteriorVoidMomentMm3=Math.max(0,container.w*occupiedLengthMm**2/2-floorNoseMomentMm3);
    return {containerIndex,occupiedLengthMm,floorOccupiedAreaMm2,floorNoseMomentMm3,
      floorInteriorVoidAreaMm2,floorInteriorVoidMomentMm3,
      floorInteriorVoidCentroidMm:floorInteriorVoidAreaMm2>EPS?floorInteriorVoidMomentMm3/floorInteriorVoidAreaMm2:null};
  });
  return {containers,occupiedLengthMm:containers.reduce((sum,c)=>sum+c.occupiedLengthMm,0),
    floorNoseMomentMm3:containers.reduce((sum,c)=>sum+c.floorNoseMomentMm3,0)};
}

/** Rebuild everything from current geometry; never accept saved quality,
 * board counts, alignment records, layer tags, or packing sequence labels. */
export function getPackingQuality(placements,container){
  const ctx=context(placements,container);
  if(!ctx)return {version:PACKING_QUALITY_RULES.version,rules:PACKING_QUALITY_RULES,containers:[],issues:[{kind:'packing-quality',code:'invalid-geometry',level:'high',containerIndex:0,memberUids:[],message:'无法复核排柜质量：箱位、尺寸、重量、箱号或柜内尺寸无效。',recommendation:'修正实际箱位与箱单后重新计算。'}]};
  const candidates=compactionCandidates(ctx);
  const space=getLongitudinalSpaceMetrics(placements,container);
  const containers=ctx.order.containers.map(co=>{
    const containerIndex=co.containerIndex,rows=placements.filter(p=>cab(p)===containerIndex),stats=projection(rows),groups=ctx.timber.groups.filter(g=>g.containerIndex===containerIndex);
    const localCandidates=candidates.filter(c=>c.containerIndex===containerIndex);
    const interiorGaps=stats.interiorGaps.map(g=>{
      const rightIds=rows.filter(p=>p.x>=g.endMm-EPS).map(p=>p.uid);
      const removableMm=Math.max(0,...localCandidates.filter(c=>rightIds.every(id=>c.memberUids.includes(id))&&c.deltaXmm<=g.lengthMm+EPS).map(c=>c.deltaXmm));
      return {...g,removableMm};
    });
    const movableGroups=localCandidates.map(({placements:_,...candidate})=>candidate);
    const missingBoardGroups=groups.filter(g=>!g.connectionPossible).map(g=>({memberUids:[...g.memberUids],reason:g.issues.join(' ')}));
    const issues=[];
    if(localCandidates.length){
      const c=localCandidates[0],labels=c.memberUids.map(uid=>ctx.byUid.get(uid)?.displayId||ctx.byUid.get(uid)?.id||uid).join(' / ');
      issues.push({kind:'packing-quality',code:interiorGaps.some(g=>g.removableMm>EPS)||stats.leadingGapMm>ALLOWANCE+EPS?'avoidable-longitudinal-gap':'uncompacted-group',level:'high',containerIndex,
        uid:c.memberUids[0],memberUids:[...c.memberUids],deltaXmm:c.deltaXmm,fromStartMm:c.fromStartMm,toStartMm:c.toStartMm,
        message:`本柜有可消除的纵向间隙；箱组 ${labels} 可向柜内深处压紧 ${rounded(c.deltaXmm)} mm，同时保留实际承托、逐层依靠、装柜顺序和已有木板位置的可行性。`,
        recommendation:'按实际可行位移压紧后重新核查，余长集中保留在柜门端；不要为寻找板位把叠箱孤立移到柜门。'});
    }
    for(const g of groups){
      const labels=g.memberUids.map(uid=>ctx.byUid.get(uid)?.displayId||ctx.byUid.get(uid)?.id||uid).join(' / ');
      if(!g.alignment.fullySupported)issues.push({kind:'packing-quality',code:'unsupported-stack-side',level:'high',containerIndex,uid:g.memberUids[0],memberUids:[...g.memberUids],message:`箱组 ${labels} 没有同一齐平侧逐层实际接触可靠柜壁或相邻货物。`,recommendation:'重新安排整组依靠侧；柜门和只接触下箱的邻件不能证明整组有依靠。'});
      if(!g.connectionPossible)issues.push({kind:'packing-quality',code:'missing-connection-board',level:'high',containerIndex,uid:g.memberUids[0],memberUids:[...g.memberUids],message:`箱组 ${labels} 没有可安装的连续连接木板，不能按已连接叠组采用。`,recommendation:'在保持逐层依靠和紧凑箱位的前提下预留真实板位，或重新组合。',details:[...g.issues]});
    }
    return {...space.containers.find(c=>c.containerIndex===containerIndex),containerIndex,occupiedLengthMm:stats.occupiedLengthMm,continuousLoadedLengthMm:stats.continuousLoadedLengthMm,
      tailSpaceMm:Math.max(0,container.l-stats.occupiedLengthMm),leadingGapMm:stats.leadingGapMm,interiorGaps,
      connectedGroupCount:groups.filter(g=>g.connectionPossible).length,totalGroupCount:groups.length,noseUnanchoredCount:movableGroups.length,movableGroups,missingBoardGroups,issues};
  });
  return {version:PACKING_QUALITY_RULES.version,rules:PACKING_QUALITY_RULES,containers,issues:containers.flatMap(c=>c.issues)};
}
