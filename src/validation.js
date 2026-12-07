import { assessLayout, buildMetrics } from './planner.js';
import { normalizeCargo, validateContainer } from './model.js';
import { stackSupportGeometry, canSupportLoad } from './stacking.js';
import { getPieceDisplayId } from './package-labels.js';

const EPS = 0.1;
const numeric = value => typeof value === 'number' && Number.isFinite(value);
const same = (value, expected) => numeric(value) && Math.abs(value - expected) <= 1e-6;
const hardKinds = new Set(['support', 'stack', 'overlap', 'bounds', 'payload']);
const sourceFields = ['weightFormula','weightSource','weightDensityKgM3','sourceRow','sourceSheet','notes','itemsPerBox','orderQty'];

function canonicalPiece(row, source, index) {
  const p = {
    uid: `${row.id}-${index}`, cargoId: row.id, id: row.id,
    displayId: getPieceDisplayId(row, index), pieceIndex: index,
    name: row.name, l: row.l, w: row.w, h: row.h, weight: row.weight, qty: 1,
    group: row.group, rotatable: row.rotatable, stackable: row.stackable,
    maxTopLoad: row.maxTopLoad, cog: row.cog, friction: row.friction,
    supportType: row.supportType, fragile: row.fragile, color: row.color,
    cogAssumed: source.cogAssumed === true || source.cog == null || source.cog === '',
    frictionAssumed: source.frictionAssumed === true || source.friction == null || source.friction === '',
    topLoadAssumed: source.topLoadAssumed === true || source.maxTopLoad == null || source.maxTopLoad === '',
    supportAssumed: source.supportAssumed === true,
    rotatableAssumed: source.rotatableAssumed === true,
    weightAssumed: source.weightAssumed === true,
  };
  for (const field of sourceFields) if (Object.hasOwn(source, field)) p[field] = source[field];
  if (row.supportType === 'skids' && numeric(source.supportWidth) && source.supportWidth > 0 && source.supportWidth <= row.w) p.supportWidth = source.supportWidth;
  return p;
}

/** Restore only layout coordinates from a JSON project. Physical data comes from
 * the validated inventory; saved statistics, constraints and flags are rebuilt.
 */
