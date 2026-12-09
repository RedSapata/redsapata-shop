// Standalone Google Apps Script web app. INTERNAL TEST ONLY.
const HEADERS=['order_id','created_at','amount_cents','test_message_base64','payment_id','checkout_url','status','test_voucher_code','updated_at'];
function doGet(e){
  const t=HtmlService.createTemplateFromFile('Index');
  const id=String(e&&e.parameter&&e.parameter.order||'');
  t.order=/^[a-f0-9-]{36}$/.test(id)?id:'';
  t.home=ScriptApp.getService().getUrl();
  return t.evaluate().setTitle('Sonnenstein Loft – Gutschein-Test').addMetaTag('viewport','width=device-width, initial-scale=1');
}
function config_(){
 const p=PropertiesService.getScriptProperties(),key=p.getProperty('MOLLIE_API_KEY')||'',sheetId=p.getProperty('ORDERS_SHEET_ID')||'';
 if(!key.startsWith('test_'))throw new Error('Nur Mollie-Testschlüssel zulässig.');
 if(!sheetId)throw new Error('ORDERS_SHEET_ID fehlt.');
 return {key,sheetId};
}
function locked_(fn){const lock=LockService.getScriptLock();lock.waitLock(20000);try{return fn();}finally{lock.releaseLock();}}
function orders_(cfg){
 const ss=SpreadsheetApp.openById(cfg.sheetId);
 let s=ss.getSheetByName('Gutschein-Test');
 if(!s){s=ss.insertSheet('Gutschein-Test');s.appendRow(HEADERS);s.setFrozenRows(1);}
 if(s.getRange(1,1,1,HEADERS.length).getValues()[0].join('|')!==HEADERS.join('|'))throw new Error('Bestelltabelle hat ein anderes Format.');
 return s;
}
function find_(s,id){
 if(s.getLastRow()<2)return null;
 const cell=s.getRange(2,1,s.getLastRow()-1,1).createTextFinder(id).matchEntireCell(true).findNext();
 return cell?{row:cell.getRow(),data:s.getRange(cell.getRow(),1,1,HEADERS.length).getValues()[0]}:null;
}
function mollie_(cfg,path,payload,id){
 const headers={Authorization:'Bearer '+cfg.key,Accept:'application/json'};
 if(id)headers['Idempotency-Key']=id;
 const options={method:payload?'post':'get',headers,muteHttpExceptions:true,followRedirects:false};
 if(payload){options.contentType='application/json';options.payload=JSON.stringify(payload);}
 const r=UrlFetchApp.fetch('https://api.mollie.com/v2/'+path,options);
 if(r.getResponseCode()<200||r.getResponseCode()>=300)throw new Error('Mollie HTTP '+r.getResponseCode()+'. Bitte im Test-Dashboard prüfen.');
 return JSON.parse(r.getContentText());
}
function euro_(cents){return (cents/100).toFixed(2);}
function checkoutUrl_(value){if(typeof value!=='string'||!/^https:\/\/(?:[a-z0-9-]+\.)*mollie\.com(?:\/|$)/i.test(value))throw new Error('Ungültiger Checkout-Link.');return value;}
function startCheckout(data){
 const cfg=config_(),id=String(data&&data.id||''),cents=data&&data.cents,msg=String(data&&data.message||'').trim();
 if(!/^[a-f0-9-]{36}$/.test(id)||!Number.isSafeInteger(cents)||cents<100||cents>50000||msg.length>160||msg.split('\n').length>5)throw new Error('Ungültige Testbestellung.');
 const encoded=Utilities.base64EncodeWebSafe(msg,Utilities.Charset.UTF_8);
 return locked_(()=>{
  const s=orders_(cfg);let rec=find_(s,id);
  if(!rec){s.appendRow([id,new Date(),cents,encoded,'','','creating','',new Date()]);rec=find_(s,id);SpreadsheetApp.flush();}
  if(!rec||Number(rec.data[2])!==cents||String(rec.data[3])!==encoded)throw new Error('Bestellung wurde geändert. Bitte Seite neu öffnen.');
  if(rec.data[4]){if(['open','pending','authorized'].includes(rec.data[6]))return {checkoutUrl:checkoutUrl_(rec.data[5]),order:id};throw new Error('Bestellung existiert bereits. Status prüfen.');}
  // Do not automatically retry stale or ambiguous payment creation.
  if(Date.now()-new Date(rec.data[1]).getTime()>600000)throw new Error('Unklarer alter Testvorgang. Mollie-Dashboard prüfen.');
  const p=mollie_(cfg,'payments',{amount:{currency:'EUR',value:euro_(cents)},description:'Sonnenstein Loft Gutschein TEST '+id.slice(0,8),redirectUrl:ScriptApp.getService().getUrl()+'?order='+id,metadata:{orderId:id,source:'apps-script-test'},method:['creditcard','eps'],locale:'de_AT'},id);
  if(p.mode!=='test'||!/^tr_[a-zA-Z0-9]+$/.test(p.id)||p.amount?.currency!=='EUR'||p.amount?.value!==euro_(cents)||p.metadata?.orderId!==id)throw new Error('Zahlung stimmt nicht mit Testbestellung überein.');
  const link=checkoutUrl_(p._links?.checkout?.href);
  s.getRange(rec.row,5,1,5).setValues([[p.id,link,'open','',new Date()]]);
  SpreadsheetApp.flush();return {checkoutUrl:link,order:id};
 });
}
function reconcile_(cfg,s,rec){
 const row=rec.data,id=String(row[0]),pid=String(row[4]);
 if(!/^tr_[a-zA-Z0-9]+$/.test(pid))return {status:'not_confirmed'};
 const p=mollie_(cfg,'payments/'+encodeURIComponent(pid));
 if(p.id!==pid||p.mode!=='test'||p.metadata?.orderId!==id||p.metadata?.source!=='apps-script-test'||p.amount?.currency!=='EUR'||p.amount?.value!==euro_(Number(row[2])))throw new Error('Zahlungsabgleich fehlgeschlagen.');
 const status=String(p.status),code=status==='paid'?(String(row[7])||'TEST-'+id.toUpperCase()):String(row[7]||'');
 s.getRange(rec.row,7,1,3).setValues([[status,code,new Date()]]);
 SpreadsheetApp.flush();
 return {status,cents:Number(row[2]),code:status==='paid'?code:'',message:status==='paid'?Utilities.newBlob(Utilities.base64DecodeWebSafe(String(row[3]))).getDataAsString('UTF-8'):''};
}
function getOrderStatus(id){
 id=String(id||'');if(!/^[a-f0-9-]{36}$/.test(id))throw new Error('Ungültige Bestellung.');
 const cfg=config_();return locked_(()=>{const s=orders_(cfg),rec=find_(s,id);if(!rec)throw new Error('Bestellung nicht gefunden.');return reconcile_(cfg,s,rec);});
}
// Install a time-driven trigger from the editor for this private function.
// Polling is independent of the customer returning; no webhook needed for this proof of concept.
function pollPayments_(){
 const cfg=config_();locked_(()=>{const s=orders_(cfg);if(s.getLastRow()<2)return;const rows=s.getRange(2,1,s.getLastRow()-1,HEADERS.length).getValues();let count=0;
 for(let i=0;i<rows.length&&count<10;i++){const row=rows[i];if(!['open','pending','authorized'].includes(row[6])||!row[4])continue;count++;try{reconcile_(cfg,s,{row:i+2,data:row});}catch(err){console.warn('Test payment reconciliation failed for '+row[0]);}}
 });
}
