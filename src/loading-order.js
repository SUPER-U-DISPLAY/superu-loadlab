import { stackSupportGeometry, commonFlushFaces, STACKING_RULES } from './stacking.js';
import { buildTimberBlocking } from './timber.js';

/** Planning preferences, not structural capacity or a mechanical access test. */
export const LOADING_ORDER_RULES = Object.freeze({
  version: 'nose-first-large-tall-modules-v4',
  thresholdsAssumed: true,
  minHeightRatio: 0.7,
  nearFullHeightRatio: 0.9,
  minFootprintToWidthSquaredRatio: 0.15,
  heightBasis: 'actual-supported-module',
  footprintBasis: 'actual-horizontal-projection-union',
  heightOrder: 'feasible-soft-preference',
  description: '保证完整装入、柜数与紧凑度，先安排高且大的装载模块和近满高模块；模块包括单箱和已成立的真实叠箱组合。按整体高度与实际占地联合配宽，从柜内深处向门端推进；可行时同侧先高后低，真实余缝可穿插小件，余长尽可能留在柜门端。',
  notes: Object.freeze([
    '优先模块暂按以下任一条件识别：整体高度 ≥ 柜内高度的 70% 且实际水平投影面积 ≥ 柜内宽度平方的 15%；或整体高度 ≥ 柜内高度的 90%。后一条件让近满高单箱和真实叠组共同参与优先安排，避免因占地窄而全部落到后段；两条都是可调整的试排口径，不是用户确认的尺寸标准。',
    '叠组须由真实尺寸、坐标和唯一单箱承托关系重建，并有贯穿整组的共同齐平面；整体高度取实际上下边界，占地取各箱水平投影的并集，不相信保存的组合高度、成员或优先级标签。',
    '单箱和已成立叠组同等参与高大优先；逐层依靠、上压、真实木板位置及运输固定仍须分别核验，整体高不代表承载已经通过。',
    '高度由深处向门端降低是可行方案间的优化偏好；先保证装入率并向柜底靠紧，再尽量把形状余缝安排在门端。不能为强行降高增加柜数、产生可消除空洞、破坏承托或挤掉实际板位。',
    '联合配宽检查整个纵向区段及后续宽窄变化，允许一长箱旁串联多只短箱；不能只看某一截面的合计宽度。',
    '填缝须由旁边高大模块的实际箱体和已复核可安装的连续木板共同覆盖全部纵向范围，不得为小件先占用新的整排长度；空白的 25 mm 间隙和保存的虚构木板标签不算已有装载区段。',
    '建议顺序依据当前箱位从柜内深处到柜门排列，组内由下至上；填缝件应随所在排及时装入。',
    '顺序检查不等于已验证门洞通过性、叉车路径、吊装空间、车辆轴荷或固定作业空间。',
  ]),
});

const EPS = STACKING_RULES.toleranceMm;
const finite = n => typeof n === 'number' && Number.isFinite(n);
const validSize = p => p && ['l','w','h'].every(k => finite(p[k]) && p[k] > 0);
const validRect = p => p && ['x','z','l','w'].every(k => finite(p[k])) && p.l > 0 && p.w > 0;
const validPlacement = p => validSize(p) && ['x','y','z'].every(k => finite(p[k]));
const compareUid = (a,b) => String(a).localeCompare(String(b),'en',{numeric:true});
const overlap = (a,al,b,bl) => Math.max(0, Math.min(a+al,b+bl)-Math.max(a,b));

function projectionArea(members){
  const xs=[...new Set(members.flatMap(p=>[p.x,p.x+p.l]))].sort((a,b)=>a-b);
  let area=0;
  for(let i=1;i<xs.length;i++){
    const a=xs[i-1],b=xs[i],spans=members.filter(p=>p.x<b-EPS&&p.x+p.l>a+EPS).map(p=>[p.z,p.z+p.w]).sort((a,b)=>a[0]-b[0]);
    let length=0,start=null,end=null;
    for(const [lo,hi] of spans){if(start===null){start=lo;end=hi;}else if(lo<=end+EPS)end=Math.max(end,hi);else{length+=end-start;start=lo;end=hi;}}
    if(start!==null)length+=end-start;
    area+=(b-a)*length;
  }
  return area;
}

