export const STORAGE_KEY = 'superu-loadlab-v1';
// Usable packing dimensions specified for this project (mm), not a claim about
// every shipping container's surveyed inside dimensions or door opening.
export const CONTAINERS = {
  '40hq': { key:'40hq', label:'40HQ 高柜', l:11800, w:2300, h:2580, payload:26500 },
  '40gp': { key:'40gp', label:'40GP 普柜', l:11800, w:2300, h:2280, payload:26500 },
  '20gp': { key:'20gp', label:'20GP 小柜', l:5800, w:2300, h:2280, payload:28000 },
};
export const SCENARIOS = {
  brake: {name:'陆运急刹',icon:'gauge',short:'前向 0.8g',description:'前向惯性载荷；平滑升载、保持后卸载。参考 CTU Code 道路前向系数，脉冲时长为演示设定。'},
  accelerate: {name:'起步加速',icon:'move-right',short:'后向 0.5g',description:'后向惯性载荷；平滑升载、保持后卸载。参考 CTU Code 道路后向系数，脉冲时长为演示设定。'},
  turnLeft: {name:'左转弯',icon:'corner-up-left',short:'右向惯性 0.5g',description:'车辆左转，包装箱承受右向（+z）惯性载荷；参考道路侧向系数，脉冲时长为演示设定。'},
  turnRight: {name:'右转弯',icon:'corner-up-right',short:'左向惯性 0.5g',description:'车辆右转，包装箱承受左向（−z）惯性载荷；参考道路侧向系数，脉冲时长为演示设定。'},
  turn: {name:'转弯侧向',icon:'corner-up-right',short:'右向惯性 0.5g',description:'旧版侧向工况，与左转弯的右向（+z）惯性载荷一致。',hidden:true,aliasOf:'turnLeft'},
  sea: {name:'海运摇摆',icon:'waves',short:'组合波形 · 演示',description:'采用设定的水平与竖向有效加速度波形，观察往复运动。不是实测海况，也不等同完整船舶六自由度运动。'},
  settle: {name:'静置重力',icon:'arrow-down-to-line',short:'重力 1g',description:'仅施加重力，检查支撑、悬空和初始布置。'},
};
/** Every candidate must finish these same preset cases before model approval. */
export const REQUIRED_SCENARIOS = Object.freeze(['settle','brake','accelerate','turnLeft','turnRight','sea']);
export const GROUP_COLORS = ['#7ba3ce','#77b6b0','#d3ac74','#a7b2ce','#a3c4d2','#b4c39f','#c6a9a0','#99b0c1'];
const base={rotatable:true,stackable:true,maxTopLoad:400,cog:0.5,friction:0.35,supportType:'flat',fragile:false};
export function sampleCargo(){
  return [
    {id:'01',name:'收银台木箱',l:1800,w:800,h:1100,weight:280,qty:2,group:'收银区',maxTopLoad:300},
    {id:'02',name:'高展示柜',l:1200,w:650,h:2100,weight:185,qty:6,group:'展示区',maxTopLoad:80,cog:0.56},
    {id:'03',name:'低柜木箱',l:1200,w:650,h:950,weight:145,qty:6,group:'展示区',maxTopLoad:450},
    {id:'04',name:'墙板包装',l:2400,w:240,h:1200,weight:95,qty:4,group:'墙面',stackable:false,maxTopLoad:0,cog:0.52},
    {id:'05',name:'石材台面箱',l:1600,w:850,h:280,weight:155,qty:3,group:'收银区',maxTopLoad:0,stackable:false,fragile:true},
    {id:'06',name:'座椅组合箱',l:1000,w:850,h:1050,weight:75,qty:4,group:'家具',maxTopLoad:200},
    {id:'07',name:'灯箱包装',l:2200,w:400,h:1200,weight:85,qty:2,group:'墙面',stackable:false,maxTopLoad:0,cog:0.55},
    {id:'08',name:'五金配件箱',l:700,w:500,h:550,weight:38,qty:4,group:'配件',maxTopLoad:180},
  ].map((r,i)=>({...base,...r,color:GROUP_COLORS[i%GROUP_COLORS.length]}));
}
export function stabilityDemo(){
  const cargo=[
    {...base,id:'T1',name:'细高箱 · 高重心',l:1000,w:350,h:2150,weight:180,qty:1,group:'细高箱',cog:0.65,friction:0.65,stackable:false,maxTopLoad:0,color:'#d3ac74'},
    {...base,id:'T2',name:'宽底箱 · 低重心',l:1000,w:1000,h:700,weight:180,qty:1,group:'对照箱',cog:0.35,friction:0.65,maxTopLoad:300,color:'#77b6b0'},
    {...base,id:'T3',name:'低摩擦箱',l:900,w:800,h:850,weight:120,qty:1,group:'滑移箱',cog:0.5,friction:0.15,maxTopLoad:200,color:'#7ba3ce'},
  ];
  const coords=[[900,0,350],[2600,0,400],[4300,0,500]];
  const placements=cargo.map((r,i)=>({...r,uid:`${r.id}-1`,cargoId:r.id,x:coords[i][0],y:0,z:coords[i][2],containerIndex:0,layer:1,rotated:false}));
  return {cargo,placements,containerCount:1,unplaced:[],warnings:[],metrics:{}};
}
export function totals(cargo){ return cargo.reduce((s,r)=>({pieces:s.pieces+r.qty,volume:s.volume+r.l*r.w*r.h*r.qty/1e9,weight:s.weight+r.weight*r.qty}),{pieces:0,volume:0,weight:0}); }
export function normalizeCargo(rows){
  if(!Array.isArray(rows)||!rows.length) throw new Error('没有找到货物数据。');
  if(rows.length>200) throw new Error('当前版本最多支持 200 种包装，请分项目导入。');
  const seen=new Set();
  const result=rows.map((r,i)=>{
    const id=String(r.id??i+1).trim();
    if(!id||seen.has(id)) throw new Error(`第 ${i+1} 行箱号为空或重复：${id}`);
    seen.add(id);
    // Keep source metadata and assumption flags through edits/import/restore.
    // A numeric value copied from a formula is not thereby a measured value.
    const out={...base,...r,id,name:String(r.name||`包装 ${id}`),group:String(r.group||'未分组')};
    // Missing capacity is an explicitly marked trial assumption, never the
    // sample fixtures' 400 kg capacity. Samples already include their own value.
    if(r.maxTopLoad===undefined||(typeof r.maxTopLoad==='string'&&!r.maxTopLoad.trim())){
      out.maxTopLoad=null;
      out.topLoadAssumed=true;
    }
    for(const k of ['l','w','h','weight','qty','cog','friction']) out[k]=Number(out[k]);
    // Explicit null is an unknown structural capacity, not numeric zero.
    if(out.maxTopLoad!==null) out.maxTopLoad=Number(out.maxTopLoad);
    for(const k of ['l','w','h','weight']) if(!Number.isFinite(out[k])||out[k]<=0) throw new Error(`箱号 ${id}：长宽高和毛重必须是大于 0 的数字。`);
    if(!Number.isInteger(out.qty)||out.qty<1||out.qty>500) throw new Error(`箱号 ${id}：数量须为 1–500 的整数。`);
    if(!Number.isFinite(out.cog)||out.cog<0.1||out.cog>0.9) throw new Error(`箱号 ${id}：重心高度应为箱高的 10%–90%。`);
    if(!Number.isFinite(out.friction)||out.friction<0.05||out.friction>0.9) throw new Error(`箱号 ${id}：摩擦系数应为 0.05–0.9。`);
    out.rotatable=out.rotatable!==false;out.stackable=out.stackable!==false;out.fragile=out.fragile===true;
    if(out.maxTopLoad===null){
      if(out.stackable&&out.topLoadAssumed!==true) throw new Error(`箱号 ${id}：未知上压承载须明确标记为假设试排。`);
    }else if(!Number.isFinite(out.maxTopLoad)||out.maxTopLoad<0) throw new Error(`箱号 ${id}：上压限值须为非负有限数字，未知时须明确标记。`);
    out.supportType=out.supportType==='skids'?'skids':'flat';
    if(!out.stackable) out.maxTopLoad=0;
    out.color=/^#[0-9a-f]{6}$/i.test(out.color||'')?out.color:GROUP_COLORS[i%GROUP_COLORS.length];
    return out;
  });
  if(totals(result).pieces>500) throw new Error('当前版本每份清单最多 500 箱，请分项目导入。');
  return result;
}
export function validateContainer(c){
  if(!c||typeof c!=='object'||Array.isArray(c)) throw new Error('柜体尺寸与载重必须是正数。');
  for(const k of ['l','w','h','payload']) if(!Number.isFinite(Number(c[k]))||Number(c[k])<=0) throw new Error('柜体尺寸与载重必须是正数。');
  if(c.l>18000||c.w>4000||c.h>4000) throw new Error('请输入合理的集装箱内尺寸（毫米）。');
  return {...c,l:Number(c.l),w:Number(c.w),h:Number(c.h),payload:Number(c.payload)};
}
/** Resolve a saved preset before recovering its plan. A dimension migration
 * invalidates the old layout and test suite even when individual boxes still fit.
 * Custom/unknown containers are validated without guessing a preset from size.
 * Payload is a separate project input: preserve an explicit limit, or use the
 * existing reference value if the saved preset omitted it.
 */
export function resolveProjectContainer(input){
  if(!input||typeof input!=='object'||Array.isArray(input)) validateContainer(input);
  const key=String(input.key??'').trim().toLowerCase();
  const preset=Object.hasOwn(CONTAINERS,key)?CONTAINERS[key]:null;
  const previousDimensions=Object.fromEntries(['l','w','h'].map(k=>[k,Number.isFinite(Number(input[k]))?Number(input[k]):null]));
  if(!preset) return {container:validateContainer(input),migrated:false,requiresReplan:false,previousDimensions,warning:''};
  const migrated=['l','w','h'].some(k=>Number(input[k])!==preset[k]);
  const container=validateContainer({...input,...preset,payload:input.payload??preset.payload});
  return {
    container,migrated,requiresReplan:migrated,previousDimensions,
    warning:migrated?`${preset.label} 已更新为本项目指定排柜尺寸 ${preset.l} × ${preset.w} × ${preset.h} mm；旧布局和验证结果须重新计算。`:'',
  };
}
export function escapeHtml(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
export const round=(n,d=1)=>Number(n||0).toLocaleString('zh-CN',{maximumFractionDigits:d});
