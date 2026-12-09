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
 return db.prepare('SELECT state FROM orders WHERE id=?').get(row.id).state;
}
createServer(async(req,res)=>{
 try{
 const u=new URL(req.url,'http://localhost');
 if(req.method==='GET' && u.pathname==='/health')return send(res,200,{status:'ok',mode:'test'});
 if(!(req.method==='POST' && u.pathname==='/api/mollie/webhook')&&!authorized(req)){
  res.writeHead(401,{'WWW-Authenticate':'Basic realm="Voucher staging"','Cache-Control':'no-store'});return res.end('Test access required');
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
  return send(res,200,'<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mollie-Test</title><h1>'+label+'</h1><p>Es wird nichts versandt.</p><a href="/">Zurück</a></html>','text/html; charset=utf-8');
 }
 return send(res,404,{error:'Not found'});
 }catch(e){console.error('Test checkout request failed:',e.message);return send(res,502,{error:'Testzahlung derzeit nicht verfügbar.'})}
}).listen(Number(process.env.PORT||3000),'0.0.0.0');
