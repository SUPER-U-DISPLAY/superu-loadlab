/** Shared packing-support rules. Geometry is millimetres; masses are kg.
 * A geometric support match does not establish a package's structural capacity.
 */
export const STACKING_RULE_VERSION = 'compact-nose-door-modules-v8';
export const STACKING_RULES = Object.freeze({
  version: STACKING_RULE_VERSION,
  toleranceMm: 0.1,
  maxNearEdgeDifferenceRatio: 0.1,
  nearEdgeToleranceAssumed: true,
  maxTotalOverhangRatio: 0.1,
  supportMode: 'single-package',
  sameSpecPriority: true,
  weightOrder: 'soft-preference',
  packingOrder: 'large-tall-single-or-stack-deep-first-with-real-gap-fill',
  stackHeightCountsForOrder: true,
  longitudinalPacking: 'nose-anchored-with-doorward-shape-pockets',
  doorAsPlanningSupport: false,
  alignment: 'supported-shared-flush-face',
  sideBoardThicknessMm: 25,
  sideBoardWidthMm: 100,
  sideBoardGeometryAssumed: true,
  description: '保证完整装入与空间利用率，高大单箱和已成立的高大叠箱组合优先从柜内深处向柜门安排；组合按整体高度与实际占地参与排序。联合比较两侧的高度、配宽和连续衔接，将可合并的空余留到门端；真实同排余缝可以穿插填充。优先同箱规组合叠放；相同或相近的对应边须一端齐平。整列沿靠柜壁或实际相邻货物的依靠侧齐平，把尺寸差留在另一侧；连接木板另找可安装的共同平面。相近边暂按差异不超过较大边的 10% 试排；各方向两端合计外伸均不超过上箱该方向尺寸的 10%。',
  notes: Object.freeze([
    '柜底指远离柜门的柜内最深处（x = 0）。高大单箱与已按真实承托关系成立的叠箱组合共同参与优先排序，组合采用整体高度及实际占地；真实同排余缝可穿插填充。',
    '在同样装全且不增加柜数或占用柜长的候选中，先消除实际可前移的空隙，再比较形状余缝能否合并并移向门端；在这些条件下优先高大模块靠里、两侧由高到低且宽度连续衔接，保留原方案作为回退。',
    '相近边差异的 10% 是暂定试排容差，不是用户已确认的尺寸标准；它与上箱外伸上限 10% 是两个独立条件。',
    '同箱规按放置后的长、宽、高一致判断；同底面而高度不同也可按支撑几何规则叠放。',
    '上箱底面须与一个下箱顶面同高，水平居中重心投影须位于单个下箱的接触矩形内；不合并多箱形成桥接支撑。',
    '上轻下重或同重是排布偏好，不是淘汰较重上箱的硬条件。',
    '明确的上压重量是硬限值；未知上压承载仅允许标注假设的试排，不等于无限承重或承载已经验证。',
    '齐边须沿整列保持同一侧，不能逐层换边或仅按中线对齐；依靠侧按侧壁、柜内端壁或真实相邻货物逐箱接触确定，不能只看下箱是否靠边；柜门不作为规划依靠侧。',
    '箱规相近用于判断是否可叠，连续共同侧面用于判断沿哪侧靠齐；长度相近、宽度不同的上下箱仍可沿同一侧柜壁齐平。',
    '连接板暂按厚 25 mm、宽 100 mm、贯穿整列高度。先保持依靠侧齐平，再寻找真实空余贴板位置；不得只为安放木板把箱组挪离依靠侧。',
    '箱体或真实叠组两端有余位时，向柜内深处移动到保持承托、逐层依靠与板位的最近可行位置；齐边和木板安装不得留下可消除空隙。25 mm 仅为暂定木板厚度，不能一律作为空隙豁免。',
    '组合关系保留每箱真实尺寸、接触范围和重量；木板连接效果与整组在柜底的滑动、倾倒分别检查，连接强度未经验证。',
  ]),
});

const EPS = STACKING_RULES.toleranceMm;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const close = (a,b) => Math.abs(a-b) <= EPS + Number.EPSILON * Math.max(1,Math.abs(a),Math.abs(b)) * 8;
const aligned = (a,al,b,bl) => close(a,b)||close(a+al,b+bl);
/** Provisional dimension matching only; this does not establish support. */
export const nearEdgeMatch = (a,b) => finite(a)&&finite(b)&&a>0&&b>0&&Math.abs(a-b)<=Math.max(a,b)*STACKING_RULES.maxNearEdgeDifferenceRatio+EPS;
const validGeometry = p => p && ['x','y','z','l','w','h'].every(k => finite(p[k])) && p.l>0 && p.w>0 && p.h>0;

/** Test one upper package against one lower package only. The caller must also
 * check container bounds, collisions, and the cumulative load of every ancestor.
 * overhang.x/z are dimensionless fractions: total unsupported length along the
 * axis divided by the UPPER package's length on that axis, including both ends.
 * sameSpec/sameFootprint describe oriented dimensions, not position alignment.
 * alignedAxes keeps its original exact-edge meaning; matchingAxes also includes
 * near edges with a common start or end. Centred near edges do not qualify.
 */
