import test from 'node:test';
import assert from 'node:assert/strict';
import { improveModuleOrder } from '../src/module-order-optimizer.js';
import { deriveLoadingUnits, getHeightOrderMetrics, getLoadingOrder } from '../src/loading-order.js';
import { buildTimberBlocking } from '../src/timber.js';
import { getPackingQuality } from '../src/packing-quality.js';

const container={l:11800,w:2300,h:2580,payload:26500};
const box=(id,x,y,z,l,w,h)=>({id,uid:id,name:id,x,y,z,l,w,h,weight:100,cog:.5,friction:.3,rotatable:false,rotated:false,stackable:true,maxTopLoad:null,topLoadAssumed:true,containerIndex:0});
const end=ps=>Math.max(0,...ps.map(p=>p.x+p.l));
const clone=v=>JSON.parse(JSON.stringify(v));

function verify(before,result,c=container){
  assert.equal(result.placements.length,before.length);
  assert.deepEqual(new Set(result.placements.map(p=>p.uid)),new Set(before.map(p=>p.uid)));
  for(const p of result.placements){
    const old=before.find(q=>q.uid===p.uid);
    for(const k of ['l','w','h','weight','containerIndex','rotated'])assert.equal(p[k],old[k],`${p.uid}:${k}`);
  }
  assert.ok(end(result.placements)<=end(before)+.1,'height preference cannot consume extra doorward length');
  assert.equal(getPackingQuality(result.placements,c).issues.length,0);
  assert.equal(getLoadingOrder(result.placements,c).violations.length,0);
  assert.ok(buildTimberBlocking(result.placements,c).groups.every(g=>g.connectionPossible&&g.alignment.fullySupported));
  assert.equal(result.metrics.globalOptimum,false);
  assert.equal(result.metrics.boundedSearch,true);
}

// Regression of the two consecutive side packages crossing the opposite
// 2250 mm segment by 30 mm. Sorting that lane alone is insufficient: the next
// 930 mm-wide module also needs the adjacent equal-height segments reordered.
const twoLanes=()=>[
  box('noseA',0,0,0,1640,1640,2550),box('noseB',1640,0,0,1640,1640,2550),
  box('longA',3280,0,0,2250,1280,2550),box('wideA',5530,0,0,1380,1380,2550),
  box('longB',6910,0,0,2250,1280,2550),box('wideB',9160,0,0,1380,1380,2550),
  box('last',10540,0,0,1150,1100,2260),box('lowA',3280,0,1280,1690,930,2020),
  box('lowB',4970,0,1380,2270,710,1920),box('highA',7240,0,1280,1150,940,2550),
  box('lowC',8390,0,1380,2270,710,1880),box('highB',10660,0,1100,1130,900,2480),
  box('gapLow',0,0,1640,940,580,620),box('gapHigh',940,0,1640,770,490,2460),
];

test('joint side sequences use actual cross-segment width and retain the same occupied length',()=>{
  const before=twoLanes(),snapshot=clone(before),result=improveModuleOrder(before,container);
  verify(before,result);
  const at=id=>result.placements.find(p=>p.id===id);
  assert.ok(at('longB').x < at('last').x,'the later main module remains ahead of the door-end package');
  assert.ok(at('highA').x < at('lowA').x,'the higher side module is not left behind the shorter module');
  const beforeAdj=result.metrics.before.adjacency.score,afterAdj=result.metrics.after.adjacency.score;
  let adjacencyComparison=0;
  for(let i=0;i<beforeAdj.length;i++){if(beforeAdj[i]!==afterAdj[i]){adjacencyComparison=afterAdj[i]-beforeAdj[i];break;}}
  assert.ok(adjacencyComparison<=0,'module reordering must not worsen the four-side/deep-end adjacency objective');
  assert.ok(result.metrics.after.heightScore<=result.metrics.before.heightScore);
  assert.deepEqual(before,snapshot,'the input plan remains unchanged');
});