function establishedSupportGroup(members){
  if(new Set(members.map(p=>p.containerIndex??0)).size!==1)return false;
  const rootY=Math.min(...members.map(p=>p.y));
  if(members.filter(p=>Math.abs(p.y-rootY)<=EPS).length!==1)return false;
  for(const upper of members.filter(p=>p.y>rootY+EPS)){
    const parents=members.filter(lower=>lower.uid!==upper.uid&&stackSupportGeometry(upper,lower).valid);
    if(parents.length!==1)return false;
  }
  // This also checks the same support relationships before finding a plane;
  // retaining the explicit checks above documents the trusted group boundary.
  return commonFlushFaces(members).length>0;
}

/** Same measurements for tentative physical columns and reconstructed final
 * groups. Wrapper dimensions/height and nested imported member labels are not
 * measurements. `valid` means internal support geometry, not securing strength. */
export function loadingSize(item){
  if(!Array.isArray(item?.members))return validSize(item)
    ?{valid:true,heightMm:item.h,footprintMm2:item.l*item.w,l:item.l,w:item.w,memberCount:1,isStack:false}
    :{valid:false,heightMm:0,footprintMm2:0,l:0,w:0,memberCount:0,isStack:false};
  const members=item.members,isStack=members.length>1;
  if(!members.length||!members.every(validPlacement)||members.some(p=>!p.uid)||new Set(members.map(p=>p.uid)).size!==members.length)
    return {valid:false,heightMm:0,footprintMm2:0,l:0,w:0,memberCount:members.length,isStack};
  const x=Math.min(...members.map(p=>p.x)),y=Math.min(...members.map(p=>p.y)),z=Math.min(...members.map(p=>p.z));
  const l=Math.max(...members.map(p=>p.x+p.l))-x,w=Math.max(...members.map(p=>p.z+p.w))-z;
  let valid=!isStack||establishedSupportGroup(members);
  for(let i=0;valid&&i<members.length;i++)for(let j=0;j<i;j++){
    const a=members[i],b=members[j];
    if(overlap(a.x,a.l,b.x,b.l)>EPS&&overlap(a.y,a.h,b.y,b.h)>EPS&&overlap(a.z,a.w,b.z,b.w)>EPS){valid=false;break;}
  }
  return {valid,heightMm:Math.max(...members.map(p=>p.y+p.h))-y,footprintMm2:projectionArea(members),l,w,memberCount:members.length,isStack};
}

/** 0 = a high/large or near-full-height actual single/established support group.
 * Several real low boxes may together form a high main module, as requested.
 * These provisional size classes are separate from soft exact-height order,
 * geometric acceptance, load capacity and physical transport verification. */
export function loadingPriority(item,container){
  if(!container || !finite(container.h) || !finite(container.w) || container.h<=0 || container.w<=0)return 1;
  const size=loadingSize(item);
  const highAndLarge=size.heightMm+EPS>=container.h*LOADING_ORDER_RULES.minHeightRatio
    &&size.footprintMm2+EPS>=container.w*container.w*LOADING_ORDER_RULES.minFootprintToWidthSquaredRatio;
  const nearFullHeight=size.heightMm+EPS>=container.h*LOADING_ORDER_RULES.nearFullHeightRatio;
  return size.valid&&(highAndLarge||nearFullHeight)?0:1;
}

/** An early small module is a gap filler only when its WHOLE longitudinal
 * interval is covered by actual occupied rectangles alongside it. Planning
 * callers supply real module envelopes; the final order check supplies actual
 * main boxes and, only when needed, freshly rebuilt installed-board rectangles.
 * Mere proximity, one overlapping corner or an empty board allowance is not
 * coverage. This function never interprets saved board or priority metadata. */