export function stackSupportGeometry(upper,lower){
  const result={
    valid:false,reason:'缺少有效的包装尺寸或坐标。',
    contact:{x:0,z:0,l:0,w:0},overhang:{x:1,z:1},
    sameSpec:false,sameFootprint:false,alignedAxes:[],matchingAxes:[],nearAxes:[],flushFaces:[],edgeDifferenceRatio:{x:1,z:1},usesNearEdgeMatch:false,overlapArea:0,supportRatio:0,
  };
  if(!validGeometry(upper)||!validGeometry(lower)) return result;

  const sameL=close(upper.l,lower.l),sameW=close(upper.w,lower.w);
  result.sameFootprint=sameL&&sameW;
  result.sameSpec=result.sameFootprint&&close(upper.h,lower.h);
  result.edgeDifferenceRatio={x:Math.abs(upper.l-lower.l)/Math.max(upper.l,lower.l),z:Math.abs(upper.w-lower.w)/Math.max(upper.w,lower.w)};
  const x=Math.max(upper.x,lower.x),z=Math.max(upper.z,lower.z);
  const l=Math.max(0,Math.min(upper.x+upper.l,lower.x+lower.l)-x);
  const w=Math.max(0,Math.min(upper.z+upper.w,lower.z+lower.w)-z);
  result.contact={x,z,l,w};
  const unsupportedX=Math.max(0,upper.l-l),unsupportedZ=Math.max(0,upper.w-w);
  result.overhang={x:unsupportedX/upper.l,z:unsupportedZ/upper.w};
  result.overlapArea=l*w;
  result.supportRatio=Math.min(1,result.overlapArea/(upper.l*upper.w));
  if(sameL&&close(upper.x,lower.x)&&close(upper.x+upper.l,lower.x+lower.l)) result.alignedAxes.push('x');
  if(sameW&&close(upper.z,lower.z)&&close(upper.z+upper.w,lower.z+lower.w)) result.alignedAxes.push('z');
  for(const [axis,size] of [['x','l'],['z','w']]){
    if(nearEdgeMatch(upper[size],lower[size])&&aligned(upper[axis],upper[size],lower[axis],lower[size])){
      result.matchingAxes.push(axis);
      if(!result.alignedAxes.includes(axis))result.nearAxes.push(axis);
      if(close(upper[axis],lower[axis])) result.flushFaces.push(`${axis}-`);
      if(close(upper[axis]+upper[size],lower[axis]+lower[size])) result.flushFaces.push(`${axis}+`);
    }
  }

  if(upper.containerIndex!=null&&lower.containerIndex!=null&&upper.containerIndex!==lower.containerIndex){
    result.reason='上下箱必须位于同一集装箱。';
  }else if(!close(upper.y,lower.y+lower.h)){
    result.reason='上箱底面与下箱顶面不在同一标高。';
  }else if(l<=EPS||w<=EPS){
    result.reason='上下箱没有有效的单箱接触面积。';
  }else if(!result.matchingAxes.length){
    result.reason='至少一条对应边尺寸相近（暂按差异 ≤ 较大边的 10%），且沿该轴一端齐平对齐；居中叠放不满足连续侧板要求。';
  }else if(unsupportedX>upper.l*STACKING_RULES.maxTotalOverhangRatio+EPS||unsupportedZ>upper.w*STACKING_RULES.maxTotalOverhangRatio+EPS){
    result.reason='上箱某方向两端合计外伸超过该方向尺寸的 10%。';
  }else{
    const centerX=upper.x+upper.l/2,centerZ=upper.z+upper.w/2;
    if(centerX<x-EPS||centerX>x+l+EPS||centerZ<z-EPS||centerZ>z+w+EPS){
      result.reason='上箱水平居中重心投影未落在单箱接触矩形内。';
    }else{
      result.valid=true;
      result.usesNearEdgeMatch=result.alignedAxes.length===0;
      result.reason='';
    }
  }
  return result;
}

/** Common vertical attachment faces across one connected stack. Relations are
 * reconstructed from real geometry; saved support metadata and array order do
 * not affect the answer. A three-box chain cannot alternate aligned sides. */
export function commonFlushFaces(members){
  if(!Array.isArray(members)||!members.length||!members.every(validGeometry)) return [];
  const directions=['x-','x+','z-','z+'];
  if(members.length===1) return directions;
  const rootY=Math.min(...members.map(p=>p.y));
  if(members.filter(p=>close(p.y,rootY)).length!==1) return [];
  const containerIndex=members[0].containerIndex;
  if(members.some(p=>p.containerIndex!=null&&containerIndex!=null&&p.containerIndex!==containerIndex)) return [];
  for(const upper of members.filter(p=>!close(p.y,rootY))){
    const parents=members.filter(lower=>lower!==upper).map(lower=>stackSupportGeometry(upper,lower)).filter(g=>g.valid);
    if(parents.length!==1) return [];
  }
  return directions.filter(direction=>{
    const axis=direction[0],size=axis==='x'?'l':'w';
    const coordinate=p=>p[axis]+(direction[1]==='+'?p[size]:0);
    // Eligibility already requires a near corresponding dimension and a flush
    // end in stackSupportGeometry. A physical side plane can be perpendicular
    // to the OTHER dimension: e.g. similar lengths with very different widths
    // may share the same wall-facing long side. Do not confuse these two gates.
    return members.every(p=>close(coordinate(p),coordinate(members[0])));
  });
}

/** This accepts an explicit unknown-capacity TRIAL, not verified strength.
 * Callers retain maxTopLoad:null and topLoadAssumed:true in plans and reports.
 */
export function canSupportLoad(lower,cumulativeLoad){
  if(!lower||lower.stackable!==true||!finite(cumulativeLoad)||cumulativeLoad<0) return false;
  if(lower.maxTopLoad===null) return lower.topLoadAssumed===true;
  if(!finite(lower.maxTopLoad)||lower.maxTopLoad<0) return false;
  // Only floating-point rounding is tolerated here; the geometric 0.1 mm
  // tolerance is deliberately not reused as a mass allowance.
  const rounding=Number.EPSILON*Math.max(1,lower.maxTopLoad,cumulativeLoad)*8;
  return cumulativeLoad<=lower.maxTopLoad+rounding;
}
