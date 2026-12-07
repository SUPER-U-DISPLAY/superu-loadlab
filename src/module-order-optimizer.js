import { STACKING_RULES, commonFlushFaces, stackSupportGeometry } from './stacking.js';
import { deriveLoadingUnits, loadingSize, loadingPriority, getLoadingOrder, getHeightOrderMetrics } from './loading-order.js';
import { buildTimberBlocking } from './timber.js';
import { getPackingQuality, getCompactionCandidates, getLongitudinalSpaceMetrics } from './packing-quality.js';
import { getAdjacencyMetrics } from './adjacency.js';

const EPS=STACKING_RULES.toleranceMm;
const uidCompare=(a,b)=>String(a).localeCompare(String(b),'en',{numeric:true});
const span=(a,al,b,bl)=>Math.min(a+al,b+bl)-Math.max(a,b);
const collide=(a,b)=>span(a.x,a.l,b.x,b.l)>EPS&&span(a.y,a.h,b.y,b.h)>EPS&&span(a.z,a.w,b.z,b.w)>EPS;
const collideFloor=(a,b)=>span(a.x,a.l,b.x,b.l)>EPS&&span(a.z,a.w,b.z,b.w)>EPS;
const groupKey=members=>[...members].sort(uidCompare).join('|');
const issueKey=issue=>`${issue.code||issue.kind}:${groupKey(issue.memberUids||[])}`;
const compareScores=(a,b)=>{for(let i=0;i<a.length;i++){const scale=Math.max(1,Math.abs(a[i]),Math.abs(b[i]));if(Math.abs(a[i]-b[i])>scale*1e-10)return a[i]-b[i];}return 0;};
const usedLength=rows=>Math.max(0,...rows.map(p=>p.x+p.l));

function measures(placements,container){
  const heights=getHeightOrderMetrics(placements,container),units=deriveLoadingUnits(placements);
  const space=getLongitudinalSpaceMetrics(placements,container);
  const frontMoment=units.reduce((s,u)=>s+loadingSize(u).footprintMm2*(u.x+u.l/2),0);
  let equalHeightSizeInversions=0;
  for(const co of heights.containers)for(let i=0;i<co.units.length;i++)for(let j=0;j<i;j++){
    const a=co.units[j],b=co.units[i];
    if((a.role==='gap-fill'&&b.role==='main')||(b.role==='gap-fill'&&a.role==='main'))continue;
    let first,last;
    if(a.xEndMm<=b.xStartMm+EPS){first=a;last=b;}else if(b.xEndMm<=a.xStartMm+EPS){first=b;last=a;}else continue;
    if(Math.abs(first.overallHeightMm-last.overallHeightMm)>EPS)continue;
    const width=Math.max(0,span(first.zStartMm,first.w,last.zStartMm,last.w));
    equalHeightSizeInversions+=width*Math.max(0,last.footprintMm2-first.footprintMm2);
  }
  const adjacency=getAdjacencyMetrics(placements,container);
  return {heightScore:heights.score,heightInversions:heights.inversionsCount,equalHeightSizeInversions,frontMoment,
    occupiedLengthMm:space.occupiedLengthMm,floorNoseMomentMm3:space.floorNoseMomentMm3,adjacency,
    score:[space.occupiedLengthMm,...adjacency.score,heights.score,space.floorNoseMomentMm3,equalHeightSizeInversions,frontMoment]};
}

