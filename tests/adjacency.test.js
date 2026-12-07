import test from 'node:test';
import assert from 'node:assert/strict';
import { getAdjacencyMetrics, getPackageSideContacts } from '../src/adjacency.js';

const c={l:11800,w:2300,h:2580};
const p=(uid,x,z=0,l=1000,w=1000)=>({uid,id:uid,containerIndex:0,x,y:0,z,l,w,h:1000,weight:100});

test('counts the deep wall and side walls, but not the door opening, as anchors',()=>{
  const a=p('a',0,0),contacts=getPackageSideContacts(a,[a],c);
  assert.deepEqual(contacts,{deep:true,doorward:false,left:true,right:false});
});
test('recognizes two boxes touching end-to-end and side-by-side',()=>{
  const a=p('a',0,0),b=p('b',1000,0),d=p('d',0,1000);
  assert.equal(getPackageSideContacts(a,[a,b,d],c).doorward,true);
  assert.equal(getPackageSideContacts(a,[a,b,d],c).right,true);
});
test('prefers a deep-end anchor when both longitudinal ends cannot be closed',()=>{
  const deep=p('deep',0,0),middle=p('middle',3000,0),tail=p('tail',4000,0);
  const metrics=getAdjacencyMetrics([deep,middle,tail],c);
  const row=metrics.packages.find(x=>x.uid==='middle');
  assert.equal(row.deepOpen,true);
  assert.equal(row.contacts.doorward,true);
  assert.equal(metrics.score[1],1);
});
test('vertical overlap is required for a side contact',()=>{
  const a=p('a',0,0),b={...p('b',1000,0),y:1000};
  assert.equal(getPackageSideContacts(a,[a,b],c).doorward,false);
});
