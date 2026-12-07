/**
 * SUPER U LoadLab — deterministic packing + transparent quasi-static screening.
 * All geometry is in millimetres. Mass is in kilograms. Nothing in this module
 * certifies wall, packaging or securing strength. Dynamic simulation is separate.
 */
import { STACKING_RULES, stackSupportGeometry, canSupportLoad, nearEdgeMatch, commonFlushFaces } from './stacking.js';
import { getStackAlignment } from './alignment.js';
import { loadingPriority, isLoadingGap, getLoadingOrder, getHeightOrderMetrics } from './loading-order.js';
import { buildTimberBlocking } from './timber.js';
import { getCompactionCandidates, getPackingQuality } from './packing-quality.js';
import { getAdjacencyMetrics, getPlacementAdjacencyScore } from './adjacency.js';
import { improveModuleOrder } from './module-order-optimizer.js';
import { getPieceDisplayId } from './package-labels.js';
const EPS = 0.1;
const MAX_PIECES = 800;
const finite = n => Number.isFinite(Number(n));
const number = (n, fallback = 0) => finite(n) ? Number(n) : fallback;
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const volume = p => p.l * p.w * p.h / 1e9;
const exceedsMass = (mass, limit) => mass > limit + Number.EPSILON * Math.max(1, mass, limit) * 8;
const overlap1D = (a, al, b, bl) => Math.min(a + al, b + bl) - Math.max(a, b);
const overlap = (a, b) => overlap1D(a.x, a.l, b.x, b.l) > EPS && overlap1D(a.y, a.h, b.y, b.h) > EPS && overlap1D(a.z, a.w, b.z, b.w) > EPS;
const footprintInside = (p, b) => p.x >= b.x - EPS && p.z >= b.z - EPS && p.x + p.l <= b.x + b.l + EPS && p.z + p.w <= b.z + b.w + EPS;
const compareScores = (a, b) => { for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; if (d) return d; } return 0; };
// Only arrays constructed privately by packColumns are registered. Those
// physical local members are immutable throughout the floor search; final
// placements, imported records and public validation always derive afresh.
const virtualPriorities=new WeakMap();
function searchLoadingPriority(item,container){
  const cached=Array.isArray(item?.members)?virtualPriorities.get(item.members):null;
  return cached&&cached.h===container.h&&cached.w===container.w?cached.value:loadingPriority(item,container);
}
// An unset/default group must not make every unrelated package one family.
// Same-name packages remain a soft association, never a reason for another bin.
function familyOf(p) {
  const group = String(p.group || '').trim();
  return group && !['未分组', '默认', 'default', 'ungrouped'].includes(group.toLowerCase()) ? group : String(p.name || p.id);
}

function familySplits(bins) {
  const families = new Map();
  for (const bin of bins) for (const p of bin.placements) {
    const key = familyOf(p);
    if (!families.has(key)) families.set(key, new Set());
    families.get(key).add(bin.index);
  }
  return [...families.values()].reduce((sum, indices) => sum + indices.size - 1, 0);
}

function validateContainer(container) {
  if (!container || !['l', 'w', 'h', 'payload'].every(k => finite(container[k]) && Number(container[k]) > 0)) {
    throw new Error('请填写有效的集装箱内尺寸和最大载重。');
  }
  return { ...container, l: Number(container.l), w: Number(container.w), h: Number(container.h), payload: Number(container.payload) };
}

function expandCargo(rows, container) {
  const items = [], unplaced = [], warnings = [], ids = new Set();
  let totalPieces = 0;
  for (const [rowIndex, row] of rows.entries()) {
    const id = String(row.id ?? rowIndex + 1).trim() || String(rowIndex + 1);
    const qtyInput = row.qty == null || row.qty === '' ? 1 : Number(row.qty);
    if (!Number.isInteger(qtyInput) || qtyInput < 1 || qtyInput > 10000) {
      unplaced.push({ ...row, uid: `${id}@${rowIndex}-invalid`, id, cargoId: id, qty: row.qty, reason: '数量必须为 1–10000 的整数。' });
      warnings.push(`${id} 的数量无效，请修正后重排。`);
      continue;
    }
    const duplicate = ids.has(id);
    ids.add(id);
    totalPieces += qtyInput;
    const issues = [];
    if (!['l', 'w', 'h'].every(k => finite(row[k]) && Number(row[k]) > 0)) issues.push('缺少有效的包装尺寸');
    if (!finite(row.weight) || Number(row.weight) <= 0) issues.push('缺少有效毛重，无法核对载重');
    if (duplicate) issues.push('箱号重复，请使用不同箱号');
    const item = {
      ...row, id, cargoId: id, name: String(row.name || `包装箱 ${id}`),
      l: number(row.l), w: number(row.w), h: number(row.h), weight: number(row.weight), qty: 1,
      group: String(row.group || '未分组'), rotatable: row.rotatable !== false, stackable: row.stackable !== false,
      maxTopLoad: row.stackable === false ? 0 : row.maxTopLoad === null && row.topLoadAssumed === true ? null : Math.max(0, number(row.maxTopLoad)),
      cog: finite(row.cog) && Number(row.cog) > 0 && Number(row.cog) < 1 ? Number(row.cog) : 0.5,
      friction: finite(row.friction) && Number(row.friction) > 0 ? clamp(Number(row.friction), 0.01, 1.5) : 0.3,
      supportType: row.supportType === 'skids' ? 'skids' : 'flat',
      cogAssumed: row.cogAssumed === true || !finite(row.cog) || Number(row.cog) <= 0 || Number(row.cog) >= 1,
      frictionAssumed: row.frictionAssumed === true || !finite(row.friction) || Number(row.friction) <= 0,
      topLoadAssumed: row.topLoadAssumed === true || (row.stackable !== false && (!finite(row.maxTopLoad) || row.maxTopLoad === '')),
    };
    const fits = item.h <= container.h + EPS && ((item.l <= container.l + EPS && item.w <= container.w + EPS) || (item.rotatable && item.w <= container.l + EPS && item.l <= container.w + EPS));
    if (!fits && !issues.length) issues.push('包装尺寸超过所选柜型；仅允许水平旋转，未自动侧放');
    if (exceedsMass(item.weight, container.payload)) issues.push('单箱毛重超过集装箱最大载重');
    for (let i = 0; i < qtyInput; i++) {
      const piece = { ...item, uid: `${id}${duplicate ? `@${rowIndex}` : ''}-${i + 1}`, displayId: getPieceDisplayId({ ...row, id, qty: qtyInput }, i + 1), pieceIndex: i + 1 };
      if (issues.length) unplaced.push({ ...piece, reason: issues.join('；') });
      else if (items.length >= MAX_PIECES) unplaced.push({ ...piece, reason: `单次最多计算 ${MAX_PIECES} 箱，请拆分任务。` });
      else items.push(piece);
    }
    if (item.cogAssumed) warnings.push(`${id} 未提供重心高度，暂按箱高 50% 估算。`);
    if (item.frictionAssumed) warnings.push(`${id} 未提供摩擦系数，暂按 0.30 筛查。`);
    if (item.topLoadAssumed) warnings.push(item.maxTopLoad === null ? `${id} 上压承载待核，按已授权叠放几何规则试排；未假定任何承载公斤数。` : `${id} 未提供已核定的上压能力，当前按录入的叠放限制执行。`);
    if (item.supportAssumed) warnings.push(`${id} 未提供底部支撑结构，暂按整底接触，需要核实。`);
    if (item.rotatableAssumed) warnings.push(`${id} 水平旋转许可未核实，按清单中的保守限制执行。`);
    if (item.weightAssumed) warnings.push(`${id} 毛重为估算值，载重与动力结果依赖该估重假设。`);
  }
  return { items, unplaced, warnings: [...new Set(warnings)], totalPieces };
}

function ordered(items, strategy) {
  const groupAreas = new Map();
  for (const p of items) { const key = familyOf(p); groupAreas.set(key, (groupAreas.get(key) || 0) + p.l * p.w); }
  return [...items].sort((a, b) => {
    // Tall, non-stackable units must not be hidden behind small filler items.
    const aLarge = a.l * a.w, bLarge = b.l * b.w;
    let order = 0;
    if (strategy === 'group') order = (groupAreas.get(familyOf(b)) - groupAreas.get(familyOf(a))) || familyOf(a).localeCompare(familyOf(b), 'zh-CN') || (bLarge - aLarge) || (b.weight - a.weight);
    else if (strategy === 'dense') order = (volume(b) - volume(a)) || (bLarge - aLarge) || (b.weight - a.weight);
    else order = (bLarge - aLarge) || (b.weight - a.weight) || (b.h - a.h);
    return order || a.uid.localeCompare(b.uid, 'zh-CN', { numeric: true });
  });
}

// Every exploratory order retains the same physical loading phases. Sorting
// once before a randomized floor search would silently lose this preference.
const loadingPhases = (items,container) => [...items].sort((a,b)=>searchLoadingPriority(a,container)-searchLoadingPriority(b,container));
function mainUnitsIn(bin,container){return bin.placements.filter(p=>searchLoadingPriority(p,container)===0);}
function loadingPlacementAllowed(candidate,item,bin,container){
  if(searchLoadingPriority(item,container)===0)return true;
  const mains=mainUnitsIn(bin,container);
  if(!mains.length)return true;
  const frontier=Math.max(...mains.map(p=>p.x+p.l));
  // An upper member of an already placed main package stays with its base.
  if(candidate.y>EPS&&mains.some(p=>stackSupportGeometry(candidate,p).valid))return true;
  return candidate.x>=frontier-EPS||isLoadingGap(candidate,mains);
}

