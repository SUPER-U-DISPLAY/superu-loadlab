import { buildTimberBlocking, TIMBER_BLOCKING_INFO } from './timber.js';

/**
 * Transport risk prototype. Public geometry is mm; physics is SI (m, kg, s).
 * Cargo remains a rigid body. Container walls are geometric contact boundaries:
 * their strength, packaging failure, internal product motion and lashing are NOT
 * inferred from this model. Sea input is an illustrative acceleration history.
 */
const G = 9.81;
const DEFAULT_STEP = 1 / 120;
const SETTLE_TIME = 0.8;
const TEST_TIME = 6;
const MOVE_LIMIT_MM = 20;
const TILT_LIMIT_DEG = 5;
const DROP_LIMIT_MM = 30;
let initialization;

export const PHYSICS_INFO = Object.freeze({
  engine: 'Rapier 3D 0.19.3',
  timestep: DEFAULT_STEP,
  settleTime: SETTLE_TIME,
  testTime: TEST_TIME,
  displacementThresholdMm: MOVE_LIMIT_MM,
  tiltThresholdDeg: TILT_LIMIT_DEG,
  dropThresholdMm: DROP_LIMIT_MM,
  notes: [
    '结果仅对应当前重量、重心、摩擦与工况假设；用于方案风险筛查。',
    '箱体采用刚体模型；未计算箱板压溃、玻璃破损和箱内货物移动。',
    '柜壁为刚性接触边界；接触后停止移动不代表柜壁承载能力已通过验算。',
    '齐边木板按分别钉接各箱的理想刚性连接试算，木板、钉接及箱板承载未验证；未建模绑带和气袋。',
    'Rapier 使用单一库仑摩擦系数，未区分静摩擦与动摩擦。',
    '转动惯量按包装外形近似；真实惯量、摩擦与重心需实物校准。',
    '20 mm 位移和 5° 倾角是本版提示阈值，不是通用合规界限；毫米级接触位移包含数值容差。',
    '全部预设工况通过仅表示模型内达到所设阈值，不代表现实运输安全认证或柜壁、包装和加固强度已获验证。',
  ],
});

const finite = (n) => Number.isFinite(Number(n));
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
const copy3 = (v) => ({ x: v.x, y: v.y, z: v.z });
const copyQ = (v) => ({ x: v.x, y: v.y, z: v.z, w: v.w });
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

function initialize() {
  // Loading rules and result summaries do not need the WASM engine. Share
  // one first-use import/init across concurrent simulations, but do not keep
  // a rejected attempt cached: a later simulation can retry initialization.
  initialization ??= import('@dimforge/rapier3d-compat')
    .then(async ({ default: RAPIER }) => {
      await RAPIER.init();
      return RAPIER;
    })
    .catch(error => {
      initialization = undefined;
      throw error;
    });
  return initialization;
}

function validate(placements, container) {
  if (!container || !['l', 'w', 'h'].every((key) => finite(container[key]) && Number(container[key]) > 0)) {
    throw new Error('集装箱内尺寸必须为有效的正数。');
  }
  if (!Array.isArray(placements) || placements.length === 0) throw new Error('请先排柜，再运行模拟。');
  if (placements.length > 600) throw new Error('本次模拟最多支持 600 箱；请按集装箱分别模拟。');
  const ids = new Set();
  for (const p of placements) {
    if (!p.uid || ids.has(p.uid)) throw new Error('每个实体包装箱必须具有唯一箱号。');
    ids.add(p.uid);
    if (!['l', 'w', 'h', 'weight'].every((key) => finite(p[key]) && Number(p[key]) > 0)) {
      throw new Error(`${p.uid} 的尺寸或毛重缺失；不能以零重量进行物理模拟。`);
    }
    if (!['x', 'y', 'z'].every((key) => finite(p[key]) && Number(p[key]) >= -0.5)) {
      throw new Error(`${p.uid} 的箱位无效。`);
    }
    if (!finite(p.cog) || p.cog < 0.1 || p.cog > 0.9) throw new Error(`${p.uid} 的重心高度比例需在 0.1–0.9 之间。`);
    if (!finite(p.friction) || p.friction < 0.05 || p.friction > 0.9) throw new Error(`${p.uid} 的摩擦系数需在 0.05–0.9 之间。`);
  }
}

