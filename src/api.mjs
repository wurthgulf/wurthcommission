import { clean,masterKey,randomHex,digest,makeVerifier,verifyPassword,validPassword } from './security.mjs';
const err=(message,status=400)=>{throw Object.assign(new Error(message),{status})};
const requireAdmin=u=>{if(u.role!=='admin')err('Administrator access required',403)};
const obj=x=>x&&typeof x==='object'&&!Array.isArray(x);
const parse=(x,fallback={})=>x?JSON.parse(x):fallback;
const iso=t=>t==null?null:new Date(Number(t)).toISOString();
const month=s=>typeof s==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const date=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const dubaiToday=()=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Dubai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(v=>[v.type,v.value]));return p.year+'-'+p.month+'-'+p.day};
const employeeId=x=>typeof x==='string'&&/^SM-[0-9A-F]{24}$/.test(x);
const username=x=>typeof x==='string'&&!employeeId(x.toUpperCase())&&/^[a-z0-9][a-z0-9._+-]{0,127}$/.test(x)&&!['constructor','prototype','__proto__'].includes(x);
const q=(db,sql,args=[])=>db.execute({sql,args});
const rows=async(db,sql,args=[])=>Array.from((await q(db,sql,args)).rows,r=>({...r}));
const first=async(...args)=>(await rows(...args))[0];
function exactVersion(a,other){return Number(a.rev)+'/'+Number(other)}
const isMgr=u=>u?.role==='area_manager'||u?.role==='division_manager';
const ensureManagers=tx=>q(tx,`CREATE TABLE IF NOT EXISTS manager_access(
 id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, name TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('area_manager','division_manager')), division TEXT NOT NULL, area TEXT NOT NULL,
 active INTEGER NOT NULL DEFAULT 1,verifier TEXT NOT NULL, failures INTEGER NOT NULL DEFAULT 0,
 blocked_until INTEGER NOT NULL DEFAULT 0,session_hash TEXT UNIQUE,expires INTEGER,last_login INTEGER,
 CHECK(division<>'' AND ((role='area_manager' AND area<>'') OR (role='division_manager' AND area='')))
)`);
async function managerEdit(tx,u,p,a,expected,starter){
 requireAdmin(u);await ensureLogins(tx);
 if(expected!==exactVersion(a,a.inbox_rev))err('Refresh the directory first.',409);
 const prior=p.id?await first(tx,'SELECT * FROM manager_access WHERE id=?',[p.id]):null;
 if(p.id&&!prior)err('Manager account not found');
 const name=clean(p.name),login=clean(p.username).toLowerCase(),division=p.division,area=p.role==='area_manager'?p.area:'';
 if(!isMgr(p)||!name||name.length>160||!username(login)||/^wn\d+$|^sm-/i.test(login))err('Choose a valid role, name and username. Use a distinct username, without WN or SM identifiers.');
 if(typeof division!=='string'||typeof area!=='string'||!clean(division)||(p.role==='area_manager'&&!clean(area)))err('Select a reporting group.');
 if(!await first(tx,'SELECT 1 FROM sales_master WHERE division_manager=? AND (?=\'\' OR area_manager=?)',[division,area,area])&&(!prior||p.active!==false||prior.division!==division||prior.area!==area))err('Group not found in Sales Master.');
 const id=prior?.id||crypto.randomUUID();
 if(await first(tx,'SELECT 1 FROM users WHERE username=? UNION ALL SELECT 1 FROM employee_logins WHERE employee_no=? UNION ALL SELECT 1 FROM manager_access WHERE username=? AND id<>?',[login,login,login,id]))err('Username already in use.');
 let verifier=prior?.verifier;
 if(!prior||p.password){
  if(!validPassword(p.password,8)||p.password===starter)err('Use an individual temporary password of at least 8 characters, up to 72 bytes.');
  verifier='initial:'+await makeVerifier(p.password);
 }
 await q(tx,`INSERT INTO manager_access(id,name,username,role,division,area,active,verifier) VALUES(?,?,?,?,?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET name=excluded.name,username=excluded.username,role=excluded.role,division=excluded.division,area=excluded.area,active=excluded.active,verifier=excluded.verifier,session_hash=NULL,expires=NULL,failures=0,blocked_until=0`,[id,name,login,p.role,division,area,Number(p.active!==false),verifier]);
 await q(tx,'UPDATE shared SET rev=rev+1 WHERE singleton=1');
 return {ok:true};
}
const notesOn=app=>app.settings?.consultantLayout?.recommend===true&&app.settings.consultantLayout.recOptions?.inbox===true;
const ensureNotes=tx=>q(tx,`CREATE TABLE IF NOT EXISTS manager_notes(
 author TEXT NOT NULL, wn TEXT NOT NULL, period TEXT NOT NULL, sender TEXT NOT NULL,body TEXT NOT NULL,sent INTEGER NOT NULL, PRIMARY KEY(author,wn,period))`);
async function managerData(tx,u,allowNotes){
 const scoped=" WHERE division_manager=?"+(u.role==='area_manager'?' AND area_manager=?':'');
 const args=u.role==='area_manager'?[u.division,u.area]:[u.division];
 const staff=await rows(tx,'SELECT id,name,sales_unit AS unit,area_manager AS area FROM sales_master'+scoped+' ORDER BY name',args);
 const filter=' WHERE wn IN (SELECT id FROM sales_master'+scoped+')';
 const targets=await rows(tx,'SELECT month,wn,sales_target,collection_target,cb_target,mbc_target,lines_target,total_billing_days FROM monthly_targets'+filter,args);
 const daily=await rows(tx,`SELECT report_date,wn,billing_day,turnover,sales_target_mtd,collected_amount,collection_target_mtd,mbc,cb,avg_lines,cod_advance FROM
 (SELECT *,row_number() OVER(PARTITION BY wn,substr(report_date,1,7) ORDER BY report_date DESC) AS rn FROM daily_figures ${filter}) WHERE rn=1`,args);
 const {id,name,role,area,division}=u;
 return {manager:true,uid:id,state:{users:[{id,name,role,area,division,active:true}],settings:{},managerData:{staff,targets,daily,allowNotes}}};
}
async function managerRequest(tx,u,op,p,starter){
 if(firstLogin(u)&&!['logout','change_password'].includes(op))err('Change your temporary password before opening the dashboard.',403);
 if(op==='load'||op==='manager_note'){
  const cfg=parse((await first(tx,'SELECT app FROM shared WHERE singleton=1')).app);
  const allowed=cfg.office?.[u.role]!==false&&(notesOn(cfg)||cfg.office?.library?.some(x=>x.layout?.recOptions?.inbox));
  if(op==='load'){const snapshot=await managerData(tx,u,allowed);snapshot.state.office={iq12:{rules:cfg.office?.iq12?.rules,[u.role]:cfg.office?.iq12?.[u.role]}};snapshot.state.managerData.coachEnabled=!!policy7(cfg.office||{},u.role).enabled;return snapshot}
  if(!allowed)err('Manager messages are disabled.',403);
  const body=typeof p.body==='string'?p.body.trim():'';
  if(!month(p.period)||!body||body.length>500||typeof p.wn!=='string')err('Check month, recipient and message length.');
  const r=await first(tx,'SELECT area_manager,division_manager FROM sales_master WHERE id=?',[p.wn]);
  if(!r||r.division_manager!==u.division||(u.role==='area_manager'&&r.area_manager!==u.area))err('Outside your reporting group.',403);
  if(!effective(cfg,p.wn,r.division_manager).recOptions?.inbox)err('Inbox disabled.',403);
  await ensureNotes(tx);
  await q(tx,`INSERT INTO manager_notes(author,wn,period,sender,body,sent) VALUES(?,?,?,?,?,?) ON CONFLICT(author,wn,period) DO UPDATE SET sender=excluded.sender,body=excluded.body,sent=excluded.sent`,[u.id,p.wn,p.period,u.name,body,Date.now()]);
  return {ok:true};
 }
 if(op==='manager_history'){
  if(!month(p.month))err('Invalid reporting month.');
  const [y,m]=p.month.split('-').map(Number);
  const firstDay=new Date(Date.UTC(y,m-2,1)).toISOString().slice(0,10),end=new Date(Date.UTC(y,m,1)).toISOString().slice(0,10);
  const limited=u.role==='area_manager';
  const args=[firstDay,end,u.division,...(limited?[u.area]:[])];
  const records=await rows(tx,`SELECT d.report_date,d.wn,d.billing_day,d.turnover,d.collected_amount,d.cod_advance,d.mbc,d.cb FROM daily_figures d JOIN sales_master s ON s.id=d.wn WHERE d.report_date>=? AND d.report_date<? AND s.division_manager=? ${limited?'AND s.area_manager=?':''} ORDER BY d.report_date`,args);
  return {rows:records};
 }
 if(op==='heartbeat'||op==='ping')return {ok:true};
 if(op==='logout'){await q(tx,'UPDATE manager_access SET session_hash=NULL,expires=NULL WHERE id=?',[u.id]);return {ok:true}}
 if(op==='change_password'){
  if(u.blocked_until>Date.now())return {error:'Wait 15 minutes and retry.'};
  if(!validPassword(p.new_password,8)||p.new_password===p.current_password||p.new_password===starter)return {error:'Choose a different password of at least 8 characters.'};
  if(!await verify6(p.current_password,stored(u))){
   await q(tx,'UPDATE manager_access SET session_hash=NULL,expires=NULL WHERE id=?',[u.id]);return {error:'Incorrect password. Sign in again.'};
  }
  await q(tx,'UPDATE manager_access SET verifier=?,session_hash=NULL,expires=NULL WHERE id=?',[await makeVerifier(p.new_password),u.id]);return {ok:true};
 }
 err('Manager access is read-only.',403);
}