function getSupport(candidate, bin, weight) {
  if (candidate.y <= EPS) return { valid: true, parent: null, geometry: null };
  // A single lower package must meet the near-edge and separate overhang rules.
  // Unknown capacity is explicit, never converted into invented kilograms.
  for (const base of bin.placements) {
    const geometry = stackSupportGeometry(candidate, base);
    if (!geometry.valid) continue;
    let valid = true, current = base, guard = 0, root = base;
    while (current && guard++ <= bin.placements.length) {
      if (!canSupportLoad(current, (bin.topLoads.get(current.uid) || 0) + weight)) { valid = false; break; }
      root = current;
      current = current.supportUid ? bin.byUid.get(current.supportUid) : null;
    }
    if(valid){
      const members=bin.placements.filter(p=>{
        let ancestor=p,count=0;
        while(ancestor.supportUid&&count++<bin.placements.length)ancestor=bin.byUid.get(ancestor.supportUid);
        return ancestor.uid===root.uid;
      });
      valid=commonFlushFaces([...members,candidate]).length>0;
    }
    if (valid) return { valid: true, parent: base, geometry };
  }
  return { valid: false, parent: null };
}

function addPoint(bin, p, container) {
  if (p.x < -EPS || p.y < -EPS || p.z < -EPS || p.x >= container.l - EPS || p.y >= container.h - EPS || p.z >= container.w - EPS) return;
  // Decimal dimensions are preserved to a tenth of a millimetre.
  const point = { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, z: Math.round(p.z * 10) / 10 };
  const key = `${point.x}:${point.y}:${point.z}`;
  if (!bin.pointKeys.has(key)) { bin.pointKeys.add(key); bin.points.push(point); }
}

function refreshPoints(bin, placed, container) {
  const { x, y, z, l, w, h } = placed;
  const next = [
    { x: x + l, y, z }, { x, y, z: z + w }, { x, y: y + h, z },
    { x: x + l, y: 0, z }, { x: x + l, y: 0, z: 0 },
    { x, y: 0, z: z + w }, { x: 0, y: 0, z: z + w },
  ];
  // Cross-project edges at the same level. This fills the short side of rows
  // instead of creating a fresh row whenever two packages differ in depth.
  const level = bin.placements.filter(p => Math.abs(p.y - y) <= EPS);
  for (const p of level) {
    next.push({ x: x + l, y, z: p.z + p.w });
    next.push({ x: p.x + p.l, y, z: z + w });
  }
  for (const p of next) addPoint(bin, p, container);
  bin.points = bin.points.filter(p => !bin.placements.some(b => p.x >= b.x - EPS && p.x < b.x + b.l - EPS && p.y >= b.y - EPS && p.y < b.y + b.h - EPS && p.z >= b.z - EPS && p.z < b.z + b.w - EPS));
  bin.pointKeys = new Set(bin.points.map(p => `${p.x}:${p.y}:${p.z}`));
}

function choosePlacement(item, bin, container, strategy, options) {
  if (exceedsMass(bin.weight + item.weight, container.payload)) return null;
  const orientations = [{ l: item.l, w: item.w, rotated: false }];
  if (item.rotatable && Math.abs(item.l - item.w) > EPS) orientations.push({ l: item.w, w: item.l, rotated: true });
  let best = null;
  const mates = bin.placements.filter(p => familyOf(p) === familyOf(item));
  for (const orient of orientations) {
    const points = [...bin.points];
    // Generate flush ends, including negative offsets for a slightly larger
    // upper box. The support graph then checks one shared face across the stack.
    for (const base of bin.placements) {
      if (!canSupportLoad(base, (bin.topLoads.get(base.uid) || 0) + item.weight)) continue;
      const y = base.y + base.h;
      if (y + item.h > container.h + EPS) continue;
      if (nearEdgeMatch(orient.l,base.l)||nearEdgeMatch(orient.w,base.w)) {
        const xs=[...new Set([base.x,base.x + base.l - orient.l])];
        const zs=[...new Set([base.z,base.z + base.w - orient.w])];
        for(const x of xs)for(const z of zs)points.push({x,y,z});
      }
    }
    for (const point of points) {
    const p = { ...point, ...orient, h: item.h };
    if (p.x < -EPS || p.z < -EPS || p.x + p.l > container.l + EPS || p.y + p.h > container.h + EPS || p.z + p.w > container.w + EPS) continue;
    if (bin.placements.some(b => overlap(p, b))) continue;
    if(!loadingPlacementAllowed(p,item,bin,container))continue;
    const support = getSupport(p, bin, item.weight);
    if (!support.valid) continue;
    const layer = support.parent ? support.parent.layer + 1 : 1;
    if (layer > number(options.maxLayers, 10)) continue;
    const newLength = Math.max(bin.usedLength, p.x + p.l);
    const sameGroupDistance = mates.length ? Math.min(...mates.map(m => Math.abs(m.x - p.x) + Math.abs(m.z - p.z))) : 0;
    // Floor-first is a hard lexicographic preference within an open container.
    // Existing containers are exhausted before another container is opened.
    const parent = support.parent, g = support.geometry;
    const specPreference = !parent ? 0 : g.sameSpec ? 0 : g.sameFootprint ? 1 : 2;
    const weightPenalty = parent ? Math.max(0, item.weight - parent.weight) / Math.max(1, parent.weight) : 0;
    const adjacency = p.y <= EPS ? getPlacementAdjacencyScore(p, bin.placements, container) : [0,0,0,0];
    const score = [p.y > EPS ? 1 : 0, specPreference, p.y, weightPenalty, newLength * 100 + p.x * 0.6 + p.z * 0.15 + sameGroupDistance * (strategy === 'group' ? 8 : 0.18), ...adjacency, Number(p.rotated)];
    if (!best || compareScores(score, best.score) < 0) best = { ...p, score, supportUid: parent?.uid ?? null, layer, supportContact: g?.contact ?? null, supportOverhang: g?.overhang ?? null, supportSameSpec: g?.sameSpec ?? false, supportSameFootprint: g?.sameFootprint ?? false };
    }
  }
  return best;
}

function emptyBin(index) {
  return { index, placements: [], points: [{ x: 0, y: 0, z: 0 }], pointKeys: new Set(['0:0:0']), byUid: new Map(), topLoads: new Map(), weight: 0, usedLength: 0 };
}

function applyPlacement(item, chosen, bin, container) {
  const { score, ...position } = chosen;
  const p = { ...item, ...position, containerIndex: bin.index };
  bin.placements.push(p);
  bin.byUid.set(p.uid, p);
  bin.topLoads.set(p.uid, 0);
  let base = p.supportUid ? bin.byUid.get(p.supportUid) : null;
  while (base) {
    bin.topLoads.set(base.uid, (bin.topLoads.get(base.uid) || 0) + p.weight);
    base = base.supportUid ? bin.byUid.get(base.supportUid) : null;
  }
  bin.weight += p.weight;
  bin.usedLength = Math.max(bin.usedLength, p.x + p.l);
  refreshPoints(bin, p, container);
}

function packStrategy(items, container, options, strategy, sequence = ordered(items, strategy)) {
  const bins = [], unplaced = [];
  const maxContainers = clamp(Math.floor(number(options.maxContainers, 20)), 1, 20);
  for (const item of loadingPhases(sequence,container)) {
    let selected = null, selectedBin = null;
    for (const bin of bins) {
      const p = choosePlacement(item, bin, container, strategy, options);
      if (p) { selected = p; selectedBin = bin; break; }
    }
    if (!selected && bins.length < maxContainers) {
      const bin = emptyBin(bins.length);
      const p = choosePlacement(item, bin, container, strategy, options);
      if (p) { bins.push(bin); selected = p; selectedBin = bin; }
    }
    if (selected) applyPlacement(item, selected, selectedBin, container);
    else unplaced.push({ ...item, reason: `在 ${maxContainers} 柜上限内无满足尺寸、载重和支撑要求的位置。` });
  }
  return { bins, unplaced, strategy };
}

// Maximal empty rectangles retain gaps that an extreme-point-only search can
// miss. All rectangles are floor footprints; this search never creates an upper
// layer, changes orientation permission, or invents top-load capacity.
function splitFloorRects(rects, p) {
  const next = [];
  for (const r of rects) {
    if (overlap1D(r.x, r.l, p.x, p.l) <= EPS || overlap1D(r.z, r.w, p.z, p.w) <= EPS) { next.push(r); continue; }
    if (p.x > r.x + EPS) next.push({ ...r, l: p.x - r.x });
    if (p.x + p.l < r.x + r.l - EPS) next.push({ ...r, x: p.x + p.l, l: r.x + r.l - p.x - p.l });
    if (p.z > r.z + EPS) next.push({ ...r, w: p.z - r.z });
    if (p.z + p.w < r.z + r.w - EPS) next.push({ ...r, z: p.z + p.w, w: r.z + r.w - p.z - p.w });
  }
  // Free rectangles may overlap one another; occupied boxes never do. Remove
  // contained/duplicate free rectangles without removing both identical ones.
  return next.filter((r, i) => !next.some((s, j) => j !== i && footprintInside(r, s) && (j < i || !footprintInside(s, r))));
}