/** Inertial excitation in units of g; vertical value is extra to -1g gravity. */
export function excitationAt(scenario, testTime, strength = 1) {
  if (testTime < 0 || scenario === 'settle') return v3();
  const k = clamp(Number(strength) || 1, 0.1, 2);
  if (scenario === 'sea') {
    const envelope = Math.min(1, testTime / 0.8);
    return v3(
      0.2 * k * envelope * Math.sin((2 * Math.PI * testTime) / 4.7),
      0.3 * k * envelope * Math.sin((2 * Math.PI * testTime) / 2.1),
      0.5 * k * envelope * Math.sin((2 * Math.PI * testTime) / 3.2),
    );
  }
  // Smooth 0.6s rise, 1.8s plateau, 0.6s decay, then free settling.
  const t = testTime;
  const pulse = t < 0.6 ? 0.5 - 0.5 * Math.cos((Math.PI * t) / 0.6)
    : t < 2.4 ? 1
      : t < 3 ? 0.5 + 0.5 * Math.cos((Math.PI * (t - 2.4)) / 0.6) : 0;
  if (scenario === 'brake') return v3(-0.8 * k * pulse, 0, 0);
  if (scenario === 'accelerate') return v3(0.5 * k * pulse, 0, 0);
  // A vehicle left turn drives cargo towards +z. Preserve the old `turn` alias.
  if (scenario === 'turn' || scenario === 'turnLeft') return v3(0, 0, 0.5 * k * pulse);
  if (scenario === 'turnRight') return v3(0, 0, -0.5 * k * pulse);
  return v3();
}

/** Shared finite-result/threshold gate; this does not verify cargo strength. */
export function evaluateSimulationResult(result) {
  const metrics = Array.isArray(result?.metrics) ? result.metrics : [];
  const complete = result?.complete === true && !result?.aborted && !result?.timedOut;
  const failed = metrics.filter((metric) => {
    const values = [metric.displacementMm, metric.tiltDeg, metric.dropMm, metric.settlingDropMm, metric.maxSpeedMps];
    return !values.every(Number.isFinite)
      || values.some((value) => value < 0)
      || metric.displacementMm > MOVE_LIMIT_MM
      || metric.tiltDeg > TILT_LIMIT_DEG
      || metric.dropMm > DROP_LIMIT_MM
      || metric.settlingDropMm > DROP_LIMIT_MM;
  });
  const motionWithinThresholds = complete && metrics.length > 0 && failed.length === 0;
  const timberPreview = result?.blockingMode === 'timber-preview';
  const passed = motionWithinThresholds && !timberPreview;
  return {
    status: !complete ? 'incomplete' : !motionWithinThresholds ? 'failed' : timberPreview ? 'conditional' : 'passed',
    passed,
    motionWithinThresholds,
    scope: timberPreview ? 'ideal-rigid-nailed-group-preview' : 'specified-model-only',
    label: !complete ? '模拟未完成' : timberPreview ? motionWithinThresholds ? '理想木板连接下运动未超限 · 钉接强度待核实' : '齐边木板连接试算仍有运动超限' : passed ? '当前预设模型内通过' : '当前预设模型未通过',
    limits: { displacementMm: MOVE_LIMIT_MM, tiltDeg: TILT_LIMIT_DEG, dropMm: DROP_LIMIT_MM, settlingDropMm: DROP_LIMIT_MM },
    failedUids: failed.map((metric) => metric.uid),
    wallContactUids: metrics.filter((metric) => metric.wallContact).map((metric) => metric.uid),
    wallCapacityVerified: false,
    blockingCapacityVerified: false,
    finite: metrics.length > 0 && metrics.every((metric) => [metric.displacementMm, metric.tiltDeg, metric.dropMm, metric.settlingDropMm, metric.maxSpeedMps].every(Number.isFinite)),
    notes: [...(timberPreview?['木板连接试算采用理想刚性连接，未验证木材、钉子、箱板及连接点强度，不能作为最终通过依据。']:[]),'通过仅覆盖当前预设工况与输入参数。', '柜壁接触依赖、包装强度、真实摩擦和重心仍需按实际装柜落实与核对。'],
  };
}

