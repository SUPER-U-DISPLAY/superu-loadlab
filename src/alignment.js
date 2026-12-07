import { commonFlushFaces, STACKING_RULES } from './stacking.js';

/** Geometry-only evidence for the side a whole stack actually rests against.
 * This does not establish wall, door, packaging or securing strength. */
export const ALIGNMENT_VERSION = 'supported-face-contact-no-door-v2';
const EPS = STACKING_RULES.toleranceMm;
const finite = n => typeof n === 'number' && Number.isFinite(n);
const valid = p => p && ['x','y','z','l','w','h'].every(k=>finite(p[k])) && ['l','w','h'].every(k=>p[k]>0);
const overlap = (a,al,b,bl) => Math.max(0,Math.min(a+al,b+bl)-Math.max(a,b));
const byUid = (a,b) => String(a.uid).localeCompare(String(b.uid),'en',{numeric:true});

// Exact union of axis-aligned contact rectangles in a package's side plane.
// Adjacent peers may overlap in projection; never add their areas twice.
function unionArea(rectangles){
  const xs=[...new Set(rectangles.flatMap(r=>[r.x,r.x+r.w]))].sort((a,b)=>a-b);
  let area=0;
  for(let i=1;i<xs.length;i++){
    const a=xs[i-1],b=xs[i];
    const spans=rectangles.filter(r=>r.x<b-EPS&&r.x+r.w>a+EPS).map(r=>[r.y,r.y+r.h]).sort((a,b)=>a[0]-b[0]);
    let length=0,start=null,end=null;
    for(const [lo,hi] of spans){if(start===null){start=lo;end=hi;}else if(lo<=end+EPS)end=Math.max(end,hi);else{length+=end-start;start=lo;end=hi;}}
    if(start!==null)length+=end-start;
    area+=(b-a)*length;
  }
  return area;
}

export function getStackAlignment(membersInput,placementsInput,container){
  const members=Array.isArray(membersInput)?membersInput.filter(valid).slice().sort((a,b)=>a.y-b.y||byUid(a,b)):[];
  const commonFaces=members.length>1&&members.length===membersInput?.length?commonFlushFaces(members):[];
  const memberIds=new Set(members.map(p=>p.uid));
  const peers=(Array.isArray(placementsInput)?placementsInput:[]).filter(p=>valid(p)&&!memberIds.has(p.uid)&&p.containerIndex===members[0]?.containerIndex).sort(byUid);
  const minY=Math.min(...members.map(p=>p.y));
  const supports=commonFaces.map(face=>{
    const axis=face[0],size=axis==='x'?'l':'w',cross=axis==='x'?'z':'x',crossSize=cross==='x'?'l':'w';
    const memberContacts=members.map(p=>{
      const coordinate=p[axis]+(face[1]==='+'?p[size]:0);
      const wallGap=face[1]==='-'?coordinate:Number(container?.[size])-coordinate;
      // The x+ boundary is the door opening. It remains a physical boundary in
      // the dynamics model, but planning must not rely on closing the doors to
      // hold a stack upright or attract an otherwise isolated stack there.
      const door=face==='x+'&&finite(wallGap)&&Math.abs(wallGap)<=EPS;
      const wall=face!=='x+'&&finite(wallGap)&&Math.abs(wallGap)<=EPS;
      const cogY=p.y+p.h*(finite(p.cog)?p.cog:0.5);
      let gapMm=finite(wallGap)&&wallGap>=-EPS?Math.max(0,wallGap):null;
      const neighbors=[],rectangles=[];
      for(const n of peers){
        const height=overlap(p.y,p.h,n.y,n.h),span=overlap(p[cross],p[crossSize],n[cross],n[crossSize]);
        if(height<=EPS||span<=EPS)continue;
        const gap=face[1]==='-'?coordinate-(n[axis]+n[size]):n[axis]-coordinate;
        if(gap<-EPS)continue;
        if(gapMm===null||gap<gapMm)gapMm=Math.max(0,gap);
        if(gap>EPS)continue;
        const atCg=n.y<=cogY+EPS&&n.y+n.h>=cogY-EPS;
        neighbors.push({uid:n.uid,id:n.id,overlapHeightMm:height,overlapSpanMm:span,contactAreaMm2:height*span,atCg});
        rectangles.push({x:Math.max(p[cross],n[cross]),w:span,y:Math.max(p.y,n.y),h:height});
      }
      return {uid:p.uid,wall,door,contact:wall||neighbors.length>0,atCg:wall||neighbors.some(n=>n.atCg),gapMm,coverageRatio:wall?1:Math.min(1,unionArea(rectangles)/(p.h*p[crossSize])),neighbors};
    });
    const contactCount=memberContacts.filter(c=>c.contact).length;
    const wallCount=memberContacts.filter(c=>c.wall).length;
    const cargoCount=memberContacts.filter(c=>c.neighbors.length).length;
    const source=wallCount?(cargoCount?'mixed':'wall'):cargoCount?'cargo':'none';
    return {face,source,fullySupported:members.length>1&&contactCount===members.length,contactCount,upperContactCount:memberContacts.filter((c,i)=>members[i].y>minY+EPS&&c.contact).length,atCgCount:memberContacts.filter(c=>c.atCg).length,coverageRatio:members.length?memberContacts.reduce((s,c)=>s+c.coverageRatio,0)/members.length:0,memberContacts};
  });
  const candidates=supports.filter(s=>s.fullySupported).sort((a,b)=>Number(b.source==='wall')-Number(a.source==='wall')||b.atCgCount-a.atCgCount||b.coverageRatio-a.coverageRatio||commonFaces.indexOf(a.face)-commonFaces.indexOf(b.face));
  const selected=candidates[0];
  const issues=members.length<2?[]:!commonFaces.length?['整列没有贯通各箱的共同齐平侧面。']:!selected?['没有同一齐平侧逐箱接触侧壁、柜内端壁或相邻货物；柜门不作为规划依靠，仅下箱靠边或侧面存在间隙也不算整列有依靠。']:[];
  return {version:ALIGNMENT_VERSION,commonFaces,selectedFace:selected?.face??null,source:selected?.source??'none',fullySupported:!!selected,supportingUids:selected?[...new Set(selected.memberContacts.flatMap(c=>c.neighbors.map(n=>n.uid)))].sort((a,b)=>String(a).localeCompare(String(b),'en',{numeric:true})):[],supports,issues};
}