export function validateRestoredPlan(plan, cargo, containerInput) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('项目布局格式无效。');
  if (!Array.isArray(plan.placements) || !Array.isArray(plan.unplaced ?? [])) throw new Error('项目布局须包含箱位和未装箱清单。');
  if (!Array.isArray(cargo)) throw new Error('项目货物清单格式无效。');
  const rows = cargo.length ? normalizeCargo(cargo) : [];
  const container = validateContainer(containerInput);
  const inventory = new Map(), warnings = [];
  for (const [i, row] of rows.entries()) for (let n = 1; n <= row.qty; n++) {
    const p = canonicalPiece(row, cargo[i], n);
    inventory.set(p.uid, p);
  }
  for (const row of rows) {
    if (row.cogAssumed) warnings.push(`${row.id} 重心采用估算值，请核实。`);
    if (row.frictionAssumed) warnings.push(`${row.id} 摩擦系数采用估算值，请核实。`);
    if (row.supportAssumed) warnings.push(`${row.id} 底部结构未核实，暂按整底接触。`);
    if (row.topLoadAssumed) warnings.push(row.maxTopLoad === null ? `${row.id} 上压承载待核，按授权的叠放几何规则试排；未设定虚构承载值。` : `${row.id} 上压能力未核实，当前按录入的叠放限制执行。`);
    if (row.rotatableAssumed) warnings.push(`${row.id} 水平旋转许可待确认，按保守限制执行。`);
    if (row.weightAssumed) warnings.push(`${row.id} 毛重为估算值，已保留原始估重依据。`);
  }
  if (plan.placements.length + (plan.unplaced?.length || 0) > inventory.size) throw new Error('项目布局箱数超过货物清单，或箱号重复。');
  const seen = new Set();
  const claim = raw => {
    if (!raw || typeof raw !== 'object' || typeof raw.uid !== 'string' || !inventory.has(raw.uid)) throw new Error(`布局包含清单以外的箱号：${String(raw?.uid ?? '缺失')}`);
    if (seen.has(raw.uid)) throw new Error(`箱号 ${raw.uid} 在布局或未装清单中重复。`);
    seen.add(raw.uid);
    const canonical = inventory.get(raw.uid);
    if (raw.cargoId !== canonical.cargoId || (raw.id != null && raw.id !== canonical.id)) throw new Error(`箱号 ${raw.uid} 与货物清单标识不一致。`);
    return canonical;
  };
  const placements = plan.placements.map(raw => {
    const canonical = claim(raw);
    if (typeof raw.rotated !== 'boolean') throw new Error(`箱号 ${raw.uid} 缺少有效的水平旋转状态。`);
    if (raw.rotated && !canonical.rotatable) throw new Error(`箱号 ${raw.uid} 不允许旋转。`);
    const l = raw.rotated ? canonical.w : canonical.l, w = raw.rotated ? canonical.l : canonical.w;
    if (!same(raw.l, l) || !same(raw.w, w) || !same(raw.h, canonical.h) || !same(raw.weight, canonical.weight)) throw new Error(`箱号 ${raw.uid} 的尺寸或毛重与货物清单不一致。`);
    if (!['x', 'y', 'z'].every(key => numeric(raw[key]) && raw[key] >= 0)) throw new Error(`箱号 ${raw.uid} 的位置必须是非负有限数字。`);
    if (!Number.isInteger(raw.containerIndex) || raw.containerIndex < 0 || raw.containerIndex > 19) throw new Error(`箱号 ${raw.uid} 的柜号无效。`);
    for (const key of ['cog', 'friction', 'maxTopLoad', 'supportType', 'stackable']) if (raw[key] != null && raw[key] !== canonical[key]) {
      warnings.push(`${canonical.displayId} 的保存参数与清单不同，已按清单恢复物理参数。`);
      break;
    }
    return { ...canonical, l, w, rotated: raw.rotated, x: raw.x, y: raw.y, z: raw.z, containerIndex: raw.containerIndex, layer: 1, supportUid: null, topLoad: 0, supportContact: null, supportOverhang: null, supportSameSpec: false, supportSameFootprint: false };
  });
  const unplaced = (plan.unplaced || []).map(raw => {
    const canonical = claim(raw);
    return { ...canonical, reason: typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim().slice(0, 500) : '导入方案中未装入，请重新排柜或检查尺寸和载重。' };
  });
  const missing = [...inventory.keys()].filter(uid => !seen.has(uid));
  if (missing.length) throw new Error(`项目遗漏 ${missing.length} 箱（例如 ${missing.slice(0, 3).join('、')}）；未装箱也必须逐箱保留。`);
  // Empty holes in saved container numbers do not create phantom containers or
  // dilute utilization. Reindex real occupied containers without moving cargo.
  const indices = [...new Set(placements.map(p => p.containerIndex))].sort((a, b) => a - b);
  const indexMap = new Map(indices.map((old, i) => [old, i]));
  if (indices.some((old, i) => old !== i)) warnings.push('已将实际使用的柜号连续编号，箱位保持不变。');
  for (const p of placements) p.containerIndex = indexMap.get(p.containerIndex);

  const hard = assessLayout(placements, container, { scenario: 'settle' }).risks.filter(r => hardKinds.has(r.kind));
  if (hard.length) throw new Error(`保存布局未通过几何和承载核对：${hard[0].id || hard[0].uid} ${hard[0].message}`);
  const byUid = new Map(placements.map(p => [p.uid, p]));
  for (const p of [...placements].sort((a, b) => a.y - b.y)) {
    if (p.y <= EPS) { p.layer = 1; continue; }
    const parent = placements.find(b => b.uid !== p.uid && b.containerIndex === p.containerIndex && stackSupportGeometry(p, b).valid);
    if (!parent) throw new Error(`箱号 ${p.uid} 的支撑无法恢复。`);
    p.supportUid = parent.uid;
    p.layer = parent.layer + 1;
    const geometry = stackSupportGeometry(p, parent);
    p.supportContact = geometry.contact;
    p.supportOverhang = geometry.overhang;
    p.supportSameSpec = geometry.sameSpec;
    p.supportSameFootprint = geometry.sameFootprint;
  }
  for (const p of placements) {
    let uid = p.supportUid, hops = 0;
    while (uid && hops++ < placements.length) {
      const base = byUid.get(uid);
      base.topLoad += p.weight;
      uid = base.supportUid;
    }
  }
  for (const p of placements) if (p.topLoad > 0 && !canSupportLoad(p, p.topLoad)) throw new Error(`箱号 ${p.uid} 的累计上层载荷违反录入的叠放许可或承载限值。`);
  if (unplaced.length) warnings.push(`${unplaced.length} 箱未装入，请查看未装原因。`);
  return {
    placements, containerCount: indices.length, unplaced, warnings: [...new Set(warnings)],
    strategy: ['stable', 'dense', 'group', 'floor-tight', 'stack-tight'].includes(plan.strategy) ? plan.strategy : 'restored',
    metrics: buildMetrics(placements, container, inventory.size, unplaced, [...inventory.values()]),
  };
}
