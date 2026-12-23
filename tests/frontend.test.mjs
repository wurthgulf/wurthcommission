import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createHash,webcrypto} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const scripts=Array.from(html.matchAll(/<script(?:\s[^>]*)?>(.*?)<\/script>/gis),m=>m[1]);
test('embedded scripts match CSP and main app parses',()=>{
 for(const source of scripts)assert.ok(html.includes("'sha256-"+createHash('sha256').update(source).digest('base64')+"'"));
 new vm.Script(scripts[1]);
});
const stub={style:{},classList:{add(){},remove(){},toggle(){},contains(){return false}},dataset:{},addEventListener(){},append(){},appendChild(){},querySelector(){return stub},querySelectorAll(){return []},setAttribute(){},getAttribute(){return null}};
const doc={...stub,body:stub,head:stub,documentElement:stub,createElement(){return {...stub,style:{}}},getElementById(){return stub}};
const env={console,crypto:webcrypto,document:doc,location:{origin:'https://test.invalid',pathname:'/'},window:{addEventListener(){}},navigator:{},TextEncoder,TextDecoder,setTimeout(){},clearTimeout(){},setInterval(){},clearInterval(){},structuredClone,URL,Blob,Intl,Date,Map,Set};
const ctx=vm.createContext(env);
function run(code){return vm.runInContext(code,ctx)}
test('actual app import parsing and bonus engine: new master rows, duplicate skip, Name aliases, monthly targets, daily targets and billing days',()=>{
 run(scripts[1].replace('S=blank();restoreTab();','S=blank();'));
 const str=x=>JSON.stringify(x);
 const db=new DatabaseSync(':memory:');db.exec(readFileSync(new URL('../Turso_Setup.sql',import.meta.url),'utf8'));
 const r={plan:JSON.parse(db.prepare('SELECT plan FROM shared').get().plan),matrix:db.prepare('SELECT * FROM commission_matrix').all(),targets:[],daily:[],state:{}};
 db.close();
 const plans=JSON.parse(run(`const decoded=decodeSB(${str(r)});S.matrices=decoded.state.matrices;JSON.stringify(Object.keys(decoded.state.matrices))`));
 assert.deepEqual(plans,['2026','2027']);
 const total=run("computeAll(S.matrices['2027'],{sales:100000,stf:100,std:90000,cod:0,ctf:100,cb:2,mbc:31,lines:11}).total");
 assert.equal(total,4900); // Sales 2000, Collection 900, Customer 1000, Lines 1000.

 const master=[['Name','Sales Unit','Area Manager','Division Manager'],['Alice Doe','Metal','Manager A','Manager B'],['Alice Doe','Auto','Manager C','Manager D']];
 function parse(type,table,period=''){
  return JSON.parse(run(`pending={type:${str(type)},tables:[{name:'test',rows:${str(table)}}],ti:0,period:${str(period)},...detectFor(${str(type)},${str(table)})};JSON.stringify(buildRecords())`))
 }
 let x=parse('master',master);assert.equal(x.errors.length,0);assert.equal(x.out.length,2);
 run(`for(const r of ${str(x.out)})S.master[r.id]=r;`);
 x=parse('master',[master[0],['  ALICE   DOE ','metal','New Manager','Other Manager'],['New User','Trade','Manager A','Manager B']]);
 assert.equal(x.skipped,1);assert.equal(x.out.length,1);
 const t=[['Sales Name','Sales Unit','Monthly Sales Target','Collection','CB','MBC','Lines','Total Billing Days'],['Alice Doe','Metal','100000','90000','2','30','13','22']];
 x=parse('targets',t,'2026-12');assert.equal(x.errors.length,0);assert.equal(x.out.length,1);const id=x.out[0].id;
 run(`S.targets['2026-12']=mergeRows({},${str(x.out)},false,false)`);
 const d=[['Name','Sales Unit','No. of Billing Day','Turnover MTD','Sales Target MTD','Collection Actual','Collection Target','MBC','CB','Avg. Lines per Day'],['Alice Doe','Metal','10','50000','45454','40000','40909','21','1','12']];
 x=parse('daily',d,'2026-12-10');assert.equal(x.errors.length,0);assert.equal(x.out[0].salesMtdTarget,45454);
 run(`putDaily('2026-12-10',${str(x.out)},false);`);
 const inputs=JSON.parse(run(`JSON.stringify(inputsFrom(S.targets['2026-12'][${str(id)}],S.daily['2026-12']['2026-12-10'][${str(id)}]))`));
 assert.equal(inputs.stf,50);assert.ok(Math.abs(inputs.ctf-44.4444444444)<0.0001);
 const wd=JSON.parse(run(`JSON.stringify(workdays('2026-12','2026-12-10',${str(id)}))`));assert.equal(wd.total,22);assert.equal(wd.elapsed,10);assert.equal(wd.left,12);
 const missing=parse('targets',[t[0],['Unlisted','Metal','100000','90000','2','30','13','22']],'2026-12');assert.ok(missing.errors[0].includes('not found in Sales Master'));
 const dup=parse('targets',[t[0],t[1],t[1]],'2026-12');assert.ok(dup.errors.some(e=>e.includes('duplicate')));
});
