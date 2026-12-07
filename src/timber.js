import { stackSupportGeometry, commonFlushFaces, STACKING_RULES } from './stacking.js';
import { getStackAlignment } from './alignment.js';

/** A continuous vertical board is nailed to every box in one flush-faced stack.
 * Geometry and ideal connection kinematics only: no fastener/wood capacity. */
export const TIMBER_BLOCKING_INFO = Object.freeze({
  version: 'supported-side-nailed-board-v3',
  geometryAssumed: true,
  capacityVerified: false,
  thicknessMm: STACKING_RULES.sideBoardThicknessMm,
  widthMm: STACKING_RULES.sideBoardWidthMm,
  clearanceMm: 0,
  connectionModel: 'ideal-rigid-nailed-group',
  directions: Object.freeze(['x-', 'x+', 'z-', 'z+']),
  notes: Object.freeze([
    '同组各箱沿同一侧齐平，一根连续竖向木板分别钉接每只箱子；整组仍可相对柜底滑动或倾覆。',
    '先按靠柜壁或实际相邻货物的依靠侧齐平；木板另在真实共同平面上寻找安装位置，依靠面与贴板面可以不同。',
    '若共同平面均被柜壁或货物挡住，保持依靠侧箱位并标为未连接，不为安放木板而挪开箱组。',
    '木板厚 25 mm、宽 100 mm、贯穿该组全高且贴面安装，均为暂定试算几何；实际木板、钉数与钉位待核实。',
    '预览以理想刚性连接保持组内相对姿态，未模拟木材弯曲、钉接滑移、拔出或断裂；不代表真实钉接无限刚或承载已经验证。',
    '木板附加质量未计入，各箱真实输入质量和惯量分别保留；没有把整组固定到柜底、柜壁或其他箱组。',
    '固定力与抗倾覆力矩仅为接口处的简化静力需求筛查，不含碰撞放大、变形或局部破坏，不能用于直接确定钉数或木板规格。',
    '海运需求采用示意波形分量峰值的包络，并非实测海况或 CTU 海运设计组合；水平和竖向峰值不一定同时出现。',
  ]),
});

const EPS = 0.1;
const G = 9.81;
const finite = n => typeof n === 'number' && Number.isFinite(n);
const rounded = n => Math.round(n * 1e6) / 1e6;
const geometry = p => p && ['x','y','z','l','w','h','weight'].every(k => finite(p[k])) && ['l','w','h','weight'].every(k => p[k] > 0);
const cabinet = p => Number(p.containerIndex) || 0;
const overlaps = (a,b) => a.x < b.x+b.l-EPS && a.x+a.l > b.x+EPS && a.y < b.y+b.h-EPS && a.y+a.h > b.y+EPS && a.z < b.z+b.w-EPS && a.z+a.w > b.z+EPS;
const directionName = direction => ({'x-':'柜头侧','x+':'柜门侧','z-':'宽度负向侧','z+':'宽度正向侧'})[direction];
const compare = (a,b) => cabinet(a)-cabinet(b)||a.y-b.y||(String(a.uid)<String(b.uid)?-1:String(a.uid)>String(b.uid)?1:0);