// Carry an existing real board with its group during candidate generation.
// Its external volume is part of the packing envelope; it is never a hidden
// gap outside the container or a fabricated connection. Final boards are
// independently rebuilt from all resulting physical boxes.
function modulesOf(placements,container){
  const timber=buildTimberBlocking(placements,container);
  return deriveLoadingUnits(placements).map(unit=>{
    const faces=commonFlushFaces(unit.members),commonWidth=Math.min(...unit.members.map(p=>p.z+p.w))-Math.max(...unit.members.map(p=>p.z));
    if(unit.members.length>1&&(faces.includes('x+')||faces.includes('x-'))&&commonWidth>=STACKING_RULES.sideBoardWidthMm-EPS){
      // Reorient the same group, reserving a real end-board thickness instead
      // of forcing its old board to remain on a now wall-facing side. The
      // independent timber builder must still find a simultaneous real board.
      const flipX=!faces.includes('x+');
      return {...unit,size:loadingSize(unit),priority:loadingPriority(unit,container),envelopeL:unit.l+STACKING_RULES.sideBoardThicknessMm,envelopeW:unit.w,
        localMembers:unit.members.map(p=>({...p,x:flipX?unit.x+unit.l-p.x-p.l:p.x-unit.x,z:p.z-unit.z})),localBoards:[]};
    }
    const boards=timber.strips.filter(b=>b.memberUids.every(uid=>unit.memberUids.includes(uid)));
    const shapes=[...unit.members,...boards],minX=Math.min(...shapes.map(p=>p.x)),minZ=Math.min(...shapes.map(p=>p.z));
    const maxX=Math.max(...shapes.map(p=>p.x+p.l)),maxZ=Math.max(...shapes.map(p=>p.z+p.w));
    return {...unit,size:loadingSize(unit),priority:loadingPriority(unit,container),envelopeL:maxX-minX,envelopeW:maxZ-minZ,
      localMembers:unit.members.map(p=>({...p,x:p.x-minX,z:p.z-minZ})),localBoards:boards.map(p=>({...p,x:p.x-minX,z:p.z-minZ}))};
  });
}

function wallOrientation(module,side){
  for(const flipZ of [false,true]){
    const members=module.localMembers.map(p=>({...p,z:flipZ?module.envelopeW-p.z-p.w:p.z}));
    const coordinate=side===0?0:module.envelopeW;
    if(members.every(p=>Math.abs(p.z+(side===0?0:p.w)-coordinate)<=EPS))return {members,flipZ};
  }
  return null;
}

function placeModule(module,side,x,container){
  const orient=wallOrientation(module,side);
  if(!orient)return null;
  const z=side===0?0:container.w-module.envelopeW;
  if(z<-EPS||x+module.envelopeL>container.l+EPS)return null;
  return {x,z,l:module.envelopeL,w:module.envelopeW,module,
    members:orient.members.map(p=>({...p,x:p.x+x,z:p.z+z}))};
}

function packTwoSides(spine,sideSequence,spineSide,container){
  const placed=[];let cursor=0;
  for(const module of spine){
    const p=placeModule(module,spineSide,cursor,container);
    if(!p)return null;
    placed.push(p);cursor=p.x+p.l;
  }
  for(const module of sideSequence){
    // Test the whole longitudinal span against every opposite-side segment.
    // A package can cross a segment boundary only when its full width fits
    // each part. Small fillers may use earlier real gaps after large units.
    const xs=[...new Set([0,...placed.map(p=>p.x+p.l)])].sort((a,b)=>a-b);
    let chosen=null;
    for(const x of xs){
      const p=placeModule(module,1-spineSide,x,container);
      if(p&&!placed.some(q=>collideFloor(p,q))){chosen=p;break;}
    }
    if(!chosen)return null;
    placed.push(chosen);
  }
  return placed.flatMap(p=>p.members);
}

