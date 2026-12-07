import test from 'node:test';
import assert from 'node:assert/strict';
import { createSimulation, evaluateSimulation, excitationAt, evaluateSimulationResult, PHYSICS_INFO } from '../src/physics.js';
import { REQUIRED_SCENARIOS, SCENARIOS } from '../src/model.js';

const container = { l: 12000, w: 5000, h: 3000 };
const cargo = (overrides = {}) => ({
  uid: 'C1-1', id: 'C1', name: 'Test package', cargoId: 'C1',
  x: 5000, y: 0, z: 1800, l: 1200, w: 1200, h: 600,
  weight: 150, cog: 0.5, friction: 0.6, supportType: 'flat', containerIndex: 0,
  ...overrides,
});

test('specified inertial pulses have the correct directions and peaks', () => {
  assert.equal(excitationAt('brake', 1).x, -0.8);
  assert.equal(excitationAt('accelerate', 1).x, 0.5);
  assert.equal(excitationAt('turn', 1).z, 0.5);
  assert.equal(excitationAt('turnLeft', 1).z, 0.5);
  assert.equal(excitationAt('turnRight', 1).z, -0.5);
  assert.deepEqual(excitationAt('settle', 1), { x: 0, y: 0, z: 0 });
  assert.deepEqual(excitationAt('brake', -0.1), { x: 0, y: 0, z: 0 });
});

test('required suite contains six distinct cases with the legacy turn hidden', () => {
  assert.deepEqual(REQUIRED_SCENARIOS, ['settle', 'brake', 'accelerate', 'turnLeft', 'turnRight', 'sea']);
  assert.equal(new Set(REQUIRED_SCENARIOS).size, 6);
  assert.ok(REQUIRED_SCENARIOS.every((key) => SCENARIOS[key] && !SCENARIOS[key].hidden));
  assert.equal(SCENARIOS.turn.hidden, true);
  assert.equal(PHYSICS_INFO.dropThresholdMm, 30);
});

test('left and right vehicle turns create opposite actual lateral displacement', async () => {
  const positions = {};
  for (const scenario of ['turnLeft', 'turnRight', 'turn']) {
    const sim = await createSimulation({ placements: [cargo({ friction: 0.1, z: 1900 })], container, scenario, recordFrames: false });
    const initial = sim.getFrame().transforms[0].position.z;
    sim.advance(1.8);
    positions[scenario] = sim.getFrame().transforms[0].position.z - initial;
    sim.dispose();
  }
  assert.ok(positions.turnLeft > 0.1, String(positions.turnLeft));
  assert.ok(positions.turnRight < -0.1, String(positions.turnRight));
  assert.ok(Math.abs(positions.turnLeft + positions.turnRight) < 0.003, JSON.stringify(positions));
  assert.ok(Math.abs(positions.turnLeft - positions.turn) < 0.00001);
});

test('threshold evaluation rejects incomplete, non-finite and dropped results', () => {
  const metric = { uid: 'A-1', displacementMm: 20, tiltDeg: 5, dropMm: 30, settlingDropMm: 30, maxSpeedMps: 1, wallContact: true };
  const result = { complete: true, metrics: [metric] };
  const evaluation = evaluateSimulationResult(result);
  assert.equal(evaluation.passed, true);
  assert.equal(evaluation.scope, 'specified-model-only');
  assert.equal(evaluation.wallCapacityVerified, false);
  assert.deepEqual(evaluation.wallContactUids, ['A-1']);
  for (const partial of [{ complete: false }, { timedOut: true }, { aborted: true }]) {
    assert.equal(evaluateSimulationResult({ ...result, ...partial }).status, 'incomplete');
  }
  for (const overrides of [{ displacementMm: 20.001 }, { tiltDeg: 5.001 }, { dropMm: 30.001 }, { settlingDropMm: 30.001 }, { tiltDeg: NaN }, { displacementMm: Infinity }]) {
    const failed = evaluateSimulationResult({ complete: true, metrics: [{ ...metric, ...overrides }] });
    assert.equal(failed.passed, false, JSON.stringify(overrides));
    assert.deepEqual(failed.failedUids, ['A-1']);
  }
  assert.equal(evaluateSimulationResult({ complete: true, metrics: [] }).passed, false);
});

test('a supported broad box is quiet under gravity alone', async () => {
  const result = await evaluateSimulation({ placements: [cargo()], container, scenario: 'settle' });
  assert.equal(result.complete, true);
  assert.ok(result.metrics[0].displacementMm < 3, JSON.stringify(result.metrics[0]));
  assert.ok(result.metrics[0].tiltDeg < 1, JSON.stringify(result.metrics[0]));
  assert.equal(result.riskCount, 0);
});