function demandFor(upperGroup, lower, contact) {
  const mass = upperGroup.reduce((sum,p) => sum+p.weight,0);
  const cg = upperGroup.reduce((sum,p) => ({
    x:sum.x+p.weight*(p.x+p.l/2),
    y:sum.y+p.weight*(p.y+p.h*(finite(p.cog)?p.cog:0.5)),
    z:sum.z+p.weight*(p.z+p.w/2),
  }),{x:0,y:0,z:0});
  for(const key of ['x','y','z']) cg[key]/=mass;
  const upper=upperGroup[0],friction=Math.min(Number(lower.friction),Number(upper.friction));
  const mu=Number.isFinite(friction)&&friction>=0?friction:0;
  const height=Math.max(0,cg.y-lower.y-lower.h)/1000;
  return TIMBER_BLOCKING_INFO.directions.map(direction => {
    const axis=direction[0],sign=direction[1],edge=axis==='x'?(sign==='-'?contact.x:contact.x+contact.l):(sign==='-'?contact.z:contact.z+contact.w);
    const lever=(sign==='-'?cg[axis]-edge:edge-cg[axis])/1000;
    const roadScenario={'x-':'brake','x+':'accelerate','z-':'turnRight','z+':'turnLeft'}[direction];
    const cases=[{scenario:roadScenario,accelerationG:direction==='x-'?0.8:0.5,verticalFactor:1},{scenario:'sea-envelope',accelerationG:axis==='x'?0.2:0.5,verticalFactor:0.7}].map(c => {
      const normal=mass*G*c.verticalFactor;
      return {...c,requiredForceN:rounded(Math.max(0,mass*G*c.accelerationG-mu*normal)),requiredMomentNm:rounded(Math.max(0,mass*G*c.accelerationG*height-normal*lever))};
    });
    return {direction,frictionCoefficient:mu,requiredForceN:Math.max(...cases.map(c=>c.requiredForceN)),requiredMomentNm:Math.max(...cases.map(c=>c.requiredMomentNm)),cases};
  });
}

/** Derive every support interface and a single feasible board for each entire
 * support group. Imported supportUid, board positions and connection claims are
 * ignored. The same side must be coplanar through the whole group. */
