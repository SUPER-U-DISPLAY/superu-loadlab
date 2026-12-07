import { PerspectiveCamera, Vector3, Quaternion } from 'three';

const PALETTE = ['#9bbbd8', '#c8b596', '#96bcb6', '#a8b8cf', '#c4b8a5', '#a7c7cf'];
const RANK = { info: 0, medium: 1, high: 2 };
const FACE_DEFS = [
  { indices: [0, 3, 2, 1], normal: [0, 0, -1] },
  { indices: [4, 5, 6, 7], normal: [0, 0, 1] },
  { indices: [0, 4, 7, 3], normal: [-1, 0, 0] },
  { indices: [1, 2, 6, 5], normal: [1, 0, 0] },
  { indices: [0, 1, 5, 4], normal: [0, -1, 0] },
  { indices: [3, 7, 6, 2], normal: [0, 1, 0] },
];
const mm = (value) => Number(value || 0) / 1000;
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
const V = (x, y, z) => new Vector3(x, y, z);

function colorShade(hex, factor = 1, selected = false) {
  const parsed = Number.parseInt(hex.slice(1), 16);
  const rgb = [(parsed >> 16) & 255, (parsed >> 8) & 255, parsed & 255];
  const blue = [62, 130, 220];
  return `rgb(${rgb.map((v, i) => Math.round(clamp((selected ? v * 0.86 + blue[i] * 0.14 : v) * factor, 0, 255))).join(',')})`;
}

