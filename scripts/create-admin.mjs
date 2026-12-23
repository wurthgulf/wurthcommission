import { createClient } from '@libsql/client';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { Writable } from 'node:stream';
import { makeVerifier,validPassword,clean } from '../src/security.mjs';
if(!process.env.TURSO_DATABASE_URL||!process.env.TURSO_AUTH_TOKEN)throw Error('Fill .dev.vars first.');
if(!stdin.isTTY)throw Error('Run this script interactively in a trusted terminal.');
let muted=false;
const output=new Writable({write(chunk,encoding,callback){if(!muted)stdout.write(chunk);callback();}});
const rl=createInterface({input:stdin,output,terminal:true});
let username,name,pw;
try{
 username=clean(await rl.question('Admin username: ')).toLowerCase();
 name=clean(await rl.question('Admin display name: '));
 stdout.write('Choose admin password (12+ characters; input hidden): ');
 muted=true;try{pw=await rl.question('');}finally{muted=false;stdout.write('\n');}
}finally{rl.close();}
if(!/^[a-z0-9][a-z0-9._+-]{0,127}$/.test(username)||!name||name.length>160||!validPassword(pw,12))throw Error('Use a valid username, display name and strong password (at least 12 chars).');
const db=createClient({url:process.env.TURSO_DATABASE_URL,authToken:process.env.TURSO_AUTH_TOKEN});
try{
 const tx=await db.transaction('write');
 try{
  const exists=await tx.execute({sql:'SELECT COUNT(*) AS n FROM users',args:[]});
  if(Number(exists.rows[0].n)!==0)throw Error('Initial admin already exists. Use the app to manage additional users.');
  await tx.execute({sql:"INSERT INTO users(id,username,name,role,wn,verifier) VALUES(?,?,?,'admin',NULL,?)",args:[crypto.randomUUID(),username,name,await makeVerifier(pw)]});
  await tx.execute('UPDATE shared SET rev=rev+1 WHERE singleton=1');
  await tx.commit();console.log('First administrator created. Sign in with '+username+'.');
 } finally {tx.close();}
}finally{db.close();}