function floorRun(items, container, options, fit, firstBin, reservedItem=null) {
  const bins = [], unplaced = [];
  const maxContainers = clamp(Math.floor(number(options.maxContainers, 20)), 1, 20);
  const sequence=reservedItem?[reservedItem,...loadingPhases(items.filter(p=>p!==reservedItem),container)]:loadingPhases(items,container);
  for (const item of sequence) {
    const itemPriority=searchLoadingPriority(item,container);
    const orientations = [{ l: item.l, w: item.w, rotated: false }];
    if (item.rotatable && Math.abs(item.l - item.w) > EPS) orientations.push({ l: item.w, w: item.l, rotated: true });
    let best = null;
    for (const bin of bins) {
      if (exceedsMass(bin.weight + item.weight, container.payload)) continue;
      const mains=mainUnitsIn(bin,container),frontier=Math.max(0,...mains.map(p=>p.x+p.l));
      for (const r of bin.freeRects) for (const orientation of orientations) {
        if (orientation.l > r.l + EPS || orientation.w > r.w + EPS) continue;
        const starts=itemPriority===0?[r.x]:[...new Set([r.x,Math.max(r.x,frontier)])];
        for(const x of starts){
        if(x+orientation.l>r.x+r.l+EPS)continue;
        const position={x,z:r.z,y:0,...orientation,h:item.h};
        if(itemPriority!==0&&mains.length&&position.x<frontier-EPS&&!isLoadingGap(position,mains))continue;
        const dx = Math.max(0, r.x+r.l-x-orientation.l), dz = Math.max(0, r.w - orientation.w);
        const scores = [
          [Math.min(dx, dz), Math.max(dx, dz), x, r.z],
          [Math.max(dx, dz), Math.min(dx, dz), x, r.z],
          [(r.x+r.l-x) * r.w - orientation.l * orientation.w, Math.min(dx, dz), x, r.z],
          [x + orientation.l, r.z, x],
          [dz, dx, x, r.z],
        ];
        const adjacency = getPlacementAdjacencyScore(position, bin.placements, container);
        const score = [...(firstBin ? [bin.index] : []), ...scores[fit], ...adjacency, Number(orientation.rotated)];
        if (!best || compareScores(score, best.score) < 0) best = { bin, x, z: r.z, ...orientation, score };
        }
      }
    }
    if (!best && bins.length < maxContainers) {
      const orientation = orientations.find(o => o.l <= container.l + EPS && o.w <= container.w + EPS);
      if (orientation) {
        const bin = { ...emptyBin(bins.length), freeRects: [{ x: 0, z: 0, l: container.l, w: container.w }] };
        bins.push(bin); best = { bin, x: 0, z: item===reservedItem?container.w-orientation.w:0, ...orientation };
      }
    }
    if (!best) { unplaced.push({ ...item, reason: `在 ${maxContainers} 柜上限内无满足尺寸和载重要求的单层位置。` }); continue; }
    const { bin } = best;
    const p = { ...item, x: best.x, y: 0, z: best.z, l: best.l, w: best.w, rotated: best.rotated, containerIndex: bin.index, layer: 1, supportUid: null, supportContact: null, supportOverhang: null, supportSameSpec: false, supportSameFootprint: false };
    bin.placements.push(p); bin.byUid.set(p.uid, p); bin.topLoads.set(p.uid, 0);
    bin.weight += p.weight; bin.usedLength = Math.max(bin.usedLength, p.x + p.l);
    bin.freeRects = splitFloorRects(bin.freeRects, p);
  }
  return { bins, unplaced, strategy: 'floor-tight' };
}

function floorScore(run) {
  const rows=run.bins.flatMap(b=>b.placements);
  // These are privately built real singles or physical virtual columns; h is
  // the actual combined height. Prefer tall occupied volume deep in the bin
  // only after preserving the cabinet count and compact loaded length.
  const heightMoment=rows.reduce((sum,p)=>sum+p.l*p.w*p.h*(p.x+p.l/2),0);
  return [run.unplaced.length, run.bins.length, run.bins.reduce((sum, b) => sum + b.usedLength, 0),heightMoment,familySplits(run.bins)];
}

function packFloorTight(items, container, options) {
  if (!items.length) return { bins: [], unplaced: [], strategy: 'floor-tight' };
  // Fixed seed + canonical inventory order gives reproducible exploratory
  // orders, including equal-size packages. No customer IDs or coordinates are
  // part of this algorithm. Bound work for large inventories in the browser.
  const canonical = [...items].sort((a, b) => a.uid.localeCompare(b.uid, 'zh-CN', { numeric: true }));
  let seed = 1234567, best = null, bestScore = null;
  const finalists=new Map();
  const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
  const consider = (list, fit, firstBin, reservedItem=null) => {
    const run = floorRun(list, container, options, fit, firstBin,reservedItem), score = floorScore(run);
    if (!best || compareScores(score, bestScore) < 0) { best = run; bestScore = score; }
    if(options.collectFloorAlternatives){
      // Virtual floor packing cannot yet know whether every physical group
      // has side support and a simultaneous real board position. Keep a small
      // diverse frontier until the expanded cargo has been checked.
      const family=familySplits(run.bins),length=score[2],height=score[3];
      const prefix=reservedItem?'lookahead-':'';
      for(const [kind,value] of [['compact',score],['family',[score[0],score[1],family,length]],['height',[score[0],score[1],height,length,family]]]){
        const key=prefix+kind;
        const old=finalists.get(key);if(!old||compareScores(value,old.score)<0)finalists.set(key,{run,score:value});
      }
    }
  };
  const sorters = [(a, b) => b.l * b.w - a.l * a.w, (a, b) => b.w - a.w || b.l - a.l, (a, b) => b.l - a.l || b.w - a.w, (a, b) => b.l + b.w - a.l - a.w,(a,b)=>b.h-a.h||b.l*b.w-a.l*a.w];
  for (const sorter of sorters) for (let fit = 0; fit < 5; fit++) consider([...canonical].sort(sorter), fit, true);
  const attempts = options.columnFloorTrials ?? (items.length <= 120 ? 256 : items.length <= 300 ? 64 : 24);
  for (let attempt = 0; attempt < attempts; attempt++) {
    const alpha = random() * 3, beta = random() * 3, noise = random() * 0.8;
    const list = canonical.map(p => ({ p, score: (p.l / container.l) ** alpha * (p.w / container.w) ** beta * (1 + noise * (random() - 0.5)) })).sort((a, b) => b.score - a.score).map(row => row.p);
    consider(list, attempt % 5, attempt % 2 === 1);
  }
  if(options.collectFloorAlternatives){
    // A long thin low package may need a continuous wall-side channel that
    // cannot be recovered once shorter modules fill it. Reserve at most two
    // such shapes in exploratory orders. They never become artificial high
    // modules: the expanded final layout must still prove a real gap-filler
    // position against actual cargo/board geometry before it can be selected.
    const critical=canonical.filter(p=>p.l>=container.l*.35&&p.w<=container.w*.2&&p.h<=container.h*.5)
      .sort((a,b)=>b.l-a.l||a.w-b.w||a.uid.localeCompare(b.uid,'en',{numeric:true})).slice(0,2);
    for(const reserved of critical)for(const sorter of [sorters[0],sorters.at(-1)])for(let fit=0;fit<5;fit++)consider([...canonical].sort(sorter),fit,true,reserved);
  }
  if(options.collectFloorAlternatives){
    const seen=new Set(),distinct=[];
    for(const run of [best,...[...finalists.values()].map(v=>v.run)]){
      const key=run.bins.map(b=>b.placements.map(p=>`${p.uid}:${p.x}:${p.z}:${p.rotated}`).sort().join(';')).join('|');
      if(seen.has(key))continue;seen.add(key);distinct.push(run);
    }
    return {...best,alternatives:distinct.slice(1)};
  }
  return best;
}

function rebuildBinSupport(bin) {
  bin.byUid = new Map(bin.placements.map(p => [p.uid, p]));
  bin.topLoads = new Map(bin.placements.map(p => [p.uid, 0]));
  for (const p of [...bin.placements].sort((a, b) => a.y - b.y)) {
    const parent = p.y <= EPS ? null : bin.placements.find(b => b.uid !== p.uid && stackSupportGeometry(p, b).valid);
    const g = parent ? stackSupportGeometry(p, parent) : null;
    p.supportUid = parent?.uid ?? null; p.layer = parent ? parent.layer + 1 : 1;
    p.supportContact = g?.contact ?? null; p.supportOverhang = g?.overhang ?? null;
    p.supportSameSpec = g?.sameSpec ?? false; p.supportSameFootprint = g?.sameFootprint ?? false;
  }
  for (const p of bin.placements) {
    let uid = p.supportUid;
    while (uid) { bin.topLoads.set(uid, bin.topLoads.get(uid) + p.weight); uid = bin.byUid.get(uid).supportUid; }
  }
  bin.weight = bin.placements.reduce((sum, p) => sum + p.weight, 0);
  bin.usedLength = Math.max(0, ...bin.placements.map(p => p.x + p.l));
}