test('actual two-box module height participates before a shorter stack, with real board space',()=>{
  const c={...container,l:6000};
  const before=[box('lowBase',0,0,0,1500,1000,700),box('lowTop',0,700,0,1500,1000,700),
    box('highBase',1525,0,0,1500,1000,1100),box('highTop',1525,1100,0,1500,1000,1100)];
  const result=improveModuleOrder(before,c);
  verify(before,result,c);
  assert.ok(result.placements.find(p=>p.id==='highBase').x<result.placements.find(p=>p.id==='lowBase').x);
  assert.equal(deriveLoadingUnits(result.placements).length,2);
  assert.equal(buildTimberBlocking(result.placements,c).strips.length,2);
});

const threeLanes=()=>[
  ['a0',0,0,0,2580,930,1200],['a1',460,1200,0,2120,960,670],['a2',660,1870,0,1920,830,680],
  ['nose',0,0,960,2740,930,2020],['short0',2605,0,0,1720,880,910],['short1',2605,910,0,1730,840,1070],
  ['side0',2740,0,880,1720,880,910],['side1',2740,910,880,1720,880,910],
  ['high0',4360,0,0,1360,730,1080],['high1',4360,1080,0,1360,730,1080],
  ['middle',4485,0,730,2270,710,1920],['tail',5745,0,0,2270,710,1880],
  ['right0',4485,0,1440,2250,700,1010],['right1',4485,1010,1440,1960,680,880],
].map(args=>box(...args));

test('three-track fallback swaps whole stacks and only shifts the required neighboring width',()=>{
  const before=threeLanes(),result=improveModuleOrder(before,container);
  verify(before,result);
  const at=id=>result.placements.find(p=>p.id===id);
  assert.equal(at('high0').x,at('a0').x+at('a0').l);assert.equal(at('high1').x,at('high0').x);
  assert.equal(at('short0').x,at('high0').x+at('high0').l);assert.equal(at('short1').x,at('short0').x);
  assert.equal(at('middle').z,880);
  assert.equal(at('right0').z,1590);assert.equal(at('right1').z,1590);
  assert.ok(end(result.placements)<8015,'unused 25 mm gaps close when real boards can fit alongside');
  assert.ok(getHeightOrderMetrics(result.placements,container).score<getHeightOrderMetrics(before,container).score);
});

test('equally high modules move unavoidable floor pockets toward the door without growing the loaded length',()=>{
  const before=[box('narrow',0,0,0,1000,900,2200),box('wide',1000,0,0,1000,1600,2200)];
  const result=improveModuleOrder(before,container);
  verify(before,result);
  assert.equal(result.placements.find(p=>p.id==='wide').x,0);
  assert.equal(result.placements.find(p=>p.id==='narrow').x,1000);
  assert.equal(result.metrics.after.occupiedLengthMm,result.metrics.before.occupiedLengthMm);
  assert.ok(result.metrics.after.floorNoseMomentMm3<result.metrics.before.floorNoseMomentMm3);
  assert.equal(getPackingQuality(result.placements,container).containers[0].floorInteriorVoidAreaMm2,
    getPackingQuality(before,container).containers[0].floorInteriorVoidAreaMm2,'the unavoidable empty area is relocated, not claimed to vanish');
});

test('renaming inventory and reversing its input does not drive the geometric improvement',()=>{
  const before=twoLanes(),a=improveModuleOrder(before,container);
  const renamed=before.map((p,i)=>({...p,uid:`different-${100+i}`,id:`renamed-${i}`})).reverse();
  const b=improveModuleOrder(renamed,container);
  const geometry=rows=>rows.map(p=>({name:p.name,x:p.x,y:p.y,z:p.z,l:p.l,w:p.w,h:p.h})).sort((a,b)=>a.name.localeCompare(b.name));
  assert.deepEqual(geometry(a.placements),geometry(b.placements));
  assert.ok(a.metrics.candidates<=64);
  const exhausted=improveModuleOrder(before,container,{maxCandidatesPerContainer:0});
  assert.deepEqual(exhausted.placements,before,'an exhausted budget preserves the complete original candidate');
});