async function ensureLogins(tx){
 await ensureManagers(tx);
 await q(tx,'CREATE TABLE IF NOT EXISTS admin_report_links (person TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, master TEXT UNIQUE NOT NULL REFERENCES sales_master(id))');
 await q(tx,'CREATE TABLE IF NOT EXISTS employee_logins (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, employee_no TEXT UNIQUE NOT NULL COLLATE NOCASE)');
}
const firstLogin=u=>u?.verifier?.startsWith('initial:')===true;
const stored=u=>firstLogin(u)?u.verifier.slice(8):u.verifier;
function publicUser(r){return {id:r.id,username:r.username,name:r.name,role:r.role,mustChange:!!r.initial_login,pendingPassword:!!r.pending,reservedMaster:r.parked||'',empId:r.wn||'',employeeNo:r.employee_no||'',active:!!r.active,team:r.team,division:r.division,plan:r.plan_group,joined:r.joined,left:r.left_on}}
function masterRow(r){return {id:r.id,name:r.name,unit:r.sales_unit,area:r.area_manager,divisionManager:r.division_manager}}
const one=(o,k)=>o&&Object.hasOwn(o,k)?{[k]:o[k]}:{};
const mine=(a,key,id,common=false)=>(Array.isArray(a)?a:[]).filter(x=>x?.[key]===id||(common&&!x?.[key]));
function scopeApp(a,id){
 const result={settings:{...a.settings,leaderboard:false,budget:0},queries:mine(a.queries,'emp',id),kudos:mine(a.kudos,'emp',id),events:mine(a.events,'id',id,true),assignments:mine(a.assignments,'id',id),closed:{},adjust:{},customers:{},recovery:{},campaigns:[]};
 for(const [k,v] of Object.entries(a.adjust||{}))result.adjust[k]=mine(v,'emp',id);
 for(const [k,v] of Object.entries(a.customers||{}))result.customers[k]={t:v.t,by:one(v.by,id)};
 for(const [k,v] of Object.entries(a.recovery||{}))result.recovery[k]={date:v.date,rows:mine(v.rows,'id',id)};
 for(const [k,v] of Object.entries(a.closed||{}))result.closed[k]={date:v.date,t:v.t,legacy:v.legacy,matrix:v.matrix,plans:v.plans,records:one(v.records,id),ids:v.ids?.includes(id)?[id]:[],calendar:{weekend:v.calendar?.weekend,events:mine(v.calendar?.events,'id',id,true)}};
 for(const v of a.campaigns||[])if(v.ids?.includes(id))result.campaigns.push({...v,ids:[id],budget:0,targets:one(v.targets,id),values:one(v.values,id),final:Array.isArray(v.final)?mine(v.final,'id',id):null});
 return result;
}
async function getUser(db,session){
 if(typeof session!=='string'||!/^[a-f0-9]{64}$/.test(session))err('Session expired',401);
 const token=await digest(session),u=await first(db,'SELECT u.*, s.digest, s.expires, s.seen_at FROM sessions s JOIN users u ON u.id=s.person WHERE s.digest=? AND s.expires>? AND u.active=1',[token,Date.now()]);
 if(!u){
  await ensureManagers(db);
  const m=await first(db,'SELECT * FROM manager_access WHERE session_hash=? AND expires>? AND active=1',[token,Date.now()]);
  if(!m)err('Session expired',401);return m;
 }
 return u;
}
async function revoke(tx,id,reason,token=null){
 const where=token?'person=? AND digest=?':'person=?',args=token?[id,token]:[id];
 const now=Date.now();await q(tx,`UPDATE login_history SET ended=?,reason=? WHERE id IN (SELECT history_id FROM sessions WHERE ${where} AND expires>?) AND ended IS NULL`,[now,reason,...args,now]);
 const r=await q(tx,'DELETE FROM sessions WHERE '+where,args);return r.rowsAffected;
}
const DENIED={error:'Login failed. Check your username or employee ID and password. After five failures wait 15 minutes.'};
async function login(db,op,p,ip,env){
 const ident=clean(p.login).toLowerCase(),pw=p.password,now=Date.now();
 if(employeeId(ident.toUpperCase())||!ident||ident.length>128||typeof pw!=='string'||pw.length>72)return DENIED;
 // Per-IP+identifier throttling also covers unknown users. Never store raw IP.
 const key=await digest(ip+'|'+ident);
 const tx=await db.transaction('write');
 try{
  const ipState=await first(tx,'SELECT * FROM login_throttle WHERE key=?',[key]);
  if(ipState?.until_at>now){await tx.commit();return DENIED;}
  await ensureLogins(tx);
  const us=await rows(tx,'SELECT u.*,e.employee_no FROM users u LEFT JOIN employee_logins e ON e.user_id=u.id WHERE u.username=? COLLATE NOCASE OR e.employee_no=? COLLATE NOCASE',[ident,ident]);
  const manager=await first(tx,'SELECT * FROM manager_access WHERE username=?',[ident]);if(manager)us.push(manager);
  const u=us.length===1?us[0]:null;
  const authenticated=u&&u.active&&!(u.blocked_until>now)&&!(u.left_on&&u.left_on<=dubaiToday())&&await verify6(pw,stored(u));
  if(authenticated&&u.role==='admin'&&env.ADMIN_TOTP_KEYS&&!p.otp){await tx.commit();return {requiresCode:true}}
  if(!authenticated||!await factor(tx,u,p.otp,env)){
   const n=(Number(ipState?.failures||0)+1)%5;
   await q(tx,'INSERT INTO login_throttle(key,failures,until_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET failures=excluded.failures,until_at=excluded.until_at',[key,n,n===0?now+900000:0]);
   if(u&&u.blocked_until<=now){const f=(Number(u.failures)+1)%5;await q(tx,'UPDATE '+(isMgr(u)?'manager_access':'users')+' SET failures=?,blocked_until=? WHERE id=?',[f,f===0?now+900000:0,u.id]);}
   await tx.commit();return DENIED;
  }
  await q(tx,'DELETE FROM sessions WHERE expires<=?',[now]);
  await q(tx,'DELETE FROM login_throttle WHERE key=?',[key]);
  if(isMgr(u)){
   const token=randomHex(32),mustChange=firstLogin(u);
   await q(tx,'UPDATE manager_access SET session_hash=?,expires=?,last_login=?,failures=0,blocked_until=0 WHERE id=?',[await digest(token),now+(mustChange?600000:3600000),now,u.id]);
   await tx.commit();return {token,mustChange,manager:true,remembered:false};
  }
  await q(tx,'UPDATE users SET failures=0,blocked_until=0 WHERE id=?',[u.id]);
  const mustChange=firstLogin(u),remembered=!mustChange&&op==='remember_login',expires=now+(mustChange?600000:remembered?30*86400000:3600000),token=randomHex(32);
  const h=await q(tx,'INSERT INTO login_history(person,name,username,wn,started,expires,device,remembered) VALUES(?,?,?,?,?,?,?,?)',[u.id,u.name,u.username,u.employee_no||null,now,expires,clean(p.device).slice(0,150)||'Unknown device',Number(remembered)]);
  await q(tx,'INSERT INTO sessions(digest,person,expires,seen_at,history_id) VALUES(?,?,?,?,?)',[await digest(token),u.id,expires,now,Number(h.lastInsertRowid)]);
  if(u.role==='admin'&&env.ADMIN_TOTP_KEYS){
   await q(tx,'CREATE TABLE IF NOT EXISTS mfa_sessions(token TEXT PRIMARY KEY,stamp TEXT)');
   await q(tx,'DELETE FROM mfa_sessions WHERE token NOT IN (SELECT digest FROM sessions)');
   await q(tx,'INSERT INTO mfa_sessions VALUES(?,?)',[await digest(token),await digest(env.ADMIN_TOTP_KEYS)])
  }
  await tx.commit();return {token,remembered,mustChange};
 }finally{tx.close()}
}
const targetCols=['month','wn','name','sales_unit','sales_target','collection_target','cb_target','mbc_target','lines_target','total_billing_days'];
const dailyCols=['report_date','wn','name','sales_unit','billing_day','turnover','sales_target_mtd','collected_amount','collection_target_mtd','mbc','cb','avg_lines','cod_advance','stf_pct','collection_tf_pct','fallback_sales','fallback_collection'];
const matrixCols=['plan_year','plan_group','module','row_from','row_rule','column_from','column_rule','value_type','value'];
const allowedModules=new Set(['Sales','Sales Special','Collection','Collection COD','Customer','Customer Gate','Customer Min Spend','Lines','Lines Gate']);
function checkReport(row,kind,master){
 if(!obj(row)||!master.has(row.wn))err('Report row has an unknown Sales Master employee ID.');
 if(kind==='targets'){if(!date(row.month)||!row.month.endsWith('-01'))err('Invalid target month');}
 else if(!date(row.report_date)||row.report_date>dubaiToday())err('Invalid report date');
 const m=master.get(row.wn);row.name=m.name;row.sales_unit=m.sales_unit;
 const cols=kind==='targets'?targetCols:dailyCols;
 for(const c of cols.slice(4))if(row[c]!=null&&(typeof row[c]!=='number'||!Number.isFinite(row[c])))err('Invalid numeric field: '+c);
 for(const c of ['cb','mbc','cb_target','mbc_target','billing_day','total_billing_days'])if(row[c]!=null&&!Number.isInteger(row[c]))err(c+' must be a whole number');
 for(const c of ['sales_target','collection_target','mbc_target','lines_target','sales_target_mtd','collection_target_mtd','mbc','avg_lines','billing_day','total_billing_days'])if(row[c]!=null&&row[c]<0)err('Negative '+c);
 if(row.billing_day>31||row.total_billing_days>31||row.total_billing_days===0)err('Invalid billing day count');
}
function checkMatrix(r){
 if(!obj(r)||!Number.isInteger(r.plan_year)||r.plan_year<2000||r.plan_year>2200||typeof r.plan_group!=='string'||r.plan_group.includes('|')||!allowedModules.has(r.module)||!['Fixed','Percent','Number'].includes(r.value_type)||!Number.isFinite(r.value)||r.value<0)err('Invalid bonus rule');
 for(const [n,k] of [['row_from','row_rule'],['column_from','column_rule']])if(r[n]==null?r[k]!=null:(!Number.isFinite(r[n])||!['>','>='].includes(r[k])))err('Invalid bonus threshold');
}
async function replaceTable(tx,table,cols,data){
 if(!Array.isArray(data)||data.length>250000)err('Invalid or oversized '+table+' snapshot');
 await q(tx,'DELETE FROM '+table);
 // JSON expansion avoids one network request per report row.
 for(let i=0;i<data.length;i+=500){
  const args=JSON.stringify(data.slice(i,i+500));
  await q(tx,`INSERT INTO ${table}(${cols.join(',')}) SELECT ${cols.map(c=>"json_extract(value,'$."+c+"')").join(',')} FROM json_each(?)`,[args]);
 }
}
async function patchReports(tx,kind,patch,masters){
 if(!obj(patch)||!Array.isArray(patch.upsert)||!Array.isArray(patch.remove)||patch.upsert.length+patch.remove.length>250000)err('Invalid or oversized report patch');
 const cols=kind==='targets'?targetCols:dailyCols,table=kind==='targets'?'monthly_targets':'daily_figures',period=cols[0];
 const seen=new Set();
 for(const r of patch.upsert){checkReport(r,kind,masters);const key=r[period]+'|'+r.wn;if(seen.has(key))err('Duplicate report key');seen.add(key);}
 for(const r of patch.remove){if(!obj(r)||!date(r[period])||!employeeId(r.wn))err('Invalid report removal');if(seen.has(r[period]+'|'+r.wn))err('Conflicting report patch');}
 for(let i=0;i<patch.remove.length;i+=500)await q(tx,`DELETE FROM ${table} WHERE (${period},wn) IN (SELECT json_extract(value,'$.${period}'),json_extract(value,'$.wn') FROM json_each(?))`,[JSON.stringify(patch.remove.slice(i,i+500))]);
 for(let i=0;i<patch.upsert.length;i+=500)await q(tx,`INSERT INTO ${table}(${cols.join(',')}) SELECT ${cols.map(c=>"json_extract(value,'$."+c+"')").join(',')} FROM json_each(?) WHERE true ON CONFLICT(${period},wn) DO UPDATE SET ${cols.slice(2).map(c=>c+'=excluded.'+c).join(',')}`,[JSON.stringify(patch.upsert.slice(i,i+500))]);
}
async function load(tx,u,a){
 const admin=u.role==='admin',p=admin?null:await first(tx,'SELECT * FROM personal WHERE user_id=? AND wn=?',[u.id,u.wn]);
 const shared=parse(a.app),state=admin?shared:{...scopeApp(shared,u.wn),...parse(p?.payload)};
 const suffix=admin?'':' WHERE wn=?',args=admin?[]:[u.wn];
 // Never include hashes, tokens, other consultants' records or master information for a sales login.
 await ensureLogins(tx);
 const office=shared.office||{};
 if(admin){
 await q(tx,`CREATE VIEW IF NOT EXISTS employee_directory AS
 SELECT e.employee_no AS employee_id, u.name, s.sales_unit, u.username,u.role,u.active
 FROM users u LEFT JOIN employee_logins e ON e.user_id=u.id
 LEFT JOIN sales_master s ON s.id=u.wn`);
 await queue6(tx);
 await q(tx,"UPDATE users SET active=0 WHERE left_on<>'' AND left_on<=? AND active=1",[dubaiToday()]);
 state.ops6={activity:await rows(tx,'SELECT u.id,max(h.started) AS last,r.requested FROM users u LEFT JOIN login_history h ON u.id=h.person LEFT JOIN reset_queue r ON r.person=u.id GROUP BY u.id'),copies:await first(tx,"SELECT name FROM sqlite_master WHERE name='report_snapshots'")?await rows(tx,'SELECT * FROM report_snapshots ORDER BY created DESC'):[]};
 }else{
 const div=(await first(tx,'SELECT division_manager FROM sales_master WHERE id=?',[u.wn]))?.division_manager;
 state.settings.consultantLayout=effective(shared,u.wn,div);
 state.office={iq12:{rules:office.iq12?.rules,[u.role]:office.iq12?.[u.role]},ai:!!policy7(office,u.role).enabled,collectionAI:policy7(office,u.role).features.includes("collection"),notice:office.notice,amber:office.amber,green:office.green,race:office.race};
 }
 if(!admin&&notesOn(state)){
  await ensureNotes(tx);
  state.managerNotes=await rows(tx,'SELECT wn,period,sender,body,sent FROM manager_notes WHERE wn=? ORDER BY sent DESC',[u.wn]);
 }
 if(admin)state.managers=await rows(tx,"SELECT id,username,name,role,area,division,active,last_login,substr(verifier,1,8)='initial:' AS pending FROM manager_access ORDER BY name");
 state.users=(await rows(tx,'SELECT id,(verifier=\'pending\') AS pending,(substr(verifier,1,8)=\'initial:\') AS initial_login,(SELECT master FROM admin_report_links WHERE person=users.id) AS parked,(SELECT employee_no FROM employee_logins WHERE user_id=users.id) AS employee_no,username,name,role,wn,active,team,division,plan_group,joined,left_on FROM users'+(admin?'':' WHERE id=?')+' ORDER BY username',admin?[]:[u.id])).map(publicUser);
 const master=await rows(tx,'SELECT id,name,sales_unit,area_manager,division_manager FROM sales_master'+(admin?'':' WHERE id=?'),args);
 state.master=Object.fromEntries(master.map(r=>[r.id,masterRow(r)]));
 return {version:exactVersion(a,admin?a.inbox_rev:p?.rev||0),uid:u.id,plan:parse(a.plan),state,
  matrix:await rows(tx,'SELECT '+matrixCols.join(',')+' FROM commission_matrix'),targets:await rows(tx,'SELECT '+targetCols.join(',')+' FROM monthly_targets'+suffix,args),daily:await rows(tx,'SELECT '+dailyCols.join(',')+' FROM daily_figures'+suffix,args)};
}
async function provision(tx,masters,ids,starter,b,secrets){
 if(!Array.isArray(ids))err('Invalid Sales Master list');
 await ensureLogins(tx);
 const current=await rows(tx,'SELECT username,wn FROM users'),taken=new Set(current.map(x=>x.username.toLowerCase())),linked=new Set(current.map(x=>x.wn));
 for(const e of await rows(tx,'SELECT employee_no FROM employee_logins UNION ALL SELECT username FROM manager_access'))taken.add(e.employee_no.toLowerCase());
 for(const e of await rows(tx,'SELECT master FROM admin_report_links'))linked.add(e.master);
 const fresh=[];
 for(const key of new Set(ids)){
  const m=masters.get(key);if(!m)err('Unknown Sales Master row');
  if(linked.has(key))continue;
  let base=m.name.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'.').replace(/^\.+|\.+$/g,'').slice(0,65);
  const parts=base.split('.');
  if(b.naming==='first.last'&&parts.length>1)base=parts[0]+'.'+parts.at(-1);
  if(b.naming==='f.last'&&parts.length>1)base=parts[0][0]+'.'+parts.at(-1);
  if(!username(base)||/^wn[0-9]+$/.test(base))base='consultant';
  let login=base,n=2;while(taken.has(login))login=base+'.'+n++;
  taken.add(login);fresh.push({id:crypto.randomUUID(),login,name:m.name,wn:key,team:m.area_manager,division:m.division_manager});
 }
 if(b.unique){
 for(const f of fresh){const pw=randomHex(16);secrets.push([f.login,pw]);f.hash='initial:invite:'+await digest(pw)}
 }
 const initial=starter&&!b.unique?'initial:'+await makeVerifier(starter):'pending';
 const waiting=starter&&!b.unique?await q(tx,"UPDATE users SET active=1,verifier=?,failures=0,blocked_until=0 WHERE role='sales' AND active=0 AND verifier='pending' AND wn IN (SELECT value FROM json_each(?))",[initial,JSON.stringify(ids)]):null;
 for(let j=0;j<fresh.length;j+=250)await q(tx,`INSERT INTO users(id,username,name,role,wn,active,verifier,team,division)
 SELECT json_extract(value,'$.id'),json_extract(value,'$.login'),json_extract(value,'$.name'),'sales',json_extract(value,'$.wn'),?,coalesce(json_extract(value,'$.hash'),?),json_extract(value,'$.team'),json_extract(value,'$.division') FROM json_each(?)`,[Number(!!starter||!!b.unique),initial,JSON.stringify(fresh.slice(j,j+250))]);
 return fresh.length+Number(waiting?.rowsAffected||0);
}
async function addMasters(tx,input){
 if(!obj(input))err('Invalid Sales Master');
 const existing=await rows(tx,'SELECT id,identity_key FROM sales_master'),byId=new Map(existing.map(r=>[r.id,r.identity_key])),byKey=new Map(existing.map(r=>[r.identity_key,r.id])),fresh=[];
 for(const [id,r] of Object.entries(input)){
  if(!employeeId(id)||r.id!==id||!['name','unit','area','divisionManager'].every(k=>typeof r[k]==='string'&&clean(r[k])&&clean(r[k]).length<=160))err('Invalid Sales Master record');
  const key=masterKey(r.name,r.unit);
  if(byId.has(id)){if(byId.get(id)!==key)err('Existing employee identity cannot change.');continue;}
  if(byKey.has(key))err('A master record already exists. Refresh and retry.',409);
  fresh.push({id,key,name:clean(r.name),unit:clean(r.unit),area:clean(r.area),division:clean(r.divisionManager)});byId.set(id,key);byKey.set(key,id);
 }
 for(let i=0;i<fresh.length;i+=500)await q(tx,`INSERT INTO sales_master(id,identity_key,name,sales_unit,area_manager,division_manager)
 SELECT json_extract(value,'$.id'),json_extract(value,'$.key'),json_extract(value,'$.name'),json_extract(value,'$.unit'),json_extract(value,'$.area'),json_extract(value,'$.division') FROM json_each(?)`,[JSON.stringify(fresh.slice(i,i+500))]);
}
async function fillEmployeeNumbers(tx,masters,updates){
 if(!Array.isArray(updates))err('Invalid WN assignments.');
 if(!updates.length)return 0;
 await ensureLogins(tx);
 const byKey=new Map([...masters.values()].map(m=>[m.identity_key,m.id]));
 const accounts=await rows(tx,'SELECT u.id,u.wn,u.username,u.role,e.employee_no FROM users u LEFT JOIN employee_logins e ON e.user_id=u.id');
 const linked=new Map(accounts.filter(u=>u.wn).map(u=>[u.wn,u])),owners=new Map(),added=new Map();
 for(const u of accounts){
  owners.set(u.username.toUpperCase(),u.id);
  if(u.employee_no)owners.set(u.employee_no.toUpperCase(),u.id)
 }
 for(const m of await rows(tx,'SELECT username FROM manager_access'))owners.set(m.username.toUpperCase(),null);
 for(const entry of updates){
  if(!obj(entry)||typeof entry.number!=='string'||!clean(entry.name)||!clean(entry.unit))err('Incomplete WN assignment.');
  const number=clean(entry.number).toUpperCase(),id=byKey.get(masterKey(entry.name,entry.unit)),u=linked.get(id);
  if(!/^WN[0-9]{8}$/.test(number))err('WN must have exactly eight digits.');
  if(!u||u.role!=='sales')err('No matching consultant login. Check Name and Sales Unit.');
  if(owners.has(number)&&owners.get(number)!==u.id)err('WN belongs to another account.');
  if(/^WN[0-9]{8}$/i.test(u.username)&&u.username.toUpperCase()!==number)err('Username is a different WN. Check Users.');
  const previous=u.employee_no||added.get(u.id);
  if(previous&&previous.toUpperCase()!==number)err('Existing or conflicting WN. Check Users.');
  if(!previous){added.set(u.id,number);owners.set(number,u.id)}
 }
 const pairs=[...added];
 for(let i=0;i<pairs.length;i+=400)await q(tx,"INSERT INTO employee_logins(user_id,employee_no) SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?)",[JSON.stringify(pairs.slice(i,i+400))]);
 return added.size
}
async function save(tx,u,a,expected,p,starter){
 const admin=u.role==='admin',old=admin?null:await first(tx,'SELECT rev,payload FROM personal WHERE user_id=? AND wn=?',[u.id,u.wn]),personalRev=Number(old?.rev||0);
 if(expected!==exactVersion(a,admin?a.inbox_rev:personalRev))err('Newer data exists. Refresh and repeat the last change.',409);
 if(!obj(p))err('Invalid save');
 if(admin){
  if(!obj(p.app)||!obj(p.app.settings))err('Missing settings');
  const app={...p.app};delete app.ops6;
  if(!app.office)app.office=parse(a.app).office||{};
  if(p.matrix||p.targets||p.daily||p.patches)await snapshot(tx,u,a.rev);
  const secrets=[];await addMasters(tx,app.master||{});delete app.master;delete app.managers;delete app.users;delete app.targets;delete app.daily;delete app.matrices;
  const masters=new Map((await rows(tx,'SELECT * FROM sales_master')).map(r=>[r.id,r]));
  const created=p.provision?await provision(tx,masters,p.provision,starter,app.office,secrets):0;
  const wnAdded=await fillEmployeeNumbers(tx,masters,p.wnUpdates??[]);
  if(p.matrix!==undefined){if(!Array.isArray(p.matrix)||!p.matrix.length)err('Keep at least one matrix');p.matrix.forEach(checkMatrix);await replaceTable(tx,'commission_matrix',matrixCols,p.matrix);}
  if(p.targets!==undefined){if(!Array.isArray(p.targets))err('Invalid monthly target snapshot');p.targets.forEach(r=>checkReport(r,'targets',masters));await replaceTable(tx,'monthly_targets',targetCols,p.targets);}
  if(p.daily!==undefined){if(!Array.isArray(p.daily))err('Invalid daily snapshot');p.daily.forEach(r=>checkReport(r,'daily',masters));await replaceTable(tx,'daily_figures',dailyCols,p.daily);}
  if(p.patches!==undefined){
   if(!obj(p.patches)||Object.keys(p.patches).some(k=>!['targets','daily'].includes(k)))err('Invalid report patches');
   for(const [kind,patch] of Object.entries(p.patches)){if(p[kind]!==undefined)err('Do not mix snapshots and patches');await patchReports(tx,kind,patch,masters);}
  }
  // Keep all master rows on server; no client can remove or rewrite an existing master by omitting it.
  await q(tx,'UPDATE shared SET app=?, rev=rev+1 WHERE singleton=1',[JSON.stringify(app)]);
  return {created,...(p.wnUpdates?{wnAdded}:{}),...(p.matrix||p.targets||p.daily||p.patches?{copies:await rows(tx,'SELECT * FROM report_snapshots ORDER BY created DESC')}:{}),...(secrets.length?{secrets}:{}),temporary:!!starter||!!app.office.unique,version:exactVersion({rev:Number(a.rev)+1},a.inbox_rev)};
 }
 if(['app','matrix','targets','daily','master','users','matrices','patches','wnUpdates','provision'].some(k=>Object.hasOwn(p,k)))err('Administrator access required',403);
 const personal={};for(const k of ['goals','goalNames','todo','notes','called','commit','seen'])if(obj(p[k]))personal[k]=p[k];
 if(JSON.stringify(personal).length>180000)err('Personal data limit exceeded');
 await q(tx,'INSERT INTO personal(user_id,wn,rev,payload) VALUES(?,?,?,?) ON CONFLICT(user_id,wn) DO UPDATE SET rev=excluded.rev,payload=excluded.payload',[u.id,u.wn,personalRev+1,JSON.stringify(personal)]);
 const app=parse(a.app),before=JSON.stringify(app);app.queries??=[];
 for(const x of Array.isArray(p.queries)?p.queries:[]){
  if(app.queries.some(q=>q.id===x.id))continue;
  if(!/^q_[a-z0-9]{16}$/.test(x.id)||!month(x.ym)||app.queries.length>=500)err('Invalid question or inbox full');
  app.queries.push({id:x.id,emp:u.wn,by:u.username,ym:x.ym,snap:String(x.snap||'').slice(0,10),msg:String(x.msg||'').slice(0,600),field:String(x.field||'').slice(0,80),t:Date.now(),status:'open',reply:''});
 }
 for(const [m,v] of Object.entries(app.recovery||{})){
  if(app.closed?.[m]||!p.recovery?.[m])continue;
  for(const r of v.rows||[])if(r.id===u.wn){const status=p.recovery[m].rows?.find(x=>x.code===r.code&&x.id===u.wn)?.status;if(['To contact','Called','Follow up','Visit planned','Promised'].includes(status))r.status=status;}
 }
 if(JSON.stringify(app)!==before)await q(tx,'UPDATE shared SET app=?, inbox_rev=inbox_rev+1 WHERE singleton=1',[JSON.stringify(app)]);
 return {version:exactVersion(a,personalRev+1)};
}
async function account(tx,u,a,expected,p){
 requireAdmin(u);if(expected!==exactVersion(a,a.inbox_rev))err('Newer data is available. Refresh.',409);
 await ensureLogins(tx);
 const bulk=p.action==='bulk_create';
 const action=bulk?'create':p.action,allowed=['create','edit','assign','reset','activate','deactivate'];if(!allowed.includes(action))err('Invalid user action');
 let target=action==='create'?null:await first(tx,'SELECT * FROM users WHERE id=?',[p.id]);
 if(action!=='create'&&!target)err('User does not exist');if(target?.id===u.id&&!['edit','reset'].includes(action))err('Cannot change your own access');
 let login=clean(p.username).toLowerCase(),name=clean(p.name),wn=clean(p.wn).toUpperCase(),kind=target?.role||p.role,verifier;
 let id=action==='create'?crypto.randomUUID():target.id,claim=null;
 if(target?.verifier==='pending'&&['activate','assign'].includes(action))err('Set a password first.');
 const nextRole=action==='edit'?(p.role||kind):kind;
 if(!['sales','admin'].includes(nextRole))err('Unknown role');
 const changing=nextRole!==kind;
 if(changing&&nextRole==='admin'&&(firstLogin(target)||target.verifier==='pending'))err('Set a private password before promotion.');
 if(changing&&target.id===u.id)err('You cannot change your own role.');
 if(changing&&nextRole==='admin'&&p.confirmAdmin!==true)err('Confirm administrator access.');
 const parked=async key=>first(tx,'SELECT person FROM admin_report_links WHERE master=?',[key]);
 const supplied=Object.hasOwn(p,'employeeNo')&&['create','edit'].includes(action);
 const number=supplied?String(p.employeeNo??'').trim().toUpperCase():'';
 if(number&&!/^WN[0-9]{8}$/.test(number))err('Use WN followed by exactly eight digits.');
 if(action==='edit'&&number&&login===target.username){
  const prior=await first(tx,'SELECT employee_no FROM employee_logins WHERE user_id=?',[id]);
  if(login===prior?.employee_no?.toLowerCase()||login===target.wn?.toLowerCase())login=number.toLowerCase();
 }
 if(['create','edit','assign'].includes(action)&&await first(tx,'SELECT id FROM manager_access WHERE username=?',[login]))err('Username already in use.');
 if(number&&/^wn[0-9]{8}$/.test(login)&&login!==number.toLowerCase())err('A WN used as username must match the employee WN.');
 if(bulk){
  if(kind!=='sales'||!name||!clean(p.unit))err('Name and Sales Unit are required.');
  const match=await first(tx,'SELECT id FROM sales_master WHERE identity_key=?',[masterKey(name,p.unit)]);
  if(!match)err('Name and Sales Unit not found in Sales Master.');
  wn=match.id;
  claim=await first(tx,"SELECT id,username FROM users WHERE wn=? AND role='sales' AND verifier='pending' AND active=0",[wn]);
  if(claim){id=claim.id;if(!login&&!number)login=claim.username;}
 }
 if(number){
  if(kind!=='sales'||! /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(number)||employeeId(number.toUpperCase())||!username(number.toLowerCase()))err('Invalid WN Number');
  if(await first(tx,'SELECT id FROM users WHERE id<>? AND (username=? COLLATE NOCASE OR wn=? COLLATE NOCASE)',[id,number,number]))err('WN Number already in use');
 }
 if(action==='create'&&!login&&number)login=number.toLowerCase();
 if(['create','edit'].includes(action)&&await first(tx,'SELECT user_id FROM employee_logins WHERE user_id<>? AND (employee_no=? OR employee_no=?)',[id,login,number]))err('Username or WN Number already in use');
 if(['create','assign','reset'].includes(action)||(action==='edit'&&clean(p.username).toLowerCase()!==target.username)){if(!validPassword(p.password))err('Use a valid password of at least 6 characters.');verifier=await makeVerifier(p.password);}
 if(['create','assign'].includes(action)){
  if(kind==='sales'){
   if(!employeeId(wn)||!await first(tx,'SELECT id FROM sales_master WHERE id=?',[wn]))err('Choose the Employee ID from Sales Master.');
  }else if(kind!=='admin'||wn||action==='assign')err('Administrators have no employee ID.');
 }
 if(action==='create'||action==='edit'){
  if(action==='create'&&!login)err('Enter a username when WN is blank.');
  if(!username(login)||!name||name.length>160)err('Check username and full name.');
 }
 const collision=async(login,wn,ignore)=>await first(tx,'SELECT id FROM users WHERE id<>? AND (username=? COLLATE NOCASE OR wn=? COLLATE NOCASE OR (? IS NOT NULL AND username=? COLLATE NOCASE) OR wn=? COLLATE NOCASE)',[ignore||'',login,wn,wn,wn,login]);
 if(action==='create'){
  if(wn&&await parked(wn))err('Already linked to an administrator.');
  if(await collision(login,wn||null,claim?.id))err('Username or employee ID already in use');
  if(claim)await q(tx,'UPDATE users SET username=?,verifier=?,active=1,failures=0,blocked_until=0 WHERE id=?',[login,verifier,id]);
  else await q(tx,'INSERT INTO users(id,username,name,role,wn,verifier) VALUES(?,?,?,?,?,?)',[id,login,name,kind,wn||null,verifier]);
 }else if(action==='edit'){
  if(await collision(login,target.wn,target.id))err('Username or employee ID already in use');
  if((p.joined&&!date(p.joined))||(p.left&&!date(p.left))||(p.joined&&p.left&&p.left<p.joined))err('Invalid employment dates');
  await q(tx,'UPDATE users SET username=?,name=?,team=?,division=?,plan_group=?,joined=?,left_on=?,verifier=coalesce(?,verifier),failures=CASE WHEN ? IS NULL THEN failures ELSE 0 END,blocked_until=CASE WHEN ? IS NULL THEN blocked_until ELSE 0 END WHERE id=?',[login,name,clean(p.team),clean(p.division),clean(p.plan),p.joined||'',p.left||'',verifier||null,verifier||null,verifier||null,target.id]);
  if(changing){
   if(nextRole==='admin'){
    await q(tx,'INSERT INTO admin_report_links(person,master) VALUES(?,?)',[id,target.wn]);
    await q(tx,"UPDATE users SET role='admin',wn=NULL WHERE id=?",[id]);
   }else{
    const prior=await first(tx,'SELECT master FROM admin_report_links WHERE person=?',[id]);
    const key=prior?.master||clean(p.reportLink).toUpperCase();
    if(!employeeId(key)||!await first(tx,'SELECT id FROM sales_master WHERE id=?',[key])||await collision(login,key,id)||(!prior&&await parked(key)))err('Select an available Sales Master record.');
    await q(tx,"UPDATE users SET role='sales',wn=? WHERE id=?",[key,id]);
    await q(tx,'DELETE FROM admin_report_links WHERE person=?',[id]);
   }
  }
  if(verifier||changing)await revoke(tx,target.id,'Profile changed');
 }else if(action==='assign'){
  if(await parked(wn))err('Already linked to an administrator.');
  if(wn===target.wn)err('Employee ID is already assigned.');
  login=target.username===target.wn?.toLowerCase()?wn.toLowerCase():target.username;
  if(await collision(login,wn,target.id))err('Employee ID or username already used');
  await q(tx,'UPDATE users SET wn=?,username=?,verifier=?,failures=0,blocked_until=0 WHERE id=?',[wn,login,verifier,target.id]);await revoke(tx,target.id,'Profile changed');
 }else if(action==='reset'){
  await q(tx,'UPDATE users SET verifier=?,failures=0,blocked_until=0 WHERE id=?',[verifier,target.id]);await revoke(tx,target.id,'Password reset');
 }else{
  await q(tx,'UPDATE users SET active=? WHERE id=?',[Number(action==='activate'),target.id]);if(action==='deactivate')await revoke(tx,target.id,'Deactivated');
 }
 if(target?.verifier==='pending'&&verifier)await q(tx,'UPDATE users SET active=1 WHERE id=?',[id]);
 if(supplied&&kind==='sales'){
  const prior=await first(tx,'SELECT employee_no FROM employee_logins WHERE user_id=?',[id]);
  if(prior&&!number){
   if(login===prior.employee_no.toLowerCase())err('Choose a username before removing the WN.');
   await q(tx,'DELETE FROM employee_logins WHERE user_id=?',[id]);await revoke(tx,id,'WN removed');
  }
  if(number&&number!==prior?.employee_no){
   await q(tx,'INSERT INTO employee_logins(user_id,employee_no) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET employee_no=excluded.employee_no',[id,number]);
   if(action==='edit')await revoke(tx,id,'WN updated');
  }
 }
 await q(tx,'UPDATE shared SET rev=rev+1 WHERE singleton=1');return {ok:true,signout:target?.id===u.id&&!!verifier};
}
async function activity(tx,u){
 await ensureLogins(tx);
 requireAdmin(u);const now=Date.now();
 const r=await rows(tx,`SELECT u.id,u.name,u.username,(SELECT employee_no FROM employee_logins WHERE user_id=u.id) AS wn,u.active,
 (SELECT MAX(started) FROM login_history h WHERE h.person=u.id) AS lastLogin,
 (SELECT COUNT(*) FROM sessions s WHERE s.person=u.id AND s.expires>?) AS sessions,
 (SELECT COUNT(*) FROM sessions s JOIN login_history h ON s.history_id=h.id WHERE s.person=u.id AND s.expires>? AND h.remembered=1) AS remembered,
 (SELECT MAX(seen_at) FROM sessions s WHERE s.person=u.id AND s.expires>?) AS lastSeen FROM users u ORDER BY username`,[now,now,now]);
 return {asof:iso(now),rows:r.map(x=>({...x,active:!!x.active,lastLogin:iso(x.lastLogin),recent:Number(x.lastSeen||0)>=now-90000}))};
}
async function history(tx,u,p){
 requireAdmin(u);const now=Date.now(),asof=Math.min(now,Number.isFinite(Date.parse(p.asof))?Date.parse(p.asof):now),args=[asof],conditions=['started<=?'];
 if(p.before){const n=Number(p.before);if(!Number.isSafeInteger(n))err('Invalid cursor');conditions.push('id<?');args.push(n);}
 if(p.person){conditions.push('person=?');args.push(String(p.person));}
 if(p.from){if(!date(p.from))err('Invalid from date');conditions.push('started>=?');args.push(Date.parse(p.from+'T00:00:00+04:00'));}
 if(p.to){if(!date(p.to))err('Invalid to date');conditions.push('started<?');args.push(Date.parse(p.to+'T00:00:00+04:00')+86400000);}
 if(p.state==='open'||p.state==='ended'){conditions.push(p.state==='open'?'MIN(COALESCE(ended,expires),expires)>?':'MIN(COALESCE(ended,expires),expires)<=?');args.push(asof);}
 const r=await rows(tx,'SELECT * FROM login_history WHERE '+conditions.join(' AND ')+' ORDER BY id DESC LIMIT 201',args);
 return {asof:iso(asof),rows:r.map(h=>{const ended=h.ended!=null&&h.ended<=asof,expired=h.expires<=asof,end=ended?Math.min(h.ended,h.expires):expired?h.expires:null;return {id:String(h.id),name:h.name,username:h.username,wn:/^WN[0-9]{8}$/.test(h.wn)?h.wn:null,start:iso(h.started),end:iso(end),device:h.device,remembered:!!h.remembered,status:ended?h.reason:expired?'Expired':'Signed in',seconds:Math.max(0,Math.floor(((end??asof)-h.started)/1000))}})};
}
export async function handle(db,body,ip='unknown',starter='',env={}){
 if(!obj(body)||typeof body.op!=='string')err('Invalid request');
 const {op,expected,session_key}=body,p=body.payload??{};if(!obj(p))err('Invalid payload');
 if(op==='forgot'){
 await queue6(db);
 await q(db,"INSERT OR IGNORE INTO reset_queue SELECT id,? FROM users WHERE username=? COLLATE NOCASE AND role='sales' AND active=1",[Date.now(),clean(p.login).slice(0,128)]);
 return {ok:true}
 }
 if(op==='login'||op==='remember_login')return login(db,op,p,ip,env);
 const tx=await db.transaction('write');
 try{
  const u=await getUser(tx,session_key);
  if(u.left_on&&u.left_on<=dubaiToday())err('Employment ended',401);
  if(u.role==='admin'&&env.ADMIN_TOTP_KEYS){
   if(!await first(tx,"SELECT name FROM sqlite_master WHERE name='mfa_sessions'")||!await first(tx,'SELECT token FROM mfa_sessions WHERE token=? AND stamp=?',[u.digest,await digest(env.ADMIN_TOTP_KEYS)]))err('Sign in with your authenticator',401)
  }
  if(isMgr(u)&&op==='coach'){
   if(firstLogin(u))err('Change your temporary password first.',403);
   const cfg=await first(tx,'SELECT app FROM shared WHERE singleton=1');
   return await coach(db,tx,u,p,cfg,env)
  }
  if(isMgr(u)){const result=await managerRequest(tx,u,op,p,starter);await tx.commit();return result}
  const a=await first(tx,'SELECT * FROM shared WHERE singleton=1');if(!a)err('Run Turso_Setup.sql first',503);
  if(firstLogin(u)&&!['change_password','logout'].includes(op))err('Change your temporary password before opening the portal.',403);
  let r;
  if(['heartbeat','load','login_activity'].includes(op)&&Number(u.seen_at)<Date.now()-15000)await q(tx,'UPDATE sessions SET seen_at=? WHERE digest=?',[Date.now(),u.digest]);
  if(op==='coach')return await coach(db,tx,u,p,a,env);
  if(op==='directory'){await queue6(tx);r=await directory(tx,u,p,a,expected)}
  else if(op==='load')r=await load(tx,u,a);
  else if(op==='save')r=await save(tx,u,a,expected,p,starter);
  else if(op==='manager_account')r=await managerEdit(tx,u,p,a,expected,starter);
  else if(op==='account'){
   if(starter&&p.password===starter)err('Use a private password for manual account changes.');
   r=await account(tx,u,a,expected,p);
  }
  else if(op==='heartbeat'||op==='ping')r={ok:true};
  else if(op==='logout'){await revoke(tx,u.id,'Signed out',u.digest);r={ok:true};}
  else if(op==='login_activity')r=await activity(tx,u);
  else if(op==='login_history')r=await history(tx,u,p);
  else if(op==='revoke_sessions'){requireAdmin(u);const n=await revoke(tx,String(p.user_id),'Forced logout');r={ok:true,removed:n,self:p.user_id===u.id};}
  else if(op==='change_password'){
   if(u.blocked_until>Date.now())r={error:'Too many attempts. Wait 15 minutes.'};
   else if(!validPassword(p.new_password)||p.new_password===starter||p.new_password===p.current_password)r={error:'Choose a different valid password (at least 6 characters).'};
   else if(!await verify6(p.current_password,stored(u))){
    const f=(Number(u.failures)+1)%5;await q(tx,'UPDATE users SET failures=?,blocked_until=? WHERE id=?',[f,f===0?Date.now()+900000:0,u.id]);r={error:'Current password is incorrect.'};
   }else{await q(tx,'UPDATE users SET verifier=?,failures=0,blocked_until=0 WHERE id=?',[await makeVerifier(p.new_password),u.id]);await revoke(tx,u.id,'Password changed');r={ok:true};}
  }else err('Unsupported action');
  await tx.commit();return r;
 }finally{tx.close()}
}

