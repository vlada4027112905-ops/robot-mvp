import {World} from './src/engine.mjs';
import {Strategy as Original} from './src/strategy-original.mjs';
import {Strategy} from './src/strategy.mjs';
const n=Number(process.argv[2]||10), start=Number(process.argv[3]||1);
const opts=JSON.parse(process.argv[4]||'{}');
const sums={};
for(let seed=start;seed<start+n;seed++){
 for(const [name,C] of [['old',Original],['new',Strategy]]){
  const w=new World(seed), s=new C(opts[name]||{}); const births=new Map();let totalAge=0, immediate=0;
  const event=s.event.bind(s);s.event=req=>{const e=req.event;if(e.type==='machine_done'&&e.item.kind==='robot')births.set(e.item.id,req.t);if(e.type==='sale_result'&&e.outcome==='sold'){const age=req.t-(births.get(e.itemId)??req.t);totalAge+=age;immediate+=age===0;}return event(req)};
  const r=await w.run(s);const v={profit:r.profit,sold:r.sold,produced:r.stats.produced,refused:r.refused,age:totalAge,immediate,storage:r.stats.storageFees,invalid:r.stats.invalid,timeouts:r.stats.timeouts};
  const a=sums[name]??={}; for(const [k,x] of Object.entries(v))a[k]=(a[k]||0)+x;
  console.log(seed,name,JSON.stringify(v));
 }
}
for(const [name,a] of Object.entries(sums)){console.log(name,JSON.stringify({...Object.fromEntries(Object.entries(a).map(([k,x])=>[k,x/n])),age:a.age/a.sold,immediate:a.immediate/a.sold}));}
