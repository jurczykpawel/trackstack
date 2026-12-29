import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {uncoveredPairs,pick,type Dimensions,type Journey} from './journeys.js';
const root=new URL('.',import.meta.url);
const map=JSON.parse(readFileSync(new URL('journeys.json',root),'utf8')) as {dimensions:Dimensions;journeys:Journey[];escapes:{finding:string;journey:string;why:string}[]};
test('journey map and automated user flows remain connected',()=>{
 const byId=new Map(map.journeys.map(j=>[j.id,j]));assert.equal(byId.size,map.journeys.length);
 const combinations=new Set<string>();
 for(const row of map.journeys) {
  assert.match(row.id,/^J\d{2,}$/);assert.ok(['automated','manual','retired'].includes(row.status));assert.ok(row.end_state.trim());
  assert.deepEqual(Object.keys(row.values).sort(),Object.keys(map.dimensions).sort());
  for(const [dimension,values] of Object.entries(map.dimensions)) assert.ok(values.includes(row.values[dimension]),`${row.id}: ${dimension}`);
  const signature=JSON.stringify(Object.keys(map.dimensions).map(key=>row.values[key]));assert.ok(!combinations.has(signature));combinations.add(signature);
  if(row.status!=='automated')assert.ok(row.reason?.trim());
 }
 const source=readdirSync(root).filter(f=>f.endsWith('.spec.ts')).map(f=>readFileSync(new URL(f,root),'utf8')).join('\n');
 const tags=new Set([...source.matchAll(/@J\d{2,}/g)].map(match=>match[0].slice(1)));
 for(const row of map.journeys)if(row.status==='automated')assert.ok(tags.has(row.id),`${row.id} needs an automated flow`);
 for(const id of tags)assert.ok(byId.has(id)&&byId.get(id)?.status!=='retired',`${id} needs an active journey`);
 for(const escape of map.escapes){assert.ok(escape.finding.trim()&&escape.why.trim());assert.ok(byId.has(escape.journey)&&byId.get(escape.journey)?.status!=='retired');}
});
test('uncovered pairs exclude existing coverage and seeded selection stays reproducible',()=>{
 const dimensions={persona:['owner','visitor'],device:['desktop','mobile']};
 const rows:Journey[]=[{id:'J01',status:'automated',values:{persona:'owner',device:'desktop'},end_state:'Saved'}];
 const pool=uncoveredPairs(dimensions,rows);assert.equal(pool.length,3);
 assert.ok(!pool.some(pair=>pair.first[1]==='owner'&&pair.second[1]==='desktop'));
 assert.deepEqual(pick(pool,20261105,2),pick(pool,20261105,2));assert.equal(pool.length,3);assert.equal(pick(pool,1,20).length,3);
});