export function isLoadingGap(unit,mainUnits){
  if(!validRect(unit))return false;
  const spans=(Array.isArray(mainUnits)?mainUnits:[])
    .filter(p=>validRect(p) && overlap(unit.z,unit.w,p.z,p.w)<=EPS)
    .map(p=>[Math.max(unit.x,p.x),Math.min(unit.x+unit.l,p.x+p.l)])
    .filter(([a,b])=>b-a>EPS).sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  let end=unit.x;
  for(const [a,b] of spans){
    if(a>end+EPS)return false;
    end=Math.max(end,b);
    if(end>=unit.x+unit.l-EPS)return true;
  }
  return false;
}

function unitsInContainer(placements){
  const parents=new Map(),groups=new Map();
  for(const p of placements){
    if(p.y<=EPS)continue;
    const candidates=placements.filter(q=>q.uid!==p.uid && stackSupportGeometry(p,q).valid);
    if(candidates.length===1)parents.set(p.uid,candidates[0].uid);
  }
  for(const p of placements){
    let uid=p.uid,hops=0;
    while(parents.has(uid)&&hops++<placements.length)uid=parents.get(uid);
    if(!groups.has(uid))groups.set(uid,[]);
    groups.get(uid).push(p);
  }
  return [...groups.entries()].map(([rootUid,members])=>{
    members.sort((a,b)=>a.y-b.y||compareUid(a.uid,b.uid));
    const x=Math.min(...members.map(p=>p.x)),z=Math.min(...members.map(p=>p.z)),y=Math.min(...members.map(p=>p.y));
    const xEnd=Math.max(...members.map(p=>p.x+p.l)),zEnd=Math.max(...members.map(p=>p.z+p.w));
    return {unitId:String(rootUid),uid:rootUid,id:members[0].id,containerIndex:members[0].containerIndex,
      memberUids:members.map(p=>p.uid),members,x,z,y,l:xEnd-x,w:zEnd-z,h:Math.max(...members.map(p=>p.y+p.h))-y};
  });
}

/** Reconstruct complete modules only from current physical placements. Saved
 * `members`, `layer`, `supportUid`, `height`, and `priority` never define a group. */
export function deriveLoadingUnits(placementsInput){
  const placements=(Array.isArray(placementsInput)?placementsInput:[]).filter(validPlacement);
  const indices=[...new Set(placements.map(p=>p.containerIndex??0))].sort((a,b)=>a-b);
  return indices.flatMap(containerIndex=>unitsInContainer(placements.filter(p=>(p.containerIndex??0)===containerIndex)));
}

/** Reconstruct from actual coordinates and support, ignoring saved sequence,
 * priority, filler, layer and supportUid labels. */
