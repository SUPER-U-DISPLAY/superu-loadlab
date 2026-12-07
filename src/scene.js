import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const PALETTE = ['#9bbbd8', '#c8b596', '#96bcb6', '#a8b8cf', '#c4b8a5', '#a7c7cf'];
const mm = value => Number(value || 0) / 1000;
const levelRank = { info: 0, medium: 1, high: 2 };

/**
 * Transport layout viewer. Public geometry is millimetres. Rendering and incoming
 * physics transforms are metres. The viewer never generates simulated motion.
 */
export function createScene(host, { onSelect = () => {} } = {}) {
  if (!host) throw new Error('没有找到 3D 视图容器');

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#f3f6fa');
  const camera = new THREE.PerspectiveCamera(35, 1, 0.015, 250);
  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.shadowMap.enabled = false;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.18;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.setAttribute('aria-label', '可旋转的装柜三维视图，点击箱体查看详情');
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;outline:none';
  renderer.domElement.tabIndex = 0;
  host.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.minPolarAngle = 0.012;
  controls.maxPolarAngle = Math.PI / 2 - 0.025;
  controls.minDistance = 1.4;
  controls.maxDistance = 55;
  controls.screenSpacePanning = true;
  controls.zoomSpeed = 0.8;
  controls.rotateSpeed = 0.65;

  scene.add(new THREE.HemisphereLight('#ffffff', '#b7c7dc', 2.8));
  const sun = new THREE.DirectionalLight('#ffffff', 3.2);
  sun.position.set(-5, 14, 8);
  sun.castShadow = false;
  sun.shadow.mapSize.set(512, 512);
  sun.shadow.camera.left = -12;
  sun.shadow.camera.right = 12;
  sun.shadow.camera.top = 10;
  sun.shadow.camera.bottom = -10;
  sun.shadow.camera.far = 45;
  sun.shadow.normalBias = 0.025;
  sun.shadow.bias = -0.00006;
  sun.shadow.radius = 3;
  scene.add(sun);
  const fill = new THREE.DirectionalLight('#c8ddfa', 1.1);
  fill.position.set(6, 6, -8);
  scene.add(fill);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(70, 70),
    new THREE.MeshStandardMaterial({ color: '#edf1f5', roughness: 1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.095;
  ground.receiveShadow = false;
  scene.add(ground);

  const root = new THREE.Group();
  const containerRoot = new THREE.Group();
  const cargoRoot = new THREE.Group();
  root.add(containerRoot, cargoRoot);
  scene.add(root);

  const actors = new Map();
  const cabinetGroups = new Map();
  const cabinetSignatures = new Map();
  const cabinetMeshLists = new Map();
  let activeCabinetKey = null;
  let activeCargoGroup = cargoRoot;
  let boxMeshes = [];
  let containerSignature = '';
  let placements = [];
  let container = { l: 12032, w: 2352, h: 2698 };
  let currentLayer = 'all';
  let labelsVisible = true;
  let selected = null;
  let risks = new Map();
  let currentView = 'iso';
  let disposed = false;
  let raf = 0;
  let pointerStart = null;
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  function material(color, options = {}) {
    return new THREE.MeshStandardMaterial({ color, roughness: 0.79, metalness: 0.04, ...options });
  }

  function line(points, color, opacity = 1) {
    const geometry = new THREE.BufferGeometry().setFromPoints(points.map(p => new THREE.Vector3(...p)));
    return new THREE.Line(geometry, new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity }));
  }

  function beam(length, height, width, x, y, z, mat) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(length, height, width), mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return mesh;
  }

  function makeText(text, { color = '#36506c', background = null, width = 512, height = 144, fontSize = 66, border = null } = {}) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (background) {
      ctx.fillStyle = background;
      ctx.beginPath();
      ctx.roundRect(5, 5, width - 10, height - 10, 25);
      ctx.fill();
      if (border) {
        ctx.strokeStyle = border;
        ctx.lineWidth = 5;
        ctx.stroke();
      }
    }
    ctx.fillStyle = color;
    ctx.font = `600 ${fontSize}px Inter, "Microsoft YaHei", "PingFang SC", Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(text), width / 2, height / 2 + 3, width - 28);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 4);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: true, depthWrite: false, toneMapped: false }));
    sprite.userData.isLabel = true;
    return sprite;
  }

  function dimensionLabel(text, x, y, z, width = 1.6) {
    const sprite = makeText(text, { fontSize: 55 });
    sprite.position.set(x, y, z);
    sprite.scale.set(width, width * 144 / 512, 1);
    containerRoot.add(sprite);
    return sprite;
  }

  function clearGroup(group) {
    const geometries = new Set();
    const materials = new Set();
    const textures = new Set();
    group.traverse(object => {
      if (object.geometry) geometries.add(object.geometry);
      const list = Array.isArray(object.material) ? object.material : [object.material];
      for (const mat of list) {
        if (!mat) continue;
        materials.add(mat);
        for (const value of Object.values(mat)) if (value?.isTexture) textures.add(value);
      }
    });
    group.clear();
    geometries.forEach(geometry => geometry.dispose());
    textures.forEach(texture => texture.dispose());
    materials.forEach(mat => mat.dispose());
  }

  function buildContainer() {
    const L = mm(container.l), W = mm(container.w), H = mm(container.h);
    root.position.set(-L / 2, 0, -W / 2);
    const floor = beam(L, 0.08, W, L / 2, -0.04, W / 2, material('#dce5ed'));
    containerRoot.add(floor);

    const frameMat = material('#3e5875', { metalness: 0.24, roughness: 0.55 });
    const subtleFrameMat = material('#7b91a8', { transparent: true, opacity: 0.6 });
    const t = 0.034;
    // The near wall is intentionally cut away. Wall graphics are visual boundary
    // cues only and do not imply any checked wall or door securing capacity.
    const farWall = new THREE.Mesh(new THREE.PlaneGeometry(L, H), material('#cbd9e6', { transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
    farWall.position.set(L / 2, H / 2, -0.006);
    containerRoot.add(farWall);
    const headWall = new THREE.Mesh(new THREE.PlaneGeometry(W, H), material('#c4d2e0', { transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthWrite: false }));
    headWall.rotation.y = Math.PI / 2;
    headWall.position.set(-0.006, H / 2, W / 2);
    containerRoot.add(headWall);
    for (let x = 0.25; x < L; x += 0.25) containerRoot.add(line([[x, 0.03, -0.008], [x, H, -0.008]], '#9db0c3', 0.16));
    for (const x of [0, L]) for (const z of [0, W]) {
      containerRoot.add(beam(t * 1.8, H + t, t * 1.8, x, H / 2, z, frameMat));
      containerRoot.add(beam(0.13, 0.11, 0.13, x, 0.01, z, frameMat));
    }
    for (const z of [0, W]) {
      containerRoot.add(beam(L, t, t, L / 2, 0.01, z, frameMat));
      containerRoot.add(beam(L, t, t, L / 2, H, z, z === 0 ? frameMat : subtleFrameMat));
    }
    for (const x of [0, L]) {
      containerRoot.add(beam(t, t, W, x, 0.01, W / 2, frameMat));
      containerRoot.add(beam(t, t, W, x, H, W / 2, subtleFrameMat));
    }
    for (let x = 1; x < L; x += 1) containerRoot.add(line([[x, 0.004, 0], [x, 0.004, W]], '#91a5b9', 0.23));
    for (let z = 0.5; z < W; z += 0.5) containerRoot.add(line([[0, 0.004, z], [L, 0.004, z]], '#91a5b9', 0.18));

    const dimColor = '#a1b1c2';
    containerRoot.add(line([[0, -0.035, W + 0.32], [L, -0.035, W + 0.32]], dimColor));
    for (const x of [0, L]) containerRoot.add(line([[x, -0.035, W + 0.22], [x, -0.035, W + 0.42]], dimColor));
    dimensionLabel(`${Number(container.l).toLocaleString()} mm`, L / 2, -0.02, W + 0.64, 1.65);
    containerRoot.add(line([[L + 0.4, -0.035, 0], [L + 0.4, -0.035, W]], dimColor));
    for (const z of [0, W]) containerRoot.add(line([[L + 0.3, -0.035, z], [L + 0.5, -0.035, z]], dimColor));
    dimensionLabel(`${Number(container.w).toLocaleString()} mm`, L + 0.9, 0.02, W / 2, 1.35);
    dimensionLabel('柜底（深处）', -0.35, H + 0.24, W / 2, 1.4);
    dimensionLabel('柜门', L + 0.3, H + 0.24, W / 2, 0.72);
  }

  function chooseColor(p, index) {
    if (p.color && /^#[0-9a-f]{6}$/i.test(p.color)) return p.color;
    const group = String(p.group || p.cargoId || p.id || index);
    let hash = 0;
    for (let i = 0; i < group.length; i++) hash = (hash * 31 + group.charCodeAt(i)) | 0;
    return PALETTE[Math.abs(hash) % PALETTE.length];
  }

  function addCargo(p, index) {
    const L = mm(p.l), W = mm(p.w), H = mm(p.h);
    if (!(L > 0 && W > 0 && H > 0)) return;
    const actor = new THREE.Group();
    actor.position.set(mm(p.x) + L / 2, mm(p.y) + H / 2, mm(p.z) + W / 2);
    actor.userData = { uid: p.uid, placement: p, initialPosition: actor.position.clone() };
    const color = chooseColor(p, index);
    const boxMat = material(color);
    // Same compound geometry as physics.js: outside dimensions INCLUDE the
    // two support rails. Horizontal packing rotation also rotates their axes.
    const skidH = p.supportType === 'skids' ? Math.min(0.1, H * 0.2) : 0;
    const body = new THREE.Mesh(new THREE.BoxGeometry(L, H - skidH, W), boxMat);
    body.position.y = skidH / 2;
    body.castShadow = false;
    body.receiveShadow = false;
    body.userData.uid = p.isTimber?p.lowerUid:p.uid;
    actor.add(body);
    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(L, H - skidH, W)),
      new THREE.LineBasicMaterial({ color: new THREE.Color(color).multiplyScalar(0.65), transparent: true, opacity: 0.65 }),
    );
    edge.position.y = skidH / 2;
    actor.add(edge);
    const extraEdges = [];
    if (skidH > 0) {
      const originalWidth = p.rotated ? L : W;
      const span = Number.isFinite(Number(p.supportWidth)) && Number(p.supportWidth) > 0
        ? Math.min(Number(p.supportWidth) / 1000, originalWidth)
        : originalWidth * 0.8;
      const skidW = Math.min(originalWidth * 0.16, span / 2);
      const offset = (span - skidW) / 2;
      for (const sign of [-1, 1]) {
        const railGeometry = new THREE.BoxGeometry(p.rotated ? skidW : L, skidH, p.rotated ? W : skidW);
        const rail = new THREE.Mesh(railGeometry, material('#97846b'));
        rail.position.set(p.rotated ? sign * offset : 0, -H / 2 + skidH / 2, p.rotated ? 0 : sign * offset);
        rail.castShadow = false;
        rail.receiveShadow = false;
        rail.userData.uid = p.uid;
        const railEdge = new THREE.LineSegments(new THREE.EdgesGeometry(railGeometry), edge.material.clone());
        railEdge.position.copy(rail.position);
        actor.add(rail, railEdge);
        extraEdges.push(railEdge);
        boxMeshes.push(rail);
      }
    }

    // Thin inset corner marks clarify the package boundaries without drawing
    // fictional straps or bracing that could be mistaken for real restraints.
    const seam = line([[-L / 2 + 0.008, H / 2 + 0.002, 0], [L / 2 - 0.008, H / 2 + 0.002, 0]], new THREE.Color(color).multiplyScalar(0.8), 0.32);
    actor.add(seam);
    const rawId = String(p.displayId || p.id || p.cargoId || index + 1);
    const text = rawId.endsWith('#') ? rawId : `${rawId}#`;
    const label = makeText(text, { width: 384, height: 164, fontSize: 85, color: '#243d55', background: '#ffffffed', border: '#d3dee9' });
    const labelWidth = Math.max(0.36, Math.min(0.74, Math.max(L, W) * 0.43));
    label.scale.set(labelWidth, labelWidth * 164 / 384, 1);
    label.position.set(0, H / 2 + 0.1, 0);
    label.visible = labelsVisible&&!p.isTimber;
    actor.add(label);
    actor.userData.body = body;
    actor.userData.edge = edge;
    actor.userData.extraEdges = extraEdges;
    actor.userData.label = label;
    actor.userData.color = color;
    actors.set(String(p.uid), actor);
    boxMeshes.push(body);
    activeCargoGroup.add(actor);
  }

  function updateAppearance() {
    for (const [uid, actor] of actors) {
      if (actor.parent !== activeCargoGroup) continue;
      const isSelected = String(selected) === uid;
      const risk = risks.get(uid);
      const p = actor.userData.placement;
      const base = new THREE.Color(actor.userData.color);
      actor.userData.body.material.color.copy(base);
      actor.userData.body.material.emissive.set(isSelected ? '#2069d0' : '#000000');
      actor.userData.body.material.emissiveIntensity = isSelected ? 0.12 : 0;
      const color = isSelected ? '#1769e0' : risk?.level === 'high' ? '#e15b50' : risk?.level === 'medium' ? '#c88c2e' : base.clone().multiplyScalar(0.61);
      actor.userData.edge.material.color.set(color);
      actor.userData.edge.material.opacity = isSelected || risk ? 1 : 0.62;
      for (const extraEdge of actor.userData.extraEdges || []) {
        extraEdge.material.color.set(color);
        extraEdge.material.opacity = isSelected || risk ? 1 : 0.62;
      }
      const layer = Number.isFinite(Number(p.layer)) ? Number(p.layer) : p.y > 0 ? 2 : 1;
      actor.visible = currentLayer === 'all' || layer <= Number(currentLayer);
      actor.userData.label.visible = labelsVisible&&!p.isTimber;
    }
    invalidate();
  }

  function fitView(view = 'iso') {
    currentView = view;
    const L = mm(container.l), W = mm(container.w), H = mm(container.h);
    const directions = { iso: [0.9, 0.78, 1.25], top: [0, 1, 0.015], side: [0.025, 0.2, 1], front: [1, 0.16, 0.015] };
    const direction = new THREE.Vector3(...(directions[view] || directions.iso)).normalize();
    const target = new THREE.Vector3(0, H * (view === 'top' ? 0 : 0.39), 0.05);
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), direction).normalize();
    const up = new THREE.Vector3().crossVectors(direction, right).normalize();
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    let distance = 1;
    for (const x of [-L / 2 - 0.55, L / 2 + 1.25]) for (const y of [-0.22, H + 0.5]) for (const z of [-W / 2 - 0.15, W / 2 + 0.8]) {
      const point = new THREE.Vector3(x, y, z).sub(target);
      const depth = point.dot(direction);
      distance = Math.max(distance, depth + Math.abs(point.dot(right)) / (tan * camera.aspect), depth + Math.abs(point.dot(up)) / tan);
    }
    camera.position.copy(target).addScaledVector(direction, distance * 1.07);
    camera.up.set(0, 1, 0);
    camera.lookAt(target);
    controls.target.copy(target);
    controls.maxDistance = Math.max(35, distance * 2.5);
    controls.update();
  }

  function setLayout(nextPlacements, nextContainer) {
    placements = Array.isArray(nextPlacements) ? nextPlacements : [];
    container = { ...container, ...nextContainer };
    const nextKey = String(placements[0]?.containerIndex ?? 0);
    const signature = placements.map(p => `${p.uid}:${p.x},${p.y},${p.z},${p.l},${p.w},${p.h},${p.isTimber?1:0},${p.displayId||p.id||''},${p.color||''},${p.supportType||''},${p.supportWidth||''},${p.rotated?1:0},${p.layer||1}`).join('|');
    const nextContainerSignature = `${container.l}|${container.w}|${container.h}`;
    if (containerSignature !== nextContainerSignature) {
      clearGroup(containerRoot);
      buildContainer();
      containerSignature = nextContainerSignature;
    }
    let group = cabinetGroups.get(nextKey);
    if (!group || cabinetSignatures.get(nextKey) !== signature) {
      if (group) {
        const oldUids = group.userData.uids || [];
        clearGroup(group);
        group.removeFromParent();
        for (const uid of oldUids) actors.delete(String(uid));
      }
      group = new THREE.Group();
      group.name = `cabinet-${nextKey}`;
      cargoRoot.add(group);
      cabinetGroups.set(nextKey, group);
      cabinetSignatures.set(nextKey, signature);
      activeCargoGroup = group;
      boxMeshes = [];
      placements.forEach(addCargo);
      group.userData.uids = placements.map(p => p.uid);
      cabinetMeshLists.set(nextKey, [...boxMeshes]);
    }
    for (const [key, cabinetGroup] of cabinetGroups) cabinetGroup.visible = key === nextKey;
    activeCabinetKey = nextKey;
    activeCargoGroup = group;
    boxMeshes = cabinetMeshLists.get(nextKey) || [];
    updateAppearance();
    fitView(currentView);
    invalidate();
  }

  function setTransforms(transforms) {
    for (const transform of transforms || []) {
      const actor = actors.get(String(transform.uid));
      if (!actor || !transform.position) continue;
      const p = transform.position;
      if (![p.x, p.y, p.z].every(Number.isFinite)) continue;
      actor.position.set(p.x, p.y, p.z);
      const q = transform.rotation;
      if (q && [q.x, q.y, q.z, q.w].every(Number.isFinite)) actor.quaternion.set(q.x, q.y, q.z, q.w).normalize();
    }
    for(const actor of actors.values()){
      if(actor.parent!==activeCargoGroup)continue;
      const p=actor.userData.placement;if(!p.isTimber)continue;
      const lower=actors.get(String(p.lowerUid));if(!lower)continue;
      actor.position.copy(actor.userData.initialPosition).sub(lower.userData.initialPosition).applyQuaternion(lower.quaternion).add(lower.position);
      actor.quaternion.copy(lower.quaternion);
    }
    invalidate();
  }

  function reset() {
    for (const actor of actors.values()) {
      if (actor.parent !== activeCargoGroup) continue;
      actor.position.copy(actor.userData.initialPosition);
      actor.quaternion.identity();
    }
    invalidate();
  }

  function select(uid) {
    selected = uid == null ? null : String(uid);
    updateAppearance();
  }

  function setRisks(nextRisks) {
    risks = new Map();
    for (const risk of nextRisks || []) {
      if (!risk?.uid) continue;
      const uid = String(risk.uid);
      if (!risks.has(uid) || (levelRank[risk.level] ?? 0) > (levelRank[risks.get(uid).level] ?? 0)) risks.set(uid, risk);
    }
    updateAppearance();
  }

  function setLayer(layer) {
    currentLayer = layer === 'all' ? 'all' : Number(layer);
    updateAppearance();
  }

  function setLabels(value) {
    labelsVisible = Boolean(value);
    updateAppearance();
  }

  function intersect(event) {
    const rect = renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const visibleMeshes = boxMeshes.filter(mesh => mesh.parent?.visible);
    return raycaster.intersectObjects(visibleMeshes, false)[0]?.object || null;
  }

  function onPointerDown(event) { pointerStart = { x: event.clientX, y: event.clientY, button: event.button }; }
  function onPointerUp(event) {
    if (!pointerStart || pointerStart.button !== 0 || Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) > 5) { pointerStart = null; return; }
    pointerStart = null;
    const hit = intersect(event);
    if (hit) {
      select(hit.userData.uid);
      onSelect(hit.userData.uid);
    }
  }
  function onPointerMove(event) {
    renderer.domElement.style.cursor = pointerStart ? 'grabbing' : intersect(event) ? 'pointer' : 'grab';
  }
  function onPointerCancel() { pointerStart = null; }
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointercancel', onPointerCancel);

  function resize() {
    if (disposed) return;
    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    fitView(currentView);
    invalidate();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(host);

  function renderFrame() {
    raf = 0;
    if (disposed) return;
    const moving = controls.update();
    renderer.render(scene, camera);
    if (moving && !raf) raf = requestAnimationFrame(renderFrame);
  }
  function invalidate() {
    if (!disposed && !raf) raf = requestAnimationFrame(renderFrame);
  }
  controls.addEventListener('change', invalidate);

  function capture() {
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/png');
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    observer.disconnect();
    controls.removeEventListener('change', invalidate);
    controls.dispose();
    renderer.domElement.removeEventListener('pointerdown', onPointerDown);
    renderer.domElement.removeEventListener('pointerup', onPointerUp);
    renderer.domElement.removeEventListener('pointermove', onPointerMove);
    renderer.domElement.removeEventListener('pointercancel', onPointerCancel);
    clearGroup(cargoRoot);
    clearGroup(containerRoot);
    ground.geometry.dispose();
    ground.material.dispose();
    renderer.dispose();
    renderer.domElement.remove();
  }

  buildContainer();
  resize();
  invalidate();
  return { setLayout, setTransforms, select, setView: fitView, setLayer, setRisks, setLabels, reset, resize, dispose, capture, renderer, scene, camera };
}
