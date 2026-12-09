// Test-only Mollie integration. Node >= 22.13, persistent local SQLite.
// No vouchers are issued or emails sent by this prototype.
import {createServer} from 'node:http';
import {randomUUID, timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

const key=process.env.MOLLIE_API_KEY || '';
if(!key.startsWith('test_')) throw new Error('A Mollie TEST API key is required; live keys are refused.');
const base=new URL(process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000');
if(base.protocol!=='https:' || base.username || base.password || base.pathname!=='/' || base.search || base.hash) throw new Error('PUBLIC_BASE_URL must be an HTTPS origin reachable by Mollie.');
const password=process.env.STAGING_PASSWORD || '';
if(password.length<16) throw new Error('STAGING_PASSWORD must be at least 16 characters.');
const expectedAuth=Buffer.from('Basic '+Buffer.from('tester:'+password).toString('base64'));
function authorized(req){const actual=Buffer.from(req.headers.authorization||'');return actual.length===expectedAuth.length&&timingSafeEqual(actual,expectedAuth)}
const methods=(process.env.MOLLIE_METHODS || 'creditcard,eps').split(',').map(s=>s.trim());
if(!methods.length || methods.some(m=>!['creditcard','eps','paypal','applepay'].includes(m))) throw new Error('Only approved immediate online methods allowed.');
const db=new DatabaseSync(process.env.DB_PATH || 'orders.sqlite');
db.exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, cents INTEGER NOT NULL, payment_id TEXT UNIQUE, state TEXT NOT NULL, created_at TEXT NOT NULL)");
db.exec("CREATE TABLE IF NOT EXISTS simulated_vouchers (order_id TEXT PRIMARY KEY REFERENCES orders(id), code TEXT NOT NULL UNIQUE, cents INTEGER NOT NULL, created_at TEXT NOT NULL)");
function simulateVoucher(orderId){
 db.prepare("INSERT OR IGNORE INTO simulated_vouchers(order_id,code,cents,created_at) SELECT id,?,cents,? FROM orders WHERE id=? AND state='paid_test_only'").run('TEST-'+randomUUID().toUpperCase(),new Date().toISOString(),orderId);
 return db.prepare('SELECT code,cents FROM simulated_vouchers WHERE order_id=?').get(orderId);
}
const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
const formScript="<script>form.addEventListener('submit',async e=>{e.preventDefault();e.stopImmediatePropagation();if(!form.reportValidity()||submit.disabled)return;submit.disabled=true;status.textContent='Mollie-Testzahlung wird vorbereitet…';try{const r=await fetch('/api/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({cents:amount()})});const d=await r.json();if(!r.ok)throw Error(d.error||'Checkout fehlgeschlagen');location.assign(d.checkoutUrl)}catch(e){status.textContent=e.message;submit.disabled=false}},true);</script>";
const page=html.replace('</body>',formScript+'</body>').replace('Testansicht – kein Verkauf, keine echte Zahlung. Bitte keine echten Kundendaten eingeben.','Mollie-Testmodus – keine echte Zahlung, kein Versand. Bitte ausschließlich Testdaten eingeben.');
async function mollie(path,body,idempotencyKey){
 const headers={Authorization:'Bearer '+key,Accept:'application/json'};
 if(body)headers['Content-Type']='application/json';
 if(idempotencyKey)headers['Idempotency-Key']=idempotencyKey;
 const r=await fetch('https://api.mollie.com/v2/'+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)});
 if(!r.ok)throw Error('Mollie API error: '+r.status);
 return r.json();
}
async function body(req){
 let n=0,parts=[];for await(const chunk of req){n+=chunk.length;if(n>8192)throw Error('Request too large');parts.push(chunk)}
 return Buffer.concat(parts).toString('utf8');
}
function send(res,code,data,type='application/json; charset=utf-8'){
 res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
 res.end(type.startsWith('application/json')?JSON.stringify(data):data);
}
function euro(cents){return (cents/100).toFixed(2)}
async function reconcile(row){
 if(!row.payment_id)return row.state;
 const p=await mollie('payments/'+encodeURIComponent(row.payment_id));
 if(p.id!==row.payment_id || p.mode!=='test' || p.metadata?.orderId!==row.id || p.amount?.currency!=='EUR' || p.amount?.value!==euro(row.cents))throw Error('Payment mismatch');
 const state=p.status==='paid'?'paid_test_only':['failed','canceled','expired'].includes(p.status)?p.status:'pending';
 // Never reverse a confirmed test payment on out-of-order notifications.
 db.prepare("UPDATE orders SET state=? WHERE id=? AND state!='paid_test_only'").run(state,row.id);
 const current=db.prepare('SELECT state FROM orders WHERE id=?').get(row.id).state;
 if(current==='paid_test_only')simulateVoucher(row.id);
 return current;
}
createServer(async(req,res)=>{
 try{
 const u=new URL(req.url,'http://localhost');
 if(req.method==='GET' && u.pathname==='/health')return send(res,200,{status:'ok',mode:'test'});
 if(!(req.method==='POST' && u.pathname==='/api/mollie/webhook')&&!authorized(req)){
  res.writeHead(401,{'WWW-Authenticate':'Basic realm="Voucher staging"','Cache-Control':'no-store'});return res.end('Test access required');
 }
 // Authenticated, read-only helloCash diagnostic. Never return voucher records or tokens.
 // OAuth capability discovery only. No credentials are sent and no client is registered.
 if(req.method==='GET' && u.pathname==='/api/hellocash/oauth-check'){
  const origin='https://myhellocash.com';
  const paths=['/.well-known/oauth-protected-resource/mcp/hellocash-api','/.well-known/oauth-protected-resource','/.well-known/oauth-authorization-server','/.well-known/openid-configuration'];
  const results=await Promise.all(paths.map(async path=>{
   try{
    const response=await fetch(origin+path,{headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(8000)});
    const result={path,http_status:response.status};
    if(response.ok && response.headers.get('content-type')?.includes('json')){
     const data=await response.json();
     for(const field of ['resource','issuer','authorization_endpoint','token_endpoint','registration_endpoint','authorization_servers','grant_types_supported','code_challenge_methods_supported','scopes_supported','token_endpoint_auth_methods_supported','client_id_metadata_document_supported']){
      const value=data[field];
      if(typeof value==='string'||typeof value==='boolean'||(Array.isArray(value)&&value.every(x=>typeof x==='string')))result[field]=value;
     }
    }else if(response.body)await response.body.cancel();
    return result;
   }catch{return {path,status:'unavailable'};}
  }));
  return send(res,200,{mode:'public_metadata_only',mcp_url:origin+'/mcp/hellocash-api',results});
 }
 if(req.method==='GET' && u.pathname==='/api/hellocash/check'){
  const token=(process.env.HELLOCASH_API_TOKEN||'').trim().replace(/^Bearer\s+/i,'');
  if(!token)return send(res,200,{status:'not_configured',message:'HELLOCASH_API_TOKEN in Render hinterlegen.'});
  // JWT payload hints are unverified and only used for diagnostics, never authorization.
  let tokenHint='unknown_format', expired=null, voucherScope=null;
  try{
   const parts=token.split('.');
   if(parts.length===3){
    const claims=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));
    const hasScopes=Object.prototype.hasOwnProperty.call(claims,'scopes');
    tokenHint=hasScopes?'scoped_token':'legacy_token_possible';
    if(typeof claims.exp==='number')expired=claims.exp<=Date.now()/1000;
    const scopes=Array.isArray(claims.scopes)?claims.scopes:typeof claims.scopes==='string'?claims.scopes.split(/[ ,]+/):null;
    if(scopes)voucherScope=scopes.some(s=>['*','all','vouchers:read','vouchers:write'].includes(s));
   }
  }catch{}
  const hints={token_hint:tokenHint,expired_hint:expired,voucher_scope_hint:voucherScope};
  try{
   const response=await fetch('https://myhellocash.com/api/v2/vouchers',{method:'GET',headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(10000)});
   let errorCode=null;
   if(!response.ok && response.headers.get('content-type')?.includes('application/json')){
    try{const data=await response.json();const code=data?.error?.code;if(typeof code==='string'&&['insufficient_scope','forbidden','unauthorized','invalid_token','module_not_enabled','missing_scope','access_denied','invalid_request','feature_not_enabled','permission_denied','invalid_credentials'].includes(code))errorCode=code;}catch{}
   }else if(response.body)await response.body.cancel();
   return send(res,200,{status:response.ok?'read_access_ok':'read_access_not_confirmed',http_status:response.status,mode:'read_only',...hints,error_code:errorCode});
  }catch{return send(res,200,{status:'connection_failed',mode:'read_only',...hints});}
 }
 if(req.method==='GET' && u.pathname==='/')return send(res,200,page,'text/html; charset=utf-8');
 if(req.method==='POST' && u.pathname==='/api/checkout'){
  if(req.headers.origin!==base.origin)return send(res,403,{error:'Origin not allowed'});
  if(!req.headers['content-type']?.startsWith('application/json'))return send(res,415,{error:'JSON required'});
  const data=JSON.parse(await body(req)),cents=data.cents;
  if(!Number.isSafeInteger(cents)||cents<100||cents>50000)return send(res,400,{error:'Ungültiger Gutscheinbetrag'});
  const id=randomUUID();
  db.prepare('INSERT INTO orders(id,cents,state,created_at) VALUES(?,?,?,?)').run(id,cents,'creating',new Date().toISOString());
  const p=await mollie('payments',{amount:{currency:'EUR',value:euro(cents)},description:'Sonnenstein Loft Gutschein TEST '+id.slice(0,8),redirectUrl:base.origin+'/return/'+id,webhookUrl:base.origin+'/api/mollie/webhook',metadata:{orderId:id},locale:'de_AT',method:methods},id);
  if(p.mode!=='test'||!/^tr_[a-zA-Z0-9]+$/.test(p.id)||!p._links?.checkout?.href)throw Error('Invalid test payment response');
  const checkout=new URL(p._links.checkout.href);
  if(checkout.protocol!=='https:'|| !(checkout.hostname==='mollie.com'||checkout.hostname.endsWith('.mollie.com')))throw Error('Invalid checkout URL');
  db.prepare('UPDATE orders SET payment_id=?,state=? WHERE id=?').run(p.id,'pending',id);
  return send(res,200,{checkoutUrl:checkout.href});
 }
 if(req.method==='POST'&&u.pathname==='/api/mollie/webhook'){
  const id=new URLSearchParams(await body(req)).get('id');
  if(!id||!/^tr_[a-zA-Z0-9]+$/.test(id))return send(res,400,{error:'Invalid payment ID'});
  const row=db.prepare('SELECT * FROM orders WHERE payment_id=?').get(id);
  if(!row)return send(res,404,{error:'Unknown payment'});
  await reconcile(row);return send(res,200,'OK','text/plain; charset=utf-8');
 }
 if(req.method==='GET'&&/^\/return\/[0-9a-f-]{36}$/.test(u.pathname)){
  const row=db.prepare('SELECT * FROM orders WHERE id=?').get(u.pathname.split('/').pop());
  if(!row)return send(res,404,{error:'Unknown order'});
  const state=await reconcile(row);
  const label=state==='paid_test_only'?'Testzahlung bestätigt – kein echter Gutschein ausgestellt.':['failed','canceled','expired'].includes(state)?'Testzahlung nicht abgeschlossen.':'Testzahlung noch nicht bestätigt. Bitte später aktualisieren.';
  const simulated=state==='paid_test_only'?simulateVoucher(row.id):null;
  const voucher=simulated?'<section style="border:2px dashed #555;padding:24px;max-width:560px"><strong>TESTGUTSCHEIN – NICHT EINLÖSBAR</strong><h2>'+euro(simulated.cents)+' EUR</h2><p>Simulierter Code: <code>'+simulated.code+'</code></p><p>Keine Registrierung in helloCash. Keine Rechnung. Keine E-Mail.</p></section>':'';
  return send(res,200,'<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mollie-Test</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:720px;margin:32px auto;padding:16px"><h1>'+label+'</h1>'+voucher+'<p>Es wird nichts versandt.</p><a href="/">Zurück</a></body></html>','text/html; charset=utf-8');
 }
 return send(res,404,{error:'Not found'});
 }catch(e){console.error('Test checkout request failed:',e.message);return send(res,502,{error:'Testzahlung derzeit nicht verfügbar.'})}
}).listen(Number(process.env.PORT||3000),'0.0.0.0');