export function getLoadingOrder(placementsInput,container){
  const placements=(Array.isArray(placementsInput)?placementsInput:[]).filter(validPlacement);
  const indices=[...new Set(placements.map(p=>p.containerIndex??0))].sort((a,b)=>a-b);
  const containers=indices.map(containerIndex=>{
    const local=placements.filter(p=>(p.containerIndex??0)===containerIndex);
    const units=unitsInContainer(local);
    for(const unit of units)unit.priority=loadingPriority(unit,container);
    const mainUnits=units.filter(u=>u.priority===0);
    const mainBoxes=mainUnits.flatMap(u=>u.members);
    const frontierMm=Math.max(0,...mainUnits.map(u=>u.x+u.l));
    // Most candidates are settled by cargo rectangles alone. Only an early
    // non-main module with uncovered depth can require the comparatively more
    // expensive simultaneous board reconstruction, and then only once here.
    // A real strip belongs to a main only when its entire derived support
    // group matches a high/large main group. Unrelated or saved boards cannot
    // manufacture coverage of an otherwise empty longitudinal band.
    let mainBoards=null;
    const actualMainBoards=()=>{
      if(mainBoards!==null)return mainBoards;
      mainBoards=[];
      const memberKey=ids=>JSON.stringify([...ids].sort(compareUid));
      const mainGroups=new Set(mainUnits.filter(u=>u.members.length>1).map(u=>memberKey(u.memberUids)));
      if(!mainGroups.size)return mainBoards;
      try{
        const timber=buildTimberBlocking(local,container);
        mainBoards=timber.strips.filter(strip=>mainGroups.has(memberKey(strip.memberUids)));
      }catch{
        // Invalid mass, IDs or geometry cannot be repaired by accepting an
        // unverified board. Their owning input/layout checks report the cause.
      }
      return mainBoards;
    };
    const violations=[];
    const sequence=units.map(unit=>{
      const early=unit.priority!==0 && unit.x<frontierMm-EPS;
      const cargoGap=early&&isLoadingGap(unit,mainBoxes);
      const gap=cargoGap||(early&&isLoadingGap(unit,[...mainBoxes,...actualMainBoards()]));
      const role=unit.priority===0?'main':gap?'gap-fill':unit.members.length>1?'stack':'single';
      const size=loadingSize(unit);
      const nearFullOnly=size.heightMm+EPS>=container.h*LOADING_ORDER_RULES.nearFullHeightRatio
        &&size.footprintMm2+EPS<container.w*container.w*LOADING_ORDER_RULES.minFootprintToWidthSquaredRatio;
      const roleLabel={main:nearFullOnly?(unit.members.length>1?'近满高叠组优先':'近满高单箱优先'):(unit.members.length>1?'大高叠组优先':'大高单箱优先'), 'gap-fill':'已有区段真实填缝',stack:'其他叠箱组合',single:'其他单箱'}[role];
      const notes=role==='main'?[nearFullOnly?'实际整体高度达到柜内高度的 90%，按近满高模块参与优先配宽；没有因占地较窄而降为普通件，尺寸阈值为试排口径。':unit.members.length>1?'按已成立叠组的整体高度和真实占地识别，参与柜内深处的高大模块联合配宽。':'按真实单箱高度和占地识别，参与柜内深处的高大模块联合配宽。']
        :role==='gap-fill'?[cargoGap?'完整位于旁侧高大模块实际箱体已有的纵向区段内，不增加该排长度；随所在排及时装入。':'完整位于旁侧高大模块的实际箱体及可安装连续木板共同占用的纵向区段内；木板位置已按当前所有箱体重新核对，不把空白预留当作填缝依据。']
        :['安排在本柜高大模块区段之后，向柜门推进；能真实填入已有余缝时可穿插。'];
      if(unit.members.length>1)notes.push('组内由下至上装入；没有假定整组可以预先吊装或叉运。');
      if(early&&!gap){
        const message='其他单箱或叠箱组合提前占用了纵向区段，且不属于高大模块旁已有空隙的完整填缝。';
        violations.push({kind:'loading-order',level:'high',containerIndex,uid:unit.uid,id:unit.id,memberUids:[...unit.memberUids],message,
          recommendation:'高大单箱和已成立的高大叠组共同优先靠柜内深处安排；将本组后移到主模块区段之后，或放入不增加该排长度的实际侧边余位。',
          xStartMm:unit.x,xEndMm:unit.x+unit.l,frontierMm});
        notes.unshift('顺序待调整：当前提前占位未满足填缝条件。');
      }
      return {order:0,unitId:unit.unitId,uid:unit.uid,memberUids:[...unit.memberUids],role,roleLabel,priority:unit.priority,
        overallHeightMm:size.heightMm,footprintMm2:size.footprintMm2,memberCount:size.memberCount,isStack:size.isStack,moduleGeometryValid:size.valid,
        xStartMm:unit.x,xEndMm:unit.x+unit.l,zStartMm:unit.z,zEndMm:unit.z+unit.w,notes};
    }).sort((a,b)=>a.xStartMm-b.xStartMm||a.priority-b.priority||a.zStartMm-b.zStartMm||compareUid(a.unitId,b.unitId));
    sequence.forEach((unit,index)=>{unit.order=index+1;});
    violations.sort((a,b)=>a.xStartMm-b.xStartMm||compareUid(a.uid,b.uid));
    return {containerIndex,mainUids:mainUnits.flatMap(u=>u.memberUids).sort(compareUid),mainUnitCount:mainUnits.length,
      mainGroupUids:mainUnits.filter(u=>u.members.length>1).map(u=>[...u.memberUids]),mainSingleUids:mainUnits.filter(u=>u.members.length===1).map(u=>u.uid).sort(compareUid),
      frontierMm,units:sequence,sequence,violations};
  });
  return {version:LOADING_ORDER_RULES.version,rules:LOADING_ORDER_RULES,containers,violations:containers.flatMap(c=>c.violations),notes:[...LOADING_ORDER_RULES.notes]};
}