function sequences(modules,container){
  const original=[...modules].sort((a,b)=>a.x-b.x||uidCompare(a.unitId,b.unitId));
  const preferred=[...original].sort((a,b)=>a.priority-b.priority||b.size.heightMm-a.size.heightMm||b.size.footprintMm2-a.size.footprintMm2||a.x-b.x||uidCompare(a.unitId,b.unitId));
  const heightStable=[...original].sort((a,b)=>a.priority-b.priority||b.size.heightMm-a.size.heightMm||a.x-b.x||uidCompare(a.unitId,b.unitId));
  const floorArea=[...original].sort((a,b)=>a.priority-b.priority||b.size.footprintMm2-a.size.footprintMm2||b.size.heightMm-a.size.heightMm||a.x-b.x||uidCompare(a.unitId,b.unitId));
  const width=[...original].sort((a,b)=>a.priority-b.priority||b.w-a.w||b.size.heightMm-a.size.heightMm||a.x-b.x||uidCompare(a.unitId,b.unitId));
  const out=[],seen=new Set();
  const add=seq=>{const key=seq.map(m=>m.unitId).join('|');if(!seen.has(key)){seen.add(key);out.push(seq);}};
  add(original);add(heightStable);add(preferred);add(floorArea);add(width);
  // Jointly vary the neighboring lane too. Equal-height units can have very
  // different widths, so preserving only a height-sorted side lane is not
  // enough to keep it passable across the next longitudinal segment.
  for(const base of [original,heightStable,preferred])for(let i=0;i<base.length-1;i++){
    if(base[i].priority!==base[i+1].priority)continue;
    const next=[...base];[next[i],next[i+1]]=[next[i+1],next[i]];add(next);
  }
  return out;
}

function acceptedGeometry(before,next,container,baseline){
  const byUid=new Map(next.map(p=>[p.uid,p]));
  if(byUid.size!==before.length||next.length!==before.length)return false;
  for(const p of before){
    const q=byUid.get(p.uid);
    if(!q||['l','w','h','weight','containerIndex','rotated'].some(k=>q[k]!==p[k]))return false;
  }
  const groups=new Map();
  for(const p of next){
    if(!groups.has(p.containerIndex))groups.set(p.containerIndex,[]);
    groups.get(p.containerIndex).push(p);
    if(p.x<-EPS||p.y<-EPS||p.z<-EPS||p.x+p.l>container.l+EPS||p.y+p.h>container.h+EPS||p.z+p.w>container.w+EPS)return false;
  }
  for(const [index,rows] of groups){
    if(usedLength(rows)>baseline.lengths.get(index)+EPS)return false;
    for(let i=0;i<rows.length;i++)for(let j=0;j<i;j++)if(collide(rows[i],rows[j]))return false;
    for(const p of rows.filter(p=>p.y>EPS)){
      const parents=rows.filter(q=>q.uid!==p.uid&&stackSupportGeometry(p,q).valid);
      if(parents.length!==1||parents[0].uid!==baseline.parents.get(p.uid))return false;
    }
  }
  const timber=buildTimberBlocking(next,container),byGroup=new Map(timber.groups.map(g=>[groupKey(g.memberUids),g]));
  for(const old of baseline.timber.groups){
    const current=byGroup.get(groupKey(old.memberUids));
    if(!current||(old.alignment.fullySupported&&!current.alignment.fullySupported)||(old.connectionPossible&&!current.connectionPossible))return false;
    const previous=old.alignment.supports.find(s=>s.face===old.alignment.selectedFace);
    if(previous&&!current.alignment.supports.some(s=>s.fullySupported&&s.memberContacts.every(c=>{
      const prior=previous.memberContacts.find(p=>p.uid===c.uid);
      return !prior||(c.coverageRatio+1e-8>=prior.coverageRatio&&(!prior.atCg||c.atCg));
    })))return false;
  }
  if(getLoadingOrder(next,container).violations.some(i=>!baseline.orderIssues.has(groupKey(i.memberUids))))return false;
  if(getPackingQuality(next,container).issues.some(i=>!baseline.qualityIssues.has(issueKey(i))))return false;
  return true;
}

