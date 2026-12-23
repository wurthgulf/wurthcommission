import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { handle } from '../src/api.mjs';
import { makeVerifier } from '../src/security.mjs';
// Adapter intentionally matches only libSQL APIs used by the Worker; it tests
// API behavior and actual SQLite constraints locally, not the hosted network.
function localDB(){
 const raw=new DatabaseSync(':memory:');
 raw.exec(readFileSync(new URL('../Turso_Setup.sql',import.meta.url),'utf8'));
 const db={execute:async v=>{
  const sql=typeof v==='string'?v:v.sql,args=typeof v==='string'?[]:v.args;
  const stmt=raw.prepare(sql);
  if(stmt.columns().length)return {rows:stmt.all(...args)};
  const r=stmt.run(...args);return {rows:[],rowsAffected:Number(r.changes),lastInsertRowid:r.lastInsertRowid};
 }};
 return {...db,transaction:async()=>{raw.exec('BEGIN IMMEDIATE');let open=true;return {...db,commit:async()=>{raw.exec('COMMIT');open=false},close:()=>{if(open)raw.exec('ROLLBACK')}}},close:()=>raw.close()};
}
const A='SM-AAAAAAAAAAAAAAAAAAAAAAAA',B='SM-BBBBBBBBBBBBBBBBBBBBBBBB';
const master=(id,name,unit,area='Manager A')=>({id,name,unit,area,divisionManager:'Division Manager'});
const report=(id,name,unit)=>({month:'2026-12-01',wn:id,name,sales_unit:unit,sales_target:100000,collection_target:90000,cb_target:2,mbc_target:30,lines_target:13,total_billing_days:22});
const day=(id,name,unit,d)=>({report_date:d,wn:id,name,sales_unit:unit,billing_day:5,turnover:25000,sales_target_mtd:22727,collected_amount:24000,collection_target_mtd:25000,mbc:12,cb:0,avg_lines:11,cod_advance:0});
test('fresh setup, additive master, exact period updates, user scoping, session revocation',async()=>{
 const db=localDB();
 await db.execute({sql:"INSERT INTO users(id,username,name,role,wn,verifier) VALUES('admin1','admin','Admin','admin',NULL,?)",args:[await makeVerifier('secureAdmin123')]});
 const login=await handle(db,{op:'login',payload:{login:'admin',password:'secureAdmin123'}});assert.ok(login.token);
 const req=(op,payload={},expected)=>handle(db,{op,payload,expected,session_key:login.token});
 let s=await req('load');assert.equal(s.matrix.length,112);assert.equal(s.state.users.length,1);
 const base={settings:{},master:{[A]:master(A,'Alex Doe','Unit 1'),[B]:master(B,'Alex Doe','Unit 2')}};
 const saved=await req('save',{app:base},s.version);
 s=await req('load');assert.equal(s.version,saved.version);assert.equal(Object.keys(s.state.master).length,2);
 // Re-upload existing ID with different manager data, and accidentally omit another ID,
 // both must leave original master exactly unchanged.
 await req('save',{app:{settings:{},master:{[A]:master(A,'Alex Doe','Unit 1','Changed manager')}}},s.version);
 s=await req('load');assert.equal(s.state.master[A].area,'Manager A');assert.ok(s.state.master[B]);
 // Duplicate normalized identity with a new ID must not create a duplicate or commit partial state.
 await assert.rejects(req('save',{app:{settings:{},master:{'SM-CCCCCCCCCCCCCCCCCCCCCCCC':master('SM-CCCCCCCCCCCCCCCCCCCCCCCC','  ALEX  DOE ','unit 1')}}},s.version),/already exists/);
 assert.equal((await req('load')).version,s.version);
 const targets=[report(A,'Alex Doe','Unit 1'),report(B,'Alex Doe','Unit 2')];
 const daily=[day(A,'Alex Doe','Unit 1','2026-12-01'),day(A,'Alex Doe','Unit 1','2026-12-02'),day(B,'Alex Doe','Unit 2','2026-12-02')];
 await req('save',{app:s.state,targets,daily},s.version);s=await req('load');
 assert.equal(s.targets.length,2);assert.equal(s.daily.length,3);
 assert.equal(s.daily.find(x=>x.wn===A).sales_target_mtd,22727);
 // Correction changes same-date row; quantities are not summed.
 daily[1].turnover=27000;await req('save',{app:s.state,patches:{daily:{upsert:[daily[1]],remove:[]}}},s.version);s=await req('load');
 assert.equal(s.daily.length,3);assert.equal(s.daily.find(x=>x.wn===A&&x.report_date==='2026-12-02').turnover,27000);
 // Stale revisions reject writes instead of overwriting newer records.
 await assert.rejects(req('save',{app:s.state},'1/1'),/Newer data/);
 await req('account',{action:'create',role:'sales',name:'Alex Doe',username:'alex',wn:A,password:'sales123'},s.version);
 s=await req('load');const salesUser=s.state.users.find(x=>x.username==='alex');assert.ok(salesUser);
 const salesLogin=await handle(db,{op:'remember_login',payload:{login:'alex',password:'sales123'}});
 const sc=(op,payload={},expected)=>handle(db,{op,payload,expected,session_key:salesLogin.token});
 const own=await sc('load');assert.equal(own.state.users.length,1);assert.deepEqual(Object.keys(own.state.master),[A]);
 assert.equal(own.targets.length,1);assert.equal(own.daily.length,2);assert.ok(own.daily.every(x=>x.wn===A));
 await assert.rejects(sc('save',{app:base},own.version),/Administrator access/);
 await assert.rejects(sc('login_history',{}),/Administrator access/);
 await sc('save',{goals:{goal:1},queries:[]},own.version);
 const a=await req('login_activity');assert.equal(a.rows.length,2);assert.ok(a.rows.some(x=>x.username==='alex'&&x.sessions===1));
 await req('revoke_sessions',{user_id:salesUser.id});await assert.rejects(sc('load'),/Session expired/);
 const h=await req('login_history');assert.ok(h.rows.some(x=>x.username==='alex'&&x.status==='Forced logout'));
 await req('logout');await assert.rejects(req('load'),/Session expired/);db.close();
});
