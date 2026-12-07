import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleCargo, CONTAINERS } from '../src/model.js';
import { planCargo, assessLayout } from '../src/planner.js';
import { createSimulation, evaluateSimulation } from '../src/physics.js';

const c = CONTAINERS['40hq'];
const item = (extra = {}) => ({
  id: 'TEST', uid: 'TEST-1', cargoId: 'TEST', name: '包装',
  l: 1000, w: 400, h: 1200, x: 4000, y: 0, z: 1800,
  weight: 150, cog: 0.5, friction: 0.9, containerIndex: 0,
  stackable: false, maxTopLoad: 0, rotated: false, supportType: 'flat', ...extra,
});

test('sample inventory retains each quantity UID and its rendered geometry centre', async () => {
  const rows = sampleCargo();
  const plan = planCargo(rows, c);
  const total = rows.reduce((sum, row) => sum + row.qty, 0);
  assert.equal(plan.placements.length, total);
  assert.equal(plan.unplaced.length, 0);
  assert.equal(new Set(plan.placements.map((p) => p.uid)).size, total);
  const sim = await createSimulation({ placements: plan.placements, container: c, scenario: 'settle' });
  for (const t of sim.getFrame().transforms) {
    const p = plan.placements.find((p) => p.uid === t.uid);
    assert.ok(Math.abs(t.position.x - (p.x + p.l / 2) / 1000) < 0.000002);
    assert.ok(Math.abs(t.position.y - ((p.y + p.h / 2) / 1000 + 0.0005)) < 0.000002);
    assert.ok(Math.abs(t.position.z - (p.z + p.w / 2) / 1000) < 0.000002);
  }
  sim.dispose();
});

test('sample full-container gravity, braking and lateral runs finish with finite states', async () => {
  const plan = planCargo(sampleCargo(), c);
  const geometry = assessLayout(plan.placements, c, { scenario: 'settle' });
  assert.equal(geometry.risks.filter((r) => ['support', 'stack', 'overlap', 'bounds', 'payload'].includes(r.kind)).length, 0);
  for (const scenario of ['settle', 'brake', 'turn']) {
    const result = await evaluateSimulation({ placements: plan.placements, container: c, scenario, maxWallTimeMs: 20000 });
    assert.equal(result.complete, true);
    assert.equal(result.metrics.length, plan.placements.length);
    assert.ok(result.metrics.every((m) => [m.displacementMm, m.tiltDeg, m.dropMm, m.maxSpeedMps].every(Number.isFinite)));
    assert.ok(result.metrics.every((m) => m.tiltDeg >= 0 && m.tiltDeg <= 180.01 && m.maxSpeedMps < 20));
    if (scenario === 'settle') assert.equal(result.riskCount, 0);
  }
});

test('contact-chain compression does not masquerade as cargo sliding', async () => {
  const boxes = Array.from({ length: 12 }, (_, i) => item({
    id: `${i + 1}`, uid: `${i + 1}-1`, cargoId: `${i + 1}`,
    x: i * 650, z: 0, l: 650, w: 1200, h: 600, friction: 0.35,
  }));
  const sim = await createSimulation({ placements: boxes, container: c, scenario: 'brake', recordFrames: false });
  sim.advance(6.8);
  const result = sim.getResult();
  assert.equal(result.complete, true);
  assert.ok(result.maxDisplacementMm < 20, `Numerical chain compression ${result.maxDisplacementMm} mm`);
  const transforms = sim.getFrame().transforms;
  let maxPenetration = 0;
  for (let i = 1; i < transforms.length; i++) {
    const gap = transforms[i].position.x - transforms[i - 1].position.x;
    maxPenetration = Math.max(maxPenetration, 650 - gap * 1000);
  }
  assert.ok(maxPenetration < 2, `Numerical penetration ${maxPenetration} mm`);
  assert.ok(result.metrics.some((m) => m.wallContact));
  assert.ok(result.notes.some((n) => n.includes('柜壁承载')));
  sim.dispose();
});

test('rotating a skid package rotates the narrow support direction in both models', async () => {
  const wideContainer = { ...c, w: 5000 };
  const unrotated = item({ supportType: 'skids' });
  const rotated = item({ supportType: 'skids', rotated: true, l: 400, w: 1000 });
  const sideA = assessLayout([unrotated], wideContainer, { scenario: 'turn' });
  const sideB = assessLayout([rotated], wideContainer, { scenario: 'turn' });
  assert.ok(sideA.risks.some((r) => r.kind === 'tipping'));
  assert.ok(!sideB.risks.some((r) => r.kind === 'tipping'));
  const dynamicA = await evaluateSimulation({ placements: [unrotated], container: wideContainer, scenario: 'turn' });
  const dynamicB = await evaluateSimulation({ placements: [rotated], container: wideContainer, scenario: 'turn' });
  assert.ok(dynamicA.maxTiltDeg > 20, String(dynamicA.maxTiltDeg));
  assert.ok(dynamicB.maxTiltDeg < 5, String(dynamicB.maxTiltDeg));
});