export function buildTimberBlocking(placements,container){
  if(!Array.isArray(placements)||!container||!['l','w','h'].every(k=>finite(container[k])&&container[k]>0)) throw new Error('木板连接试算需要有效的箱位和柜内尺寸。');
  const input=[...placements],ids=new Set();
  for(const p of input){if(!geometry(p)||!p.uid||ids.has(p.uid))throw new Error('木板连接试算的箱号、尺寸、位置或重量无效。');ids.add(p.uid);}
  input.sort(compare);
  const strips=[],interfaces=[],groups=[],issues=[],relations=new Map();
  for(const upper of input.filter(p=>p.y>EPS)){
    const parents=input.filter(lower=>lower.uid!==upper.uid&&cabinet(lower)===cabinet(upper)&&stackSupportGeometry(upper,lower).valid);
    if(parents.length!==1){issues.push(`箱 ${upper.displayId||upper.id||upper.uid} 未识别到唯一合法的齐边单箱承托，未生成连接木板。`);continue;}
    relations.set(upper.uid,parents[0]);
  }
  const descendants=upper=>{
    const group=[upper];
    for(let i=0;i<group.length;i++)for(const p of input)if(relations.get(p.uid)?.uid===group[i].uid)group.push(p);
    return group;
  };
  const rootOf=p=>{while(relations.has(p.uid))p=relations.get(p.uid);return p;};
  const membersByRoot=new Map();
  for(const p of input){const root=rootOf(p);if(!membersByRoot.has(root.uid))membersByRoot.set(root.uid,[]);membersByRoot.get(root.uid).push(p);}
  const groupByMember=new Map();
  for(const members of membersByRoot.values()){
    if(members.length<2)continue;
    const base=members[0],top=members.at(-1),memberUids=members.map(p=>p.uid),groupId=`board-group:${encodeURIComponent(base.uid)}`;
    const group={id:groupId,baseUid:base.uid,rootUid:base.uid,containerIndex:cabinet(base),memberUids,commonFaces:commonFlushFaces(members),alignment:getStackAlignment(members,input,container),selectedFace:null,boardIds:[],connectionPossible:false,issues:[],capacityVerified:false};
    if(!group.commonFaces.length)group.issues.push('整组没有贯穿各层的同一齐平侧面，不能用一根竖向木板连接。');
    for(const direction of group.commonFaces){
      const normal=direction[0],across=normal==='x'?'z':'x',acrossSize=normal==='x'?'w':'l';
      const start=Math.max(...members.map(p=>p[across])),end=Math.min(...members.map(p=>p[across]+p[acrossSize]));
      const t=TIMBER_BLOCKING_INFO.thicknessMm,width=TIMBER_BLOCKING_INFO.widthMm;
      if(end-start<width-EPS){group.issues.push(`${directionName(direction)}：各箱共同贴板宽度不足 ${width} mm。`);continue;}
      const face=base[normal]+(direction[1]==='+'?base[normal==='x'?'l':'w']:0);
      const y=Math.min(...members.map(p=>p.y)),h=Math.max(...members.map(p=>p.y+p.h))-y;
      // Prefer the middle of the common face; deterministic alternatives can
      // route a narrow board around neighbouring boxes without moving cargo.
      const positions=[(start+end-width)/2,start,end-width];
      for(const obstacle of [...input,...strips].filter(p=>cabinet(p)===group.containerIndex)){
        positions.push(obstacle[across]-width,obstacle[across]+obstacle[acrossSize]);
      }
      let lastReason='';
      for(const acrossPosition of [...new Set(positions.map(rounded))]){
        if(acrossPosition<start-EPS||acrossPosition+width>end+EPS)continue;
        const candidate={id:`board:${encodeURIComponent(base.uid)}:${direction}`,groupId,lowerUid:base.uid,upperUid:top.uid,memberUids:[...memberUids],containerIndex:group.containerIndex,direction,x:normal==='x'?face-(direction[1]==='-'?t:0):acrossPosition,y,z:normal==='z'?face-(direction[1]==='-'?t:0):acrossPosition,l:normal==='x'?t:width,w:normal==='z'?t:width,h,connectionModel:TIMBER_BLOCKING_INFO.connectionModel};
        let reason='';
        if(candidate.x<-EPS||candidate.y<-EPS||candidate.z<-EPS||candidate.x+candidate.l>container.l+EPS||candidate.y+candidate.h>container.h+EPS||candidate.z+candidate.w>container.w+EPS)reason='木板超出柜内计算边界';
        else if(input.some(p=>cabinet(p)===candidate.containerIndex&&overlaps(candidate,p)))reason='连续木板位置与包装箱相交';
        else if(strips.some(p=>p.containerIndex===candidate.containerIndex&&overlaps(candidate,p)))reason='连续木板位置与另一根木板相交';
        if(reason){lastReason=reason;continue;}
        strips.push(candidate);group.selectedFace=direction;group.boardIds=[candidate.id];group.connectionPossible=true;break;
      }
      if(group.connectionPossible)break;
      group.issues.push(`${directionName(direction)}：${lastReason||'没有可用的连续木板安装位置'}。`);
    }
    if(group.connectionPossible)group.issues=[];
    groups.push(group);for(const uid of memberUids)groupByMember.set(uid,group);
  }
  for(const upper of input){
    const lower=relations.get(upper.uid);if(!lower)continue;
    const contact=stackSupportGeometry(upper,lower).contact,descendantGroup=descendants(upper),group=groupByMember.get(upper.uid);
    interfaces.push({lowerUid:lower.uid,upperUid:upper.uid,containerIndex:cabinet(upper),groupId:group?.id||null,commonFaces:group?.commonFaces||[],boardIds:group?.boardIds||[],connected:group?.connectionPossible===true,availableDirections:group?.selectedFace?[group.selectedFace]:[],missingDirections:[],upperGroupUids:descendantGroup.map(p=>p.uid),upperGroupMassKg:rounded(descendantGroup.reduce((sum,p)=>sum+p.weight,0)),directionalDemand:demandFor(descendantGroup,lower,contact),issues:group?.issues||[],capacityVerified:false});
  }
  if(groups.length)issues.push('木板、钉子、箱板及连接点承载能力未知；当前为理想刚性连接试算，不能据此认定加固通过。');
  if(groups.some(g=>!g.connectionPossible))issues.push('部分箱组没有连续齐平面或木板安装空间；这些箱组没有在模拟中添加连接约束。');
  return {version:TIMBER_BLOCKING_INFO.version,mode:'flush-face-nailed-board',connectionModel:TIMBER_BLOCKING_INFO.connectionModel,geometryAssumed:true,capacityVerified:false,strips,groups,interfaces,issues};
}