function polygonContains(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (((a.y > y) !== (b.y > y)) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * Canvas2D software projection of the same 3D geometry used by the WebGL viewer.
 * It consumes actual physics positions/quaternions. It never invents motion.
 * Perspective and quaternion maths are Three.js, rasterisation is Canvas2D.
 */
export function createFallbackScene(host, { onSelect = () => {} } = {}) {
  if (!host) throw new Error('没有找到三维视图容器。');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('当前浏览器无法创建 Canvas 视图。');
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;outline:none;cursor:grab';
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', '装柜三维视图。拖动旋转，滚轮缩放，点击箱体查看详情。');
  canvas.dataset.renderer = 'software-3d';
  host.appendChild(canvas);

  const camera = new PerspectiveCamera(35, 1, 0.02, 250);
  const target = new Vector3();
  const light = V(-0.4, 1, 0.6).normalize();
  let container = { l: 12032, w: 2352, h: 2698 };
  let width = 900, height = 500, dpr = 1;
  let yaw = Math.atan2(0.9, 1.25), pitch = 0.47, zoom = 1, baseDistance = 20;
  let currentView = 'iso', currentLayer = 'all', labelsVisible = true, selected = null;
  let actors = new Map(), risks = new Map(), hitFaces = [], hitLabels = [];
  let disposed = false, raf = 0, pointer = null;

  function project(point) {
    const cameraPoint = point.clone().applyMatrix4(camera.matrixWorldInverse);
    const ndc = point.clone().project(camera);
    return { x: (ndc.x + 1) * width / 2, y: (1 - ndc.y) * height / 2, depth: cameraPoint.z, valid: cameraPoint.z < -0.02 && Number.isFinite(ndc.x) && Number.isFinite(ndc.y) };
  }

  function updateCamera() {
    const direction = V(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    camera.position.copy(target).addScaledVector(direction, baseDistance * zoom);
    camera.up.set(0, 1, 0);
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
  }

  function fit() {
    const L = mm(container.l), W = mm(container.w), H = mm(container.h);
    target.set(L / 2, H * (currentView === 'top' ? 0 : 0.37), W / 2);
    const direction = V(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    const right = V(0, 1, 0).cross(direction).normalize();
    const up = direction.clone().cross(right).normalize();
    const tan = Math.tan(camera.fov * Math.PI / 360);
    let distance = 1;
    for (const x of [-0.5, L + 1.05]) for (const y of [-0.18, H + 0.4]) for (const z of [-0.2, W + 0.7]) {
      const point = V(x, y, z).sub(target);
      distance = Math.max(distance,
        point.dot(direction) + Math.abs(point.dot(right)) / (tan * camera.aspect),
        point.dot(direction) + Math.abs(point.dot(up)) / tan);
    }
    baseDistance = distance * 1.06;
    updateCamera();
  }

  function requestDraw() {
    if (disposed || raf) return;
    raf = requestAnimationFrame(() => { raf = 0; draw(); });
  }

  function polygon(points, fill, stroke = null, lineWidth = 1) {
    if (!points.every((p) => p.valid)) return;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    points.slice(1).forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineWidth; ctx.stroke(); }
  }

  function line(a, b, color, lineWidth = 1, dash = []) {
    const p = project(a), q = project(b);
    if (!p.valid || !q.valid) return;
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y);
    ctx.strokeStyle = color; ctx.lineWidth = lineWidth; ctx.setLineDash(dash); ctx.stroke(); ctx.setLineDash([]);
  }

  function textAt(text, position, color = '#6f8297', fontSize = 12) {
    const p = project(position);
    if (!p.valid) return;
    ctx.font = `500 ${fontSize}px Inter, "Microsoft YaHei", "PingFang SC", sans-serif`;
    ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, p.x, p.y);
  }

  function drawContainerBase() {
    const L = mm(container.l), W = mm(container.w), H = mm(container.h);
    const nearZ = camera.position.z > W / 2 ? W : 0;
    const farZ = nearZ === W ? 0 : W;
    const farX = camera.position.x > L / 2 ? 0 : L;
    const shadow = [V(-0.13, -0.075, -0.13), V(L + 0.13, -0.075, -0.13), V(L + 0.13, -0.075, W + 0.13), V(-0.13, -0.075, W + 0.13)].map(project);
    ctx.save(); ctx.shadowColor = '#1c345b22'; ctx.shadowBlur = 20; ctx.shadowOffsetY = 12;
    polygon(shadow, '#bfcddd50'); ctx.restore();
    polygon([V(0, 0, 0), V(L, 0, 0), V(L, 0, W), V(0, 0, W)].map(project), '#e0e8ef', '#b6c7d7', 1);
    for (let x = 1; x < L; x += 1) line(V(x, 0.001, 0), V(x, 0.001, W), '#b4c4d45c', 0.7);
    for (let z = 0.5; z < W; z += 0.5) line(V(0, 0.001, z), V(L, 0.001, z), '#b4c4d44a', 0.7);
    polygon([V(0, 0, farZ), V(L, 0, farZ), V(L, H, farZ), V(0, H, farZ)].map(project), '#c8d6e33d', '#a9bdcf6b', 0.8);
    polygon([V(farX, 0, 0), V(farX, 0, W), V(farX, H, W), V(farX, H, 0)].map(project), '#c5d3e047', '#a9bdcf6b', 0.8);
    for (let x = 0.25; x < L; x += 0.25) line(V(x, 0, farZ), V(x, H, farZ), '#9cb2c62e', 0.6);
    line(V(0, H, farZ), V(L, H, farZ), '#4a627c', 1.9);
    for (const x of [0, L]) line(V(x, 0, farZ), V(x, H, farZ), '#48627e', 2);
    return { L, W, H, nearZ, farZ };
  }

  function drawContainerFront({ L, W, H, nearZ }) {
    line(V(0, 0, nearZ), V(L, 0, nearZ), '#506a85c4', 1.4);
    line(V(0, H, nearZ), V(L, H, nearZ), '#6f86a36b', 0.9);
    for (const x of [0, L]) {
      line(V(x, 0, nearZ), V(x, H, nearZ), '#506a85b8', 1.6);
      line(V(x, H, 0), V(x, H, W), '#6f86a382', 1);
      line(V(x, 0, 0), V(x, 0, W), '#506a85bd', 1.4);
    }
    const dimZ = nearZ === W ? W + 0.32 : -0.32;
    line(V(0, -0.025, dimZ), V(L, -0.025, dimZ), '#93a7ba', 0.8);
    for (const x of [0, L]) line(V(x, -0.025, dimZ - 0.08), V(x, -0.025, dimZ + 0.08), '#93a7ba', 0.8);
    textAt(`${Number(container.l).toLocaleString()} mm`, V(L / 2, -0.025, dimZ + (nearZ === W ? 0.27 : -0.27)));
    line(V(L + 0.35, 0, 0), V(L + 0.35, 0, W), '#93a7ba', 0.8);
    textAt(`${Number(container.w).toLocaleString()} mm`, V(L + 0.83, 0, W / 2), '#6f8297', 11);
    textAt('柜头', V(-0.35, 0.25, W / 2), '#536c88', 12);
    textAt('柜底（深处）', V(-0.15, H + 0.25, W / 2), '#536c88', 12);
    textAt('柜门', V(L + 0.15, H + 0.25, W / 2), '#536c88', 12);
  }

  function cubeFaces(actor, dimensions, offset, color, faces) {
    const hx = dimensions.x / 2, hy = dimensions.y / 2, hz = dimensions.z / 2;
    const corners = [
      [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
      [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz],
    ].map((p) => V(...p).add(offset).applyQuaternion(actor.rotation).add(actor.position));
    const projected = corners.map(project);
    for (const face of FACE_DEFS) {
      const normal = V(...face.normal).applyQuaternion(actor.rotation);
      const centre = face.indices.reduce((sum, i) => sum.add(corners[i]), new Vector3()).multiplyScalar(0.25);
      if (normal.dot(camera.position.clone().sub(centre)) <= 0) continue;
      const points = face.indices.map((i) => projected[i]);
      if (!points.every((p) => p.valid)) continue;
      const factor = 0.82 + Math.max(0, normal.dot(light)) * 0.26;
      faces.push({ uid: actor.p.isTimber?actor.p.lowerUid:actor.p.uid, points, depth: points.reduce((s, p) => s + p.depth, 0) / 4, color: colorShade(color, factor, String(selected) === String(actor.p.uid)), edge: actor.edge });
    }
  }

  function visibleActors() {
    return [...actors.values()].filter((actor) => currentLayer === 'all' || Number(actor.p.layer || (actor.p.y > 0 ? 2 : 1)) <= Number(currentLayer));
  }

  function buildFaces() {
    const faces = [];
    for (const actor of visibleActors()) {
      const p = actor.p, d = actor.dimensions;
      const risk = risks.get(String(p.uid));
      actor.edge = String(selected) === String(p.uid) ? '#1769e0' : risk?.level === 'high' ? '#d9584b' : risk?.level === 'medium' ? '#ba852b' : colorShade(actor.color, 0.68);
      const skidH = p.supportType === 'skids' ? Math.min(0.1, d.y * 0.2) : 0;
      cubeFaces(actor, V(d.x, d.y - skidH, d.z), V(0, skidH / 2, 0), actor.color, faces);
      if (skidH > 0) {
        const originalWidth = p.rotated ? d.x : d.z;
        const span = Number.isFinite(Number(p.supportWidth)) && Number(p.supportWidth) > 0 ? Math.min(Number(p.supportWidth) / 1000, originalWidth) : originalWidth * 0.8;
        const skidW = Math.min(originalWidth * 0.16, span / 2), offset = (span - skidW) / 2;
        for (const sign of [-1, 1]) cubeFaces(actor,
          V(p.rotated ? skidW : d.x, skidH, p.rotated ? d.z : skidW),
          V(p.rotated ? sign * offset : 0, -d.y / 2 + skidH / 2, p.rotated ? 0 : sign * offset), '#97846b', faces);
      }
    }
    return faces.sort((a, b) => a.depth - b.depth);
  }

  function drawLabels() {
    hitLabels = [];
    if (!labelsVisible) return;
    const entries = visibleActors().filter(actor=>!actor.p.isTimber).map((actor) => {
      const point = V(0, actor.dimensions.y / 2 + 0.045, 0).applyQuaternion(actor.rotation).add(actor.position);
      return { actor, point: project(point) };
    }).filter((entry) => entry.point.valid).sort((a, b) => a.point.depth - b.point.depth);
    for (const { actor, point } of entries) {
      const chosen = String(selected) === String(actor.p.uid);
      const raw = String(actor.p.displayId || actor.p.id || actor.p.cargoId || actor.p.uid);
      const label = raw.endsWith('#') ? raw : `${raw}#`;
      const fontSize = chosen ? 13 : 11.5;
      ctx.font = `600 ${fontSize}px Inter, "Microsoft YaHei", sans-serif`;
      const w = Math.min(92, ctx.measureText(label).width + 12), h = chosen ? 23 : 21;
      const x = point.x - w / 2, y = point.y - h / 2;
      if (x + w < 0 || x > width || y + h < 0 || y > height) continue;
      ctx.beginPath(); ctx.roundRect(x, y, w, h, 4);
      ctx.fillStyle = chosen ? '#eaf2ff' : '#fffffff0'; ctx.fill();
      ctx.strokeStyle = chosen ? '#1769e0' : '#b9c9d9b8'; ctx.lineWidth = chosen ? 1.4 : 0.7; ctx.stroke();
      ctx.fillStyle = chosen ? '#145dc2' : '#29425c';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, point.x, point.y + 0.4, w - 8);
      hitLabels.push({ uid: actor.p.uid, x, y, w, h });
    }
  }

  function draw() {
    if (disposed) return;
    updateCamera();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const background = ctx.createLinearGradient(0, 0, width * 0.3, height);
    background.addColorStop(0, '#f7f9fc'); background.addColorStop(1, '#edf2f8');
    ctx.fillStyle = background; ctx.fillRect(0, 0, width, height);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    const boundary = drawContainerBase();
    hitFaces = buildFaces();
    for (const face of hitFaces) polygon(face.points, face.color, face.edge, String(selected) === String(face.uid) ? 1.7 : 0.8);
    drawContainerFront(boundary);
    drawLabels();
  }

  function setLayout(placements, nextContainer) {
    container = { ...container, ...nextContainer };
    actors = new Map((placements || []).map((p, index) => {
      const dimensions = V(mm(p.l), mm(p.h), mm(p.w));
      const position = V(mm(p.x) + dimensions.x / 2, mm(p.y) + dimensions.y / 2, mm(p.z) + dimensions.z / 2);
      return [String(p.uid), { p: { ...p }, dimensions, position, initial: position.clone(), rotation: new Quaternion(), color: /^#[0-9a-f]{6}$/i.test(p.color || '') ? p.color : PALETTE[index % PALETTE.length] }];
    }));
    fit(); requestDraw();
  }

  function setTransforms(transforms) {
    for (const transform of transforms || []) {
      const actor = actors.get(String(transform.uid)), p = transform.position, q = transform.rotation;
      if (!actor || !p || ![p.x, p.y, p.z].every(Number.isFinite)) continue;
      actor.position.set(p.x, p.y, p.z);
      if (q && [q.x, q.y, q.z, q.w].every(Number.isFinite)) actor.rotation.set(q.x, q.y, q.z, q.w).normalize();
    }
    for(const actor of actors.values()){
      if(!actor.p.isTimber)continue;const lower=actors.get(String(actor.p.lowerUid));if(!lower)continue;
      actor.position.copy(actor.initial).sub(lower.initial).applyQuaternion(lower.rotation).add(lower.position);actor.rotation.copy(lower.rotation);
    }
    requestDraw();
  }

  function setView(view = 'iso') {
    currentView = ['iso', 'top', 'side', 'front'].includes(view) ? view : 'iso';
    const views = { iso: [Math.atan2(0.9, 1.25), 0.47], top: [0, Math.PI / 2 - 0.003], side: [0.015, 0.12], front: [Math.PI / 2 - 0.01, 0.10] };
    [yaw, pitch] = views[currentView]; zoom = 1; fit(); requestDraw();
  }

  function select(uid) { selected = uid == null ? null : String(uid); requestDraw(); }
  function setRisks(next) {
    risks = new Map();
    for (const risk of next || []) {
      if (!risk?.uid) continue;
      const uid = String(risk.uid);
      if (!risks.has(uid) || (RANK[risk.level] || 0) > (RANK[risks.get(uid).level] || 0)) risks.set(uid, risk);
    }
    requestDraw();
  }
  function setLayer(layer) { currentLayer = layer === 'all' ? 'all' : Number(layer); requestDraw(); }
  function setLabels(value) { labelsVisible = Boolean(value); requestDraw(); }
  function reset() { for (const actor of actors.values()) { actor.position.copy(actor.initial); actor.rotation.identity(); } requestDraw(); }

  function localPointer(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  function hitAt(x, y) {
    for (let i = hitLabels.length - 1; i >= 0; i--) {
      const label = hitLabels[i];
      if (x >= label.x && x <= label.x + label.w && y >= label.y && y <= label.y + label.h) return label.uid;
    }
    for (let i = hitFaces.length - 1; i >= 0; i--) if (polygonContains(hitFaces[i].points, x, y)) return hitFaces[i].uid;
    return null;
  }
  function pointerDown(event) {
    if (event.button !== 0) return;
    pointer = { ...localPointer(event), startX: event.clientX, startY: event.clientY, yaw, pitch, id: event.pointerId };
    canvas.setPointerCapture?.(event.pointerId); canvas.style.cursor = 'grabbing';
  }
  function pointerMove(event) {
    if (pointer) {
      const dx = event.clientX - pointer.startX, dy = event.clientY - pointer.startY;
      if (Math.hypot(dx, dy) > 3) { yaw = pointer.yaw - dx * 0.006; pitch = clamp(pointer.pitch + dy * 0.005, 0.035, Math.PI / 2 - 0.003); requestDraw(); }
    } else { const p = localPointer(event); canvas.style.cursor = hitAt(p.x, p.y) ? 'pointer' : 'grab'; }
  }
  function pointerUp(event) {
    if (!pointer) return;
    const click = Math.hypot(event.clientX - pointer.startX, event.clientY - pointer.startY) <= 5;
    pointer = null; canvas.releasePointerCapture?.(event.pointerId);
    canvas.style.cursor = 'grab';
    if (click) { const p = localPointer(event), uid = hitAt(p.x, p.y); if (uid != null) { select(uid); onSelect(uid); } }
  }
  function pointerCancel() { pointer = null; canvas.style.cursor = 'grab'; }
  function wheel(event) { event.preventDefault(); zoom = clamp(zoom * Math.exp(event.deltaY * 0.0012), 0.32, 3); requestDraw(); }
  function keyDown(event) {
    if (event.key === 'ArrowLeft') yaw -= 0.1;
    else if (event.key === 'ArrowRight') yaw += 0.1;
    else if (event.key === 'ArrowUp') pitch = clamp(pitch + 0.08, 0.035, Math.PI / 2 - 0.003);
    else if (event.key === 'ArrowDown') pitch = clamp(pitch - 0.08, 0.035, Math.PI / 2 - 0.003);
    else if (['+', '='].includes(event.key)) zoom = Math.max(0.32, zoom * 0.9);
    else if (event.key === '-') zoom = Math.min(3, zoom * 1.1);
    else if (event.key === '0') { setView('iso'); return; }
    else return;
    event.preventDefault(); requestDraw();
  }

  function resize() {
    if (disposed) return;
    width = Math.max(1, host.clientWidth || 900); height = Math.max(1, host.clientHeight || 500);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
    camera.aspect = width / height; camera.updateProjectionMatrix(); fit(); requestDraw();
  }

  canvas.addEventListener('pointerdown', pointerDown);
  canvas.addEventListener('pointermove', pointerMove);
  canvas.addEventListener('pointerup', pointerUp);
  canvas.addEventListener('pointercancel', pointerCancel);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('keydown', keyDown);
  const observer = new ResizeObserver(resize); observer.observe(host);
  resize();

  function dispose() {
    if (disposed) return;
    disposed = true; if (raf) cancelAnimationFrame(raf); observer.disconnect();
    canvas.removeEventListener('pointerdown', pointerDown); canvas.removeEventListener('pointermove', pointerMove);
    canvas.removeEventListener('pointerup', pointerUp); canvas.removeEventListener('pointercancel', pointerCancel);
    canvas.removeEventListener('wheel', wheel); canvas.removeEventListener('keydown', keyDown);
    canvas.remove(); actors.clear(); hitFaces = []; hitLabels = [];
  }

  return {
    setLayout, setTransforms, select, setView, setLayer, setRisks, setLabels, reset, resize, dispose,
    capture() { draw(); return canvas.toDataURL('image/png'); },
    renderer: { domElement: canvas, render: draw }, camera, software: true,
  };
}
