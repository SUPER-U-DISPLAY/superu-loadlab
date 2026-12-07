import * as XLSX from 'xlsx';
import { normalizeCargo, resolveProjectContainer, escapeHtml, SCENARIOS, round } from './model.js';
import { getReleaseStatus, fingerprintCase, REQUIRED_SCENARIOS, MOTION_THRESHOLDS } from './workflow.js';
import { evaluateSimulationResult, PHYSICS_INFO } from './physics.js';
import { STACKING_RULE_VERSION, STACKING_RULES, stackSupportGeometry } from './stacking.js';
import { buildTimberBlocking, TIMBER_BLOCKING_INFO } from './timber.js';
import { getLoadingOrder, LOADING_ORDER_RULES } from './loading-order.js';
import { getPackingQuality, PACKING_QUALITY_RULES } from './packing-quality.js';
import { parseNumericPackageIds } from './package-labels.js';

export const PACKING_MIGRATION_WARNING = '排放规则已更新：箱体或真实叠组须向柜底压紧，可合并余位集中到门端；在不牺牲柜数、利用率和紧凑度的前提下，逐箱最大化前后左右四面与其他箱体或柜壁的接触；高大单箱或成立的高大叠箱组合仍优先靠柜底深处。能两端贴靠的优先形成双端接触；不能两端贴靠时，深处一端优先靠箱或深端壁，避免中段两头留空；左右侧接触也尽量最大化，无法贴靠的少数余位集中在柜门端。柜门不作为规划依靠侧，柜门开口不算墙；实际承托、逐层依靠和连续板位分别核查。已清除旧箱位，按全清单重新排柜；原有运输测试不能沿用，须重新完成排放复核和全部工况。';
const obsoleteMigrationWarnings = new Set([
  '排放规则已更新：高大单箱或成立的高大叠箱组合优先靠柜底深处，真实填缝可穿插；两侧连续配宽并优化高度利用，可合并余位集中留在柜门端。柜门不作为规划依靠侧，可消除空段或缺少连续板位的排法须调整。已清除旧箱位，按全清单重新排柜；原有运输测试不能沿用，须重新完成排放复核和全部工况。',
  '排放规则已更新：大高箱优先靠柜底深处；柜门不作为规划依靠侧，可消除的中间空段、孤立叠组和缺少连续板位的排法须调整。已清除旧箱位，按当前规则重新排柜；原有运输测试不能沿用，须重新完成排放复核和全部工况。',
  '项目使用旧版叠放规则，已清除旧箱位；将按大高箱优先靠柜底深处、实际塞缝例外和有依靠侧齐平重新排柜，核对连接板安装位置、外伸规则并重新测试。',
  '项目使用旧版叠放规则，已清除旧箱位；将按靠柜壁或实际相邻货物的一侧齐平重新排柜，核对连接板安装位置、外伸规则并重新测试。',
  '项目使用旧版装入顺序规则，已清除旧箱位；将按大高箱优先靠柜底深处、实际塞缝例外重新排柜并重新测试。',
  '组合规则已更新：已按相近边与外伸条件重新排柜，旧的测试状态不沿用。',
  '组合规则已更新：已按整组同侧齐边、连接板空间与外伸条件重新排柜，旧的测试状态不沿用。',
  '排柜顺序已更新：大高单箱优先靠柜内深处，同排余缝可穿插小件；已重新排柜，原有测试需重新运行。',
]);
/** Remove only known, superseded system migration messages. Cargo notes and
 * all other warnings remain unchanged, including structured warning records. */
export function cleanMigrationWarnings(warnings = []) {
  return Array.isArray(warnings) ? warnings.filter(warning=>typeof warning!=='string'||!obsoleteMigrationWarnings.has(warning.trim())) : [];
}

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const keyOf = value => String(value ?? '').toLowerCase().replace(/毫米/g,'mm').replace(/厘米/g,'cm').replace(/米/g,'m').replace(/千克|公斤/g,'kg').replace(/kgs\b/g,'kg').replace(/ctns\b/g,'ctn').replace(/[\s\u3000()（）\[\]【】_\-:：.%％/\\]/g, '');
const ALIASES = {
  id: ['箱号','箱唛','包装编号','箱编号','序号','编号','id','boxno','caseno','packageid','cartonno','ctnno'],
  name: ['名称','产品名称','货物名称','包装名称','品名','name','description','product','descriptionchinese','中文品名'],
  nameEnglish:['英文品名','descriptionenglish','englishdescription'],
  l: ['长','长度','长mm','长度mm','长cm','长度cm','长m','长度m','length','lengthmm','lengthcm','lengthm','l','lmm','lcm','lm'],
  w: ['宽','宽度','宽mm','宽度mm','宽cm','宽度cm','宽m','宽度m','width','widthmm','widthcm','widthm','w','wmm','wcm','wm'],
  h: ['高','高度','高mm','高度mm','高cm','高度cm','高m','高度m','height','heightmm','heightcm','heightm','h','hmm','hcm','hm'],
  weight: ['毛重','毛重kg','毛重kgctn','单箱毛重','单箱毛重kg','重量','重量kg','weight','weightkg','grossweight','grossweightkg','grossweightkgctn','gw','gwkg'],
  qty: ['数量','件数','箱数','qty','quantity','pieces','包装数量箱','包装数量','packageqtyctn','packageqty','numberofcartons','cartons'],
  itemsPerBox:['箱内数量件','箱内数量','qtypackedperpcsctn','qtypackedper','pcsctn'],
  orderQty:['货物总数件','货物总数','orderqtypcs','orderqty'],
  volumePerBox:['每箱体积','每箱体积m³','measurementcbmctn','volumecbmctn','cbmctn'],
  totalVolume:['合计方数','总体积','measurementtotalcbm','totalcbm'],
  totalWeight:['总毛重','总毛重kg','总毛重kgctn','totalgrossweight','totalgrossweightkg'],
  notes:['箱内配件备注','配件备注','备注','包装备注','itemscontainedinctn','remarks','notes'],
  group: ['分组','组别','区域','产品分组','group'],
  rotatable: ['可旋转','允许旋转','水平旋转','可水平旋转','rotatable'],
  stackable: ['可堆叠','允许堆叠','可叠放','允许叠放','stackable'],
  maxTopLoad: ['上压限值','上压限值kg','最大上压','最大上压kg','可堆载重','可堆载重kg','maxtopload','maxtoploadkg'],
  cog: ['重心高度','重心高度百分比','重心百分比','重心','cog','cogheight','cogheightpercent'],
  friction: ['摩擦系数','摩擦','friction','frictioncoefficient'],
  supportType: ['底部支撑','支撑方式','底部类型','supporttype','support'],
  fragile: ['易碎','易碎品','fragile'],
};
const LOOKUP = new Map(Object.entries(ALIASES).flatMap(([field, names]) => names.map(name => [keyOf(name), field])));

function blank(value) { return value === undefined || value === null || String(value).trim() === ''; }

function numberValue(value) {
  if (typeof value === 'number') return value;
  if (blank(value)) return NaN;
  const text = String(value).trim().replace(/[,，]/g, '').replace(/\s*(mm|kg|毫米|公斤|千克|%|％)\s*$/i, '').trim();
  return /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) ? Number(text) : NaN;
}

function booleanValue(value, fallback, field, id) {
  if (blank(value)) return fallback;
  if (typeof value === 'boolean') return value;
  if (value === 1 || /^(是|可|可以|允许|true|yes|y|1)$/i.test(String(value).trim())) return true;
  if (value === 0 || /^(否|不|不可|不允许|禁止|false|no|n|0)$/i.test(String(value).trim())) return false;
  throw new Error(`箱号 ${id}：“${field}”请填写“是”或“否”。`);
}

function worksheetReader(sheet) {
  const cells=Object.entries(sheet).filter(([address,cell])=>/^[A-Z]+[0-9]+$/.test(address) && (!blank(cell?.v)||cell?.f));
  const decoded=cells.map(([address])=>XLSX.utils.decode_cell(address));
  const lastRow=decoded.length?Math.max(...decoded.map(p=>p.r)):-1;
  const lastCol=decoded.length?Math.max(...decoded.map(p=>p.c)):-1;
  const raw=(r,c)=>sheet[XLSX.utils.encode_cell({r,c})];
  const merged=(r,c)=>{
    const own=raw(r,c);
    if(!blank(own?.v))return own;
    const range=(sheet['!merges']||[]).find(m=>r>=m.s.r&&r<=m.e.r&&c>=m.s.c&&c<=m.e.c);
    return range?raw(range.s.r,range.s.c):own;
  };
  return {lastRow,lastCol,raw,merged};
}

function headerScore(field,text) {
  const key=keyOf(text);
  if(field==='id')return /^(箱号|箱唛|ctnno|boxno|caseno|cartonno)$/.test(key)?130:60;
  if(field==='qty')return /包装|package|carton|ctn|箱数/.test(key)?130:60;
  if(field==='name')return /品名|chinese|中文/.test(key)?130:80;
  return 100;
}

function dimensionFactor(texts) {
  for(const raw of [...texts].reverse()) {
    const text=String(raw).toLowerCase().replace(/毫米/g,'mm').replace(/厘米/g,'cm').replace(/公尺|米/g,'m');
    if(/(^|[^a-z])mm([^a-z]|$)/.test(text)||/^(length|width|height|[lwh])mm$/.test(keyOf(text)))return 1;
    if(/(^|[^a-z])cm([^a-z]|$)/.test(text)||/^(length|width|height|[lwh])cm$/.test(keyOf(text)))return 10;
    if(/(^|[^a-z])m([^a-z]|$)/.test(text)||/^(length|width|height|[lwh])m$/.test(keyOf(text)))return 1000;
  }
  return 1;
}

function dimensionValue(value,texts=[]) {
  if(typeof value==='number')return value*dimensionFactor(texts);
  const text=String(value??'').trim().replace(/[,，]/g,'');
  const match=text.match(/^([-+]?(?:\d+(?:\.\d*)?|\.\d+))\s*(mm|cm|m|毫米|厘米|米)?$/i);
  if(!match)return NaN;
  const units={mm:1,'毫米':1,cm:10,'厘米':10,m:1000,'米':1000};
  return Number(match[1])*(match[2]?units[match[2].toLowerCase()]:dimensionFactor(texts));
}

/** Read adjacent header bands and merged labels. Package count and per-package
 * mass have their own aliases; item counts and total mass cannot substitute. */
function findWorksheetHeader(reader) {
  for(let end=0;end<=Math.min(reader.lastRow,19);end++) {
    const columns=new Map(),scores=new Map(),textsByCol=new Map();
    for(let c=0;c<=reader.lastCol;c++) {
      const texts=[];
      for(let r=Math.max(0,end-2);r<=end;r++) {
        const value=reader.merged(r,c)?.v;
        if(!blank(value))texts.push(String(value));
      }
      textsByCol.set(c,texts);
      for(const value of texts) {
        const field=LOOKUP.get(keyOf(value));
        if(!field)continue;
        const score=headerScore(field,value);
        if(!scores.has(field)||score>scores.get(field)){columns.set(field,c);scores.set(field,score);}
      }
    }
    if(['l','w','h'].every(key=>columns.has(key)))return {end,columns,textsByCol};
  }
  return null;
}

function sourceValue(reader,row,col,{descriptive=false,formatted=false}={}) {
  const cell=descriptive?reader.merged(row,col):reader.raw(row,col);
  if(!cell)return '';
  return formatted&&typeof cell.w==='string'?cell.w:cell.v??'';
}