test('a broad low high-friction box completes and passes all six required actual simulations', async () => {
  for (const scenario of REQUIRED_SCENARIOS) {
    const result = await evaluateSimulation({
      placements: [cargo({ l: 1400, w: 1000, h: 400, cog: 0.4, friction: 0.9 })], container, scenario,
    });
    assert.equal(result.complete, true, scenario);
    assert.equal(result.evaluation.passed, true, `${scenario}: ${JSON.stringify(result.metrics)}`);
    assert.equal(result.evaluation.scope, 'specified-model-only');
  }
});

test('a floating box falls under gravity and is flagged as unsupported', async () => {
  const sim = await createSimulation({ placements: [cargo({ y: 500 })], container, scenario: 'settle' });
  sim.advance(1);
  const frame = sim.getFrame();
  assert.ok(frame.transforms[0].position.y < 0.31);
  assert.ok(frame.events.some((event) => event.kind === 'support'));
  sim.dispose();
});

test('a low friction box slides towards the front under braking', async () => {
  const result = await evaluateSimulation({ placements: [cargo({ friction: 0.1 })], container, scenario: 'brake' });
  assert.equal(result.complete, true);
  assert.ok(result.metrics[0].displacementMm > 100, JSON.stringify(result.metrics[0]));
  assert.ok(result.events.some((event) => event.kind === 'sliding'));
});

test('broad high friction box stays within thresholds during 0.5g acceleration', async () => {
  const result = await evaluateSimulation({ placements: [cargo({ friction: 0.9 })], container, scenario: 'accelerate' });
  assert.equal(result.complete, true);
  assert.ok(result.metrics[0].displacementMm < 20, JSON.stringify(result.metrics[0]));
  assert.ok(result.metrics[0].tiltDeg < 5, JSON.stringify(result.metrics[0]));
});

test('a narrow tall high friction box tips under side acceleration', async () => {
  const result = await evaluateSimulation({
    placements: [cargo({ l: 900, w: 300, h: 2200, friction: 0.9, cog: 0.6, z: 2200 })],
    container, scenario: 'turn',
  });
  assert.equal(result.complete, true);
  assert.ok(result.metrics[0].tiltDeg > 20, JSON.stringify(result.metrics[0]));
  assert.ok(result.events.some((event) => event.kind === 'tipping'));
});

test('different container indexes are physically isolated', async () => {
  const result = await evaluateSimulation({
    placements: [cargo(), cargo({ uid: 'C2-1', containerIndex: 1, weight: 500 })], container, scenario: 'settle',
  });
  assert.equal(result.metrics.length, 2);
  assert.ok(result.metrics.every((metric) => metric.displacementMm < 3 && metric.tiltDeg < 1));
});

test('a centered supported two-box stack settles without false sliding or tipping', async () => {
  const result = await evaluateSimulation({
    placements: [cargo(), cargo({ uid: 'C2-1', y: 600, weight: 80 })], container, scenario: 'settle',
  });
  assert.equal(result.complete, true);
  assert.ok(result.metrics.every((metric) => metric.displacementMm < 3 && metric.tiltDeg < 1), JSON.stringify(result.metrics));
  assert.equal(result.riskCount, 0);
});

test('halving the time step preserves the narrow-box tipping conclusion', async () => {
  const result = await evaluateSimulation({
    placements: [cargo({ l: 900, w: 300, h: 2200, friction: 0.9, cog: 0.6, z: 2200 })],
    container, scenario: 'turn', timestep: 1 / 240,
  });
  assert.equal(result.complete, true);
  assert.ok(result.metrics[0].tiltDeg > 20, JSON.stringify(result.metrics[0]));
});

test('reset restores the original pose and disposed simulations cannot restart', async () => {
  const sim = await createSimulation({ placements: [cargo({ y: 300 })], container, scenario: 'settle' });
  sim.advance(0.5);
  sim.reset();
  assert.equal(sim.getFrame().time, 0);
  assert.ok(Math.abs(sim.getFrame().transforms[0].position.y - 0.6005) < 0.001);
  sim.dispose();
  assert.equal(sim.state, 'disposed');
  assert.throws(() => sim.start(), /释放/);
});

test('missing mass is rejected rather than being silently invented', async () => {
  await assert.rejects(() => createSimulation({ placements: [cargo({ weight: 0 })], container }), /毛重/);
});

test('an aborted headless evaluation is explicitly incomplete', async () => {
  const aborter = new AbortController(); aborter.abort();
  const result = await evaluateSimulation({ placements: [cargo()], container, signal: aborter.signal });
  assert.equal(result.complete, false);
  assert.equal(result.aborted, true);
});