// After swapping two complete modules in a narrow track, the wider one may
// require the adjacent track to shift sideways. Propagate only the necessary
// whole-module shift through actual collisions; never rotate, split, or move
// anything outside the same cabinet. A failed propagation is simply rejected.
function accommodateWidth(placements,units,seedIds,direction,container){
  let next=placements;
  const active=new Set(seedIds);
  for(let pass=0;pass<units.length*2;pass++){
    let shifted=false;
    const current=units.map(u=>{const members=next.filter(p=>u.memberUids.includes(p.uid));return {...u,members,z:Math.min(...members.map(p=>p.z)),w:Math.max(...members.map(p=>p.z+p.w))-Math.min(...members.map(p=>p.z))};});
    collisionSearch:for(const a of current.filter(u=>active.has(u.unitId)))for(const b of current){
      if(a.unitId===b.unitId||!a.members.some(p=>b.members.some(q=>collide(p,q))))continue;
      if(seedIds.has(b.unitId))return null;
      const delta=direction>0?a.z+a.w-b.z:a.z-b.z-b.w;
      if(direction*delta<=EPS)return null;
      if(b.z+delta<-EPS||b.z+b.w+delta>container.w+EPS)return null;
      const ids=new Set(b.memberUids);next=next.map(p=>ids.has(p.uid)?{...p,z:p.z+delta}:p);
      active.add(b.unitId);shifted=true;break collisionSearch;
    }
    if(!shifted)return next;
  }
  return null;
}

/** Bounded geometric improvement of a freshly generated complete plan.
 * Inventory, existing groups and cabinet assignments are kept only during
 * this local step. The caller generates those groups/cabinets from the full
 * inventory first. Neither optimality nor mechanical loading access is claimed. */