function estimateWeightSource(reader,row,header) {
  const weightColumn=header.columns.get('weight');
  const cell=reader.raw(row,weightColumn);
  if(!cell?.f)return {weightSource:'provided',weightAssumed:false};
  const formula=String(cell.f),expr=formula.replace(/^=/,'').replace(/[\s$]/g,'').toUpperCase();
  const source={weightFormula:formula,weightSource:'formula',weightAssumed:true};
  // Classify only explicit source formulas. Never infer a new weight from volume
  // and never use this parsed expression to replace an absent cached mass.
  const multiplied=expr.match(/^([A-Z]+[1-9]\d*)\*([0-9]+(?:\.[0-9]+)?)$/)||expr.match(/^([0-9]+(?:\.[0-9]+)?)\*([A-Z]+[1-9]\d*)$/);
  const divided=expr.match(/^([A-Z]+[1-9]\d*)\/([0-9]+(?:\.[0-9]+)?)$/);
  if(!multiplied&&!divided)return source;
  const pair=multiplied||divided;
  const reference=/^[A-Z]/.test(pair[1])?pair[1]:pair[2];
  const constant=Number(/^[A-Z]/.test(pair[1])?pair[2]:pair[1]);
  const coordinate=XLSX.utils.decode_cell(reference);
  if(coordinate.r!==row||coordinate.c!==header.columns.get('volumePerBox')||!(constant>0))return source;
  const volume=numberValue(reader.raw(coordinate.r,coordinate.c)?.v);
  const l=dimensionValue(reader.raw(row,header.columns.get('l'))?.v,header.textsByCol.get(header.columns.get('l')));
  const w=dimensionValue(reader.raw(row,header.columns.get('w'))?.v,header.textsByCol.get(header.columns.get('w')));
  const h=dimensionValue(reader.raw(row,header.columns.get('h'))?.v,header.textsByCol.get(header.columns.get('h')));
  const exactVolume=l*w*h/1e9;
  const density=divided?1/constant:constant;
  const mass=numberValue(cell.v);
  if(Number.isFinite(volume)&&Math.abs(volume-exactVolume)<=Math.max(1e-8,exactVolume*1e-6)&&Math.abs(mass-volume*density)<=Math.max(1e-8,Math.abs(mass)*1e-6)) {
    source.weightSource='volume-density-estimate';
    source.weightDensityKgM3=density;
  }
  return source;
}

function readWorksheetCargo(sheet,sheetName,warnings) {
  const reader=worksheetReader(sheet),header=findWorksheetHeader(reader);
  if(!header)return null;
  const {columns}=header;
  if(!columns.has('weight'))throw new Error(`工作表“${sheetName}”缺少“毛重(kg)”列；重量不能估算，请补充后导入。`);
  const items=[],summaries=[];
  const descriptive=new Set(['name','nameEnglish','group','notes']);
  for(let row=header.end+1;row<=reader.lastRow;row++) {
    const rowValues=Array.from({length:reader.lastCol+1},(_,c)=>reader.raw(row,c)?.v??'');
    if(!rowValues.some(value=>!blank(value)))continue;
    const mapped=Object.fromEntries([...columns].map(([key,col])=>[key,sourceValue(reader,row,col,{descriptive:descriptive.has(key),formatted:key==='id'})]));
    const dimensionValues=['l','w','h'].map(key=>numberValue(mapped[key]));
    const allDimensions=dimensionValues.every(n=>Number.isFinite(n)&&n>0);
    const summaryLabel=/^(合计|总计|汇总|总数|货物总数量|总重量|总毛重|总方数|total(?:\s.*)?|subtotal)$/i;
    const summary=rowValues.some(v=>summaryLabel.test(String(v).trim()));
    if(summary&&!allDimensions&&(blank(mapped.id)||summaryLabel.test(String(mapped.id).trim())||summaryLabel.test(String(mapped.name).trim()))) {
      summaries.push({qty:numberValue(mapped.qty),totalVolume:numberValue(mapped.totalVolume),totalWeight:numberValue(mapped.totalWeight)});continue;
    }
    const repeatedHeader=['l','w','h'].every(key=>LOOKUP.get(keyOf(mapped[key]))===key);
    if(repeatedHeader)continue;
    if(!['l','w','h'].some(key=>!blank(mapped[key]))&&blank(mapped.id)&&blank(mapped.name))continue;
    for(const key of ['l','w','h']) {
      const factor=dimensionFactor(header.textsByCol.get(columns.get(key)));
      mapped[key]=dimensionValue(mapped[key],header.textsByCol.get(columns.get(key)));
      if(factor!==1)warnings.push(`工作表“${sheetName}”尺寸已按表头单位转换为 mm。`);
    }
    const weightCell=reader.raw(row,columns.get('weight'));
    if(weightCell?.f&&(!Number.isFinite(weightCell.v)||weightCell.v<=0))throw new Error(`工作表“${sheetName}”第 ${row+1} 行毛重公式没有有效缓存值，请在 Excel 中重新计算并保存；系统不会补造重量。`);
    mapped.name=blank(mapped.name)?mapped.nameEnglish:mapped.name;
    mapped.sourceSheet=sheetName;mapped.sourceRow=row+1;
    mapped.notes=String(mapped.notes||'');
    Object.assign(mapped,estimateWeightSource(reader,row,header));
    items.push(mapped);
  }
  if(!items.length)return {items,header};
  const sums={qty:items.reduce((s,p)=>s+(blank(p.qty)?1:numberValue(p.qty)),0),totalVolume:items.reduce((s,p)=>s+p.l*p.w*p.h/1e9*(blank(p.qty)?1:numberValue(p.qty)),0),totalWeight:items.reduce((s,p)=>s+numberValue(p.weight)*(blank(p.qty)?1:numberValue(p.qty)),0)};
  for(const summary of summaries) for(const key of ['qty','totalVolume','totalWeight']) {
    if(Number.isFinite(summary[key])&&Number.isFinite(sums[key])&&Math.abs(summary[key]-sums[key])>Math.max(key==='qty'?0:0.01,Math.abs(summary[key])*1e-6))warnings.push(`工作表“${sheetName}”${{qty:'包装箱数',totalVolume:'体积',totalWeight:'毛重'}[key]}汇总与逐行数据不一致，已保留逐行数据，请复核。`);
  }
  return {items,header};
}

function prepareCargo(rows, warnings, { spreadsheet = false } = {}) {
  const warn = text => { if (!warnings.includes(text)) warnings.push(text); };
  const mapped = rows.map((row, i) => {
    const r = { ...row };
    const id = blank(r.id) ? String(i + 1).padStart(2, '0') : String(r.id).trim();
    if (blank(r.id)) warn('部分箱号为空，已按数据顺序生成箱号；请与实际唛头核对。');
    for (const field of ['l', 'w', 'h', 'weight']) {
      r[field] = numberValue(r[field]);
      if (!Number.isFinite(r[field]) || r[field] <= 0) {
        const label = { l: '长度', w: '宽度', h: '高度', weight: '毛重' }[field];
        throw new Error(`箱号 ${id}：${label}缺失或无效，必须填写大于 0 的数字（尺寸用 mm，毛重用 kg）。`);
      }
    }
    if(r.weightSource==='volume-density-estimate') {
      r.weightAssumed=true;
      warn(`原表存在“每箱体积 × 密度”估算毛重${Number.isFinite(r.weightDensityKgM3)?`（源密度 ${r.weightDensityKgM3} kg/m³）`:''}；已读取原公式缓存数值作试算，不能视为实称重量。`);
    } else if(r.weightFormula) {
      r.weightAssumed=true;
      r.weightSource=r.weightSource||'formula';
      warn('部分毛重来自原表公式计算，已保留公式与原始缓存值；请核对是否为实际称重。');
    } else r.weightSource=r.weightSource||'provided';
    if (blank(r.qty)) { r.qty = 1; warn('未填数量的项目暂按 1 箱导入，请核对。'); }
    else r.qty = numberValue(r.qty);
    if (/^\d+(?:\s*[,，、]\s*\d+)+$/.test(id) || /^\d+\s*(?:--?|–|—|~|～)\s*\d+$/.test(id)) {
      if (!parseNumericPackageIds(id,r.qty)) warn(`箱号 ${id} 的范围或列表与包装箱数不一致，已保留原箱号并加序号；请核对实际唛头。`);
    }
    if (blank(r.cog)) { r.cog = 0.5; r.cogAssumed = true; warn('部分重心高度未提供，暂按箱高的 50%；模拟前请校准。'); }
    else {
      const percent = /[%％]/.test(String(r.cog));
      r.cog = numberValue(r.cog);
      if (spreadsheet && (percent || r.cog > 1)) r.cog /= 100;
    }
    if (blank(r.friction)) { r.friction = 0.3; r.frictionAssumed = true; warn('部分摩擦系数未提供，暂按 0.30；此为待校准假设。'); }
    else r.friction = numberValue(r.friction);
    const stackPermissionMissing=blank(r.stackable),topLoadMissing=blank(r.maxTopLoad);
    r.stackable = booleanValue(r.stackable, true, '可堆叠', id);
    if(!r.stackable)r.maxTopLoad=0;
    else if(topLoadMissing){r.maxTopLoad=null;r.topLoadAssumed=true;}
    else r.maxTopLoad=numberValue(r.maxTopLoad);
    if(r.stackable&&(stackPermissionMissing||topLoadMissing))warn('按当前授权规则，未明确禁止堆叠的包装允许按同箱规/同侧齐边及10%外伸规则试排；允许上压未知时保留“未知”，不等于验证包装承载能力。');
    if (blank(r.rotatable)) { r.rotatableAssumed = true; warn('部分项目未提供旋转许可，暂按不可水平旋转；可在清单中修改。'); }
    r.rotatable = booleanValue(r.rotatable, false, '可旋转', id);
    r.fragile = booleanValue(r.fragile, false, '易碎', id);
    if (blank(r.supportType)) {
      r.supportType = 'flat';
      r.supportAssumed = true;
      warn('部分底部支撑未提供，暂按整底接触；如为滑木或支脚，请先修改。');
    } else if (/^(flat|整底|整底板|平底|整底接触)$/i.test(String(r.supportType).trim())) r.supportType = 'flat';
    else if (/^(skids|滑木|双滑木|两条滑木)$/i.test(String(r.supportType).trim())) r.supportType = 'skids';
    else throw new Error(`箱号 ${id}：底部支撑目前支持“整底”或“两条滑木”，请核对实际结构。`);
    // Keep imported assumption flags so a save/reopen does not turn an estimate
    // into an apparently measured parameter.
    for (const [flag, label] of [['weightAssumed','毛重来源'],['cogAssumed','重心高度'],['frictionAssumed','摩擦系数'],['supportAssumed','底部支撑'],['rotatableAssumed','旋转许可'],['topLoadAssumed','叠放承载']]) {
      if (r[flag] === true) warn(`存在待核对的${label}假设；已随清单保留标记。`);
    }
    return { ...r, id };
  });
  return normalizeCargo(mapped);
}

/** Import worksheet cargo or a saved project. A supplied layout is intentionally
 * not trusted here: the application validates restored geometry before using it. */