function stackedGroups(placements){
  const parents=new Map(),byUid=new Map(placements.map(p=>[p.uid,p])),groups=new Map();
  for(const p of placements){
    if(p.y<=EPS)continue;
    const matches=placements.filter(q=>q.uid!==p.uid&&q.containerIndex===p.containerIndex&&stackSupportGeometry(p,q).valid);
    if(matches.length===1)parents.set(p.uid,matches[0].uid);
  }
  for(const p of placements){
    let uid=p.uid,count=0;
    while(parents.has(uid)&&count++<placements.length)uid=parents.get(uid);
    if(!groups.has(uid))groups.set(uid,[]);
    groups.get(uid).push(p);
  }
  return [...groups.values()].filter(g=>g.length>1).map(g=>g.sort((a,b)=>a.y-b.y||String(a.uid).localeCompare(String(b.uid),'en',{numeric:true})));
}

// Feasibility only, using real unoccupied board volume. It never relocates a
// stack to make a board fit. The timber module builds the final exact boards.
function hasBoardSpace(members,peers,container){
  const t=STACKING_RULES.sideBoardThicknessMm,width=STACKING_RULES.sideBoardWidthMm;
  const minY=Math.min(...members.map(p=>p.y)),height=Math.max(...members.map(p=>p.y+p.h))-minY;
  for(const face of columnBoardFaces(members)){
    const axis=face[0],size=axis==='x'?'l':'w',cross=axis==='x'?'z':'x',crossSize=cross==='x'?'l':'w';
    const coordinate=members[0][axis]+(face[1]==='+'?members[0][size]:0);
    const low=Math.max(...members.map(p=>p[cross])),high=Math.min(...members.map(p=>p[cross]+p[crossSize]));
    const starts=[low,high-width,(low+high-width)/2,...peers.flatMap(p=>[p[cross]-width,p[cross]+p[crossSize]])].filter(s=>s>=low-EPS&&s+width<=high+EPS);
    for(const start of starts){
      const board={x:axis==='x'?coordinate-(face[1]==='-'?t:0):start,z:axis==='z'?coordinate-(face[1]==='-'?t:0):start,y:minY,l:axis==='x'?t:width,w:axis==='z'?t:width,h:height};
      if(board.x<-EPS||board.z<-EPS||board.x+board.l>container.l+EPS||board.z+board.w>container.w+EPS)continue;
      if(![...members,...peers].some(p=>overlap(p,board)))return true;
    }
  }
  return false;
}

function alignmentChoiceScore(alignment,members,peers,container,moveDistance){
  const full=alignment.supports.filter(s=>s.fullySupported);
  const upperContacts=Math.max(0,...alignment.supports.map(s=>s.upperContactCount));
  const contactCoverage=Math.max(0,...alignment.supports.map(s=>s.coverageRatio));
  // A real neighboring package is an equally valid planning dependency. Do
  // not relocate an already supported group just to score a wall more highly.
  // All doorward candidates are bounded to one board thickness below; exact
  // longitudinal compaction runs after the final support faces are selected.
  return [full.length?0:1,hasBoardSpace(members,peers,container)?0:1,moveDistance,-upperContacts,-contactCoverage,...members.flatMap(p=>[p.x,p.z])];
}

/** Choose the flush side AFTER global floor positions are known. Mirroring a
 * complete column preserves every real dimension and supporting contact. A
 * whole-column shift is allowed only into collision-free space; no box moves
 * away from an already supported side merely to accommodate a board. */
export function alignSupportedStacks(placementsInput,container,{preserveLongitudinalOrder=false}={}){
  const placements=placementsInput.map(p=>({...p}));
  const columns=stackedGroups(placements);
  const loadingMains=preserveLongitudinalOrder?getLoadingOrder(placementsInput,container).containers.flatMap(c=>c.units.filter(u=>u.priority===0).map(u=>({containerIndex:c.containerIndex,x:u.xStartMm,z:u.zStartMm,l:u.xEndMm-u.xStartMm,w:u.zEndMm-u.zStartMm}))):[];
  // Two deterministic passes allow a neighbor moved earlier to become the
  // actual side contact of a later stack without trusting saved support UIDs.
  for(let pass=0;pass<2;pass++)for(const originalMembers of columns){
    const ids=new Set(originalMembers.map(p=>p.uid));
    const members=placements.filter(p=>ids.has(p.uid)),peers=placements.filter(p=>!ids.has(p.uid)&&p.containerIndex===members[0].containerIndex);
    const minX=Math.min(...members.map(p=>p.x)),minZ=Math.min(...members.map(p=>p.z)),maxX=Math.max(...members.map(p=>p.x+p.l)),maxZ=Math.max(...members.map(p=>p.z+p.w));
    const l=maxX-minX,w=maxZ-minZ;
    const initialX=Math.min(...originalMembers.map(p=>p.x)),boardClearance=STACKING_RULES.sideBoardThicknessMm;
    const mains=loadingMains.filter(p=>p.containerIndex===members[0].containerIndex),frontier=Math.max(0,...mains.map(p=>p.x+p.l));
    const preserveMain=preserveLongitudinalOrder&&loadingPriority({members},container)===0;
    const originalAlignment=getStackAlignment(members,placements,container);
    // Valid existing support is already the first preference. Reconsidering
    // every mirror of every good group dominated large-list search and could
    // change the chosen flush geometry for no practical benefit. Simultaneous
    // board feasibility is still rebuilt for the complete run below.
    if(originalAlignment.fullySupported&&hasBoardSpace(members,peers,container))continue;
    const supportingWalls=originalAlignment.supports.filter(s=>s.fullySupported&&s.source==='wall').map(s=>s.face);
    const dependentColumns=columns.filter(group=>!group.some(p=>ids.has(p.uid))).map(group=>placements.filter(p=>group.some(q=>q.uid===p.uid))).filter(group=>{
      const alignment=getStackAlignment(group,placements,container);
      return alignment.fullySupported&&alignment.supports.some(s=>s.fullySupported&&s.memberContacts.some(c=>c.neighbors.some(n=>ids.has(n.uid))));
    });
    const anchors=[{x:minX,z:minZ},{x:minX,z:0},{x:minX,z:container.w-w},...(preserveMain?[]:[{x:0,z:minZ},{x:Math.max(minX,frontier),z:minZ},{x:minX+boardClearance,z:minZ},{x:minX-boardClearance,z:minZ}])];
    // Only the nearest possible neighboring face on each side is considered;
    // this keeps large inventories bounded and avoids arbitrary far relocation.
    for(const [axis,size,current,span] of [['x','l',minX,l],['z','w',minZ,w]]){
      if(preserveMain&&axis==='x')continue;
      const starts=peers.flatMap(p=>[p[axis]+p[size],p[axis]-span]).filter(s=>s>=-EPS&&s+span<=container[size]+EPS).sort((a,b)=>Math.abs(a-current)-Math.abs(b-current));
      for(const value of [...new Set(starts)].slice(0,4)){
        anchors.push(axis==='x'?{x:value,z:minZ}:{x:minX,z:value});
        if(axis==='x')anchors.push({x:value+boardClearance,z:minZ},{x:value-boardClearance,z:minZ});
      }
    }
    let best=null,bestScore=null;
    const seen=new Set();
    for(const anchor of anchors)for(const flipX of [false,true])for(const flipZ of [false,true]){
      // Fitting a 25 mm board cannot justify jumping metres toward the door.
      // Keep the bound relative to the input, so repeated passes cannot drift.
      if(anchor.x>initialX+boardClearance+EPS)continue;
      if(preserveLongitudinalOrder&&!preserveMain&&anchor.x<frontier-EPS&&!isLoadingGap({x:anchor.x,z:anchor.z,l,w},mains))continue;
      const candidate=members.map(p=>({...p,x:anchor.x+(flipX?maxX-p.x-p.l:p.x-minX),z:anchor.z+(flipZ?maxZ-p.z-p.w:p.z-minZ)}));
      const key=candidate.map(p=>`${p.x},${p.z}`).join(';');if(seen.has(key))continue;seen.add(key);
      if(candidate.some(p=>p.x<-EPS||p.z<-EPS||p.x+p.l>container.l+EPS||p.z+p.w>container.w+EPS||peers.some(q=>overlap(p,q))))continue;
      const alignment=getStackAlignment(candidate,[...peers,...candidate],container);
      if(!alignment.commonFaces.length)continue;
      if(supportingWalls.length&&!alignment.supports.some(s=>s.fullySupported&&s.source==='wall'&&supportingWalls.includes(s.face)))continue;
      if(dependentColumns.some(group=>!getStackAlignment(group,[...peers,...candidate],container).fullySupported))continue;
      const movement=Math.abs(anchor.x-minX)+Math.abs(anchor.z-minZ);
      const score=alignmentChoiceScore(alignment,candidate,peers,container,movement);
      if(!best||compareScores(score,bestScore)<0){best=candidate;bestScore=score;}
    }
    if(best)for(const p of best){const index=placements.findIndex(q=>q.uid===p.uid);placements[index]=p;}
  }
  return placements;
}

