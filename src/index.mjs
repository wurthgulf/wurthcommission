import { createClient } from '@libsql/client/web';
import { handle } from './api.mjs';

export default {
 async fetch(request,env) {
  const url=new URL(request.url);
  if(url.pathname==='/api/health') {
   if(request.method!=='GET')return new Response('Method not allowed',{status:405});
   return Response.json({ok:true,service:'Würth Commission Worker'},{headers:{'Cache-Control':'no-store'}});
  }
  if(url.pathname.startsWith('/api/')){
   if(url.pathname!=='/api/commission')return new Response('Not found',{status:404});
   if(request.method!=='POST')return new Response('Method not allowed',{status:405});
   if(request.headers.get('Origin')&&request.headers.get('Origin')!==url.origin)return new Response('Forbidden',{status:403});
   if(!request.headers.get('Content-Type')?.startsWith('application/json'))return new Response('JSON required',{status:415});
   if(Number(request.headers.get('Content-Length'))>12000000)return new Response('Request too large',{status:413});
   let db;
   try{
    const raw=await request.text();if(raw.length>12000000)return new Response('Request too large',{status:413});
    const body=JSON.parse(raw);
    if(!env.TURSO_DATABASE_URL||!env.TURSO_AUTH_TOKEN)return Response.json({message:'Database secrets have not been configured.'},{status:503});
    db=createClient({url:env.TURSO_DATABASE_URL,authToken:env.TURSO_AUTH_TOKEN});
    const result=await handle(db,body,request.headers.get('CF-Connecting-IP')||'unknown');
    return Response.json(result,{headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
   }catch(e){
    const status=e.status||500;
    if(status===500)console.error('Commission API error',e.code||e.name||'Error'); 
    return Response.json({message:status===500?'Database request failed. Check Worker logs and Turso setup.':e.message},{status,headers:{'Cache-Control':'no-store'}});
   }finally{db?.close()}
  }
  return env.ASSETS.fetch(request);
 }
};