/** Soft geometric objective, never a release gate. All actual modules take
 * part, including stacks below the provisional main threshold and cabinets
 * with no main. The weight uses overlapping bbox width and the shorter bbox
 * length; it is a packing preference, not contact area, volume, or force.
 * A real gap filler may accompany a main regardless of their heights. */
export function getHeightOrderMetrics(placementsInput,container){
  const order=getLoadingOrder(placementsInput,container);
  const containers=order.containers.map(co=>{
    const units=co.units.map(u=>({...u,l:u.xEndMm-u.xStartMm,w:u.zEndMm-u.zStartMm}));
    const inversions=[];
    for(let i=0;i<units.length;i++)for(let j=0;j<i;j++){
      const a=units[i],b=units[j];
      if((a.role==='gap-fill'&&b.role==='main')||(b.role==='gap-fill'&&a.role==='main'))continue;
      let front,back;
      if(a.xEndMm<=b.xStartMm+EPS){front=a;back=b;}
      else if(b.xEndMm<=a.xStartMm+EPS){front=b;back=a;}
      else continue;
      const sharedWidthMm=overlap(front.zStartMm,front.w,back.zStartMm,back.w);
      const heightIncreaseMm=back.overallHeightMm-front.overallHeightMm;
      if(sharedWidthMm<=EPS||heightIncreaseMm<=EPS)continue;
      const lengthWeightMm=Math.min(front.l,back.l),score=heightIncreaseMm*sharedWidthMm*lengthWeightMm;
      inversions.push({containerIndex:co.containerIndex,frontUnitId:front.unitId,backUnitId:back.unitId,
        frontMemberUids:[...front.memberUids],backMemberUids:[...back.memberUids],frontHeightMm:front.overallHeightMm,backHeightMm:back.overallHeightMm,
        heightIncreaseMm,sharedWidthMm,lengthWeightMm,score});
    }
    inversions.sort((a,b)=>b.score-a.score||compareUid(a.frontUnitId,b.frontUnitId)||compareUid(a.backUnitId,b.backUnitId));
    return {containerIndex:co.containerIndex,score:inversions.reduce((s,v)=>s+v.score,0),inversionsCount:inversions.length,inversions,units};
  });
  return {version:'supported-modules-height-profile-v1',rulesVersion:LOADING_ORDER_RULES.version,softPreference:true,
    score:containers.reduce((s,c)=>s+c.score,0),inversionsCount:containers.reduce((s,c)=>s+c.inversionsCount,0),
    inversions:containers.flatMap(c=>c.inversions),containers,
    notes:['仅比较同柜、纵向先后且横向有重叠的实际模块；后者更高产生偏好分数。',
      '分数为高度增量 × 包络横向重叠宽度 × 较短包络纵长，是布局优化权重，不是承载、体积或安全合格值。',
      '真实填缝与主模块之间豁免；填缝之间仍比较。没有高大主模块的柜也比较全部实际叠组和单箱。',
      '降低分数只能通过保持装入率、利用率和全部实际几何约束的可行调整；残留倒序不单独判定运输或排柜失败。']};
}