function measureRunSupport(run,container){
  const placements=run.bins.flatMap(b=>b.placements),columns=stackedGroups(placements);
  run.unsupportedColumns=columns.filter(m=>!getStackAlignment(m,placements,container).fullySupported).length;
  run.loadingOrderViolations=getLoadingOrder(placements,container).violations.length;
  run.heightOrderScore=getHeightOrderMetrics(placements,container).score;
  // The cheap local feasibility score above helps select positions. The
  // complete candidate must also fit all real boards simultaneously.
  run.missingBoardSpace=buildTimberBlocking(placements,container).groups.filter(g=>!g.connectionPossible).length;
  run.adjacencyMetrics=getAdjacencyMetrics(placements,container);
  run.boardSpaceReserved=columns.length>0&&run.missingBoardSpace===0;
  run.supportedSideAligned=true;
  return run;
}

function alignRun(run,container){
  for(const bin of run.bins){bin.placements=alignSupportedStacks(bin.placements,container,{preserveLongitudinalOrder:true});rebuildBinSupport(bin);}
  return measureRunSupport(run,container);
}

/** Close only geometrically removable longitudinal voids. The same candidate
 * validator powers the independent layout gate: real parent support, side
 * contacts, loading phases and simultaneous board positions are rechecked.
 * This is a bounded geometric improvement, not forklift-path certification. */
export function compactSupportedLayout(placementsInput,container){
  const byUid=new Map(placementsInput.map(p=>[p.uid,{...p}]));
  for(const index of [...new Set(placementsInput.map(p=>p.containerIndex))].sort((a,b)=>a-b)){
    let placements=placementsInput.filter(p=>p.containerIndex===index).map(p=>byUid.get(p.uid));
    const limit=Math.max(1,placements.length*4);
    for(let step=0;step<limit;step++){
      const candidate=getCompactionCandidates(placements,container)[0];
      if(!candidate)break;
      const before=placements.reduce((sum,p)=>sum+p.x,0),after=candidate.placements.reduce((sum,p)=>sum+p.x,0);
      if(after>=before-EPS)break;
      placements=candidate.placements;
    }
    for(const p of placements)byUid.set(p.uid,p);
  }
  return placementsInput.map(p=>byUid.get(p.uid));
}

function packColumns(columns, items, container, options) {
  const originals = new Map(items.map(p => [p.uid, p]));
  const virtual = columns.map((members, index) => {
    const minX=Math.min(...members.map(p=>p.x)),minZ=Math.min(...members.map(p=>p.z));
    const maxX=Math.max(...members.map(p=>p.x+p.l)),maxZ=Math.max(...members.map(p=>p.z+p.w));
    const faces=columnBoardFaces(members),t=STACKING_RULES.sideBoardThicknessMm;
    const reserve=options.reserveLongitudinalBoard===true&&members.length>1&&(faces.includes('x+')||faces.includes('x-'))&&maxX-minX+t<=container.l+EPS;
    const flip=reserve&&!faces.includes('x+');
    // Optional space lies on the doorward end of a shared x face, preserving
    // cargo's real z-wall position. It is not a gap between cargo and that wall.
    return {...members[0],id:`column-${index}`,uid:`column-${index}`,
      members:members.map(p=>({...p,x:flip?maxX-p.x-p.l:p.x-minX,z:p.z-minZ})),
      l:maxX-minX+(reserve?t:0),w:maxZ-minZ,h:members.reduce((sum,p)=>sum+p.h,0),weight:members.reduce((sum,p)=>sum+p.weight,0),
      rotatable:members.every(p=>p.rotatable),stackable:false,maxTopLoad:0};
  });
  for(const item of virtual)virtualPriorities.set(item.members,{h:container.h,w:container.w,value:loadingPriority(item,container)});
  // Large physical lists often collapse below 120 virtual columns. Do not
  // accidentally give every nested candidate the 256-trial small-list budget.
  // The deterministic 25 fit/ordering trials remain for every column plan,
  // including the actual whole-module height-first order.
  const columnFloorTrials=items.length>300?24:items.length>120?64:undefined;
  const packed = packFloorTight(virtual, container, {...options,columnFloorTrials,collectFloorAlternatives:true});
  const expand=packed=>{
  const bins=[];
  for (const virtualBin of packed.bins) {
    const bin = emptyBin(virtualBin.index);
    for (const v of virtualBin.placements) {
      for (const member of v.members) {
        const l = v.rotated ? member.w : member.l, w = v.rotated ? member.l : member.w;
        bin.placements.push({ ...originals.get(member.uid), l, w, rotated: Boolean(member.rotated) !== Boolean(v.rotated), x: v.x + (v.rotated?member.z:member.x), y:member.y, z: v.z + (v.rotated?member.x:member.z), containerIndex: bin.index });
      }
    }
    // Keep the chosen physical stack together. Other strategies remain free
    // to compare lower/single-layer layouts; a fitting empty floor patch is
    // not by itself a reason to dismantle a useful preassembled group.
    rebuildBinSupport(bin); bins.push(bin);
  }
  const unplaced = packed.unplaced.flatMap(v => v.members.map(member => ({ ...originals.get(member.uid), reason: '组合叠放后在柜数上限内无满足尺寸和载重要求的位置；其他候选仍会尝试单箱排布。' })));
  return { bins, unplaced, strategy: 'stack-tight' };
  };
  return [packed,...(packed.alternatives||[])].map(expand);
}

function columnBoardFaces(members){
  if(members.length<2)return [];
  return commonFlushFaces(members).filter(face=>{
    const axis=face[0]==='x'?'z':'x',size=axis==='x'?'l':'w';
    return Math.min(...members.map(p=>p[axis]+p[size]))-Math.max(...members.map(p=>p[axis]))>=STACKING_RULES.sideBoardWidthMm-EPS;
  });
}

function flushUpperPositions(upper,lower){
  const xs=[...new Set([lower.x+lower.l-upper.l,lower.x])],zs=[...new Set([lower.z+lower.w-upper.w,lower.z])];
  return xs.flatMap(x=>zs.map(z=>({...upper,x,y:lower.y+lower.h,z})));
}

