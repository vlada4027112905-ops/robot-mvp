import { World } from './src/engine.mjs';
import { Strategy as Before } from './src/strategy-before.mjs';
import { Strategy as After } from './src/strategy.mjs';
const n=Number(process.argv[2]||20), from=Number(process.argv[3]||101);
if(!Number.isSafeInteger(n)||n<1||!Number.isSafeInteger(from)) throw new Error('usage: node bench-upgrade.mjs [count] [firstSeed]');
const totals={};
for(let seed=from;seed<from+n;seed++){
  const row=[];
  for(const [name,C] of [['before',Before],['after',After]]){
    const r=await new World(seed).run(new C());
    const a=totals[name]??={profit:0,sold:0,invalid:0,timeouts:0,maxLatencyMs:0,storage:0};
    a.profit+=r.profit; a.sold+=r.sold; a.invalid+=r.stats.invalid; a.timeouts+=r.stats.timeouts; a.maxLatencyMs=Math.max(a.maxLatencyMs,r.stats.maxLatencyMs);a.storage+=r.stats.storageFees;
    row.push(r.profit.toFixed(2));
  }
  console.log(`${seed}: ${row[0]} -> ${row[1]} (${(Number(row[1])-Number(row[0])).toFixed(2)})`);
}
for(const [name,a] of Object.entries(totals)) console.log(name,JSON.stringify({...a,profit:a.profit/n,sold:a.sold/n,storage:a.storage/n}));
console.log('gain %',((totals.after.profit/totals.before.profit-1)*100).toFixed(2));