function tiltDegrees(q) {
  const upDot = 1 - 2 * (q.x * q.x + q.z * q.z);
  return (Math.acos(clamp(upDot, -1, 1)) * 180) / Math.PI;
}

function extentAfterRotation(dims, q) {
  const xx = q.x * q.x, yy = q.y * q.y, zz = q.z * q.z;
  const xy = q.x * q.y, xz = q.x * q.z, yz = q.y * q.z;
  const wx = q.w * q.x, wy = q.w * q.y, wz = q.w * q.z;
  return {
    x: Math.abs(1 - 2 * (yy + zz)) * dims.x / 2 + Math.abs(2 * (xy - wz)) * dims.y / 2 + Math.abs(2 * (xz + wy)) * dims.z / 2,
    z: Math.abs(2 * (xz - wy)) * dims.x / 2 + Math.abs(2 * (yz + wx)) * dims.y / 2 + Math.abs(1 - 2 * (xx + yy)) * dims.z / 2,
  };
}

export async function createSimulation({
  placements, container, scenario = 'brake', strength = 1, frictionMultiplier = 1,
  onFrame, onComplete, onError, timestep = DEFAULT_STEP, recordFrames = true, blockingMode = 'none',
} = {}) {
  validate(placements, container);
  if (!['brake', 'accelerate', 'turn', 'turnLeft', 'turnRight', 'sea', 'settle'].includes(scenario)) throw new Error('未知运输工况。');
  if (!['none','timber-preview'].includes(blockingMode)) throw new Error('未知木条试算模式。');
  const RAPIER = await initialize();

  const input = placements.map((p) => ({ ...p,...Object.fromEntries(['x','y','z','l','w','h','weight','cog','friction'].map(key=>[key,Number(p[key])])) }));
  const blockingPlan = buildTimberBlocking(input,{l:Number(container.l),w:Number(container.w),h:Number(container.h)});
  const box = { l: Number(container.l) / 1000, w: Number(container.w) / 1000, h: Number(container.h) / 1000 };
  const dt = clamp(Number(timestep) || DEFAULT_STEP, 1 / 240, 1 / 60);
  const totalSteps = Math.round((SETTLE_TIME + TEST_TIME) / dt);
  const settleSteps = Math.round(SETTLE_TIME / dt);
  const sampleEvery = Math.max(1, Math.round((1 / 30) / dt));
  const duration = totalSteps * dt;
  const materialMultiplier = clamp(Number(frictionMultiplier) || 1, 0.1, 2);
  let world, entries, relativeEntries, timberConnections, frames, events, emittedEvents, elapsedSteps, accumulator;
  let running = false, disposed = false, completed = false, completionSent = false;
  let frameHandle = null, previousTime = null, lastFrame = null;

  function addBoundary(hx, hy, hz, x, y, z) {
    const collider = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      .setTranslation(x, y, z).setFriction(2).setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
      .setRestitution(0);
    world.createCollider(collider);
  }

  function rebuild() {
    if (world) world.free();
    world = new RAPIER.World(v3(0, -G, 0));
    world.timestep = dt;
    // Dense contact chains require tighter contact solving than a one-box demo.
    // These are numerical-resolution settings, not artificial damping/friction.
    world.integrationParameters.numSolverIterations = 24;
    world.integrationParameters.numInternalPgsIterations = 2;
    world.integrationParameters.contact_natural_frequency = 120;
    world.integrationParameters.maxCcdSubsteps = 3;
    world.integrationParameters.normalizedAllowedLinearError = 0.0003;
    world.integrationParameters.normalizedPredictionDistance = 0.001;
    entries = [];
    timberConnections = [];
    frames = [];
    events = [];
    emittedEvents = new Set();
    elapsedSteps = 0;
    accumulator = 0;
    completed = false;
    completionSent = false;
    lastFrame = null;
    const groups = [...new Set(input.map((p) => Number(p.containerIndex) || 0))];
    const offsets = new Map(groups.map((group, index) => [group, index * (box.w + 6)]));
    for (const offset of offsets.values()) {
      const t = 0.1;
      addBoundary(box.l / 2 + t, t / 2, box.w / 2 + t, box.l / 2, -t / 2, offset + box.w / 2);
      addBoundary(t / 2, box.h / 2, box.w / 2 + t, -t / 2, box.h / 2, offset + box.w / 2);
      addBoundary(t / 2, box.h / 2, box.w / 2 + t, box.l + t / 2, box.h / 2, offset + box.w / 2);
      addBoundary(box.l / 2 + t, box.h / 2, t / 2, box.l / 2, box.h / 2, offset - t / 2);
      addBoundary(box.l / 2 + t, box.h / 2, t / 2, box.l / 2, box.h / 2, offset + box.w + t / 2);
    }
    for (const p of input) {
      const dimensions = { x: Number(p.l) / 1000, y: Number(p.h) / 1000, z: Number(p.w) / 1000 };
      const offset = offsets.get(Number(p.containerIndex) || 0);
      const initial = v3(Number(p.x) / 1000 + dimensions.x / 2, Number(p.y) / 1000 + dimensions.y / 2 + 0.0005, Number(p.z) / 1000 + dimensions.z / 2);
      const mass = Number(p.weight);
      const inertia = v3(
        mass * (dimensions.y ** 2 + dimensions.z ** 2) / 12,
        mass * (dimensions.x ** 2 + dimensions.z ** 2) / 12,
        mass * (dimensions.x ** 2 + dimensions.y ** 2) / 12,
      );
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(initial.x, initial.y, initial.z + offset)
        .setAdditionalMassProperties(mass, v3(0, dimensions.y * (Number(p.cog) - 0.5), 0), inertia, { x: 0, y: 0, z: 0, w: 1 })
        .setCanSleep(false).setCcdEnabled(true).setLinearDamping(0).setAngularDamping(0));
      const material = clamp(Number(p.friction) * materialMultiplier, 0.01, 1.8);
      const attach = (hx, hy, hz, cx = 0, cy = 0, cz = 0) => {
        const desc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
          .setTranslation(cx, cy, cz).setDensity(0).setFriction(material)
          .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min).setRestitution(0);
        world.createCollider(desc, body);
      };
      if (p.supportType === 'skids') {
        // Two rails follow the ORIGINAL package length. A packing rotation swaps
        // their world axes too. Effective footprint equals 80% of original width,
        // matching planner screening (or an explicitly supplied supportWidth).
        const skidH = Math.min(0.1, dimensions.y * 0.2);
        const originalWidth = p.rotated ? dimensions.x : dimensions.z;
        const span = finite(p.supportWidth) && Number(p.supportWidth) > 0
          ? Math.min(Number(p.supportWidth) / 1000, originalWidth)
          : originalWidth * 0.8;
        const skidW = Math.min(originalWidth * 0.16, span / 2);
        const skidOffset = (span - skidW) / 2;
        attach(dimensions.x / 2, (dimensions.y - skidH) / 2, dimensions.z / 2, 0, skidH / 2, 0);
        for (const sign of [-1, 1]) {
          if (p.rotated) attach(skidW / 2, skidH / 2, dimensions.z / 2, sign * skidOffset, -dimensions.y / 2 + skidH / 2, 0);
          else attach(dimensions.x / 2, skidH / 2, skidW / 2, 0, -dimensions.y / 2 + skidH / 2, sign * skidOffset);
        }
      } else {
        attach(dimensions.x / 2, dimensions.y / 2, dimensions.z / 2);
      }
      entries.push({
        p, body, offset, dimensions, initial, baseline: copy3(initial),
        maxDisplacement: 0, maxTilt: 0, maxDrop: 0, maxSpeed: 0, settlingDrop: 0,
        wallContact: false, initialWallContact: false, stageStartTilt: 0,
      });
    }
    const byUid=new Map(entries.map(entry=>[entry.p.uid,entry]));
    if(blockingMode==='timber-preview')for(const strip of blockingPlan.strips){
      const lower=byUid.get(strip.lowerUid);
      const desc=RAPIER.ColliderDesc.cuboid(strip.l/2000,strip.h/2000,strip.w/2000)
        .setTranslation((strip.x+strip.l/2)/1000-lower.initial.x,(strip.y+strip.h/2)/1000-(lower.initial.y-0.0005),(strip.z+strip.w/2)/1000-lower.initial.z)
        .setDensity(0).setFriction(clamp(Number(lower.p.friction)*materialMultiplier,0.01,1.8))
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min).setRestitution(0);
      // The board is an ideal massless rigid attachment to the base package.
      // Fixed joints carry its separately nailed connections to every member;
      // all package mass/inertia remains on its original dynamic body. No joint
      // attaches this group to a static boundary or any other cargo group.
      world.createCollider(desc,lower.body);
      for(const uid of strip.memberUids.filter(uid=>uid!==strip.lowerUid)){
        const member=byUid.get(uid),point=v3((strip.x+strip.l/2)/1000,member.initial.y,(strip.z+strip.w/2)/1000);
        const local=(entry)=>v3(point.x-entry.initial.x,point.y-entry.initial.y,point.z-entry.initial.z);
        const joint=RAPIER.JointData.fixed(local(lower),{x:0,y:0,z:0,w:1},local(member),{x:0,y:0,z:0,w:1});
        world.createImpulseJoint(joint,lower.body,member.body,true);
        timberConnections.push({boardId:strip.id,baseUid:strip.lowerUid,memberUid:uid,model:TIMBER_BLOCKING_INFO.connectionModel});
      }
    }
    relativeEntries=blockingPlan.interfaces.map(row=>({
      lower:byUid.get(row.lowerUid),upper:byUid.get(row.upperUid),row,
      initial:v3((byUid.get(row.upperUid).initial.x-byUid.get(row.lowerUid).initial.x),(byUid.get(row.upperUid).initial.y-byUid.get(row.lowerUid).initial.y),(byUid.get(row.upperUid).initial.z-byUid.get(row.lowerUid).initial.z)),
      maxDistance:0,maxX:0,maxZ:0,maxLift:0,maxTilt:0,
    }));
  }

  function relativePosition(entry){
    const lower=entry.lower.body.translation(),upper=entry.upper.body.translation(),q=entry.lower.body.rotation();
    const v=v3(upper.x-lower.x,upper.y-lower.y,upper.z-lower.z),x=-q.x,y=-q.y,z=-q.z;
    const tx=2*(y*v.z-z*v.y),ty=2*(z*v.x-x*v.z),tz=2*(x*v.y-y*v.x);
    return v3(v.x+q.w*tx+y*tz-z*ty,v.y+q.w*ty+z*tx-x*tz,v.z+q.w*tz+x*ty-y*tx);
  }

  function relativeTilt(entry){
    const up=q=>v3(2*(q.x*q.y-q.w*q.z),1-2*(q.x*q.x+q.z*q.z),2*(q.y*q.z+q.w*q.x));
    const a=up(entry.lower.body.rotation()),b=up(entry.upper.body.rotation());
    return Math.acos(clamp(a.x*b.x+a.y*b.y+a.z*b.z,-1,1))*180/Math.PI;
  }

  function getRelativeMetrics(){
    return relativeEntries.map(entry=>{
      const current=relativePosition(entry);
      return {lowerUid:entry.lower.p.uid,upperUid:entry.upper.p.uid,groupId:entry.row.groupId,boardIds:blockingMode==='timber-preview'?[...entry.row.boardIds]:[],connected:blockingMode==='timber-preview'&&entry.row.connected,availableDirections:blockingMode==='timber-preview'?[...entry.row.availableDirections]:[],relativeDisplacementMm:entry.maxDistance,maxRelativeXMm:entry.maxX,maxRelativeZMm:entry.maxZ,relativeLiftMm:entry.maxLift,relativeTiltDeg:entry.maxTilt,currentRelativeDisplacementMm:Math.hypot(current.x-entry.initial.x,current.z-entry.initial.z)*1000,currentRelativeLiftMm:Math.max(0,current.y-entry.initial.y)*1000};
    });
  }

  function addEvent(entry, kind, message, value, level = 'high') {
    const key = `${entry.p.uid}:${kind}`;
    if (emittedEvents.has(key)) return;
    emittedEvents.add(key);
    events.push({ uid: entry.p.uid, id: entry.p.id, time: elapsedSteps * dt, kind, type: kind, message, value, level });
  }

  function observe() {
    const settling = elapsedSteps <= settleSteps;
    for (const entry of entries) {
      const rawPosition = entry.body.translation();
      const position = v3(rawPosition.x, rawPosition.y, rawPosition.z - entry.offset);
      const rotation = entry.body.rotation();
      const tilt = tiltDegrees(rotation);
      const displacement = Math.hypot(position.x - entry.baseline.x, position.z - entry.baseline.z) * 1000;
      const drop = Math.max(0, (entry.baseline.y - position.y) * 1000);
      const speed = entry.body.linvel();
      entry.maxSpeed = Math.max(entry.maxSpeed, Math.hypot(speed.x, speed.y, speed.z));
      entry.maxTilt = Math.max(entry.maxTilt, tilt);
      entry.maxDisplacement = Math.max(entry.maxDisplacement, displacement);
      entry.maxDrop = Math.max(entry.maxDrop, drop);
      if (settling) entry.settlingDrop = Math.max(entry.settlingDrop, (entry.initial.y - position.y) * 1000);
      const extent = extentAfterRotation(entry.dimensions, rotation);
      const touchesWall = position.x - extent.x < 0.005 || position.x + extent.x > box.l - 0.005
        || position.z - extent.z < 0.005 || position.z + extent.z > box.w - 0.005;
      entry.wallContact ||= touchesWall;
      if (elapsedSteps === 1) entry.initialWallContact = touchesWall;
      if (entry.settlingDrop > DROP_LIMIT_MM) addEvent(entry, 'support', '静置阶段出现明显下落，请复核底部支撑。', entry.settlingDrop);
      if (displacement > MOVE_LIMIT_MM) addEvent(entry, 'sliding', '包装箱相对起始位置移动超过 20 mm。', displacement);
      if (tilt > TILT_LIMIT_DEG) addEvent(entry, 'tipping', '包装箱倾角超过 5°。', tilt);
      if (tilt > 45) addEvent(entry, 'overturned', '包装箱发生大角度倾覆。', tilt);
      if (!settling && drop > DROP_LIMIT_MM) addEvent(entry, 'drop', '包装箱中心高度明显下降，请复核支撑与倾覆。', drop);
      if (elapsedSteps === settleSteps) {
        entry.baseline = position;
        entry.stageStartTilt = tilt;
        // Preserve observed settling failures. Zero only harmless contact settling.
        if (entry.maxDisplacement < MOVE_LIMIT_MM) entry.maxDisplacement = 0;
        if (entry.maxDrop < DROP_LIMIT_MM) entry.maxDrop = 0;
      }
    }
    for(const entry of relativeEntries){
      const current=relativePosition(entry),dx=(current.x-entry.initial.x)*1000,dz=(current.z-entry.initial.z)*1000;
      entry.maxDistance=Math.max(entry.maxDistance,Math.hypot(dx,dz));
      entry.maxX=Math.max(entry.maxX,Math.abs(dx));entry.maxZ=Math.max(entry.maxZ,Math.abs(dz));
      entry.maxLift=Math.max(entry.maxLift,Math.max(0,(current.y-entry.initial.y)*1000));
      entry.maxTilt=Math.max(entry.maxTilt,relativeTilt(entry));
    }
  }

  function getMetrics() {
    return entries.map((entry) => {
      const rawPosition = entry.body.translation();
      const currentDisplacement = Math.hypot(rawPosition.x - entry.baseline.x, rawPosition.z - entry.offset - entry.baseline.z) * 1000;
      const currentTilt = tiltDegrees(entry.body.rotation());
      return {
        uid: entry.p.uid, id: entry.p.id, name: entry.p.name,
        displacementMm: entry.maxDisplacement, maxDisplacementMm: entry.maxDisplacement,
        tiltDeg: entry.maxTilt, maxTiltDeg: entry.maxTilt,
        currentDisplacementMm: currentDisplacement, currentTiltDeg: currentTilt,
        dropMm: entry.maxDrop, settlingDropMm: Math.max(0, entry.settlingDrop),
        maxSpeedMps: entry.maxSpeed, wallContact: entry.wallContact,
        status: entry.maxTilt > TILT_LIMIT_DEG || entry.maxDisplacement > MOVE_LIMIT_MM || entry.maxDrop > DROP_LIMIT_MM || entry.settlingDrop > DROP_LIMIT_MM ? 'risk' : 'within-model',
      };
    });
  }

  function getTransforms() {
    return entries.map((entry) => {
      const position = entry.body.translation();
      return { uid: entry.p.uid, position: v3(position.x, position.y, position.z - entry.offset), rotation: copyQ(entry.body.rotation()) };
    });
  }

  function getFrame() {
    const time = elapsedSteps * dt;
    const accelerationG = excitationAt(scenario, time - SETTLE_TIME, strength);
    return {
      time, testTime: Math.max(0, time - SETTLE_TIME), duration,
      phase: time < SETTLE_TIME ? 'settling' : 'transport',
      progress: clamp(time / duration, 0, 1), transforms: getTransforms(), metrics: getMetrics(),
      blockingMode,relativeMetrics:getRelativeMetrics(),
      acceleration: v3(accelerationG.x * G, accelerationG.y * G, accelerationG.z * G),
      accelerationG, events: events.map((e) => ({ ...e })),
    };
  }

  function emitFrame() {
    lastFrame = getFrame();
    if (recordFrames && (!frames.length || frames.at(-1).time !== lastFrame.time)) {
      // Trajectory only, avoiding a duplicated metrics/event history for every box.
      frames.push({ time: lastFrame.time, progress: lastFrame.progress, transforms: lastFrame.transforms, accelerationG: lastFrame.accelerationG });
    }
    if (typeof onFrame === 'function') onFrame(lastFrame);
    return lastFrame;
  }

  function getResult() {
    const metrics = getMetrics();
    const notes = [...PHYSICS_INFO.notes];
    if (scenario === 'sea') notes.unshift('海运预览采用示意性有效加速度波形，未模拟真实船舶六自由度运动；不等同于 CTU 标准载荷组合验算。');
    if (input.some((p) => p.supportType === 'skids')) notes.push('双滑木使用默认模板跨距与宽度，需按实际包装校准。');
    if (blockingMode==='timber-preview') notes.push(...TIMBER_BLOCKING_INFO.notes,...blockingPlan.issues);
    const result = {
      complete: completed, scenario, canonicalScenario: scenario === 'turn' ? 'turnLeft' : scenario,
      strength: Number(strength), frictionMultiplier: materialMultiplier,
      duration, simulatedTime: elapsedSteps * dt, timestep: dt, engine: PHYSICS_INFO.engine,
      numericalSettings: { solverIterations: 24, contactNaturalFrequencyHz: 120, allowedLinearErrorM: 0.0003 },
      blockingMode,blockingCapacityVerified:false,
      blockingModelVersion:blockingMode==='timber-preview'?TIMBER_BLOCKING_INFO.version:null,
      blockingSettings:blockingMode==='timber-preview'?{thicknessMm:TIMBER_BLOCKING_INFO.thicknessMm,widthMm:TIMBER_BLOCKING_INFO.widthMm,clearanceMm:TIMBER_BLOCKING_INFO.clearanceMm,connectionModel:TIMBER_BLOCKING_INFO.connectionModel}:null,
      timberBlocking:blockingMode==='timber-preview'?blockingPlan:null,
      timberConnections:timberConnections.map(connection=>({...connection})),
      relativeMetrics:getRelativeMetrics(),
      metrics, events: events.map((e) => ({ ...e })), notes,
      maxDisplacementMm: Math.max(0, ...metrics.map((m) => m.displacementMm)),
      maxTiltDeg: Math.max(0, ...metrics.map((m) => m.tiltDeg)),
      riskCount: metrics.filter((m) => m.status === 'risk').length,
      frames: recordFrames ? frames : undefined,
    };
    result.evaluation = evaluateSimulationResult(result);
    return result;
  }

  function stopAnimation() {
    if (frameHandle !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameHandle);
    frameHandle = null;
    previousTime = null;
  }

  function complete() {
    running = false;
    completed = true;
    stopAnimation();
    emitFrame();
    if (!completionSent) {
      completionSent = true;
      if (typeof onComplete === 'function') onComplete(getResult());
    }
  }

  function advance(seconds = 1 / 30, { emit = true } = {}) {
    if (disposed || completed) return lastFrame;
    accumulator += Math.max(0, Math.min(Number(seconds) || 0, 10));
    while (accumulator + 1e-10 >= dt && elapsedSteps < totalSteps) {
      const excitation = excitationAt(scenario, elapsedSteps * dt - SETTLE_TIME, strength);
      world.gravity = v3(excitation.x * G, (-1 + excitation.y) * G, excitation.z * G);
      // Sleeping is disabled, so changed effective gravity cannot leave cargo frozen.
      world.step();
      elapsedSteps += 1;
      accumulator -= dt;
      observe();
      if (emit && elapsedSteps % sampleEvery === 0) emitFrame();
    }
    if (elapsedSteps >= totalSteps) complete();
    return lastFrame;
  }

  function animate(now) {
    if (!running || disposed) return;
    const delta = previousTime === null ? 1 / 60 : Math.min((now - previousTime) / 1000, 0.1);
    previousTime = now;
    try { advance(delta); } catch (error) {
      running = false;
      stopAnimation();
      if (typeof onError === 'function') onError(error);
      else console.error('运输模拟计算失败', error);
      return;
    }
    if (running) frameHandle = requestAnimationFrame(animate);
  }

  rebuild();
  const controller = {
    start() {
      if (disposed) throw new Error('模拟已释放，请重新创建。');
      if (running) return controller;
      if (completed) controller.reset();
      running = true;
      emitFrame();
      if (typeof requestAnimationFrame === 'function') frameHandle = requestAnimationFrame(animate);
      return controller;
    },
    pause() { running = false; stopAnimation(); return controller; },
    resume() { return controller.start(); },
    reset() {
      if (disposed) return controller;
      running = false; stopAnimation(); rebuild(); emitFrame();
      return controller;
    },
    dispose() {
      if (disposed) return;
      running = false; stopAnimation(); world.free(); world = null;
      disposed = true; entries = []; frames = [];
    },
    advance,
    tick: advance,
    getFrame,
    getResult,
    getFrames: () => frames,
    get state() { return disposed ? 'disposed' : completed ? 'completed' : running ? 'running' : 'paused'; },
    get duration() { return duration; },
  };
  return controller;
}

/** Deterministic headless evaluation with cooperative yielding for optimisation. */
export async function evaluateSimulation(options = {}) {
  const { maxWallTimeMs = 15000, signal, onProgress, ...simulationOptions } = options;
  const controller = await createSimulation({ ...simulationOptions, onFrame: undefined, onComplete: undefined, recordFrames: false });
  const started = Date.now();
  try {
    let batches = 0;
    while (controller.state !== 'completed') {
      if (signal?.aborted) return { ...controller.getResult(), complete: false, aborted: true, reason: '模拟已取消。' };
      if (Date.now() - started > maxWallTimeMs) return { ...controller.getResult(), complete: false, timedOut: true, reason: '计算超过时间限制；未完成的结果不能视为通过。' };
      controller.advance(DEFAULT_STEP * 60, { emit: false });
      batches += 1;
      if (typeof onProgress === 'function') onProgress(Math.min(1, controller.getResult().simulatedTime / controller.duration));
      if (controller.state !== 'completed') await nextTask();
      if (batches > 100) return { ...controller.getResult(), complete: false, reason: '模拟步数保护已触发。' };
    }
    return controller.getResult();
  } finally { controller.dispose(); }
}

export const simulateScenario = evaluateSimulation;