export async function importCargoFile(file) {
  if (!file || typeof file.arrayBuffer !== 'function') throw new Error('请选择 Excel、CSV 或项目 JSON 文件。');
  if (file.size > MAX_FILE_BYTES) throw new Error('文件超过 10 MB，请导出仅包含装箱清单的工作簿。');
  const filename = String(file.name || '装箱清单');
  const stem = filename.replace(/\.[^.]+$/, '');
  const warnings = [];
  if (/\.json$/i.test(filename) || file.type === 'application/json') {
    let data;
    try { data = JSON.parse(await file.text()); }
    catch { throw new Error('项目 JSON 无法解析，请选择由本系统保存的项目文件。'); }
    if (!data || Array.isArray(data) || data.version !== 1 || !Array.isArray(data.cargo)) throw new Error('项目文件格式不受支持，需包含 version: 1 与 cargo 清单。');
    const cargo = prepareCargo(data.cargo, warnings);
    const containerMigration = data.container ? resolveProjectContainer(data.container) : undefined;
    const container = containerMigration?.container;
    if(containerMigration?.warning)warnings.push(containerMigration.warning);
    const packingRulesMigration = data.packingRules && typeof data.packingRules==='object' && Object.hasOwn(data.packingRules,'version') && data.packingRules.version!==STACKING_RULE_VERSION
      ? { fromVersion:data.packingRules.version, toVersion:STACKING_RULE_VERSION, requiresReplan:true, warning:PACKING_MIGRATION_WARNING }
      : undefined;
    if(packingRulesMigration)warnings.push(packingRulesMigration.warning);
    const loadingRulesMigration = data.loadingRules && typeof data.loadingRules==='object' && Object.hasOwn(data.loadingRules,'version') && data.loadingRules.version!==LOADING_ORDER_RULES.version
      ? { fromVersion:data.loadingRules.version, toVersion:LOADING_ORDER_RULES.version, requiresReplan:true, warning:PACKING_MIGRATION_WARNING }
      : undefined;
    if(loadingRulesMigration&&!warnings.includes(loadingRulesMigration.warning))warnings.push(loadingRulesMigration.warning);
    const packingQualityRulesMigration = data.packingQualityRules && typeof data.packingQualityRules==='object' && Object.hasOwn(data.packingQualityRules,'version') && data.packingQualityRules.version!==PACKING_QUALITY_RULES.version
      ? { fromVersion:data.packingQualityRules.version, toVersion:PACKING_QUALITY_RULES.version, requiresReplan:true, warning:PACKING_MIGRATION_WARNING }
      : undefined;
    if(packingQualityRulesMigration&&!warnings.includes(packingQualityRulesMigration.warning))warnings.push(packingQualityRulesMigration.warning);
    const importWarnings = cleanMigrationWarnings(data.importWarnings).filter(v=>typeof v==='string').slice(0,200);
    for (const warning of importWarnings) if (!warnings.includes(warning)) warnings.push(warning);
    let scenario, strength;
    if (data.scenario !== undefined) {
      if (typeof data.scenario !== 'string' || !Object.hasOwn(SCENARIOS,data.scenario)) throw new Error('项目中的运输工况无效。');
      scenario = data.scenario;
    }
    if (data.strength !== undefined) {
      strength = Number(data.strength);
      if (!Number.isFinite(strength) || strength < 0.5 || strength > 1.5) throw new Error('项目中的载荷幅值应在 0.5–1.5 之间。');
    }
    const requiresReplan=containerMigration?.requiresReplan||packingRulesMigration?.requiresReplan||loadingRulesMigration?.requiresReplan||packingQualityRulesMigration?.requiresReplan;
    const plan=requiresReplan?undefined:data.plan&&typeof data.plan==='object'?{...data.plan,...(Array.isArray(data.plan.warnings)?{warnings:cleanMigrationWarnings(data.plan.warnings)}:{})}:data.plan;
    return { cargo, projectName: String(data.projectName || stem), container, plan, containerMigration, packingRulesMigration, loadingRulesMigration, packingQualityRulesMigration, scenario, strength, importWarnings, isProject: true, warnings };
  }
  if (!/\.(xlsx|xls|csv)$/i.test(filename)) throw new Error('支持 .xlsx、.xls、.csv 和本系统 .json 项目文件。');
  let workbook;
  try {
    workbook = /\.csv$/i.test(filename)
      ? XLSX.read((await file.text()).replace(/^\uFEFF/, ''), { type: 'string', raw: true })
      : XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false, sheetStubs: true });
  } catch { throw new Error('无法读取工作簿，请确认文件未加密且格式正确。'); }
  const allItems=[],sourceSheets=[],ignoredSheets=[];
  for (const sheetName of workbook.SheetNames) {
    const parsed=readWorksheetCargo(workbook.Sheets[sheetName],sheetName,warnings);
    if(parsed?.items.length){allItems.push(...parsed.items);sourceSheets.push(sheetName);}
    else ignoredSheets.push(sheetName);
  }
  if(!allItems.length)throw new Error('前 20 行中没有找到包含货物的长宽高表头。支持多层合并表头；请核对尺寸和每箱毛重列。');
  const cargo=prepareCargo(allItems,warnings,{spreadsheet:true});
  if(sourceSheets.length>1)warnings.push(`已合并 ${sourceSheets.length} 个装箱工作表：${sourceSheets.join('、')}；箱号须在整个项目内唯一。`);
  if(ignoredSheets.length)warnings.push(`以下工作表没有识别到装箱数据，未并入清单：${ignoredSheets.join('、')}。`);
  return {cargo,projectName:stem,isProject:false,sourceSheets,warnings:[...new Set(warnings)]};
}