export async function codeAt(key,n){
 const bytes=[];let bits=0,v=0;
 for(const c of key){v=v*32+'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c);bits+=5;if(bits>=8){bits-=8;bytes.push(v>>bits);v&=(1<<bits)-1}}
 const k=await crypto.subtle.importKey('raw',new Uint8Array(bytes),{name:'HMAC',hash:'SHA-1'},false,['sign']);
 const msg=new DataView(new ArrayBuffer(8));msg.setUint32(4,n);
 const h=new DataView(await crypto.subtle.sign('HMAC',k,msg)),o=h.getUint8(19)&15;
 return String((h.getUint32(o)&0x7fffffff)%1000000).padStart(6,'0')
}
async function factor(tx,u,code,env){
 if(u.role!=='admin'||!env.ADMIN_TOTP_KEYS)return true;
 const key=JSON.parse(env.ADMIN_TOTP_KEYS)[u.id];
 if(!/^[A-Z2-7]{32}$/.test(key||'')||!/^\d{6}$/.test(code||''))return false;
 const now=Math.floor(Date.now()/30000);
 for(const n of [now,now-1,now+1])if(await codeAt(key,n)===code){
 await q(tx,'CREATE TABLE IF NOT EXISTS otp_used(person TEXT PRIMARY KEY,tick INTEGER)');
 return !!(await q(tx,'INSERT INTO otp_used VALUES(?,?) ON CONFLICT(person) DO UPDATE SET tick=excluded.tick WHERE tick<excluded.tick',[u.id,n])).rowsAffected
 }
 return false
}
function effective(app,id,division){
 const b=app.office||{},match=b.people?.[id]||b.groups?.[division],layout=structuredClone(b.library?.find(x=>x.name===match)?.layout||app.settings?.consultantLayout||{});
 if(layout.recOptions&&b.schedule&&(!b.approved||!date(b.release)||dubaiToday()<b.release))layout.recOptions.commission=false;
 return layout
}
const topics7={
 daily:'Give a prioritized daily action plan across KPIs with three measurable next steps.',
 sales:'Suggest sales improvement actions and how to close the sales pace gap.',
 collection:'Give three courteous invoice collection actions. Avoid assumptions about individual debts.',
 customers:'Suggest ways to improve buying customers (MBC) and customer balance (CB).',
 lines:'Coach on increasing average order lines per day through relevant product combinations.',
 risk:'Explain month-end sales and collection risk using the linear forecast, with recovery actions.',
 support:'Suggest supportive coaching for the flagged pace gaps. Never judge people or suggest employment decisions.',
 draft:'Draft only a short encouraging message to this consultant with a concrete priority, under 400 characters. No greeting name.',
 team:'Explain team performance against billing pace and prioritize two actions.',
 compare:'Compare the supplied groups using their numbered aliases. Explain differences in pace and coverage.',
 summary:'Write a brief management summary with progress, risks and next steps.',
 chat:'Answer the user question using only the supplied performance data.'};
function policy7(b,role){
 const c=b.coach7||{},rules=c.roles?.[role]||{},manager=['area_manager','division_manager'].includes(role);
 const enabled=!!b.ai&&(role!=='sales'||b.salesAI!==false)&&(rules.enabled??!manager);
 const features=Object.keys(topics7).filter(k=>!(role==='sales'&&['support','draft','team','compare','summary'].includes(k))&&!(role==='area_manager'&&k==='compare')&&rules[k]!==false);
 const limit=Number(rules.limit);
 return {enabled,features,limit:Number.isInteger(limit)&&limit>=1&&limit<=100?limit:10,provider:'router',fallback:true}
}
function model7(nv,b,env){
 const model=String(nv?(env.NVIDIA_MODEL||'qwen/qwen4-35b-a3b'):env.OPENROUTER_MODEL||'').trim().replace(/^["']|["']$/g,'').trim();
 const key=String(nv?env.NVIDIA_API_KEY||'':env.OPENROUTER_API_KEY||'').trim().replace(/^Bearer\s+/i,'');
 return {model,key}
}
async function provider7(nv,b,env,prompt,probe){
 const {key,model}=model7(nv,b,env),name=nv?'NVIDIA NIM':'OpenRouter';
 if(!model||!key||/\s|:.*\/\//.test(model))err(name+' needs a key and the exact chat model ID.',503);
 try{
 const res=await fetch(nv?'https://integrate.api.nvidia.com/v1/chat/completions':'https://openrouter.ai/api/v1/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.timeout(nv?12000:10000),headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model,...(nv&&model==='qwen/qwen4-35b-a3b'?{chat_template_kwargs:{enable_thinking:false}}:{}),max_tokens:probe?320:520,messages:[{role:'user',content:prompt}]})});
 if(!res.ok)err(name+' HTTP '+res.status+'. '+(res.status===404?'Model or route unavailable. Check the model ID in Cloudflare.':res.status===429?'Provider rate limit reached.':'Check provider access, model and credits.'),502);
 const response=await res.json(),advice=response.choices?.[0]?.message?.content;
 if(typeof advice!=='string'||!advice.trim())err(name+' returned no text. Try another chat model.',502);
 return {text:advice.trim().slice(0,5000),cost:response.usage?.cost}
 }catch(e){if(e.status===502)throw e;err(name+' timed out or returned an unreadable response.',502)}
}
async function facts7(tx,u,p,feature){
 const scope=u.role==='sales'?' AND s.id=?':isMgr(u)?' AND s.division_manager=?'+(u.role==='area_manager'?' AND s.area_manager=?':''):'';
 const args=u.role==='sales'?[u.wn]:isMgr(u)?[u.division,...(u.role==='area_manager'?[u.area]:[])]:[];
 const data=await rows(tx,`WITH reports AS (
 SELECT d.wn,max(d.report_date) AS last_day FROM daily_figures d JOIN sales_master s ON s.id=d.wn
 WHERE d.report_date BETWEEN ? AND ? AND d.report_date<=? ${scope} GROUP BY d.wn
 ), stats AS (SELECT max(last_day) AS latest,count(*) AS reporting FROM reports)
 SELECT s.id,s.name,s.sales_unit,s.area_manager,s.division_manager,d.report_date,d.billing_day,d.turnover,d.collected_amount,d.cod_advance,d.mbc,d.cb,d.avg_lines,t.total_billing_days,t.sales_target,t.collection_target,t.mbc_target,t.cb_target,t.lines_target,stats.reporting
 FROM stats JOIN reports r ON r.last_day=stats.latest JOIN daily_figures d ON d.wn=r.wn AND d.report_date=r.last_day
 JOIN sales_master s ON s.id=r.wn LEFT JOIN monthly_targets t ON t.wn=r.wn AND t.month=? ORDER BY s.id`,[p.month+'-01',p.month+'-31',dubaiToday(),...args,p.month+'-01']);
 if(!data.length)err('No daily reports in your scope for this month. Check the reporting month and upload date.',422);
 if(p.wn&&!data.some(x=>x.id===p.wn))err('No report on the latest date for this selection in your assigned scope.',403);
 if(feature==='draft'&&!p.wn)err('Choose one consultant for the draft.');
 const asOf=data[0]?.report_date;
 const latest=data.filter(x=>x.report_date===asOf&&(!p.wn||x.id===p.wn));
 const matched=latest.filter(x=>x.billing_day>0&&x.total_billing_days>=x.billing_day);
 if(!matched.length)err('No matched reports on the latest date. Check the month, monthly targets, billing days and daily upload.',422);
 const round=n=>Math.round(n*10)/10;
 function metric(group,val,goal,rate=false){
 let total=0,actual=0,expected=0,forecast=0,count=0;
 for(const x of group){
 if(!(x[goal]>0)||!Number.isFinite(x[val]))continue;
 const a=x[val]+(val==='collected_amount'?Number(x.cod_advance||0):0),f=rate?1:x.billing_day/x.total_billing_days;
 actual+=a;total+=x[goal];expected+=x[goal]*f;forecast+=a/f;count++;
 }
 return count?{achievedPct:round(100*actual/total),pacePct:round(100*actual/expected),projectedPct:round(100*forecast/total),count}:null
 }
 function roll(g){
 const left=g.map(x=>x.total_billing_days-x.billing_day);
 const c=metric(g,'collected_amount','collection_target');
 const vals={percentCollected:c?Math.round(c.achievedPct):null,billingDaysRemaining:Math.min(...left)===Math.max(...left)?left[0]:[Math.min(...left),Math.max(...left)],percentTimeElapsed:Math.round(100*g.reduce((s,x)=>s+x.billing_day/x.total_billing_days,0)/g.length)};
 if(feature==='collection')return vals;
 return {...vals,staff:g.length,sales:metric(g,'turnover','sales_target'),collection:c,MBC:metric(g,'mbc','mbc_target'),CB:metric(g,'cb','cb_target'),lines:metric(g,'avg_lines','lines_target',true)}
 }
 const facts=roll(matched),legend=[];
 if(feature==='collection'&&facts.percentCollected===null)err('Check positive collection targets and actuals.',422);
 if(feature==='support'){
 const gaps=matched.map(x=>({x,v:roll([x])})).filter(({v})=>[v.sales,v.collection].some(z=>z&&z.pacePct<100));
 facts.belowPace=gaps.length;
 facts.examples=gaps.slice(0,12).map(({x,v},i)=>{const alias='SC'+(i+1);legend.push(alias+' · '+x.name+' / '+x.sales_unit);return {alias,...v}})
 }
 if(feature==='compare'){
 const grouped=new Map();
 for(const x of matched){const k=u.role==='admin'?x.division_manager:x.area_manager;if(!grouped.has(k))grouped.set(k,[]);grouped.get(k).push(x)}
 if(grouped.size<2)err('At least two reporting groups with matched data are needed.',422);
 facts.groups=Array.from(grouped,([k,g],i)=>{const alias='Group '+(i+1);legend.push(alias+' · '+(k||'Unassigned'));return {alias,...roll(g)}})
 }
 return {asOf,facts,legend,coverage:matched.length+' of '+latest.length+' latest rows matched · '+data[0].reporting+' reporting this month'}
}
async function notify8(db,source,detail){
 try{
 await q(db,'CREATE TABLE IF NOT EXISTS ai_events (key TEXT PRIMARY KEY,stamp INTEGER,source TEXT,detail TEXT,hits INTEGER)');
 const key=dubaiToday()+'|'+source+'|'+detail;
 await q(db,'INSERT INTO ai_events VALUES(?,?,?,?,1) ON CONFLICT(key) DO UPDATE SET stamp=excluded.stamp,hits=hits+1',[key,Date.now(),source,detail]);
 await q(db,'DELETE FROM ai_events WHERE stamp<?',[Date.now()-30*86400000]);
 }catch{}
}
async function coach(db,tx,u,p,a,env){
 const app=parse(a.app),b=app.office||{},cfg=policy7(b,u.role);
 if(p.track)return commitments12(tx,u,p,b);if(p.test||p.catalog||p.alerts||p.metrics)requireAdmin(u);
 if(p.metrics){
 const day=dubaiToday(),exists=await first(tx,"SELECT name FROM sqlite_master WHERE name='ai_usage12'");
 if(exists)await q(tx,"DELETE FROM ai_usage12 WHERE day<date(?,'-29 days')",[day]);
 const stats=exists?await rows(tx,'SELECT * FROM ai_usage12 ORDER BY day DESC,n DESC'):[];
 await tx.commit();return {stats,day}
 }
 if(p.alerts){
 const exists=await first(tx,"SELECT name FROM sqlite_master WHERE name='ai_events'");
 const alerts=exists?await rows(tx,'SELECT stamp,source,detail,hits FROM ai_events ORDER BY stamp DESC LIMIT 60'):[];
 await tx.commit();return {alerts}
 }
 if(p.test||p.catalog)err('Manual provider selection is disabled.',403);
 if(p.info){await tx.commit();return cfg}
 const auto=p.auto===true;if(auto&&(b.iq12?.[u.role]?.brief===false||b.iq12?.[u.role]?.background===false)){await tx.commit();return {}}
 const feature=auto?['collection','daily','summary','team','sales','risk','customers','lines'].find(k=>cfg.features.includes(k)):p.feature??'collection';
 if(!cfg.enabled||!cfg.features.includes(feature)){
 if(auto){await tx.commit();return {}}
 err('Coaching unavailable for this role or topic.',403)
 }
 if(!month(p.month)||app.closed?.[p.month]){await tx.commit();return {}}
 if(feature==='chat'&&(!clean(p.question)||clean(p.question).length>700))err('Enter a question of up to 700 characters.');
 let r,cacheKey;
 const day=dubaiToday(),now=Date.now();
 try{
 r=await facts7(tx,u,auto?{month:p.month}:p,feature);
 const reusable=b.iq12?.[u.role]?.cache!==false&&(auto||!['chat','draft'].includes(feature));
 if(reusable){
 cacheKey=await digest(JSON.stringify(['brief11',auto,u.id,u.role,u.wn,u.area,u.division,auto?'':p.wn||'',p.month,feature,!!p.ar,r.asOf,r.facts,r.legend,day]));
 await q(tx,'CREATE TABLE IF NOT EXISTS ai_brief (key TEXT PRIMARY KEY,expires INTEGER,advice TEXT)');
 const hit=await first(tx,'SELECT advice FROM ai_brief WHERE key=? AND expires>?',[cacheKey,now]);
 if(hit){await tx.commit();if(hit.advice)await metric12(db,day,'Cache',feature,0,0,0);return hit.advice?{advice:hit.advice,asOf:r.asOf,coverage:r.coverage,legend:r.legend,cached:true}:{}}
 await q(tx,'DELETE FROM ai_brief WHERE expires<=?',[now]);
 }
 await q(tx,'CREATE TABLE IF NOT EXISTS coach_limit(person TEXT PRIMARY KEY,day TEXT,n INTEGER)');
 const row=await first(tx,'SELECT day,n FROM coach_limit WHERE person=?',[u.id]),n=row?.day===day?Number(row.n):0;
 if(n>=cfg.limit){await tx.commit();await notify8(db,'Usage','Daily request allowance reached');return {}}
 const limit=Number(b.iq12?.rules?.monthly);
 if(limit>0){
 await q(tx,'CREATE TABLE IF NOT EXISTS ai_month12(person TEXT PRIMARY KEY,month TEXT,n INTEGER)');
 const period=day.slice(0,7),used=await first(tx,'SELECT n FROM ai_month12 WHERE person=? AND month=?',[u.id,period]);
 if(used?.n>=limit){await tx.commit();await notify8(db,'Usage','Monthly allowance reached');return {}}
 await q(tx,'INSERT OR REPLACE INTO ai_month12 VALUES(?,?,?)',[u.id,period,(used?.n||0)+1])
 }
 if(auto&&cacheKey)await q(tx,"INSERT OR REPLACE INTO ai_brief VALUES(?,?,'')",[cacheKey,now+300000]);
 await q(tx,'INSERT OR REPLACE INTO coach_limit(person,day,n) VALUES(?,?,?)',[u.id,day,n+1]);
 await tx.commit()
 }catch(e){
 if(e.status===403)throw e;
 try{tx.close()}catch{}
 await notify8(db,'Reports',e.status===422?e.message:'Report or usage database unavailable');
 return {}
 }
 const prompt='You are a sales performance coach. '+topics7[feature]+' Respond in '+(p.ar?'Arabic':'English')+'. Use at most '+(auto?60:110)+' words. No invented amounts, names, threats, employment judgments or commission advice. Only use supplied indicators. Null means missing. Pace compares actual to prorated targets except average lines. Forecast is linear. Keep numbered aliases. '+JSON.stringify(r.facts)+(feature==='chat'?' Question: '+clean(p.question):'');
 let advice;
 for(const nv of [false,true]){
 const start=Date.now(),source=nv?'NVIDIA NIM':'OpenRouter';
 try{const answer=await provider7(nv,b,env,prompt,auto);advice=answer.text;await metric12(db,day,source,feature,0,Date.now()-start,+!nv,answer.cost);break}
 catch(e){await metric12(db,day,source,feature,1,Date.now()-start,+!nv);await notify8(db,nv?'NVIDIA NIM':'OpenRouter',(e.status===502||e.status===503?e.message:'Provider unavailable')+(nv?' · No advice returned.':' · NVIDIA fallback requested.'))}
 }
 if(!advice)return {};
 if(cacheKey)try{await q(db,'INSERT OR REPLACE INTO ai_brief(key,advice,expires) VALUES(?,?,?)',[cacheKey,advice,now+(auto?86400000:900000)])}catch{await notify8(db,'Reports','Advice cache unavailable')}
 return {advice,asOf:r.asOf,legend:r.legend,coverage:r.coverage}
}
async function snapshot(tx,u,rev){
 await q(tx,'CREATE TABLE IF NOT EXISTS report_snapshots(slot INTEGER PRIMARY KEY,created INTEGER,author TEXT)');
 const slot=Number((await first(tx,'SELECT slot FROM report_snapshots ORDER BY created DESC LIMIT 1'))?.slot??-1);
 const next=(slot+1)%3;
 for(const t of ['daily_figures','monthly_targets','commission_matrix']){
 const name='copy_'+t+'_'+next;
 await q(tx,'DROP TABLE IF EXISTS '+name);
 await q(tx,'CREATE TABLE '+name+' AS SELECT * FROM '+t)
 }
 await q(tx,'INSERT OR REPLACE INTO report_snapshots VALUES(?,?,?)',[next,Date.now(),u.username])
}
async function directory(tx,u,p,a,expected){
 requireAdmin(u);
 if(expected!==exactVersion(a,a.inbox_rev))err('Refresh first.',409);
 const secrets=[];
 if(!Array.isArray(p.ids)||!p.ids.length||p.ids.length>100||!['on','off','force','reset'].includes(p.mode))err('Choose up to 100 consultants.');
 for(const id of new Set(p.ids)){
 const r=await first(tx,"SELECT * FROM users WHERE id=? AND role='sales'",[id]);
 if(!r)err('Consultants only');
 if(p.mode==='reset'){
 const pw=randomHex(16);secrets.push([r.username,pw]);
 await q(tx,"UPDATE users SET verifier=?,failures=0,blocked_until=0 WHERE id=?",['initial:invite:'+await digest(pw),id]);
 await q(tx,'DELETE FROM reset_queue WHERE person=?',[id])
 }else if(p.mode==='force'){
 if(r.verifier==='pending')err('Issue a temporary password first.');
 if(!firstLogin(r))await q(tx,"UPDATE users SET verifier='initial:'||verifier WHERE id=?",[id])
 }else{
 if(p.mode==='on'&&(r.verifier==='pending'||r.left_on&&r.left_on<=dubaiToday()))err('Check password or leaving date.');
 await q(tx,'UPDATE users SET active=? WHERE id=?',[Number(p.mode==='on'),id])
 }
 if(p.mode!=='on')await revoke(tx,id,'Directory update')
 }
 await q(tx,'UPDATE shared SET rev=rev+1');return {secrets}
}
const verify6=(pw,h)=>h?.startsWith('invite:')?digest(pw).then(v=>'invite:'+v===h):verifyPassword(pw,h);
const queue6=tx=>q(tx,'CREATE TABLE IF NOT EXISTS reset_queue(person TEXT PRIMARY KEY,requested INTEGER)');

async function commitments12(tx,u,p,b){
 if((!isMgr(u)&&u.role!=='admin')||b.iq12?.[u.role]?.manager===false)err('Management access required',403);
 const role=u.role,where=role==='admin'?'':' AND s.division_manager=?'+(role==='area_manager'?' AND s.area_manager=?':''),args=role==='admin'?[]:[u.division,...(role==='area_manager'?[u.area]:[])];
 await q(tx,'CREATE TABLE IF NOT EXISTS ai_follow12(id TEXT PRIMARY KEY,owner TEXT,employee TEXT,due TEXT,note TEXT,done INTEGER DEFAULT 0)');
 const scope=' FROM ai_follow12 a JOIN sales_master s ON s.id=a.employee WHERE a.owner=?'+where;
 if(p.track==='add'){
 if(!date(p.due)||typeof p.note!=='string'||!p.note.trim()||p.note.length>300)err('Enter a date and a short action');
 if(!await first(tx,'SELECT id FROM sales_master s WHERE s.id=?'+where,[p.employee,...args]))err('Outside your group',403);
 await q(tx,'INSERT INTO ai_follow12(id,owner,employee,due,note) VALUES(?,?,?,?,?)',[crypto.randomUUID(),u.id,p.employee,p.due,p.note.trim()])
 }
 if(p.track==='close')await q(tx,'UPDATE ai_follow12 SET done=1 WHERE id IN (SELECT a.id'+scope+' AND a.id=?)',[u.id,...args,p.id]);
 const tasks=await rows(tx,'SELECT a.id,s.name,s.sales_unit,a.due,a.note,a.done'+scope+' ORDER BY a.done,a.due LIMIT 150',[u.id,...args]);
 await tx.commit();return {tasks}
}


async function metric12(db,day,source,topic,fail,ms,requests,cost){
 try{
 await q(db,'CREATE TABLE IF NOT EXISTS ai_usage12(day TEXT,source TEXT,topic TEXT,n INTEGER,fail INTEGER,ms INTEGER,requests INTEGER,cost REAL,priced INTEGER,PRIMARY KEY(day,source,topic))');
 await q(db,'INSERT INTO ai_usage12 VALUES(?,?,?,1,?,?,?,?,?) ON CONFLICT(day,source,topic) DO UPDATE SET n=n+1,fail=fail+excluded.fail,ms=ms+excluded.ms,requests=requests+excluded.requests,cost=cost+excluded.cost,priced=priced+excluded.priced',[day,source,topic,fail,ms,requests,Number.isFinite(cost)?cost:0,Number.isFinite(cost)?1:0]);
 }catch{}
}

