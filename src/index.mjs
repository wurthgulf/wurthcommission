import { createClient } from '@libsql/client/web';
import { handle } from './api.mjs';

const pagesOrigin='https://wurthgulf.github.io';
export default {
 async fetch(request,env){
  const url=new URL(request.url);
  if(url.pathname!=='/api/commission')return service.fetch(request,env);
  const origin=request.headers.get('Origin');
  if(origin && origin!==url.origin && origin!==pagesOrigin)return new Response('Forbidden',{status:403});
  const headers=new Headers({'Vary':'Origin','Cache-Control':'no-store'});
  if(origin===pagesOrigin)headers.set('Access-Control-Allow-Origin',pagesOrigin);
  if(request.method==='OPTIONS'){
   if(request.headers.get('Access-Control-Request-Method')!=='POST')return new Response(null,{status:405,headers});
   headers.set('Access-Control-Allow-Methods','POST');
   headers.set('Access-Control-Allow-Headers','Content-Type');
   return new Response(null,{status:204,headers});
  }
  const response=await service.fetch(request,env);
  const out=new Response(response.body,response);
  headers.forEach((value,key)=>out.headers.set(key,value));
  return out;
 }
};
const service = {
 async fetch(request,env) {
  const url=new URL(request.url);
  if(url.pathname==='/api/health') {
   if(request.method!=='GET')return new Response('Method not allowed',{status:405});
   return Response.json({ok:true,phase:3,managerViews:14,consultantTools:10,collectionFocus:true,performanceCoach:1,autoCoach:true,service:'Würth Commission Worker'},{headers:{'Cache-Control':'no-store'}});
  }
  if(url.pathname.startsWith('/api/')){
   if(url.pathname!=='/api/commission')return new Response('Not found',{status:404});
   if(request.method!=='POST')return new Response('Method not allowed',{status:405});
   if(!request.headers.get('Content-Type')?.startsWith('application/json'))return new Response('JSON required',{status:415});
   if(Number(request.headers.get('Content-Length'))>12000000)return new Response('Request too large',{status:413});
   let db,operation='request';
   try{
    const raw=await request.text();if(raw.length>12000000)return new Response('Request too large',{status:413});
    const body=JSON.parse(raw);
    if(['coach','login','remember_login','load','manager_history','manager_account','change_password','heartbeat'].includes(body?.op))operation=body.op;
    if(!env.TURSO_DATABASE_URL||!env.TURSO_AUTH_TOKEN)return Response.json({message:'Database secrets have not been configured.'},{status:503});
    db=createClient({url:env.TURSO_DATABASE_URL,authToken:env.TURSO_AUTH_TOKEN});
    const result=await handle(db,body,request.headers.get('CF-Connecting-IP')||'unknown',env.SALES_TEMP_PASSWORD||'',env);
    return Response.json(result,{headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
   }catch(e){
    const status=e.status||500;
    if(status===500)console.error('Commission API error',operation,e.code||e.name||'Error',e.cause?.code||''); 
    return Response.json({message:status===500?'Database request failed. Check Worker logs and Turso setup.':e.message},{status,headers:{'Cache-Control':'no-store'}});
   }finally{db?.close()}
  }
  return env.ASSETS.fetch(request);
 }
};