function packStackTight(items, container, options) {
  const canonical = [...items].sort((a, b) => a.uid.localeCompare(b.uid, 'zh-CN', { numeric: true }));
  const lowerCounts = new Map(), upperCounts = new Map(), sameSpecCounts = new Map();
  for (const p of canonical) { lowerCounts.set(p.uid, 0); upperCounts.set(p.uid, 0); sameSpecCounts.set(p.uid,0); }
  const orientations = p => p.rotatable && Math.abs(p.l - p.w) > EPS ? [{ l: p.l, w: p.w }, { l: p.w, w: p.l }] : [{ l: p.l, w: p.w }];
  for (const upper of canonical) for (const lower of canonical) {
    if (upper.uid === lower.uid || upper.h + lower.h > container.h + EPS || !canSupportLoad(lower, upper.weight)) continue;
    const compatible = orientations(lower).some(lo => orientations(upper).some(up => {
      const base = { ...lower, ...lo, x: 0, y: 0, z: 0 };
      return flushUpperPositions({...upper,...up},base).some(p=>stackSupportGeometry(p,base).valid&&columnBoardFaces([base,p]).length);
    }));
    if (compatible) { lowerCounts.set(upper.uid, lowerCounts.get(upper.uid) + 1); upperCounts.set(lower.uid, upperCounts.get(lower.uid) + 1); }
    if(compatible&&Math.abs(upper.h-lower.h)<=EPS&&orientations(lower).some(lo=>orientations(upper).some(up=>Math.abs(up.l-lo.l)<=EPS&&Math.abs(up.w-lo.w)<=EPS)))sameSpecCounts.set(lower.uid,sameSpecCounts.get(lower.uid)+1);
  }
  if (![...lowerCounts.values()].some(Boolean) || number(options.maxLayers, 10) < 2) return { ...packFloorTight(items, container, options), strategy: 'stack-tight' };
  let best = null, bestScore = null;
  const considerRun = run => {
    alignRun(run,container);
    run.strategy = 'stack-tight';
    const all = run.bins.flatMap(b => b.placements);
    const sameSpecStacks=all.filter(p=>p.y>EPS&&p.supportSameSpec).length;
    const floorArea=all.filter(p=>p.y<=EPS).reduce((sum,p)=>sum+p.l*p.w,0);
    const invalid=Number(run.unsupportedColumns+run.loadingOrderViolations+run.missingBoardSpace>0);
    const usedLength=run.bins.reduce((sum,b)=>sum+b.usedLength,0);
    const adjacency=run.adjacencyMetrics?.score||[0,0,0,0,0,0];
    const score = [run.unplaced.length, invalid, run.bins.length, run.unsupportedColumns, run.loadingOrderViolations, run.missingBoardSpace, usedLength, ...adjacency,run.heightOrderScore,-sameSpecStacks,familySplits(run.bins),floorArea,runCost(run)];
    if (!best || compareScores(score, bestScore) < 0) { best = run; bestScore = score; }
  };
  const consider = sequence => considerRun(packStrategy(items, container, options, 'stable', sequence));
  const considerColumns=columns=>{
    for(const run of packColumns(columns,items,container,options))considerRun(run);
    for(const run of packColumns(columns,items,container,{...options,reserveLongitudinalBoard:true}))considerRun(run);
  };
  const floorNeeded = p => lowerCounts.get(p.uid) === 0 ? 1 : 0;
  const sorters = [(a, b) => b.l * b.w - a.l * a.w, (a, b) => b.w - a.w || b.l - a.l, (a, b) => b.h - a.h || b.l * b.w - a.l * a.w];
  const buildColumns = sequence => {
    const remaining = [...sequence], columns = [];
    while (remaining.length) {
      const root = remaining.shift(), column = [{ ...root, x:0,y:0,z:0,rotated: false }];
      let totalHeight = root.h;
      while (true) {
        if (column.length >= number(options.maxLayers, 10)) break;
        const lower = column.at(-1);
        let bestUpper = null;
        for (let index = 0; index < remaining.length; index++) {
          const upper = remaining[index];
          if (totalHeight + upper.h > container.h + EPS) continue;
          if (exceedsMass(column.reduce((sum, p) => sum + p.weight, upper.weight), container.payload)) continue;
          let load = upper.weight, allowed = true;
          for (let k = column.length - 1; k >= 0; k--) { if (!canSupportLoad(column[k], load)) { allowed = false; break; } load += column[k].weight; }
          if (!allowed) continue;
          for (const orient of orientations(upper)) {
            for(const position of flushUpperPositions({...upper,...orient},lower)){
            const geometry = stackSupportGeometry(position,lower);
            if (!geometry.valid) continue;
            if(!columnBoardFaces([...column,position]).length)continue;
            const score = [geometry.sameSpec ? 0 : geometry.sameFootprint ? 1 : 2, familyOf(upper) === familyOf(lower) ? 0 : 1, Math.max(0, upper.weight - lower.weight) / Math.max(1, lower.weight), -(upper.l * upper.w), index];
            if (!bestUpper || compareScores(score, bestUpper.score) < 0) bestUpper = { index, score, position };
            }
          }
        }
        if (!bestUpper) break;
        const upper = remaining.splice(bestUpper.index, 1)[0]; column.push({ ...upper, ...bestUpper.position, rotated: Math.abs(upper.l - bestUpper.position.l) > EPS }); totalHeight += upper.h;
      }
      columns.push(column);
    }
    return columns;
  };
  for (const sorter of sorters) {
    consider([...canonical].sort((a, b) => floorNeeded(b) - floorNeeded(a) || sorter(a, b) || b.weight - a.weight));
    consider([...canonical].sort((a, b) => lowerCounts.get(a.uid) - lowerCounts.get(b.uid) || sorter(a, b) || b.weight - a.weight));
    considerColumns(buildColumns([...canonical].sort((a, b) => sorter(a, b) || b.weight - a.weight)));
    // Reserve trial orders for same-spec families before mixed stacks consume
    // their partners. Fewer cabinets still wins over this grouping preference.
    considerColumns(buildColumns([...canonical].sort((a,b)=>sameSpecCounts.get(b.uid)-sameSpecCounts.get(a.uid)||sorter(a,b)||b.weight-a.weight)));
  }
  // Explore orders, not hand-picked cargo positions. Packages that have no
  // compatible lower box are tried first; the placement engine still takes a
  // fitting floor position before an upper position within that container.
  let seed = 794173;
  const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
  const attempts = items.length <= 120 ? 96 : items.length <= 300 ? 20 : 6;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const a = random() * 3, b = random() * 3, c = random() * 2, noise = random();
    const values = canonical.map(p => ({ p, score: (p.l / container.l) ** a * (p.w / container.w) ** b * (p.h / container.h) ** c * (1 + noise * (random() - 0.5)) }));
    values.sort((a, b) => (attempt % 3 === 0 ? lowerCounts.get(a.p.uid) - lowerCounts.get(b.p.uid) : attempt % 3 === 1 ? floorNeeded(b.p) - floorNeeded(a.p) : 0) || b.score - a.score);
    const sequence = values.map(row => row.p);
    if (attempt < 12) considerColumns(buildColumns(sequence));
    consider(sequence);
  }
  return best;
}

function runCost(run) {
  const placements = run.bins.flatMap(b => b.placements);
  return run.unplaced.length * 1e15 + run.bins.length * 1e12 + run.bins.reduce((sum, b) => sum + b.usedLength, 0) * 1e5 + placements.reduce((sum, p) => sum + (p.y + p.h * p.cog) * p.weight, 0);
}

export function buildMetrics(placements, container, totalPieces, unplaced, allItems) {
  const containerCount = placements.length ? Math.max(...placements.map(p => p.containerIndex)) + 1 : 0;
  const containerVolume = volume(container);
  const containers = Array.from({ length: containerCount }, (_, index) => {
    const list = placements.filter(p => p.containerIndex === index);
    const weight = list.reduce((s, p) => s + p.weight, 0);
    const vol = list.reduce((s, p) => s + volume(p), 0);
    const centerOfGravity = weight ? {
      x: list.reduce((s, p) => s + (p.x + p.l / 2) * p.weight, 0) / weight,
      y: list.reduce((s, p) => s + (p.y + p.h * p.cog) * p.weight, 0) / weight,
      z: list.reduce((s, p) => s + (p.z + p.w / 2) * p.weight, 0) / weight,
    } : { x: 0, y: 0, z: 0 };
    return { index, pieces: list.length, weight, volumeM3: vol, utilization: 100 * vol / containerVolume, usedLength: Math.max(0, ...list.map(p => p.x + p.l)), centerOfGravity };
  });
  const packedVolume = placements.reduce((s, p) => s + volume(p), 0);
  const packedWeight = placements.reduce((s, p) => s + p.weight, 0);
  const utilization = containerCount ? 100 * packedVolume / (containerCount * containerVolume) : 0;
  return {
    totalPieces, packedPieces: placements.length, unplacedPieces: unplaced.length,
    totalVolume: allItems.reduce((s, p) => s + volume(p), 0), packedVolume, volumeM3: packedVolume,
    totalWeight: allItems.reduce((s, p) => s + p.weight, 0), packedWeight,
    utilization, utilizationPct: utilization,
    usedLength: containers.reduce((s, c) => s + c.usedLength, 0), containers,
  };
}

/** Generate a fresh whole-inventory plan. Existing layouts are never inputs. */
export function planCargo(cargo, containerInput, options = {}) {
  const container = validateContainer(containerInput);
  const expanded = expandCargo(Array.isArray(cargo) ? cargo : [], container);
  const strategies = ['stable', 'dense', 'group', 'floor-tight', 'stack-tight'].includes(options.strategy) ? [options.strategy] : options.mode === 'compact' ? ['dense', 'group', 'stack-tight', 'floor-tight'] : ['stable', 'dense', 'group', 'stack-tight', 'floor-tight'];
  const runs = strategies.map(s => s === 'floor-tight' ? packFloorTight(expanded.items, container, options) : s === 'stack-tight' ? packStackTight(expanded.items, container, options) : packStrategy(expanded.items, container, options, s)).map(run=>run.supportedSideAligned?run:alignRun(run,container));
  const invalid=run=>Number(run.unsupportedColumns+run.loadingOrderViolations+run.missingBoardSpace>0);
  const usedLength=run=>run.bins.reduce((sum,b)=>sum+b.usedLength,0);
  const adjacency=run=>run.adjacencyMetrics?.score||[0,0,0,0,0,0];
  const selected = runs.sort((a, b) => a.unplaced.length - b.unplaced.length || invalid(a)-invalid(b) || a.bins.length - b.bins.length || a.unsupportedColumns-b.unsupportedColumns || a.loadingOrderViolations-b.loadingOrderViolations || a.missingBoardSpace-b.missingBoardSpace || Number(!!b.boardSpaceReserved)-Number(!!a.boardSpaceReserved) || usedLength(a)-usedLength(b) || compareScores(adjacency(a),adjacency(b)) || a.heightOrderScore-b.heightOrderScore || familySplits(a.bins) - familySplits(b.bins) || runCost(a) - runCost(b))[0];
  // Every public strategy, including dense and floor-only comparisons, ends
  // with the same final practical packing pass. Do not realign afterwards:
  // that would let support/board scoring reopen a gap we have just removed.
  const orderedModules=improveModuleOrder(selected.bins.flatMap(bin=>bin.placements),container);
  const compacted=compactSupportedLayout(orderedModules.placements,container);
  for(const bin of selected.bins){bin.placements=compacted.filter(p=>p.containerIndex===bin.index);rebuildBinSupport(bin);}
  measureRunSupport(selected,container);
  const placements = selected.bins.flatMap(bin => bin.placements.map(p => ({ ...p, topLoad: bin.topLoads.get(p.uid) || 0 })));
  const unplaced = [...expanded.unplaced, ...selected.unplaced];
  const warnings = [...expanded.warnings];
  if (unplaced.length) warnings.push(`${unplaced.length} 箱未装入，请查看未装原因。`);
  return {
    placements, containerCount: selected.bins.length, unplaced, warnings, strategy: selected.strategy,boardSpaceReserved:selected.boardSpaceReserved===true,unsupportedColumns:selected.unsupportedColumns,loadingOrderViolations:selected.loadingOrderViolations,adjacencyMetrics:selected.adjacencyMetrics||getAdjacencyMetrics(placements,container),moduleOrderOptimization:orderedModules.metrics,
    metrics: buildMetrics(placements, container, expanded.totalPieces, unplaced, [...expanded.items, ...expanded.unplaced.filter(p => finite(p.l) && finite(p.weight))]),
  };
}

