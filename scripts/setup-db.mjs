import { createClient } from '@libsql/client';
import { readFile } from 'node:fs/promises';
if(!process.env.TURSO_DATABASE_URL||!process.env.TURSO_AUTH_TOKEN)throw Error('Fill .dev.vars first.');
const db=createClient({url:process.env.TURSO_DATABASE_URL,authToken:process.env.TURSO_AUTH_TOKEN});
try{
 const existing=await db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('shared','users','sales_master','commission_matrix','monthly_targets','daily_figures')");
 if(existing.rows.length)throw Error('Application tables already exist. Use a new database; do not re-run setup on live data.');
 const file=await readFile(new URL('../Turso_Setup.sql',import.meta.url),'utf8');
 await db.executeMultiple(file);
 const result=await db.execute('SELECT plan_year,COUNT(*) AS count FROM commission_matrix GROUP BY plan_year');
 console.log('Database initialized. Bonus rules:',result.rows);
}finally{db.close();}