const blockingStack = () => {
  const lower=cargo({uid:'L',id:'L',l:1400,w:1200,h:300,weight:500,friction:.9});
  const upper=cargo({uid:'U',id:'U',x:lower.x,y:300,z:lower.z,l:1300,w:1100,h:250,weight:100,friction:.05});
  const top=cargo({uid:'T',id:'T',x:lower.x,y:550,z:lower.z,l:1200,w:1000,h:200,weight:60,friction:.05});
  return [lower,upper,top];
};

test('one side board connects three independently weighted boxes while unknown nail strength stays conditional',async()=>{
  const placements=blockingStack();
  const baseline=await evaluateSimulation({placements,container,scenario:'turnLeft'});
  const connected=await evaluateSimulation({placements,container,scenario:'turnLeft',blockingMode:'timber-preview'});
  assert.ok(baseline.relativeMetrics.some(m=>m.relativeDisplacementMm>100));
  assert.ok(connected.relativeMetrics.every(m=>m.relativeDisplacementMm<3&&m.relativeTiltDeg<1),JSON.stringify(connected.relativeMetrics));
  assert.equal(connected.complete,true);
  assert.equal(connected.metrics.length,3);
  assert.equal(connected.blockingMode,'timber-preview');
  assert.equal(connected.blockingCapacityVerified,false);
  assert.equal(connected.timberBlocking.strips.length,1);
  assert.equal(connected.timberConnections.length,2);
  assert.deepEqual(connected.timberConnections.map(c=>c.memberUid),['U','T']);
  assert.equal(connected.blockingSettings.connectionModel,'ideal-rigid-nailed-group');
  assert.equal(connected.evaluation.motionWithinThresholds,true);
  assert.equal(connected.evaluation.status,'conditional');
  assert.equal(connected.evaluation.passed,false);
  assert.equal(connected.evaluation.scope,'ideal-rigid-nailed-group-preview');
  assert.equal(baseline.blockingMode,'none');
  assert.equal(baseline.timberBlocking,null);
  assert.deepEqual(baseline.timberConnections,[]);
});

test('a nailed group still slides on the floor and reset rebuilds the same connections',async()=>{
  const placements=blockingStack();placements[0].friction=.05;
  const sim=await createSimulation({placements,container,scenario:'turnLeft',blockingMode:'timber-preview',recordFrames:false});
  try{
    const initial=sim.getFrame().transforms;
    sim.advance(1.8);
    const result=sim.getResult();
    assert.ok(result.metrics.every(m=>m.displacementMm>100),JSON.stringify(result.metrics));
    assert.ok(result.relativeMetrics.every(m=>m.relativeDisplacementMm<3),JSON.stringify(result.relativeMetrics));
    assert.equal(result.timberConnections.length,2);
    sim.reset();
    assert.deepEqual(sim.getFrame().transforms,initial);
    assert.equal(sim.getResult().timberConnections.length,2);
    sim.advance(1.8);
    assert.ok(sim.getResult().metrics.every(m=>m.displacementMm>100));
  }finally{sim.dispose();}
});

test('a tall narrow nailed column can tip as a group without artificial floor anchoring',async()=>{
  const placements=[0,1,2].map((n)=>cargo({uid:`N${n}`,id:`N${n}`,l:900,w:300,h:700,y:n*700,z:2200,friction:.9,weight:150}));
  const result=await evaluateSimulation({placements,container,scenario:'turnLeft',blockingMode:'timber-preview'});
  assert.equal(result.complete,true);
  assert.equal(result.timberConnections.length,2);
  assert.ok(result.metrics.every(m=>m.tiltDeg>20),JSON.stringify(result.metrics));
  assert.ok(result.relativeMetrics.every(m=>m.relativeTiltDeg<3),JSON.stringify(result.relativeMetrics));
  assert.equal(result.evaluation.status,'failed');
  assert.equal(result.evaluation.passed,false);
});

test('centred or physically blocked side boards add no hidden package joints',async()=>{
  const base=cargo({uid:'L',l:1200,w:1000,h:300,weight:300,friction:.9,x:0});
  const upper=cargo({uid:'U',l:1120,w:400,h:200,y:300,weight:80,friction:.05,x:0,z:base.z+300});
  for(const placements of [[base,upper],[{...base,x:5000},{...upper,x:5040,z:base.z+300,w:920}]]){
    const result=await evaluateSimulation({placements,container,scenario:'turnLeft',blockingMode:'timber-preview'});
    assert.equal(result.timberBlocking.strips.length,0);
    assert.deepEqual(result.timberConnections,[]);
    assert.ok(result.metrics.some(m=>m.displacementMm>100));
  }
});