export function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function downloadTemplate() {
  const header = ['箱号','名称','长度(mm)','宽度(mm)','高度(mm)','毛重(kg)','数量','分组','可旋转','可堆叠','上压限值(kg)','重心高度(%)','摩擦系数','底部支撑','易碎'];
  const worksheet = XLSX.utils.aoa_to_sheet([
    header,
    ['01','低柜木箱',1200,650,950,145,2,'展示区','是','是',350,50,0.3,'整底','否'],
    ['02','细高展示柜',1100,400,2100,180,1,'展示区','是','否',0,60,0.3,'两条滑木','是'],
  ]);
  worksheet['!cols'] = header.map((_, i) => ({ wch: i === 1 ? 22 : i === 7 || i === 13 ? 16 : 15 }));
  worksheet['!rows'] = [{ hpt: 28 }, { hpt: 24 }, { hpt: 24 }];
  const instructions = XLSX.utils.aoa_to_sheet([
    ['SUPER U 装柜实验室 · 导入说明'],
    ['填写外包装长宽高（mm）与实际毛重（kg），重量不可留空。'],
    ['重心高度为箱高的百分比，例如 60 表示重心离底面为箱高的 60%。'],
    ['可旋转仅表示允许水平旋转 90°；本版不会侧放或倒置。'],
    ['按当前授权规则，缺堆叠资料时允许规则试排，上压限值保留未知；明确“否”或数值 0 仍限制叠放。'],
    ['优先同箱规组合叠放；异规格至少一条对应边相近并在同一侧齐平，各方向两端总外伸≤上箱该方向尺寸10%。'],
    ['上下箱沿靠柜壁或实际相邻货物的共同侧面齐平；另核对连续木板安装位置，木板分别钉在每箱上，连接强度待核实。'],
    ['上轻下重或同重为排布偏好；未知上压不表示包装强度已验证。'],
    ['摩擦系数、重心和滑木模板必须按实物校准。样例参数不是材料认证值。'],
    ['底部支撑可填写“整底”或“两条滑木”。其他托盘、支脚结构需另建模型。'],
    ['箱号须唯一；数量大于 1 时会展开成独立箱号。示例数据请替换。'],
    ['导入会读取所有识别到装箱表头的工作表；不同工作表不得出现重复箱号。'],
  ]);
  instructions['!cols'] = [{ wch: 105 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, worksheet, '装箱清单');
  XLSX.utils.book_append_sheet(wb, instructions, '填写说明');
  const bytes = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  downloadBlob('SUPER_U_装箱单模板.xlsx', new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
}

const finite = (n, fallback = 0) => Number.isFinite(Number(n)) ? Number(n) : fallback;
const safeColor = color => /^#[0-9a-f]{6}$/i.test(color || '') ? color : '#9bbbd8';

/** Vector plan, x runs left to right and z runs top to bottom. Coordinates and
 * labels are escaped; generated markup can be inserted or exported directly. */
export function makePlanSVG(placements, container, layer = 'all', selected = null) {
  const L = finite(container?.l, 12032), W = finite(container?.w, 2352);
  if (L <= 0 || W <= 0) throw new Error('无法绘制平面图：柜体尺寸无效。');
  const width = 1200, pad = 42, top = 48, scale = (width - pad * 2) / L;
  const depth = W * scale, height = Math.ceil(depth + top + 55);
  const list = (placements || []).filter(p => layer === 'all' || Number(p.layer || 1) === Number(layer)).sort((a,b) => finite(a.y) - finite(b.y));
  const rects = list.map((p, index) => {
    const x = pad + finite(p.x) * scale, y = top + finite(p.z) * scale;
    const w = Math.max(0.5, finite(p.l) * scale), h = Math.max(0.5, finite(p.w) * scale);
    const isSelected = String(p.uid) === String(selected);
    const upper = layer === 'all' && finite(p.y) > 0;
    const rawLabel = String(p.displayId || p.id || p.cargoId || index + 1);
    const label = rawLabel.endsWith('#')?rawLabel:`${rawLabel}#`;
    const compactHeight = w > 104 && h > 34;
    const displayLabel = compactHeight?`${label} H${p.h}`:label;
    const heading = `${label} · ${p.name || ''}\n${p.l} × ${p.w} × ${p.h} mm · ${p.weight} kg${p.weightAssumed?'（原表估算）':''}\n底标高 ${round(p.y,0)} mm`;
    const font = Math.min(20, Math.max(10, Math.min(w / Math.max(3, displayLabel.length) * 1.5, h * 0.3)));
    const showSize = w > 104 && h > 49;
    return `<g data-uid="${escapeHtml(p.uid)}" tabindex="0" role="button" aria-label="${escapeHtml(heading)}"><title>${escapeHtml(heading)}</title><rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" rx="2" fill="${safeColor(p.color)}" fill-opacity="${upper ? '.48' : '.75'}" stroke="${isSelected ? '#1465df' : '#607a91'}" stroke-width="${isSelected ? 3.2 : 1.2}" ${upper ? 'stroke-dasharray="6 4"' : ''}/><text x="${(x+w/2).toFixed(2)}" y="${(y+h/2-(showSize?7:0)).toFixed(2)}" text-anchor="middle" dominant-baseline="middle" font-size="${font.toFixed(1)}" font-weight="650" fill="#18354d">${escapeHtml(displayLabel)}</text>${showSize ? `<text x="${(x+w/2).toFixed(2)}" y="${(y+h/2+15).toFixed(2)}" text-anchor="middle" font-size="12" fill="#35546d">${escapeHtml(`${p.l} × ${p.w}`)}</text>` : ''}</g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="集装箱${layer === 'all' ? '全层投影' : `第 ${escapeHtml(layer)} 层`}平面排柜图" style="font-family:Arial,'Microsoft YaHei',sans-serif;max-width:100%;height:auto"><rect width="100%" height="100%" fill="#fff"/><text x="${pad}" y="25" font-size="17" font-weight="650" fill="#243f57">${layer === 'all' ? '全层投影 · 虚线为上层' : `第 ${escapeHtml(layer)} 层`}</text><text x="${width-pad}" y="25" text-anchor="end" font-size="14" fill="#61768b">尺寸单位 mm · 柜底深处在左 / 柜门在右</text><rect x="${pad}" y="${top}" width="${L*scale}" height="${depth}" fill="#f5f8fb" stroke="#314f6b" stroke-width="2"/>${rects}<line x1="${pad}" y1="${top+depth+20}" x2="${width-pad}" y2="${top+depth+20}" stroke="#94a7ba"/><text x="${width/2}" y="${height-9}" text-anchor="middle" font-size="14" fill="#60778d">${round(L,0)} × ${round(W,0)} mm</text><text x="18" y="${top+depth/2}" text-anchor="middle" font-size="14" fill="#405d76" transform="rotate(-90 18 ${top+depth/2})">柜底（深处）</text><text x="1182" y="${top+depth/2}" text-anchor="middle" font-size="14" fill="#405d76" transform="rotate(90 1182 ${top+depth/2})">柜门</text></svg>`;
}

function table(headers, rows, emptyText = '暂无记录') {
  return `<table><thead><tr>${headers.map(v=>`<th>${escapeHtml(v)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map(row=>`<tr>${row.map(v=>`<td>${escapeHtml(v)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${headers.length}" class="muted">${escapeHtml(emptyText)}</td></tr>`}</tbody></table>`;
}

const precise = value => typeof value==='number'&&Number.isFinite(value) ? Number(value.toFixed(6)).toString() : '—';
const boxLabel = p => { const id=String(p?.displayId||p?.id||p?.uid||'—');return id.endsWith('#')?id:`${id}#`; };
const estimatedWeight = p => p?.weightAssumed===true || p?.weightSource==='volume-density-estimate';
function weightHeading(items,prefix='') {
  const estimated=items.filter(estimatedWeight).length;
  return `${prefix}毛重${estimated ? estimated===items.length?'（原表估算）':'（含估算）':''}`;
}
function allowableTopLoad(p) {
  if(p.stackable===false)return '禁止叠放 / 0 kg';
  if(p.maxTopLoad===null||p.maxTopLoad===undefined)return '未知（规则试排，承载未验证）';
  return `${precise(p.maxTopLoad)} kg${p.topLoadAssumed?'（待核对）':''}`;
}
function sourceWeightText(p) {
  const source=p.weightSource==='volume-density-estimate'
    ? `原表体积 × 密度估算${Number.isFinite(p.weightDensityKgM3)?`（${precise(p.weightDensityKgM3)} kg/m³）`:''}；非实称`
    : p.weightFormula ? '原表公式计算；未确认实称' : estimatedWeight(p) ? '估算 / 待核对' : '原表填报；未独立核验';
  return `${source}${p.weightFormula?`\n公式：${p.weightFormula}`:''}`;
}

function stackingReport(list) {
  const byUid=new Map(list.map(p=>[p.uid,p]));
  const links=new Map();
  for(const p of list) {
    if(finite(p.y)<=STACKING_RULES.toleranceMm)continue;
    let lower=byUid.get(p.supportUid);
    if(!lower)lower=list.find(candidate=>candidate!==p&&stackSupportGeometry(p,candidate).valid);
    if(lower)links.set(p.uid,{lower,geometry:stackSupportGeometry(p,lower)});
  }
  // Cumulative top load is recalculated from the support chain, using the input
  // package weights. This is static supported mass, not a dynamic force rating.
  const loads=new Map(list.map(p=>[p.uid,0]));
  const chainOf=p=>{
    const chain=[p],seen=new Set([p.uid]);let current=p,broken=false;
    while(links.has(current.uid)) {
      const lower=links.get(current.uid).lower;
      if(seen.has(lower.uid)){broken=true;break;}
      seen.add(lower.uid);chain.unshift(lower);current=lower;
    }
    return {chain,broken};
  };
  for(const p of list)for(const lower of chainOf(p).chain.slice(0,-1))loads.set(lower.uid,loads.get(lower.uid)+finite(p.weight));
  const rows=list.map(p=>{
    const link=links.get(p.uid),floor=finite(p.y)<=STACKING_RULES.toleranceMm;
    const {chain,broken}=chainOf(p);
    const geometry=link?.geometry;
    const overhang=geometry ? `x ${precise(100*geometry.overhang.x)}% / z ${precise(100*geometry.overhang.z)}%` : floor?'落地':'缺支撑记录';
    const contact=geometry ? `${precise(geometry.contact.x)} / ${precise(geometry.contact.z)} / ${precise(geometry.contact.l)} × ${precise(geometry.contact.w)}` : floor?'柜底':'—';
    const matching=geometry?.matchingAxes?.map(axis=>geometry.alignedAxes.includes(axis)?`${axis} 轴精确对齐`:`${axis} 轴相近（尺寸差异 ${precise(100*geometry.edgeDifferenceRatio[axis])}%）`).join('；');
    let check=floor?'落地':!link?'无法确认单箱支撑':!geometry.valid?geometry.reason:`${geometry.sameSpec?'同箱规':`异箱规；${matching||'匹配边待核对'}`}；齐平侧面 ${(geometry.flushFaces||[]).map(timberDirection).join('、')||'待核对'}`;
    if(broken)check='支撑链重复，需复核';
    if(link&&finite(p.weight)>finite(link.lower.weight))check+='；上箱较重（允许，软偏好未满足）';
    const currentLoad=loads.get(p.uid);
    if(currentLoad>0&&(p.stackable===false||(typeof p.maxTopLoad==='number'&&currentLoad>p.maxTopLoad+1e-8)))check+='；违反明确叠放许可或上压限值';
    return [boxLabel(p),chain.map(boxLabel).join(' → '),precise(loads.get(p.uid)),allowableTopLoad(p),contact,overhang,check];
  });
  return `<h3>叠放链与当前上压</h3><p class="caption">链按下箱 → 上箱排列。当前上压为所有上层箱的累计${escapeHtml(weightHeading(list))}（kg），不含本箱自重；它不是冲击载荷或经验证的承载能力。相近边的尺寸差异按差值 ÷ 较大边计算，暂按 10% 试排；外伸另按上箱各方向两端未承托长度之和 ÷ 上箱该方向尺寸计算。两项限制独立核对。组合沿靠柜壁或实际相邻货物的一侧齐平，将尺寸差留在另一侧；尺寸匹配方向、实际依靠侧和木板安装面分别核对。依靠侧每层的接触及连续连接板位置见下表。x 对应柜长，z 对应柜宽。</p>${table(['箱号','支撑链（下 → 上）','当前上压 kg','允许上压','接触区域 x / z / 长 × 宽 mm','两端总外伸 x / z','支撑核对'],rows)}`;
}

const timberDirection = direction => ({'x-':'x− 柜底深处','x+':'x+ 柜门','z-':'z− 左侧','z+':'z+ 右侧'})[direction]||direction;
const timberSettings = () => ({thicknessMm:TIMBER_BLOCKING_INFO.thicknessMm,widthMm:TIMBER_BLOCKING_INFO.widthMm,clearanceMm:TIMBER_BLOCKING_INFO.clearanceMm,connectionModel:TIMBER_BLOCKING_INFO.connectionModel});
const timberConnectionsFor = blocking => blocking.strips.flatMap(board=>board.memberUids.filter(uid=>uid!==board.lowerUid).map(uid=>({boardId:board.id,baseUid:board.lowerUid,memberUid:uid,model:TIMBER_BLOCKING_INFO.connectionModel})));
const isTimberScope = scope => ['ideal-rigid-timber-preview','ideal-rigid-nailed-group-preview'].includes(scope);
function sameStructuredValue(a,b) {
  if(Object.is(a,b))return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a),other=Object.keys(b);
  return keys.length===other.length&&keys.every(key=>Object.hasOwn(b,key)&&sameStructuredValue(a[key],b[key]));
}
function timberReport(list,index,context) {
  const derived=context.timberByContainer.get(index);
  if(!derived?.blocking)return `<h3>齐边连接板草案</h3><p class="notice">${escapeHtml(derived?.issue||'当前箱位无法生成连续连接板几何。')}</p>`;
  const blocking=derived.blocking,rows=context.rows.filter(row=>row.containerIndex===index);
  const included=rows.filter(row=>row.blockingGeometryIncluded).length;
  const scope=context.blockingMode==='timber-preview'
    ? included===rows.length&&included>0?'下列实际可安装连接板及成员箱连接关系已计入本柜全部必测工况的理想刚性连接试算。':`本柜已核对 ${included} / ${rows.length} 项完整工况计入下列连接板与箱组；其余工况未完成或记录无法核对，不能认定已计入。`
    : '下列连续木板仅为当前箱位的连接建议，未计入本次无连接板基线模拟。';
  const byUid=new Map(list.map(p=>[p.uid,p]));
  const label=uid=>{const p=byUid.get(uid);return `${p?boxLabel(p):uid} [${uid}]`;};
  const directions=items=>(items||[]).map(timberDirection).join('、')||'无共同齐平面';
  const membersText=uids=>(uids||[]).map(uid=>`${label(uid)}：${precise(byUid.get(uid)?.weight)} kg${estimatedWeight(byUid.get(uid))?'（估算）':''}`).join('\n');
  const supportSource=source=>({wall:'柜壁',cargo:'相邻货物',mixed:'柜壁与相邻货物',none:'未确认依靠'})[source]||'未确认依靠';
  const supportText=group=>{
    const alignment=group.alignment;
    if(!alignment?.fullySupported||!alignment.selectedFace)return `未找到各层均有实际接触的依靠侧${alignment?.issues?.length?`\n${alignment.issues.join('；')}`:''}`;
    return `${timberDirection(alignment.selectedFace)} · ${supportSource(alignment.source)}\n各层均有侧面接触（几何核对）${alignment.supportingUids?.length?`\n接触箱：${alignment.supportingUids.map(label).join('、')}`:''}`;
  };
  let html=`<h3>齐边连接板：箱组与安装位置草案</h3><p class="notice">${escapeHtml(scope)} 一根连续木板沿共同齐平侧面布置，分别钉在同组每只箱子上。模型暂按理想刚性连接保持成员箱的相对位置，各箱质量与惯量仍计入；整组仍可相对柜底滑动或倾覆。木板厚 ${TIMBER_BLOCKING_INFO.thicknessMm} mm、宽 ${TIMBER_BLOCKING_INFO.widthMm} mm 暂定，板面与箱侧间隙 ${TIMBER_BLOCKING_INFO.clearanceMm} mm，长度按本组高度生成。未模拟木板挠曲、钉接松动或失效；木板、钉子、箱板及各连接点承载能力未知，不能据此认定固定通过。</p>`;
  const groups=blocking.groups||[];
  if(!groups.length)return `${html}<p class="caption">未识别有效的上下箱组合，未生成连续连接板。</p>${blocking.issues.length?`<ul class="notes">${blocking.issues.map(issue=>`<li>${escapeHtml(issue)}</li>`).join('')}</ul>`:''}`;
  html+=table(['箱组 ID','成员箱 / 逐箱质量 kg','组内累计毛重 kg','共同齐平面','依靠侧 / 实际接触','木板安装面 / 连接板 ID','连接状态与安装说明'],groups.map(group=>[
    group.id,membersText(group.memberUids),precise((group.memberUids||[]).reduce((sum,uid)=>sum+finite(byUid.get(uid)?.weight),0)),directions(group.commonFaces),supportText(group),
    `${group.selectedFace?timberDirection(group.selectedFace):'无可用板面'}\n${(group.boardIds||[]).join('、')||'未生成连接板'}`,
    `${group.connectionPossible?'板材位置可容纳；分别连接全部成员箱（理想连接假设）':'未建立连接；保留依靠侧齐平，另行设计连接方式'}${group.issues?.length?`\n${group.issues.join('；')}`:''}`,
  ]));
  const contactRows=groups.flatMap(group=>{
    const alignment=group.alignment;
    const faces=alignment?.selectedFace?(alignment.supports||[]).filter(s=>s.face===alignment.selectedFace):(alignment?.supports||[]);
    return faces.flatMap(face=>(face.memberContacts||[]).map(contact=>{
      const p=byUid.get(contact.uid),neighbors=contact.neighbors||[];
      const objects=[contact.wall?'柜壁':null,...neighbors.map(n=>label(n.uid))].filter(Boolean).join('、')||'无同高度侧面接触';
      const spans=[contact.wall?`柜壁覆盖本箱高度 ${precise(p?.h)} mm`:null,...neighbors.map(n=>`${label(n.uid)}：高 ${precise(n.overlapHeightMm)} × 横向 ${precise(n.overlapSpanMm)} mm`)].filter(Boolean).join('\n')||'—';
      return [`${group.id}\n${timberDirection(face.face)}${alignment.selectedFace===face.face?'（采用）':'（待核对）'}`,label(contact.uid),objects,spans,`${round(finite(contact.coverageRatio)*100,1)}%`,contact.atCg?'在本箱重心高度有接触':'本箱重心高度无接触',Number.isFinite(contact.gapMm)?precise(contact.gapMm):'未找到可核对的相对面'];
    }));
  });
  html+=`<h3>依靠侧逐层接触核对</h3><p class="caption">依靠侧按实际箱位与同高度侧面接触判断，柜壁与相邻货物分别记录；只有下箱接触矮邻箱时，不算整列各层都有依靠。有接触仅表示存在正面积的几何接触，覆盖率另列，不代表整面接触或承载能力已验证。接触重心高度也只记录位置关系。箱组保持可运动，侧向接触不等于与柜壁或邻箱固定。</p>${table(['箱组 / 依靠侧','成员箱','实际接触对象','接触高度 × 横向范围','本箱侧面接触覆盖率','重心高度接触','同方向最小间隙 mm'],contactRows,'未识别贯通各层的共同齐平侧面。')}`;
  const recordScope=context.blockingMode==='timber-preview'&&included>0?`${included} 项完整工况已计入`:'安装建议，未核实计入';
  html+=`<h3>连续连接板坐标清单</h3><p class="caption">坐标为初始计划位置的最小角点，单位 mm；x 沿柜长、y 向上、z 沿柜宽。板材沿同组各箱的共同侧面跨层布置，分别钉接所有列出的成员箱，随箱组运动。依靠侧与木板安装面可以不同；保留箱体的实际依靠位置，再寻找可安装的共同侧面。仅列出共同齐平面、共同接触宽度、柜内边界与箱间避让均允许的板位；没有板位的箱组不会在模拟中获得连接约束。</p>${table(['连接板 ID','所属箱组 / 钉接成员箱','板面','x / y / z mm','长 × 宽 × 高 mm','本次记录'],blocking.strips.map(board=>[board.id,`${board.groupId}\n${(board.memberUids||[]).map(label).join(' → ')}`,timberDirection(board.direction),`${precise(board.x)} / ${precise(board.y)} / ${precise(board.z)}`,`${precise(board.l)} × ${precise(board.w)} × ${precise(board.h)}`,recordScope]),'没有满足当前暂定尺寸及避让条件的连续板位；保留靠壁或靠货齐平，另行设计连接方式。')}`;
  const demands=blocking.interfaces.flatMap(item=>(item.directionalDemand||[]).map(demand=>[
    `${label(item.lowerUid)} → ${label(item.upperUid)}`,timberDirection(demand.direction),precise(item.upperGroupMassKg),precise(demand.frictionCoefficient),precise(demand.requiredForceN),precise(demand.requiredMomentNm),
    demand.cases.map(entry=>`${entry.scenario==='sea-envelope'?'示意海运峰值包络':scenarioName(entry.scenario)}：水平 ${precise(entry.accelerationG)} g / 竖向 ${precise(entry.verticalFactor)} g`).join('\n'),
  ]));
  html+=`<h3>各界面的连接需求初筛</h3><p class="caption">质量包含该界面以上全部包装箱，沿用清单重量及其估算标记。下表给出道路基准工况与示意海运峰值包络中较大的简化静力需求，并非模拟中的实际钉接反力，也不是木板、钉子或箱板的承载能力。海运分量峰值未必同时出现；未计入碰撞放大、材料变形、钉接破坏或局部压溃，不能用于直接确定钉数或木板规格。数值为 0 也不代表连接能力已验证。</p>${table(['界面（下 → 上）','方向','上层箱组质量 kg','采用摩擦系数 μ','所需水平约束力 N','所需抗倾覆力矩 N·m','取值组合'],demands)}`;
  html+=`<ul class="notes">${[...TIMBER_BLOCKING_INFO.notes,...blocking.issues].map(note=>`<li>${escapeHtml(note)}</li>`).join('')}</ul>`;
  return html;
}

function cargoSourceReport(cargo) {
  const hasSource=cargo.some(p=>p.sourceSheet||p.sourceRow||p.notes||p.weightFormula||p.itemsPerBox!==undefined||p.orderQty!==undefined||estimatedWeight(p));
  if(!hasSource)return '';
  return `<section class="container-section"><h2>原表重量来源与包装备注</h2><p class="notice">${cargo.some(estimatedWeight)?'标记为估算的毛重采用原表数值与公式缓存，不代表实称；':''}箱内数量、订单数量和原始备注原样保留，仅供核对，不用于增减包装箱数，也不据此套用滑木或支脚几何。</p>${table(['箱号 / 名称',`${weightHeading(cargo)} kg`,'重量来源 / 原公式','工作表 / 原行','箱内数量（原表）','订单数量（原表）','原始备注'],cargo.map(p=>[`${boxLabel(p)} / ${p.name||''}`,precise(p.weight),sourceWeightText(p),p.sourceSheet?`${p.sourceSheet}${p.sourceRow?` / 第 ${p.sourceRow} 行`:''}`:'—',p.itemsPerBox??'—',p.orderQty??'—',p.notes||'—']))}</section>`;
}

const scenarioName = key => SCENARIOS[key]?.name || key;
const statusNames = { passed:'通过', conditional:'运动未超限 · 固定能力待核', failed:'未通过', incomplete:'未完成', 'not-run':'未运行', stale:'未完成（记录已失效）', exhausted:'未找到全部通过的方案', cancelled:'已取消', aborted:'已取消', running:'运行中', invalid:'输入或布局无效' };
const metricText = (metrics,key) => {
  const values = (metrics || []).map(m=>m[key]).filter(Number.isFinite);
  return values.length ? round(Math.max(...values),1) : '—';
};

/** Use the same release gate as the app. A manual single-case result is never
 * promoted to a full suite result, even if its movements happen to be small. */
function reportSuiteContext(cargo, container, plan, suite) {
  let release;
  try { release = getReleaseStatus({cargo,container,plan,suite}); }
  catch(error) { release = {ready:false,reasons:[error.message || '全部测试状态无法核对。'],matchesCurrent:false}; }
  const placements = plan?.placements || [];
  let packingQuality,packingQualityError='';
  try { packingQuality=getPackingQuality(placements,container); }
  catch(error) { packingQualityError=`当前箱位的排放复核无法完成：${error.message||'几何数据无效'}`; }
  const packingIssues=packingQuality?.issues||[];
  if(packingQualityError||packingIssues.length)release={...release,ready:false,reasons:[...new Set([...(release.reasons||[]),...(packingQualityError?[packingQualityError]:packingIssues.map(issue=>`第 ${finite(issue.containerIndex)+1} 柜：${issue.message}`))])]};
  const count = Math.max(finite(plan?.containerCount), placements.length ? Math.max(...placements.map(p=>finite(p.containerIndex)))+1 : 0);
  const cases = Array.isArray(suite?.cases) ? suite.cases : [];
  const blockingMode=suite?.blockingMode||'none';
  const rows = [],timberByContainer=new Map();
  for (let containerIndex = 0; containerIndex < count; containerIndex++) {
    const packages = placements.filter(p=>finite(p.containerIndex)===containerIndex);
    let blocking;
    try { blocking=buildTimberBlocking(packages,container);timberByContainer.set(containerIndex,{blocking}); }
    catch(error) { timberByContainer.set(containerIndex,{issue:`连接板布置无法核对：${error.message}`}); }
    const expected = new Set(packages.map(p=>p.uid));
    const labelOf = uid => packages.find(p=>p.uid===uid)?.displayId || packages.find(p=>p.uid===uid)?.id || uid;
    for (const scenario of REQUIRED_SCENARIOS) {
      const matches = cases.filter(c=>c.containerIndex===containerIndex && c.scenario===scenario);
      const record = matches[0];
      const result = record?.result;
      const metrics = Array.isArray(result?.metrics) ? result.metrics : [];
      const observed = new Set(metrics.map(m=>m.uid));
      const inventoryComplete = metrics.length===expected.size && observed.size===expected.size && [...observed].every(uid=>expected.has(uid));
      const evaluation = evaluateSimulationResult(result);
      const issues = Array.isArray(record?.issues) ? record.issues.map(v=>typeof v==='string'?v:v?.message||String(v)) : [];
      let status = 'not-run',blockingGeometryIncluded=false;
      if (suite && !release.matchesCurrent) {
        status = 'stale';
        issues.unshift('测试对象或配置与当前清单、柜型、箱位不一致，须重新测试。');
      } else if (matches.length>1) {
        status='incomplete'; issues.unshift('同一柜同一工况出现重复记录，无法确认。');
      } else if (record && record.status!=='not-run') {
        const caseMatches=record.fingerprint===fingerprintCase({placements:packages,container,scenario,blockingMode});
        const expectedDuration=PHYSICS_INFO.settleTime+PHYSICS_INFO.testTime;
        const configMatches=result?.engine===PHYSICS_INFO.engine && Number(result?.strength)===1 && Number(result?.frictionMultiplier)===1 && result?.timestep===PHYSICS_INFO.timestep && Math.abs(Number(result?.duration)-expectedDuration)<0.0001 && Number(result?.simulatedTime)>=expectedDuration-0.0001;
        const blockingMatches=blockingMode==='timber-preview'
          ? Boolean(blocking)&&[suite,result].every(value=>value?.blockingMode===blockingMode&&value?.blockingCapacityVerified===false&&value?.blockingModelVersion===TIMBER_BLOCKING_INFO.version&&sameStructuredValue(value?.blockingSettings,timberSettings()))&&sameStructuredValue(result?.timberBlocking,blocking)&&sameStructuredValue(result?.timberConnections,timberConnectionsFor(blocking))
          : [suite,result].every(value=>(value?.blockingMode===undefined||value?.blockingMode==='none')&&value?.blockingModelVersion==null&&value?.blockingSettings==null&&value?.timberBlocking==null&&(value?.timberConnections==null||(Array.isArray(value.timberConnections)&&value.timberConnections.length===0))&&!isTimberScope(value?.scope));
        if(!blockingMatches)issues.unshift('连接板模式、暂定几何、连接假设或成员箱与本次工况记录不匹配。');
        if (record.complete!==true || result?.complete!==true || !inventoryComplete || !evaluation.finite || !caseMatches || !configMatches || !blockingMatches || result?.scenario!==scenario || result?.aborted || result?.timedOut) {
          status='incomplete';
          issues.unshift('模拟未完整完成，或逐箱记录、工况、基准幅值无法核对。');
        } else if (!evaluation.motionWithinThresholds || record.status==='failed') status='failed';
        else if (blockingMode==='timber-preview'&&['passed','conditional'].includes(record.status)) {
          status='conditional';
          issues.push('理想刚性连接下运动未超限；木板、钉子、箱板及各连接点能力待核，不能作为最终通过依据。');
        } else if (evaluation.passed&&record.status==='passed') status='passed';
        else status='incomplete';
        blockingGeometryIncluded=blockingMode==='timber-preview'&&['conditional','failed'].includes(status);
      }
      const failedUids = [...new Set([...(evaluation.failedUids||[]), ...packages.filter(p=>!observed.has(p.uid) && record?.complete).map(p=>p.uid)])];
      rows.push({containerIndex,scenario,record,result,metrics,status,issues:[...new Set(issues)],failedUids,labelOf,inventoryComplete,blockingGeometryIncluded});
    }
  }
  return {suite,release,rows,count,placements,blockingMode,timberByContainer,packingQuality,packingQualityError};
}

const issueText = issue => typeof issue==='string'?issue:issue?.message||JSON.stringify(issue);
function qualityGapText(gaps) {
  return gaps?.length?gaps.map(gap=>`${precise(gap.startMm)}–${precise(gap.endMm)} mm（长 ${precise(gap.lengthMm)} mm${gap.removableMm>0?`，可缩减 ${precise(gap.removableMm)} mm`:''}）`).join('\n'):'未发现超过板材余量的整宽空段';
}
function packingQualityOverview(context) {
  const {packingQuality:quality,packingQualityError,placements,suite,rows}=context;
  const completed=rows.filter(row=>['passed','conditional','failed'].includes(row.status)).length;
  const heading='<section class="packing-quality"><h2>当前箱位排放复核</h2>';
  if(packingQualityError)return `${heading}<p class="notice">${escapeHtml(packingQualityError)}。不能认定排放合格。</p></section>`;
  if(!quality?.containers?.length)return `${heading}<p class="notice">尚无可复核的箱位，排放复核和运输测试均未完成。</p></section>`;
  const issues=quality.issues||[];
  const status=issues.length?`排放复核未通过：当前箱位有 ${issues.length} 处紧凑布置或连接问题，须先调整。`:'当前箱位的紧凑布置与连续板位复核未发现问题。';
  const hasRecord=rows.some(row=>row.result||row.record?.complete||row.record&&row.record.status!=='not-run');
  const transport=!hasRecord?`${suite?.layoutRejected===true?'本候选已在排放复核阶段淘汰；':''}未运行运输测试（0 / ${rows.length} 项完成）。`:!completed?'尚无可核验的完整运输结果；已有记录未完成或已失效，见后文。':`已有 ${completed} / ${rows.length} 项完整运输模型记录；是否超限、是否计入木板及最终输出资格见后文。`;
  let html=`${heading}<p class="notice"><strong>${escapeHtml(status)}</strong> ${escapeHtml(transport)}</p><p class="caption">按当前全部箱位重新计算，不采用项目中保存的“已通过”标记。检查单箱、真实叠组及相互依靠的箱组能否继续向柜底压紧；只有实际需要的板位才保留间隙。保持装入率，高大单箱和成立的高大叠组优先靠里，两侧联合配宽；可合并余位集中到门端，形状余缝尽量后移。柜门不作为规划依靠侧，可消除空隙、孤立叠组和缺少连续板位的问题必须先调整。尾部余长单独列出，留在门口的空余不等同中间断开的空段。</p>`;
  html+=table(['柜体','有货纵长 / 最外箱端 mm','尾部余长 mm','中间整宽空段','可连接组数 / 全部叠组','本项复核'],quality.containers.map(item=>[
    `第 ${item.containerIndex+1} 柜`,`${precise(item.continuousLoadedLengthMm)} / ${precise(item.occupiedLengthMm)}`,
    precise(item.tailSpaceMm),qualityGapText(item.interiorGaps),
    item.totalGroupCount?`${item.connectedGroupCount} / ${item.totalGroupCount} 组${item.connectedGroupCount<item.totalGroupCount?' · 有缺板组':''}`:'无叠组',
    item.issues?.length?`未通过 · ${item.issues.length} 处需调整`:'未发现本项问题',
  ]));
  if(issues.length)html+=`<ul class="quality-issues">${issues.map(issue=>`<li>第 ${finite(issue.containerIndex)+1} 柜：${escapeHtml(issueText(issue))}</li>`).join('')}</ul>`;
  const names=new Map(placements.map(p=>[p.uid,boxLabel(p)]));
  const missing=quality.containers.flatMap(item=>(item.missingBoardGroups||[]).map(group=>`第 ${item.containerIndex+1} 柜 · ${(group.memberUids||[]).map(uid=>names.get(uid)||uid).join(' → ')}：${group.reason||'缺少连续板位'}`));
  if(missing.length)html+=`<p class="notice"><strong>${missing.length} 组没有可安装的连续连接板，未建立木板连接。</strong><br>${missing.map(escapeHtml).join('<br>')}</p>`;
  return `${html}<p class="caption">本次发现可继续向柜底压紧的候选箱组 ${(quality.containers||[]).reduce((sum,item)=>sum+(item.movableGroups||[]).length,0)} 组（相互重叠的移动组合分别记录）。有货纵长为箱体在柜长方向覆盖区间的总长度；中间有空段时，并不表示从柜底连续装满。最外箱端从柜底深处 x = 0 量起。可连接组数只表示暂定尺寸的木板放得下，不表示木板、钉子、箱板或安装处承载能力已验证；门洞、叉车路径及实际装入操作仍需另行核对。</p></section>`;
}

function containerPackingQuality(context,index) {
  const item=context.packingQuality?.containers.find(row=>row.containerIndex===index);
  if(!item)return '<h3>本柜排放复核</h3><p class="notice">本柜排放几何尚未核对，不能认定合格。</p>';
  const issues=item.issues||[];
  const count=item.totalGroupCount?`${item.connectedGroupCount} / ${item.totalGroupCount} 组有实际连续板位`:'无上下叠组';
  return `<h3>本柜排放复核</h3><p class="${issues.length?'notice':'caption'}"><strong>${issues.length?`未通过 · ${issues.length} 处需调整`:'紧凑布置与连续板位复核未发现问题'}</strong> · 有货纵长 ${precise(item.continuousLoadedLengthMm)} mm · 最外箱端 ${precise(item.occupiedLengthMm)} mm · 尾部余长 ${precise(item.tailSpaceMm)} mm · ${escapeHtml(count)}。${item.leadingGapMm>0?`柜底起始空段 ${precise(item.leadingGapMm)} mm。`:''}</p><p class="caption">中间整宽空段：${escapeHtml(qualityGapText(item.interiorGaps))}；可继续向柜底压紧的候选箱组 ${(item.movableGroups||[]).length} 组。排放复核与运输模拟分别记录。</p>${issues.length?`<ul>${issues.map(issue=>`<li>${escapeHtml(issueText(issue))}</li>`).join('')}</ul>`:''}`;
}

function suiteOverview(context) {
  const {suite,release,rows}=context;
  const passed=rows.filter(r=>r.status==='passed').length;
  const conditional=rows.filter(r=>r.status==='conditional').length;
  const failed=rows.filter(r=>r.status==='failed').length;
  const incomplete=rows.length-passed-conditional-failed;
  const hasRecord=rows.some(row=>row.result||row.record?.complete||row.record&&row.record.status!=='not-run');
  const scope=suite?.layoutRejected===true&&!hasRecord?'本候选在排放复核阶段已淘汰，未运行运输测试。下列“未运行”不代表运动合格；须先调整排放，再完成全部工况。':release.ready ? '当前完整装箱清单和布局的全部必测工况已在本版模型内通过。' : '当前方案尚未满足全部必测条件，以下图纸和记录均为草案，不可作为最终排柜方案输出。';
  const thresholds = table(['检查项目','全部工况统一阈值 / 条件'],[
    ['最大水平位移',`≤ ${MOTION_THRESHOLDS.displacementMm} mm`],
    ['最大倾角',`≤ ${MOTION_THRESHOLDS.tiltDeg}°`],
    ['运输下落',`≤ ${MOTION_THRESHOLDS.dropMm} mm`],
    ['静置下沉',`≤ ${MOTION_THRESHOLDS.settlingDropMm} mm`],
    ['工况与幅值',`${REQUIRED_SCENARIOS.map(scenarioName).join('、')}；每项均按 100% 基准幅值`],
    ['结果完整性','完整清单全部装入；每柜每项实际完成；逐箱数据完整且有限；结果对应当前输入与箱位'],
    ['齐平依靠侧','每组上下箱沿共同侧面齐平，且同一侧每层均实际接触柜底壁、侧壁或相邻货物；柜门不作为规划依靠侧，接触强度另行核对'],
    ['装入优先级','高大单箱或成立的高大叠组优先靠柜底深处，真实填缝可穿插；两侧连续配宽，在可行范围内利用高度并将可合并余位留在门端'],
    ['排放复核','先排除可消除的中间空段、孤立叠组和缺少实际连续板位的问题，再进入运输模拟；尾部余长单列'],
  ]);
  const alignmentIssues=Array.isArray(suite?.alignmentIssues)?suite.alignmentIssues.map(issue=>typeof issue==='string'?issue:issue?.message||JSON.stringify(issue)):[];
  const loadingIssues=Array.isArray(suite?.loadingIssues)?suite.loadingIssues.map(issue=>typeof issue==='string'?issue:issue?.message||JSON.stringify(issue)):[];
  const layoutIssues=[...new Set([...(context.packingQuality?.issues||[]).map(issue=>`第 ${finite(issue.containerIndex)+1} 柜：${issueText(issue)}`),...(release.matchesCurrent&&Array.isArray(suite?.layoutIssues)?suite.layoutIssues.map(issueText):[])])];
  let html=`<section class="suite-overview"><h2>全部运输工况校验</h2><p class="notice">${scope}</p><p><strong>通过 ${passed} 项</strong> · 运动未超限 / 固定能力待核 ${conditional} 项 · 未通过 ${failed} 项 · 未完成 / 未运行 ${incomplete} 项 · 应测 ${rows.length} 项</p>${!release.ready && release.reasons?.length ? `<ul>${release.reasons.map(reason=>`<li>${escapeHtml(reason)}</li>`).join('')}</ul>`:''}${thresholds}<p class="caption">上述为本版模型筛查阈值，不是运输验收标准。“运动未超限 · 固定能力待核”表示本项模拟已完整完成，但理想刚性连接假设及固定能力仍待核实，不计入最终通过。通过仅覆盖当前预设工况、包装参数和几何接触模型。修改尺寸、重量、重心、摩擦、柜型、连接板模式、连接参数或任一箱位后，原结论失效，必须重新执行全部测试。单项调试结果不计入最终放行。</p><p class="caption">海运项目为示意性有效加速度波形，未模拟真实船舶六自由度运动，也不等同完整 CTU 海运设计组合。</p>`;
  if(layoutIssues.length)html+=`<h3>未满足的排放复核要求</h3><p class="notice">排放问题使本方案不能作为合格候选。没有运动超限记录不表示通过；尚未运行的测试仍显示为“未运行”。</p><ul>${layoutIssues.map(issue=>`<li>${escapeHtml(issue)}</li>`).join('')}</ul>`;
  if(alignmentIssues.length)html+=`<h3>未满足的齐平依靠规则</h3><p class="notice">以下依靠侧问题使本方案保留为草案；运动未超限也不能替代这项排柜要求。</p><ul>${[...new Set(alignmentIssues)].map(issue=>`<li>${escapeHtml(issue)}</li>`).join('')}</ul>`;
  if(loadingIssues.length)html+=`<h3>未满足的装入优先级规则</h3><p class="notice">以下装入优先级问题使本方案保留为草案；当前箱位和建议次序见各柜清单。</p><ul>${[...new Set(loadingIssues)].map(issue=>`<li>${escapeHtml(issue)}</li>`).join('')}</ul>`;
  if (Array.isArray(suite?.attempts) && suite.attempts.length) {
    html+='<h3>自动换排尝试</h3><p class="caption">下表为本次流程记录。排放淘汰的候选不会进入运输测试，不能把“0 项超限”当作通过。当前显示箱位的几何问题另按实物尺寸和坐标重新复核。</p>';
    html+=table(['次序','候选方案','柜数','未装箱数','排放复核记录','已完成 / 通过 / 固定待核 / 未通过','结果','说明'],suite.attempts.map((a,i)=>{
      const timber=(a.blockingMode||context.blockingMode)==='timber-preview';
      const conditionalCases=timber?(a.conditionalCases??a.passedCases??0):0;
      const status=timber&&a.status==='failed'&&conditionalCases>0&&conditionalCases===a.completedCases&&!a.failedCases?'conditional':a.status;
      const layout=a.layoutRejected===true?`未通过 · ${a.layoutIssueCount??'若干'} 处问题`:a.layoutIssueCount>0?`${a.layoutIssueCount} 处待调整`:a.layoutRejected===false?'流程未记录排放问题':'未记录';
      const result=a.layoutRejected===true?(a.completedCases>0?'排放淘汰 · 已有记录仅供诊断':'排放淘汰 · 未运行运输测试'):statusNames[status]||status||'未完成';
      return [a.index ?? i+1,a.name||`候选 ${i+1}`,a.containerCount ?? '—',a.unplacedCount ?? '—',layout,`${a.completedCases ?? 0} / ${timber?0:a.passedCases??0} / ${conditionalCases} / ${a.failedCases ?? 0}`,result,a.summary||''];
    }));
  }
  if (suite?.termination) html+=`<p class="notice">流程结束原因：${escapeHtml(typeof suite.termination==='string'?suite.termination:suite.termination.message||suite.termination.reason||JSON.stringify(suite.termination))}</p>`;
  return `${html}</section>`;
}

function suiteMatrix(context,index) {
  const rows=context.rows.filter(r=>r.containerIndex===index);
  return table(['必测工况','幅值','结果','最大位移 mm','最大倾角 °','最大下落 / 静置下沉 mm','失败 / 缺记录箱号','说明'],rows.map(r=>[
    scenarioName(r.scenario),'100%',statusNames[r.status]||'未完成',
    metricText(r.metrics,'displacementMm'),metricText(r.metrics,'tiltDeg'),
    `${metricText(r.metrics,'dropMm')} / ${metricText(r.metrics,'settlingDropMm')}`,
    r.failedUids.map(r.labelOf).join('、')||'—',r.issues.join('；')||(r.status==='passed'?'当前模型内通过':r.status==='not-run'?'未运行本项模拟':'需重新核对'),
  ]));
}

function suiteFailureDetails(context,index) {
  const rows=[];
  for(const entry of context.rows.filter(r=>r.containerIndex===index && r.status!=='passed')) {
    for(const uid of entry.failedUids) {
      const metric=entry.metrics.find(m=>m.uid===uid);
      rows.push([scenarioName(entry.scenario),entry.labelOf(uid),metric ? metricText([metric],'displacementMm'):'缺记录',metric ? metricText([metric],'tiltDeg'):'缺记录',metric ? `${metricText([metric],'dropMm')} / ${metricText([metric],'settlingDropMm')}`:'缺记录',entry.issues.join('；')||'超过本版观察阈值或数据无效']);
    }
  }
  return rows.length?`<h3>未通过箱体定位</h3>${table(['工况','箱号','位移 mm','倾角 °','下落 / 静置下沉 mm','说明'],rows)}`:'';
}

function loadingOrderReport(list,index,container) {
  if(!list.length)return '';
  let derived;
  try { derived=getLoadingOrder(list,container); }
  catch(error) { return `<section class="loading-order"><h3>建议装入顺序</h3><p class="notice">当前箱位无法生成装入建议：${escapeHtml(error.message)}。请先核对完整箱位。</p></section>`; }
  const current=derived.containers.find(row=>row.containerIndex===index);
  if(!current)return '';
  const byUid=new Map(list.map(p=>[p.uid,p]));
  const memberText=uids=>(uids||[]).map(uid=>boxLabel(byUid.get(uid)||{uid})).join(' → ');
  const notes=value=>(Array.isArray(value)?value:typeof value==='string'?[value]:[]).filter(Boolean).join('；');
  const rows=(current.sequence||[]).map(unit=>[
    unit.order,memberText(unit.memberUids),`${unit.roleLabel||{'main':unit.memberUids?.length>1?'高大叠组':'高大单箱','gap-fill':'真实填缝','stack':'叠箱组合','single':'单箱'}[unit.role]||'待核对'}${unit.memberUids?.length>1&&Number.isFinite(unit.overallHeightMm)?`\n整组高 ${precise(unit.overallHeightMm)} mm · ${unit.memberUids.length} 箱`:''}`,
    `${precise(unit.xStartMm)} – ${precise(unit.xEndMm)}`,
    `${precise(unit.zStartMm)} – ${precise(unit.zEndMm)}`,
    [unit.memberUids?.length>1?'按箭头由下至上逐箱装入，下箱先就位':'',notes(unit.notes)].filter(Boolean).join('；')||'按本位置就位',
  ]);
  const violations=(current.violations||[]).map(item=>typeof item==='string'?item:item.message||'装入优先级仍需调整');
  return `<section class="loading-order"><h3>建议装入顺序（柜内深处 → 柜门）</h3><p class="caption">柜底（深处）是远离柜门的一端，x = 0；柜门位于 x = ${precise(container.l)} mm。高大的单箱和符合叠放规则的高大组合都优先靠柜底深处；叠组按实际成员的整体高度与占地判断，真实填缝可随所在排穿插。排放同时考虑两侧连续配宽和高度利用，在可行范围内由深处向门端降低高度，将可合并余位留在门端。表内顺序和叠组高度均从当前箱位重新生成；箱组成员按下箱 → 上箱排列，不假定整组预先连接后整体吊入。</p>${table(['次序','箱号 / 组内由下至上','本位置用途','距柜底深处 x / mm','柜宽范围 z / mm','装入说明'],rows,'当前没有可生成的装入次序。')}${violations.length?`<p class="notice">当前布局仍有装入优先级问题：</p><ul>${violations.map(message=>`<li>${escapeHtml(message)}</li>`).join('')}</ul>`:''}<p class="caption">塞缝件须结合所在排安排，在后续货物封住位置前装入，不能理解为全柜装完后再从门口补塞。叠组成立与优先级仅表示排放几何满足相应规则，运输测试和固定能力另行核对。本表提供几何布置与装入建议；门洞通过性、叉车行驶及转向路径、抬升空间和现场操作可达性尚未验证。</p></section>`;
}

export function buildReportHTML({ projectName = '未命名项目', cargo = [], container, plan, scenario = 'brake', strength = 1, results, assessments = [], importWarnings = [], image, planOnly = false, suite = null }) {
  const suiteContext=reportSuiteContext(cargo,container,plan,suite);
  if (planOnly && !suiteContext.release.ready) throw new Error(`尚未满足最终输出条件：${(suiteContext.release.reasons||['全部必测工况未完成或未全部通过']).join('；')}。可以保存项目或导出风险草案。`);
  const placements = plan?.placements || [];
  const count = Math.max(finite(plan?.containerCount), placements.length ? Math.max(...placements.map(p=>finite(p.containerIndex)))+1 : 0);
  const totalWeight = cargo.reduce((s,p)=>s+finite(p.weight)*finite(p.qty),0);
  const totalVolume = cargo.reduce((s,p)=>s+finite(p.l)*finite(p.w)*finite(p.h)*finite(p.qty)/1e9,0);
  const totalPieces = cargo.reduce((s,p)=>s+finite(p.qty),0);
  const totalWeightHeading=weightHeading(cargo,'总');
  const generated = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'short'}).format(new Date());
  const getResult = index => results instanceof Map ? results.get(index) ?? results.get(String(index)) : results?.[index];
  const blocks = [`<section class="loading-rules"><h2>本次装入顺序规则</h2><p>${escapeHtml(LOADING_ORDER_RULES.description)}</p><ul>${LOADING_ORDER_RULES.notes.map(note=>`<li>${escapeHtml(note)}</li>`).join('')}</ul></section>`,`<section class="stacking-rules"><h2>本次叠放规则</h2><p>${escapeHtml(STACKING_RULES.description)}</p><ul>${STACKING_RULES.notes.map(note=>`<li>${escapeHtml(note)}</li>`).join('')}</ul><p class="notice">用户已授权在允许上压未知时按上述几何规则试排。未知允许值始终显示为“未知”；即使全部运输工况在刚体模型内通过，也不表示木箱顶板、箱脚或内部产品的强度已验证。明确禁止叠放或数值 0 的限制继续执行。</p></section>`,suiteOverview(suiteContext)];
  for (let index = 0; index < count; index++) {
    const list = placements.filter(p=>finite(p.containerIndex)===index);
    const layers = [...new Set(list.map(p=>Number(p.layer || 1)))].sort((a,b)=>a-b);
    const mass = list.reduce((s,p)=>s+finite(p.weight),0);
    const vol = list.reduce((s,p)=>s+finite(p.l)*finite(p.w)*finite(p.h)/1e9,0);
    const utilization = container ? 100*vol/(container.l*container.w*container.h/1e9) : 0;
    let content = `<section class="container-section"><h2>第 ${index+1} 柜 <span>${escapeHtml(container?.label || '')}${suiteContext.release.ready?'':' · 草案'}</span></h2><p class="muted">${list.length} 箱 · ${escapeHtml(weightHeading(list))} ${precise(mass)} kg · 体积 ${precise(vol)} m³ · 容积利用率 ${round(utilization)}%</p>${containerPackingQuality(suiteContext,index)}<h3>每柜全部必测结果</h3>${suiteMatrix(suiteContext,index)}`;
    content += layers.map(layer => `<div class="plan-block">${makePlanSVG(list,container,layer)}<p class="caption">本层箱体底标高：${[...new Set(list.filter(p=>Number(p.layer||1)===layer).map(p=>finite(p.y)))].sort((a,b)=>a-b).map(v=>`${round(v,0)} mm`).join(' / ')}。图示为计划摆放位置。</p></div>`).join('');
    content += loadingOrderReport(list,index,container);
    content += table(['箱号','名称','层','长×宽×高 mm',`${weightHeading(list)} kg`,'x / z / 底标高 mm','朝向'],list.map(p=>[boxLabel(p),p.name,p.layer||1,`${p.l}×${p.w}×${p.h}`,precise(p.weight),`${round(p.x,0)} / ${round(p.z,0)} / ${round(p.y,0)}`,p.rotated?'水平旋转 90°':'原朝向']));
    content += stackingReport(list);
    content += timberReport(list,index,suiteContext);
    if (!planOnly) {
      content += suiteFailureDetails(suiteContext,index);
      const assessment = assessments.find(a=>finite(a.containerIndex)===index);
      content += '<h3>等效载荷初筛</h3>';
      content += assessment ? table(['箱号','级别','发现','建议'],(assessment.risks||[]).map(r=>[list.find(p=>p.uid===r.uid)?.displayId||r.id||r.uid,{high:'高',medium:'中',info:'提示'}[r.level]||r.level,r.message,r.recommendation]),'本次初筛未列出风险；仍需核对输入与现场固定条件。') : '<p class="notice">未执行初筛。</p>';
      const result = getResult(index);
      const r = result?.result || result;
      const matching = r && (r.scenario ?? result?.scenario) === scenario && Math.abs(finite(r.strength ?? result?.strength,1)-finite(strength,1))<0.0001;
      const complete = matching && r.complete === true;
      content += '<h3>单项调试记录（不计入最终放行）</h3>';
      if (!complete) {
        const reason = !r ? '未运行动态模拟' : !matching ? '当前工况未运行；已有记录与所选工况或强度不一致' : '模拟未完成';
        content += `<p class="notice">${escapeHtml(reason)}，不能据此判定通过。</p>`;
      } else {
        content += `<p>${escapeHtml(SCENARIOS[scenario]?.name || scenario)} · 强度 ${round(strength,2)}× · 模拟时长 ${round(r.duration,2)} s。${r.blockingMode==='timber-preview'?'本项包含分别钉接成员箱的理想刚性连接板，固定能力待核。':'本项为无连接板基线。'}以下为本次模型记录，不代表运输安全认证。</p>`;
        content += table(['箱号','最大水平位移 mm','最大倾角 °','运输下落 mm','静置下沉 mm','柜壁接触','模型结果'],(r.metrics||[]).map(m=>[list.find(p=>p.uid===m.uid)?.displayId||m.id||m.uid,round(m.displacementMm,1),round(m.tiltDeg,1),round(m.dropMm,1),round(m.settlingDropMm,1),m.wallContact?'有':'未记录',m.status==='risk'||m.displacementMm>20||m.tiltDeg>5||m.dropMm>30||m.settlingDropMm>30?'触发风险阈值':'本次未触发阈值']));
        if (r.events?.length) content += table(['时间 s','箱号','事件'],r.events.map(e=>[round(e.time,2),list.find(p=>p.uid===e.uid)?.displayId||e.id||e.uid,e.message||e.kind]));
        if (r.notes?.length) content += `<ul class="notes">${r.notes.map(n=>`<li>${escapeHtml(n)}</li>`).join('')}</ul>`;
      }
    }
    blocks.push(`${content}</section>`);
  }
  if (!count) blocks.push('<p class="notice">尚未生成装柜方案，动态模拟未运行，不能据此判定通过。</p>');
  const assumptions = cargo.map(p=>[p.id,p.name,[estimatedWeight(p)?'毛重为原表估算 / 计算，待实称核对':'',p.cogAssumed?'重心高度待核对':'',p.frictionAssumed?'摩擦系数待校准':'',p.supportAssumed?'底部支撑待核对':'',p.rotatableAssumed?'旋转许可待确认，按不可水平旋转':'',p.topLoadAssumed?(p.maxTopLoad===null?'叠放承载未知，按授权规则试排':'叠放承载待核对，按录入限制执行'):''].filter(Boolean).join('；')]).filter(row=>row[2]);
  if (assumptions.length) blocks.push(`<section class="container-section"><h2>原始包装清单中的待核对假设</h2><p class="notice">这些值来自导入默认值或之前保存的假设标记，尚未视为实测数据。</p>${table(['箱号','名称','待核对项目'],assumptions)}</section>`);
  const unplaced = plan?.unplaced || [];
  const warnings = [...new Set(cleanMigrationWarnings([...(plan?.warnings || []),...importWarnings]))];
  const validImage = typeof image === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/.test(image);
  const title = planOnly ? '模型验证排柜方案' : suiteContext.release.ready ? '全部工况模型验证报告' : '装柜风险报告 · 草案（未全部通过）';
  const modelScope=suiteContext.blockingMode==='timber-preview'
    ? '本次全工况记录采用齐边连接板试算模式：箱组沿同一侧齐平，一根连续木板分别钉接各成员箱。只对实际放得下的板材建立理想刚性连接，各箱真实质量和惯量继续计入，整组仍可能滑动或倾覆。板材尺寸为暂定值，未模拟木板挠曲、钉接松动或失效；木板、钉子、箱板及各连接点承载能力未知，运动未超限仍不能作为最终通过。'
    : '本次全工况记录为未计入连接板约束的基线，后附连续木板清单仅为安装建议。';
  const inventoryTable=table(['箱号','名称','分组','长×宽×高 mm',`${weightHeading(cargo,'单箱')} kg`,'包装箱数','可旋转','叠放许可 / 允许上压','重心高度','摩擦 / 支撑'],cargo.map(p=>[boxLabel(p),p.name,p.group,`${p.l}×${p.w}×${p.h}`,precise(p.weight),p.qty,p.rotatable?'是':'否',p.stackable?`允许 / ${allowableTopLoad(p)}`:allowableTopLoad(p),`${round(finite(p.cog)*100)}%`,`${round(p.friction,2)} / ${p.supportType==='skids'?'两条滑木':'整底'}`]));
  const sourceDetails=cargoSourceReport(cargo);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(projectName)} · ${title}</title><style>
  :root{font-family:Arial,"Microsoft YaHei","PingFang SC",sans-serif;color:#233c53;background:#edf2f7;font-size:15px}*{box-sizing:border-box}body{margin:0}.page{max-width:1180px;background:white;margin:24px auto;padding:36px 42px}.brand{font-size:14px;letter-spacing:1.6px;color:#2266bb;font-weight:700}h1{font-size:30px;margin:12px 0 8px}h2{font-size:23px;margin:0 0 6px}h2 span{font-size:16px;font-weight:400;color:#64788b;margin-left:12px}h3{font-size:18px;margin:24px 0 10px}p,li{line-height:1.7}.muted,.caption{color:#64788b}.caption{font-size:13px;margin:6px 0 20px}.summary{display:flex;flex-wrap:wrap;gap:12px 38px;border-top:1px solid #dfe7ef;border-bottom:1px solid #dfe7ef;padding:18px 0;margin:24px 0}.summary strong{font-size:23px;color:#194e86}.summary span{display:block;color:#6b7f91;font-size:13px;margin-top:3px}.notice{border-left:3px solid #c69239;padding:10px 16px;background:#fffaf0;color:#6d542d}.container-section{margin-top:36px;padding-top:24px;border-top:2px solid #dae4ed}.plan-block{break-inside:avoid}.plan-block svg{display:block;width:100%;height:auto;margin-top:18px}table{width:100%;border-collapse:collapse;font-size:13px;margin:12px 0 22px;table-layout:auto}th{text-align:left;background:#f1f5f9;font-weight:600;color:#3b536b}td,th{padding:10px 9px;border-bottom:1px solid #dfe7ef;vertical-align:top;word-break:break-word;white-space:pre-line}tr{break-inside:avoid}.warnings{margin:12px 0 24px;padding:12px 16px;border:1px solid #dfe7ef;border-radius:6px}.warnings summary{cursor:pointer;font-weight:600;color:#405d76}.notes{font-size:13px;color:#64788b;padding-left:20px}.snapshot{width:100%;max-height:420px;object-fit:contain;border:1px solid #e2e8ef;border-radius:6px}footer{margin-top:36px;border-top:1px solid #dfe7ef;padding-top:16px;font-size:12px;color:#72869a}a{color:#2266bb}.print-button{display:block;margin:20px auto;padding:11px 22px;border:0;border-radius:6px;background:#1769d5;color:white;font:inherit;cursor:pointer}@page{size:A4 landscape;margin:12mm}@media print{:root,body{background:white;font-size:12px}.page{max-width:none;margin:0;padding:0}.print-button{display:none}.container-section{break-before:page;border-top:0;padding-top:0}h1{font-size:24px}h2{font-size:20px}table{font-size:10px}td,th{padding:6px}.plan-block{break-inside:avoid}.caption,.notes{font-size:10px}.snapshot{max-height:95mm}.summary{margin:15px 0}footer{font-size:10px}}
  </style></head><body><button class="print-button" onclick="window.print()">打印 / 保存 PDF</button><main class="page"><div class="brand">SUPER U · LOADLAB</div><h1>${escapeHtml(projectName)}</h1><p class="muted">${title} · ${escapeHtml(generated)}（北京时间）</p><div class="summary"><div><strong>${totalPieces}</strong><span>清单总箱数</span></div><div><strong>${count}</strong><span>计划柜数</span></div><div><strong>${precise(totalVolume)} m³</strong><span>包装总体积</span></div><div><strong>${precise(totalWeight)} kg</strong><span>${escapeHtml(totalWeightHeading)}</span></div><div><strong>${unplaced.length}</strong><span>未装箱数</span></div></div>${packingQualityOverview(suiteContext)}<p class="notice">${escapeHtml(modelScope)}本版仍为参数待实物校准的刚体模型。柜壁仅作为接触边界，未校核其强度。重心、摩擦与滑木尺寸需按实际包装验证；不评估木箱压溃、内部产品破损或运输安全认证。${scenario==='sea'?'海运工况采用示意性波形，不是实测海况或完整 CTU 海运设计组合。':''}</p>${validImage?`<h3>当前视图快照</h3><img class="snapshot" alt="当前查看柜体的三维快照" src="${image}"><p class="caption">快照仅对应当前视图；全部柜体和层位见后续平面图。</p>`:''}${warnings.length?`<p class="caption">逐箱来源、包装备注及待核对假设见报告后部；全部排柜说明保留如下，可按需展开。</p><details class="warnings"><summary>完整排柜说明（${warnings.length}条）</summary><ul>${warnings.map(w=>`<li>${escapeHtml(typeof w==='string'?w:w.message||JSON.stringify(w))}</li>`).join('')}</ul></details>`:''}${unplaced.length?`<h3>未装货物</h3>${table(['箱号','名称','原因'],unplaced.map(p=>[p.displayId||p.id||p.uid,p.name,p.reason||p.message||'待检查']))}`:''}${blocks.join('')}<section class="container-section"><h2>原始包装清单</h2>${inventoryTable}</section>${sourceDetails}<footer>工况与系固参考：<a href="https://www.imo.org/en/ourwork/safety/pages/ctu-code.aspx" target="_blank" rel="noopener">IMO/ILO/UNECE CTU Code</a>。本报告记录输入和模型结果，装柜前仍需核对实物、承载、固定方式与现场执行条件。</footer></main></body></html>`;
}
