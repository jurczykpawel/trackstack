export type Dimensions = Record<string, string[]>;
export interface Journey {id:string;status:'automated'|'manual'|'retired';values:Record<string,string>;end_state:string;reason?:string;}
export interface Pair {first:[string,string];second:[string,string];}
export function uncoveredPairs(dimensions: Dimensions, journeys: Journey[]): Pair[] {
 const entries=Object.entries(dimensions);const pairs:Pair[]=[];
 for(let i=0;i<entries.length;i++) for(let j=i+1;j<entries.length;j++) {
  const [first,firstValues]=entries[i];const [second,secondValues]=entries[j];
  for(const a of firstValues) for(const b of secondValues) {
   if(!journeys.some(row=>row.status!=='retired'&&row.values[first]===a&&row.values[second]===b)) pairs.push({first:[first,a],second:[second,b]});
  }
 }
 return pairs;
}
export function pick<T>(pool: T[], seed: number, count: number): T[] {
 const remaining=[...pool];const selected:T[]=[];let state=seed>>>0||1;
 while(remaining.length&&selected.length<count) {
  state^=state<<13;state^=state>>>17;state^=state<<5;
  const index=(state>>>0)%remaining.length;selected.push(remaining.splice(index,1)[0]);
 }
 return selected;
}
