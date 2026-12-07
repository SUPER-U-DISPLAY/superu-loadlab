const EPS = 1;

/** Four horizontal faces of each physical package. The deep-end wall and both
 * side walls are valid anchors; the door opening is deliberately NOT a wall. */
export function getPackageSideContacts(p, placements, container) {
  const contacts = { deep: p.x <= EPS, doorward: false, left: p.z <= EPS, right: p.z + p.w >= container.w - EPS };
  for (const q of placements || []) {
    if (!q || q.uid === p.uid || (q.containerIndex ?? 0) !== (p.containerIndex ?? 0)) continue;
    const vertical = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
    if (vertical <= EPS) continue;
    const zOverlap = Math.min(p.z + p.w, q.z + q.w) - Math.max(p.z, q.z);
    const xOverlap = Math.min(p.x + p.l, q.x + q.l) - Math.max(p.x, q.x);
    if (zOverlap > EPS && Math.abs(q.x + q.l - p.x) <= EPS) contacts.deep = true;
    if (zOverlap > EPS && Math.abs(p.x + p.l - q.x) <= EPS) contacts.doorward = true;
    if (xOverlap > EPS && Math.abs(q.z + q.w - p.z) <= EPS) contacts.left = true;
    if (xOverlap > EPS && Math.abs(p.z + p.w - q.z) <= EPS) contacts.right = true;
  }
  return contacts;
}

function packageScore(contacts) {
  const values = [contacts.deep, contacts.doorward, contacts.left, contacts.right];
  const count = values.filter(Boolean).length;
  return { count, open: 4 - count, deepOpen: !contacts.deep, bothLongitudinalEnds: contacts.deep && contacts.doorward };
}

/** Lexicographic objective: avoid isolated boxes, anchor the deep-end face,
 * close both longitudinal ends where possible, then maximize all side contacts.
 * This is a packing preference, never a transport-strength assertion. */
export function getAdjacencyMetrics(placements, container) {
  const rows = Array.isArray(placements) ? placements : [];
  const packages = rows.map(p => {
    const contacts = getPackageSideContacts(p, rows, container);
    return { uid: p.uid, id: p.displayId || p.id, containerIndex: p.containerIndex ?? 0,
      contacts, ...packageScore(contacts) };
  });
  const isolatedCount = packages.filter(p => p.count === 0).length;
  const deepUnanchoredCount = packages.filter(p => p.deepOpen).length;
  const bothEndsOpenCount = packages.filter(p => !p.contacts.deep && !p.contacts.doorward).length;
  const openSideCount = packages.reduce((sum,p)=>sum+p.open,0);
  const bothEndsClosedCount = packages.filter(p=>p.bothLongitudinalEnds).length;
  const contactCount = packages.reduce((sum,p)=>sum+p.count,0);
  const score = [isolatedCount, deepUnanchoredCount, bothEndsOpenCount, openSideCount, -bothEndsClosedCount, -contactCount];
  const byContainer = [...new Set(packages.map(p=>p.containerIndex))].sort((a,b)=>a-b).map(containerIndex=>{
    const local=packages.filter(p=>p.containerIndex===containerIndex);
    return {containerIndex,packages:local.length,isolatedCount:local.filter(p=>p.count===0).length,
      deepUnanchoredCount:local.filter(p=>p.deepOpen).length,bothEndsClosedCount:local.filter(p=>p.bothLongitudinalEnds).length,
      openSideCount:local.reduce((sum,p)=>sum+p.open,0),contactCount:local.reduce((sum,p)=>sum+p.count,0)};
  });
  return {score,packages,containers:byContainer,notes:[
    '逐箱统计前后左右四个水平侧面是否与其他包装实际接触；柜底深处端和左右柜壁可作为依靠，柜门开口不当作墙。',
    '优先让前后两端都与其他货物或深处端墙接触；无法两端同时接触时，优先把箱子靠向柜底深处一侧，避免箱子悬在中段、两端留空。',
    '再最大化左右侧接触。无法做到四面接触的少数箱子，尽量集中在柜门端；此项是空间排布偏好，不代表运输固定或承载验证。'
  ]};
}

/** Candidate-time tie-breaker used while placing each physical package. */
export function getPlacementAdjacencyScore(candidate, existing, container) {
  const contacts=getPackageSideContacts(candidate,existing,container);
  const score=packageScore(contacts);
  return [score.deepOpen?1:0,score.open,-score.count,contacts.doorward?0:1];
}