export const SCREENING_CASES = {
  brake: { axis: 'x', sign: -1, ch: 0.8, cz: 1, label: '急刹 · 前向 0.8g', source: 'CTU Code 第 5 章，道路前向等效载荷' },
  accelerate: { axis: 'x', sign: 1, ch: 0.5, cz: 1, label: '起步加速 · 后向 0.5g', source: 'CTU Code 第 5 章，道路后向等效载荷' },
  acceleration: { axis: 'x', sign: 1, ch: 0.5, cz: 1, label: '起步加速 · 后向 0.5g', source: 'CTU Code 第 5 章，道路后向等效载荷' },
  side: { axis: 'z', sign: 1, ch: 0.5, cz: 1, label: '侧向 · 0.5g', source: 'CTU Code 第 5 章，道路侧向等效载荷' },
  lateral: { axis: 'z', sign: 1, ch: 0.5, cz: 1, label: '侧向 · 0.5g', source: 'CTU Code 第 5 章，道路侧向等效载荷' },
  turn: { axis: 'z', sign: 1, ch: 0.5, cz: 1, label: '转弯侧向 · 0.5g', source: 'CTU Code 第 5 章，道路侧向等效载荷' },
  turnLeft: { axis: 'z', sign: 1, ch: 0.5, cz: 1, label: '左转弯 · 右向惯性 0.5g', source: 'CTU Code 第 5 章，道路侧向等效载荷' },
  turnRight: { axis: 'z', sign: -1, ch: 0.5, cz: 1, label: '右转弯 · 左向惯性 0.5g', source: 'CTU Code 第 5 章，道路侧向等效载荷' },
  settle: { axis: 'z', sign: 1, ch: 0, cz: 1, label: '静置重力 · 1g', source: '仅检查重力下的支撑和承载，不施加水平运输载荷' },
  sea: { axis: 'z', sign: 1, ch: 0.5, cz: 0.7, label: '摇摆演示 · 横向 0.5g / 有效竖向 0.7g', source: '演示包络参数；不是 CTU 海运配对载荷，也不是特定航线实测' },
};

function supportSpan(p, axis) {
  const dimension = axis === 'x' ? p.l : p.w;
  if (p.supportType !== 'skids') return dimension;
  // Skids follow the package's original length. A 90° packing rotation swaps
  // their effective narrow support span to the container's longitudinal axis.
  const narrowAxis = p.rotated ? 'x' : 'z';
  if (axis !== narrowAxis) return dimension;
  return finite(p.supportWidth) && Number(p.supportWidth) > 0 ? Math.min(dimension, Number(p.supportWidth)) : dimension * 0.8;
}

function supportEdges(p, contact, axis) {
  const size = axis === 'x' ? 'l' : 'w', centre = p[axis] + p[size] / 2, span = supportSpan(p, axis);
  let min = centre - span / 2, max = centre + span / 2;
  if (contact) { min = Math.max(min, contact[axis]); max = Math.min(max, contact[axis] + contact[size]); }
  return { min, max };
}

function geometricRestraint(p, peers, container, testCase) {
  const axis = testCase.axis, size = axis === 'x' ? 'l' : 'w';
  const transverse = axis === 'x' ? 'z' : 'x', transverseSize = axis === 'x' ? 'w' : 'l';
  const wallGap = testCase.sign < 0 ? p[axis] : container[size] - p[axis] - p[size];
  let gap = Math.max(0, wallGap), contact = gap <= 2, atCg = contact, type = contact ? '柜壁' : '';
  for (const n of peers) {
    if (n.uid === p.uid || overlap1D(p[transverse], p[transverseSize], n[transverse], n[transverseSize]) <= EPS || overlap1D(p.y, p.h, n.y, n.h) <= EPS) continue;
    const distance = testCase.sign < 0 ? p[axis] - n[axis] - n[size] : n[axis] - p[axis] - p[size];
    if (distance < -EPS) continue;
    gap = Math.min(gap, Math.max(0, distance));
    if (distance <= 2) {
      contact = true;
      type = '相邻包装箱';
      if (n.y <= p.y + p.h * p.cog && n.y + n.h >= p.y + p.h * p.cog) atCg = true;
    }
  }
  return { gap, contact, atCg, type };
}

/**
 * Engineering screening under stated equivalent load cases. This deliberately
 * reports dependencies on contact/strength instead of granting fictitious ties.
 */
