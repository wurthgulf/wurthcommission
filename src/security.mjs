const enc=new TextEncoder();
export const hex=x=>Array.from(new Uint8Array(x),b=>b.toString(16).padStart(2,'0')).join('');
export const randomHex=n=>hex(crypto.getRandomValues(new Uint8Array(n)));
export const digest=async x=>hex(await crypto.subtle.digest('SHA-256',enc.encode(x)));
const ITER=100000;
export function validPassword(p,min=6){return typeof p==='string'&&[...p].length>=min&&enc.encode(p).length<=72&&p===p.trim()&&!/[\x00-\x1f\x7f]/.test(p);}
export async function makeVerifier(password){
 if(!validPassword(password))throw Error('Use at least 6 characters and at most 72 UTF-8 bytes, with no surrounding whitespace.');
 const salt=randomHex(16);return salt+':'+await pbkdf(password,salt);
}
async function pbkdf(p,salt){
 const key=await crypto.subtle.importKey('raw',enc.encode(p),'PBKDF2',false,['deriveBits']);
 return hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:enc.encode(salt),iterations:ITER},key,256));
}
export async function verifyPassword(p,v){
 if(typeof p!=='string'||enc.encode(p).length>72||!v)return false;
 const [salt,expected]=String(v).split(':'); if(!salt||!expected)return false;
 const actual=await pbkdf(p,salt);let diff=actual.length^expected.length;
 for(let i=0;i<actual.length;i++)diff|=actual.charCodeAt(i)^(expected.charCodeAt(i)||0);
 return diff===0;
}
export const clean=v=>String(v??'').normalize('NFKC').trim().replace(/\s+/g,' ');
export const masterKey=(name,unit)=>JSON.stringify([clean(name).toLowerCase(),clean(unit).toLowerCase()]);