export function improveModuleOrder(placementsInput,container,{maxCandidatesPerContainer=64}={}){
  let placements=placementsInput.map(p=>({...p}));
  const initial=measures(placements,container);
  const metrics={version:'compact-nose-door-modules-v2',boundedSearch:true,globalOptimum:false,candidates:0,accepted:0,impossibleTwoSideOrdersSkipped:0,before:initial,after:initial};
  const indices=[...new Set(placements.map(p=>p.containerIndex))].sort((a,b)=>a-b);
  for(const index of indices){
    const before=placements,local=before.filter(p=>p.containerIndex===index),modules=modulesOf(local,container);
    if(modules.length<2)continue;
    // Every physical interaction is cabinet-local. Keep the validation scope
    // identical to the candidate scope instead of rechecking unchanged bins
    // for every alternate order in a large manifest.
    const baseline={lengths:new Map([[index,usedLength(local)]]),parents:new Map(),
      timber:buildTimberBlocking(local,container),orderIssues:new Set(getLoadingOrder(local,container).violations.map(i=>groupKey(i.memberUids))),
      qualityIssues:new Set(getPackingQuality(local,container).issues.map(issueKey))};
    for(const u of deriveLoadingUnits(local))for(const p of u.members.filter(p=>p.y>EPS)){
      const parent=u.members.find(q=>q.uid!==p.uid&&stackSupportGeometry(p,q).valid);if(parent)baseline.parents.set(p.uid,parent.uid);
    }
    const beforeMeasure=measures(local,container);
    let best=before,bestMeasure=beforeMeasure,attempts=0;
    const seen=new Set();
    for(const side of [0,1]){
      const spine=modules.filter(u=>side===0?u.z<=EPS:u.z+u.w>=container.w-EPS);
      const rest=modules.filter(u=>!spine.includes(u));
      if(!spine.length||spine.some(u=>!wallOrientation(u,side))||rest.some(u=>!wallOrientation(u,1-side)))continue;
      if(spine.reduce((sum,u)=>sum+u.envelopeL,0)>container.l+EPS||rest.reduce((sum,u)=>sum+u.envelopeL,0)>container.l+EPS){
        metrics.impossibleTwoSideOrdersSkipped++;continue;
      }
      const baseSideOrders=sequences(rest,container).slice(0,5);
      // Preferred side order is tried first; the original lane remains a
      // fallback when a high-first sequence cannot traverse a narrower band.
      const sideOrders=[...baseSideOrders.slice(1),baseSideOrders[0]];
      for(const spineOrder of sequences(spine,container))for(const sideOrder of sideOrders){
        if(attempts>=Math.floor(maxCandidatesPerContainer*0.75))break;
        attempts++;metrics.candidates++;
        let packed=packTwoSides(spineOrder,sideOrder,side,container);
        if(!packed)continue;
        const key=packed.map(p=>`${p.uid}:${p.x}:${p.z}`).sort().join(';');if(seen.has(key))continue;seen.add(key);
        if(usedLength(packed)>baseline.lengths.get(index)+EPS)continue;
        // The carried board envelope can leave a conservative pocket. Remove
        // only independently proven real slack, without changing side support.
        for(let step=0;step<modules.length;step++){
          const move=getCompactionCandidates(packed,container)[0];
          if(!move)break;packed=move.placements;
        }
        const next=before.map(p=>p.containerIndex===index?packed.find(q=>q.uid===p.uid):p);
        const measure=measures(packed,container);
        if(compareScores(measure.score,bestMeasure.score)>=0)continue;
        if(!acceptedGeometry(local,packed,container,baseline))continue;
        best=next;bestMeasure=measure;
      }
    }
    // Some bins use three or more narrow tracks. Never force them into two
    // lanes and consume extra cabinet length. Exchange whole modules locally
    // in the actual overlapping track, keeping all other boxes fixed.
    for(let round=0;round<2&&attempts<maxCandidatesPerContainer;round++){
      const current=best,localUnits=deriveLoadingUnits(current.filter(p=>p.containerIndex===index));
      const pairs=[];
      for(const a of localUnits)for(const b of localUnits){
        if(a.x+a.l>b.x+EPS||span(a.z,a.w,b.z,b.w)<=EPS)continue;
        const sa=loadingSize(a),sb=loadingSize(b);
        if(sb.heightMm<=sa.heightMm+EPS&&sb.footprintMm2<=sa.footprintMm2+EPS)continue;
        pairs.push({a,b,weight:Math.max(1,sb.footprintMm2-sa.footprintMm2)+Math.max(1,sb.heightMm-sa.heightMm)*Math.max(0,span(a.z,a.w,b.z,b.w))*Math.min(a.l,b.l)});
      }
      pairs.sort((a,b)=>b.weight-a.weight||a.a.x-b.a.x||uidCompare(a.a.unitId,b.a.unitId));
      for(const {a,b} of pairs){
        if(attempts>=maxCandidatesPerContainer)break;
        const aIds=new Set(a.memberUids),bIds=new Set(b.memberUids),gap=b.x-a.x-a.l;
        const swapped=current.map(p=>aIds.has(p.uid)?{...p,x:p.x-a.x+(a.x+b.l+gap)}:bIds.has(p.uid)?{...p,x:p.x-b.x+a.x}:p);
        for(const direction of [0,1,-1]){
          if(attempts>=maxCandidatesPerContainer)break;
          let next=direction===0?swapped:accommodateWidth(swapped,localUnits,new Set([a.unitId,b.unitId]),direction,container);
          if(!next)continue;
          let localNext=next.filter(p=>p.containerIndex===index);
          if(localNext.some(p=>p.x<-EPS||p.z<-EPS||p.x+p.l>container.l+EPS||p.z+p.w>container.w+EPS)
            ||localNext.some((p,i)=>localNext.slice(0,i).some(q=>collide(p,q))))continue;
          attempts++;metrics.candidates++;
          for(let step=0;step<localUnits.length;step++){
            const move=getCompactionCandidates(localNext,container)[0];
            if(!move)break;localNext=move.placements;
          }
          next=next.map(p=>p.containerIndex===index?localNext.find(q=>q.uid===p.uid):p);
          const measure=measures(localNext,container);
          if(compareScores(measure.score,bestMeasure.score)>=0)continue;
          if(!acceptedGeometry(local,localNext,container,baseline))continue;
          best=next;bestMeasure=measure;
        }
      }
      if(best===current)break;
    }
    if(best!==before){placements=best;metrics.accepted++;}
  }
  metrics.after=measures(placements,container);
  return {placements,metrics};
}