export function assessLayout(placementsInput, containerInput, options = {}) {
  const container = validateContainer(containerInput);
  const placements = Array.isArray(placementsInput) ? placementsInput : [];
  const baseCase = SCREENING_CASES[options.scenario] || SCREENING_CASES.brake;
  const strength = clamp(number(options.strength, 1), 0, 3);
  const testCase = { ...baseCase, ch: baseCase.ch * strength, cz: options.scenario === 'sea' ? Math.max(0.1, 1 - 0.3 * strength) : baseCase.cz };
  const frictionMultiplier = clamp(number(options.frictionMultiplier, 1), 0.01, 3);
  const risks = [], byUid = new Map(placements.map(p => [p.uid, p])), supportMap = new Map(), supportGeometry = new Map(), topLoads = new Map();
  const push = (p, level, kind, message, recommendation, details = {}) => risks.push({ uid: p.uid, id: p.id, name: p.name, containerIndex: p.containerIndex, level, kind, message, recommendation, ...details });
  const groups = new Map();
  for (const p of placements) {
    if (!groups.has(p.containerIndex)) groups.set(p.containerIndex, []);
    groups.get(p.containerIndex).push(p);
    topLoads.set(p.uid, 0);
  }
  // Reconstruct support from geometry. Never trust a stale saved support UID.
  for (const p of [...placements].sort((a, b) => a.y - b.y)) {
    const peers = groups.get(p.containerIndex);
    if (p.y > EPS) {
      const base = peers.find(b => b.uid !== p.uid && stackSupportGeometry(p, b).valid);
      if (base) { supportMap.set(p.uid, base.uid); supportGeometry.set(p.uid, stackSupportGeometry(p, base)); }
      else push(p, 'high', 'support', '上层不满足单箱支撑规则：相同或相近的对应边须一端齐平，各轴总外伸不超过上箱尺寸的 10%。', '优先同箱规叠放；修正齐边或降低到地板。本版不认可跨箱桥接。');
    }
    if (p.x < -EPS || p.y < -EPS || p.z < -EPS || p.x + p.l > container.l + EPS || p.y + p.h > container.h + EPS || p.z + p.w > container.w + EPS) push(p, 'high', 'bounds', '箱体超出集装箱内尺寸。', '修正包装尺寸或重新排柜。');
    if (!finite(p.weight) || p.weight <= 0) push(p, 'high', 'data', '毛重缺失或无效。', '补充每箱实际毛重后重新计算。');
    if (p.weightAssumed) push(p, 'medium', 'data', '毛重为估算值，尚非每箱实称重量。', '保留估重依据；获得实称重量后重新核对载重、重心与动力结果。');
    if (p.cogAssumed || !finite(p.cog)) push(p, 'medium', 'data', '重心采用估算值。', '核实重心，或在较高重心假设下再次复核。');
    if (p.frictionAssumed || !finite(p.friction)) push(p, 'medium', 'data', '摩擦系数采用估算值。', '核实接触材料并进行抽样测量。');
    if (p.supportAssumed) push(p, 'medium', 'data', '底部支撑结构未提供，当前按整底接触估算。', '核实是平底、滑木或支脚；有效支撑范围会改变稳定性。');
    if (p.supportType === 'skids' && (!finite(p.supportWidth) || Number(p.supportWidth) <= 0)) push(p, 'info', 'data', '滑木实际间距未录入；跨距方向暂按包装原始宽度的 80% 筛查。', '实测两侧有效支撑边界；此假设不等于已验证的实际底座。');
  }
  for (const p of placements) {
    let uid = supportMap.get(p.uid), count = 0;
    while (uid && count++ < placements.length) { topLoads.set(uid, (topLoads.get(uid) || 0) + number(p.weight)); uid = supportMap.get(uid); }
  }
  const columns=new Map();
  for(const p of placements){
    let uid=p.uid,count=0;
    while(supportMap.has(uid)&&count++<placements.length)uid=supportMap.get(uid);
    if(!columns.has(uid))columns.set(uid,[]);
    columns.get(uid).push(p);
  }
  for(const members of columns.values())if(members.length>1&&!commonFlushFaces(members).length){
    const root=members.reduce((a,b)=>a.y<b.y?a:b);
    push(root,'high','support','上下箱逐层齐边不一致，整列没有贯通各箱的同一侧平面。','让整列沿同一侧齐平，确保一条竖向连接板可以分别钉接所有箱子。',{sharedFlushFaces:[]});
  }
  for(const members of columns.values())if(members.length>1&&commonFlushFaces(members).length){
    const alignment=getStackAlignment(members,placements,container);
    if(!alignment.fullySupported){
      const root=members.reduce((a,b)=>a.y<b.y?a:b);
      push(root,'high','alignment','整列尚未沿有依靠的一侧齐平：没有同一共同侧面逐箱接触柜壁或实际相邻货物。','重排到柜壁或有实际接触的相邻货物一侧；只有下箱靠边不等于上层已有依靠。',{memberUids:members.map(p=>p.uid),supportAlignment:alignment});
    }
  }
  for(const issue of getLoadingOrder(placements,container).violations){
    const root=byUid.get(issue.uid);
    if(root)push(root,'high','loading-order',issue.message,issue.recommendation,{memberUids:issue.memberUids,xStartMm:issue.xStartMm,xEndMm:issue.xEndMm,frontierMm:issue.frontierMm});
  }
  for(const issue of getPackingQuality(placements,container).issues){
    const root=byUid.get(issue.uid)||byUid.get(issue.memberUids?.[0]);
    if(root)push(root,'high','packing-quality',issue.message,issue.recommendation,{code:issue.code,memberUids:issue.memberUids,deltaXmm:issue.deltaXmm,fromStartMm:issue.fromStartMm,toStartMm:issue.toStartMm});
  }
  for (const [index, peers] of groups) {
    const mass = peers.reduce((s, p) => s + number(p.weight), 0);
    if (exceedsMass(mass, container.payload)) push(peers[0], 'high', 'payload', `第 ${index + 1} 柜毛重 ${Number(mass.toFixed(3))} kg 超过限载 ${container.payload} kg。`, '减少本柜货物，并重新核对实际柜体额定载重。');
    for (let i = 0; i < peers.length; i++) for (let j = i + 1; j < peers.length; j++) if (overlap(peers[i], peers[j])) {
      push(peers[i], 'high', 'overlap', `与 ${peers[j].id} 箱空间重叠。`, '重新生成布局或修正箱位。', { otherUid: peers[j].uid });
    }
  }
  for (const p of placements) {
    const peers = groups.get(p.containerIndex), load = topLoads.get(p.uid) || 0;
    const maxLoad = p.stackable === false ? 0 : p.maxTopLoad === null ? null : Math.max(0, number(p.maxTopLoad));
    if (load > 0 && !canSupportLoad(p, load)) push(p, 'high', 'stack', `承担上方 ${Number(load.toFixed(3))} kg，违反已录入的叠放许可或上压限值${maxLoad === null ? '' : ` ${Math.round(maxLoad)} kg`}。`, '降低叠放或更换有足够已录入承载能力的底箱。', { topLoad: load, maxTopLoad: maxLoad });
    else if (load > 0 && maxLoad === null) push(p, 'medium', 'data', `当前承担上层 ${Math.round(load)} kg；上压能力待核，本次仅按授权规则试排。`, '上层载荷已记录；没有将未知承载能力写成无限大或虚构公斤数。', { topLoad: load, maxTopLoad: null, capacityUnverified: true });
    const parent = supportMap.has(p.uid) ? byUid.get(supportMap.get(p.uid)) : null;
    const ownFriction = Math.max(0.01, number(p.friction, 0.3));
    // Physics combines the two contacting materials by Min. Apply the same
    // conservative interface rule to an upper package on another crate.
    const mu = (parent ? Math.min(ownFriction, Math.max(0.01, number(parent.friction, 0.3))) : ownFriction) * frictionMultiplier;
    const slidingRatio = testCase.cz * mu > 0 ? testCase.ch / (testCase.cz * mu) : Infinity;
    const restraint = geometricRestraint(p, peers, container, testCase);
    if (slidingRatio > 1.001) {
      if (restraint.contact) push(p, 'info', 'sliding', `摩擦不足，抗滑依赖${restraint.type}接触；其承载和固定尚未验证。`, '核对整排货的受力传递、接触面和端部加固能力。', { ratio: slidingRatio, gapMm: restraint.gap, contactDependent: true });
      else push(p, slidingRatio > 1.4 && restraint.gap > 20 ? 'high' : 'medium', 'sliding', `自由状态抗滑不足；受力方向至少有 ${Math.round(restraint.gap)} mm 可移动间隙。`, '采用经核定的挡撑或绑扎，必要时使用防滑材料后复核。', { ratio: slidingRatio, gapMm: restraint.gap });
    }
    const contact = supportGeometry.get(p.uid)?.contact ?? null;
    const edges = supportEdges(p, contact, testCase.axis);
    const size = testCase.axis === 'x' ? 'l' : 'w', centre = p[testCase.axis] + p[size] / 2;
    const leverArm = testCase.sign > 0 ? edges.max - centre : centre - edges.min;
    const cog = clamp(number(p.cog, 0.5), 0.01, 0.99);
    const tippingRatio = leverArm > 0 ? (testCase.ch * p.h * cog) / (testCase.cz * leverArm) : Infinity;
    if (tippingRatio > 1.001) push(p, restraint.atCg ? 'medium' : 'high', 'tipping', restraint.atCg ? '单箱抗倾覆不足，稳定依赖侧面接触与其固定能力。' : '重心较高或实际接触底座较窄，等效载荷下存在倾覆趋势。', '降低重心/叠放，扩大实际承托范围，或配置经过核定的侧向支撑及绑扎。', { ratio: tippingRatio, criticalG: leverArm / (p.h * cog), leverArmMm: leverArm, contactSpanMm: edges.max - edges.min, supportContact: contact, contactDependent: restraint.atCg });
  }
  // Test each supported sub-column too: an intermediate box with descendants
  // can tip about its own smaller contact patch while the bottom box stays put.
  for (const root of placements.filter(p => [...supportMap.values()].includes(p.uid))) {
    const members = placements.filter(p => {
      let candidate = p.uid, n = 0;
      while (candidate !== root.uid && supportMap.has(candidate) && n++ < placements.length) candidate = supportMap.get(candidate);
      return candidate === root.uid;
    });
    if (members.length < 2) continue;
    const mass = members.reduce((s, p) => s + number(p.weight), 0);
    if (!mass) continue;
    const height = members.reduce((s, p) => s + p.weight * (p.y - root.y + p.h * clamp(number(p.cog, 0.5), 0.01, 0.99)), 0) / mass;
    const outsideAxes = ['x', 'z'].filter(axis => {
      const size = axis === 'x' ? 'l' : 'w', contactEdges = supportEdges(root, supportGeometry.get(root.uid)?.contact ?? null, axis);
      const combined = members.reduce((sum, p) => sum + p.weight * (p[axis] + p[size] / 2), 0) / mass;
      return combined < contactEdges.min - EPS || combined > contactEdges.max + EPS;
    });
    if (outsideAxes.length) {
      push(root, 'high', 'group-tipping', `${members.length} 箱组合重心投影已超出实际支撑范围，静置重力下也可能倾覆。`, '将上层向支撑内部移回，或降低叠放。', { ratio: Infinity, memberUids: members.map(p => p.uid), combinedCogMm: height, gravityUnstable: true, outsideAxes });
      continue;
    }
    const edges = supportEdges(root, supportGeometry.get(root.uid)?.contact ?? null, testCase.axis);
    const size = testCase.axis === 'x' ? 'l' : 'w';
    const combinedPosition = members.reduce((sum, p) => sum + p.weight * (p[testCase.axis] + p[size] / 2), 0) / mass;
    // An offset heavy upper package shifts the column's horizontal centre of
    // gravity. Its actual distance to the tipping edge must replace width/2.
    const leverArm = testCase.sign > 0 ? edges.max - combinedPosition : combinedPosition - edges.min;
    const ratio = leverArm > 0 ? testCase.ch * height / (testCase.cz * leverArm) : Infinity;
    if (ratio > 1.001) push(root, 'high', 'group-tipping', `${members.length} 箱叠放组合重心约 ${Math.round(height)} mm，整体存在倾覆趋势。`, '将上层移至更低位置，或设计整组可靠的固定和侧向支撑。', { ratio, memberUids: members.map(p => p.uid), combinedCogMm: height, leverArmMm: leverArm, contactSpanMm: edges.max - edges.min });
  }
  const high = risks.filter(r => r.level === 'high').length, medium = risks.filter(r => r.level === 'medium').length, info = risks.filter(r => r.level === 'info').length;
  return { risks, summary: {
    high, medium, info, highCount: high, mediumCount: medium, infoCount: info,
    count: risks.length, uniqueRiskBoxes: new Set(risks.filter(r => r.level !== 'info').map(r => r.uid)).size,
    checkedBoxes: placements.length, scenario: options.scenario || 'brake', caseLabel: options.scenario === 'sea' ? `摇摆演示包络 · 横向 ${testCase.ch.toFixed(2)}g / 有效竖向 ${testCase.cz.toFixed(2)}g` : baseCase.label,
    horizontalG: testCase.ch, verticalFactor: testCase.cz, strength, source: baseCase.source,
    assumptions: ['按等效载荷作初步筛查，不预测具体航次。', '重心仅表示竖向位置，水平重心暂按居中。', '叠放至少一轴等长并对齐，另一轴总外伸不超过上箱尺寸的 10%；倾覆按实际接触范围计算。', '允许承载待核的包装按授权规则试排；null 不表示已验证承载或无限承载。', '侧向接触不自动视为固定；柜壁和包装承载能力需要另行验证。', '跨箱桥接、包装破坏和箱内产品损伤不在本版校核范围。', ...(options.scenario === 'sea' ? ['海运选择为保守演示包络，不是 CTU 海运设计工况；各波形峰值并非实际同时发生。'] : [])],
  } };
}
