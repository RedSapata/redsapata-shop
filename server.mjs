// Test-only Mollie integration. Node >= 22.13, persistent local SQLite.
// No vouchers are issued or emails sent by this prototype.
import {createServer} from 'node:http';
import {randomUUID, timingSafeEqual, randomBytes, createHash} from 'node:crypto';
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
// Isolated OAuth proof of concept: no write calls, secrets only in process memory.
const hcResource='https://myhellocash.com/mcp/hellocash-api';
const hcCallback=base.origin+'/api/hellocash/oauth/callback';
let hcClient=null,hcPending=null,hcTokens=null,hcBusy=false;
async function hcJson(url,options={}){
 const response=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!response.ok){
  const err=new Error('HTTP '+response.status);
  err.httpStatus=response.status;
  if(url==='https://myhellocash.com/oauth/register'){
   err.responseType=response.headers.get('content-type')?.split(';')[0]||'unknown';
   if(err.responseType==='application/json'||err.responseType.endsWith('+json')){
    try{
     const data=await response.json();
     const allowed=['invalid_redirect_uri','invalid_client_metadata','invalid_client','invalid_request','unauthorized_client','unsupported_grant_type','unsupported_response_type','access_denied','server_error','temporarily_unavailable','invalid_scope','invalid_target','registration_not_supported','invalid_software_statement','unapproved_software_statement','forbidden'];
     err.oauthError=allowed.includes(data.error)?data.error:null;
     // Report only diagnostic keywords from provider text; never return raw provider bodies or credentials.
     const desc=typeof data.error_description==='string'?data.error_description:'';
     const terms=['redirect_uri','redirect URI','redirect_uris','callback','allowlist','whitelist','domain','HTTPS','application_type','client_name','grant_types','response_types','token_endpoint_auth_method','scope','registration','rate limit','not allowed','required','unsupported'];
     err.hints=terms.filter(t=>desc.toLowerCase().includes(t.toLowerCase()));
     // The registration request carries only public metadata; safe short error text for standard OAuth errors.
     if(err.oauthError&&desc.length<=300&&/^[a-zA-Z0-9 .,:;_()'"/-]*$/.test(desc)&&!/(token|secret|password|credential|bearer|authorization code)\s*[:=]/i.test(desc)&&!/[A-Za-z0-9_-]{32,}/.test(desc))err.description=desc;
    }catch{}
   }else if(response.body)await response.body.cancel();
  }else if(response.body)await response.body.cancel();
  throw err;
 }
 return response.json();
}
function hcTokenRequest(values){return hcJson('https://myhellocash.com/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},body:new URLSearchParams(values)});}
function hcStoreTokens(data){
 if(typeof data.access_token!=='string'||!data.access_token||String(data.token_type).toLowerCase()!=='bearer')throw Error('Invalid token response');
 hcTokens={access:data.access_token,refresh:typeof data.refresh_token==='string'?data.refresh_token:hcTokens?.refresh||null,expires:Date.now()+((Number(data.expires_in)||300)*1000),scope:typeof data.scope==='string'?data.scope:null};
}
async function hcMcpReadCheck(){
 if(!hcTokens)throw Error('OAuth not connected');
 if(Date.now()>hcTokens.expires-30000){
  if(!hcTokens.refresh)throw Error('Reconnect required');
  hcStoreTokens(await hcTokenRequest({grant_type:'refresh_token',client_id:hcClient,refresh_token:hcTokens.refresh,resource:hcResource}));
 }
 let session=null,protocol='2025-03-26';
 async function rpc(method,params,id){
  const headers={Authorization:'Bearer '+hcTokens.access,'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':protocol};
  if(session)headers['Mcp-Session-Id']=session;
  const response=await fetch(hcResource,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',method,params,...(id===undefined?{}:{id})}),redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!response.ok){if(response.body)await response.body.cancel();throw Error('MCP HTTP '+response.status);}
  session=response.headers.get('mcp-session-id')||session;
  if(id===undefined){if(response.body)await response.body.cancel();return null;}
  let data;
  if(response.headers.get('content-type')?.includes('text/event-stream')){
   const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
   try{while(true){const {done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});if(buffer.length>1000000)throw Error('MCP reply too large');let boundary;while((boundary=buffer.search(/\r?\n\r?\n/))>=0){const sep=buffer.slice(boundary).match(/^\r?\n\r?\n/)[0];const event=buffer.slice(0,boundary);buffer=buffer.slice(boundary+sep.length);const payload=event.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>x.slice(5).trimStart()).join('\n');if(payload){const parsed=JSON.parse(payload);if(parsed.id===id){data=parsed;break;}}}if(data)break;}}finally{await reader.cancel().catch(()=>{});}
  }else data=await response.json();
  if(!data||data.id!==id||data.error)throw Error('MCP RPC failed');
  return data.result;
 }
 const init=await rpc('initialize',{protocolVersion:protocol,capabilities:{},clientInfo:{name:'RedSapata Shop Test',version:'0.1.0'}},1);
 if(typeof init?.protocolVersion!=='string')throw Error('MCP protocol missing');protocol=init.protocolVersion;
 await rpc('notifications/initialized',{},undefined);
 let cursor,tools=[],pages=0;
 do{const page=await rpc('tools/list',cursor?{cursor}:{},2+pages);tools.push(...(page?.tools||[]));cursor=page?.nextCursor;pages++;}while(cursor&&pages<10);
 const readTool=tools.find(t=>t.name==='list-vouchers-tool'||t.name==='list_vouchers_tool');
 const writeTool=tools.some(t=>t.name==='issue-voucher-tool'||t.name==='issue_voucher_tool');
 let readOk=false;
 if(readTool){const result=await rpc('tools/call',{name:readTool.name,arguments:{limit:1}},99);readOk=!!result&&!result.isError;}
 return {status:readOk?'voucher_read_test_ok':'voucher_read_not_confirmed',refresh_token_received:!!hcTokens.refresh,voucher_issue_tool_listed:writeTool,write_access_tested:false,storage:'memory_only',mode:'read_only_test'};
}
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
 // Password-protected OAuth setup; user explicitly initiates consent with a same-origin POST.
 if(req.method==='GET'&&u.pathname==='/api/hellocash/oauth'){
  const nonce=randomBytes(32).toString('base64url');
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin','Content-Security-Policy':"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",'Set-Cookie':'__Host-hc_oauth_start='+nonce+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=600'});
  return res.end('<!doctype html><html lang="de"><meta charset="utf-8"><title>helloCash OAuth Test</title><h1>helloCash MCP verbinden</h1><p>Nur Verbindungstest. Bitte bei helloCash Nur lesen wählen. Keine echten Gutscheine.</p><form method="post" action="/api/hellocash/oauth/start"><input type="hidden" name="csrf" value="'+nonce+'"><button>Mit helloCash verbinden</button></form><p><a href="/api/hellocash/oauth/status">Verbindung prüfen</a></p></html>');
 }
 if(req.method==='POST'&&u.pathname==='/api/hellocash/oauth/start'){
  const origin=req.headers.origin;
  if(origin&&origin!=='null'&&origin!==base.origin)return send(res,403,{error:'Origin not allowed'});
  if(!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded'))return send(res,415,{error:'Form required'});
  const nonce=new URLSearchParams(await body(req)).get('csrf')||'';
  const cookie=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('__Host-hc_oauth_start='))?.slice('__Host-hc_oauth_start='.length)||'';
  if(!/^[A-Za-z0-9_-]{43}$/.test(nonce)||cookie!==nonce)return send(res,403,{error:'OAuth form expired or invalid',message:'Open /api/hellocash/oauth again.'});
  if(hcBusy)return send(res,409,{error:'OAuth setup busy'});
  hcBusy=true;
  try{
   if(!hcClient){const client=await hcJson('https://myhellocash.com/oauth/register',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({client_name:'RedSapata Shop Test',application_type:'web',redirect_uris:[hcCallback],grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'})});if(typeof client.client_id!=='string'||!client.client_id)throw Error('Client registration failed');hcClient=client.client_id;}
   const state=randomBytes(32).toString('base64url'),verifier=randomBytes(48).toString('base64url');
   hcPending={state,verifier,expires:Date.now()+600000};
   const auth=new URL('https://myhellocash.com/oauth/authorize');
   auth.search=new URLSearchParams({response_type:'code',client_id:hcClient,redirect_uri:hcCallback,state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',resource:hcResource}).toString();
   res.writeHead(303,{Location:auth.href,'Set-Cookie':['hc_oauth_state='+state+'; Path=/api/hellocash/oauth/callback; HttpOnly; Secure; SameSite=Lax; Max-Age=600','__Host-hc_oauth_start=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0'],'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});return res.end();
  }catch(e){return send(res,502,{status:'oauth_client_registration_failed',http_status:e.httpStatus||null,oauth_error:e.oauthError||null,response_type:e.responseType||null,hints:e.hints||[],description:e.description||null,transport_error:e.name==='TimeoutError'?'timeout':e instanceof TypeError?'network_or_redirect_error':null,callback:hcCallback});}finally{hcBusy=false;}
 }
 if(req.method==='GET'&&u.pathname==='/api/hellocash/oauth/callback'){
  const cookie=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('hc_oauth_state='))?.slice(15);
  const state=u.searchParams.get('state'),code=u.searchParams.get('code');
  if(!hcPending||Date.now()>hcPending.expires||state!==hcPending.state||cookie!==state||!code||u.searchParams.has('error'))return send(res,400,{status:'oauth_callback_invalid_or_denied',message:'Start a fresh connection.'});
  const pending=hcPending;hcPending=null;
  try{hcStoreTokens(await hcTokenRequest({grant_type:'authorization_code',client_id:hcClient,code,redirect_uri:hcCallback,code_verifier:pending.verifier,resource:hcResource}));res.writeHead(303,{Location:'/api/hellocash/oauth/status','Set-Cookie':'hc_oauth_state=; Path=/api/hellocash/oauth/callback; HttpOnly; Secure; SameSite=Lax; Max-Age=0','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});return res.end();}catch{return send(res,502,{status:'oauth_token_exchange_failed'});}
 }
 if(req.method==='GET'&&u.pathname==='/api/hellocash/oauth/status'){
  if(!hcTokens)return send(res,200,{status:'not_connected',mode:'read_only_test'});
  if(hcBusy)return send(res,409,{status:'busy'});
  hcBusy=true;
  try{return send(res,200,await hcMcpReadCheck());}catch(e){return send(res,200,{status:'oauth_connected_mcp_read_not_confirmed',refresh_token_received:!!hcTokens.refresh,write_access_tested:false,mode:'read_only_test'});}finally{hcBusy=false;}
 }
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
 // Independent, password-protected one-euro live payment diagnostic.
 // Never fulfills an order or writes to helloCash. Mollie is the record of payment.
 if(u.pathname==='/internal/live-test'||u.pathname==='/internal/live-test/start'||u.pathname==='/internal/live-test/status'){
  const liveKey=(process.env.MOLLIE_LIVE_TEST_KEY||'').trim();
  if(!liveKey.startsWith('live_'))return send(res,503,{status:'live_test_disabled',message:'Configure MOLLIE_LIVE_TEST_KEY separately from the sandbox key.'});
  const shell=(inner)=>'<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Interner Mollie-Echtgeldtest</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:680px;margin:40px auto;padding:20px"><h1>Interner Mollie-Echtgeldtest</h1>'+inner+'<p><a href="/internal/live-test">Zur Testübersicht</a> · <a href="/">Zum bisherigen Testshop</a></p></body></html>';
  const safe=s=>String(s).replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
  const liveApi=async(path,payload,idem)=>{
   const headers={Authorization:'Bearer '+liveKey,Accept:'application/json'};
   if(payload)headers['Content-Type']='application/json';
   if(idem)headers['Idempotency-Key']=idem;
   const response=await fetch('https://api.mollie.com/v2/'+path,{method:payload?'POST':'GET',headers,body:payload?JSON.stringify(payload):undefined,redirect:'error',signal:AbortSignal.timeout(15000)});
   if(!response.ok){if(response.body)await response.body.cancel();throw Error('Mollie HTTP '+response.status);}
   return response.json();
  };
  if(req.method==='GET'&&u.pathname==='/internal/live-test'){
   const nonce=randomBytes(32).toString('base64url');
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",'Set-Cookie':'__Host-live_test='+nonce+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=600'});
   return res.end(shell('<p><strong>Achtung: 1,00 EUR echtes Geld.</strong> Ausschließlich interner Zahlungstest, kein Kauf und kein einlösbarer Gutschein. Keine E-Mail, keine automatische Rückerstattung. Transaktion danach in Mollie prüfen und manuell erstatten; Gebühren können anfallen.</p><form method="post" action="/internal/live-test/start"><input type="hidden" name="csrf" value="'+nonce+'"><label><input type="checkbox" required name="confirm" value="yes"> Ich möchte eine echte 1-Euro-Testzahlung vorbereiten.</label><p><button>Einmaligen Checkout vorbereiten</button></p></form><hr><form method="get" action="/internal/live-test/status"><label>Test-Zahlungs-ID aus Mollie <input name="id" required placeholder="tr_..."></label><button>Prüfen</button></form>'));
  }
  if(req.method==='POST'&&u.pathname==='/internal/live-test/start'){
   if(req.headers.origin&&req.headers.origin!=='null'&&req.headers.origin!==base.origin)return send(res,403,{error:'Origin not allowed'});
   if(!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded'))return send(res,415,{error:'Form required'});
   const f=new URLSearchParams(await body(req)),nonce=f.get('csrf')||'';
   const cookie=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('__Host-live_test='))?.slice('__Host-live_test='.length)||'';
   if(f.get('confirm')!=='yes'||! /^[A-Za-z0-9_-]{43}$/.test(nonce)||nonce!==cookie)return send(res,403,{error:'Test confirmation missing or expired'});
   try{
    const p=await liveApi('payments',{amount:{currency:'EUR',value:'1.00'},description:'RedSapata interner Echtgeldtest – kein Gutscheinverkauf',redirectUrl:base.origin+'/internal/live-test/status',metadata:{purpose:'redsapata_internal_live_test_v1'},locale:'de_AT',method:methods},createHash('sha256').update('live-test:'+nonce).digest('hex'));
    if(p.mode!=='live'||p.amount?.value!=='1.00'||p.amount?.currency!=='EUR'||!/^tr_[a-zA-Z0-9]+$/.test(p.id)||!p._links?.checkout?.href)throw Error('Invalid live test response');
    const checkout=new URL(p._links.checkout.href);if(checkout.protocol!=='https:'||!(checkout.hostname==='mollie.com'||checkout.hostname.endsWith('.mollie.com')))throw Error('Invalid checkout URL');
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Set-Cookie':['__Host-live_test=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0','__Host-live_payment='+p.id+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600']});
    return res.end(shell('<p>Checkout vorbereitet. Es wurde noch kein Geld abgebucht.</p><p>Zahlungs-ID: <code>'+safe(p.id)+'</code> (bitte notieren).</p><p><a href="'+safe(checkout.href)+'">Jetzt bei Mollie tatsächlich 1,00 EUR bezahlen</a></p><p>Nur einmal bezahlen. Bei Fehlern zuerst im Mollie-Dashboard prüfen.</p>'));
   }catch(e){return send(res,502,{status:'live_checkout_not_confirmed',message:'Vor erneutem Versuch Mollie-Dashboard prüfen.',detail:/^Mollie HTTP \d{3}$/.test(e.message)?e.message:undefined});}
  }
  if(req.method==='GET'&&u.pathname==='/internal/live-test/status'){
   const cookie=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('__Host-live_payment='))?.slice('__Host-live_payment='.length)||'';
   const id=u.searchParams.get('id')||cookie;
   if(!/^tr_[a-zA-Z0-9]+$/.test(id))return send(res,400,{error:'Bitte Test-Zahlungs-ID aus Mollie eingeben.'});
   try{
    const p=await liveApi('payments/'+encodeURIComponent(id));
    if(p.id!==id||p.mode!=='live'||p.amount?.currency!=='EUR'||p.amount?.value!=='1.00'||p.metadata?.purpose!=='redsapata_internal_live_test_v1')return send(res,404,{error:'No matching internal test payment'});
    const state=p.status==='paid'?'Echtgeldzahlung von Mollie bestätigt.': 'Zahlung nicht als bezahlt bestätigt.';
    return send(res,200,shell('<p><strong>'+state+'</strong></p><p>Zahlungsstatus: '+safe(p.status)+' · 1,00 EUR · '+safe(id)+'</p><p>Kein Gutschein ausgestellt. Bitte Zahlung im <a href="https://my.mollie.com/dashboard">Mollie-Dashboard</a> prüfen und gegebenenfalls erstatten.</p>'),'text/html; charset=utf-8');
   }catch{return send(res,502,{status:'live_payment_status_not_confirmed',message:'Bitte im Mollie-Dashboard prüfen.'});}
  }
  return send(res,405,{error:'Method not allowed'});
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
