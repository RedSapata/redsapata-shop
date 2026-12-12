// Launch candidate. Keep old test deployment private until tested.
const MIN = 19, MAX = 500;
const HEAD = ['ID','Datum','E-Mail','Betrag','Widmung','Zahlung','Status','Code','Eingelöst','Modus','Checkout','PDF-ID','Aktualisiert'];
const prop_ = k => PropertiesService.getScriptProperties().getProperty(k);
function mode_() { return prop_('SHOP_MODE') === 'live' ? 'live' : 'test'; }
function key_(mode) {
  const key = prop_(mode === 'live' ? 'MOLLIE_LIVE_API_KEY' : 'MOLLIE_API_KEY') || '';
  if (!key.startsWith(mode+'_')) throw new Error('Zahlungsschlüssel nicht konfiguriert');
  return key;
}
function url_(k) {
  const v=prop_(k)||'';
  if (!/^https:\/\/[^\s]+$/i.test(v)) throw new Error('URL fehlt: '+k);
  return v;
}
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Shop')
    .setTitle('Tanz verschenken | Sonnenstein Loft')
    .addMetaTag('viewport','width=device-width, initial-scale=1');
}
function getShopConfig() {
  const mode=mode_();
  return {mode:mode, terms:mode==='live'?url_('SHOP_TERMS_URL'):'',
    privacy:mode==='live'?url_('SHOP_PRIVACY_URL'):''};
}
function sheet_(mode) {
  const book=SpreadsheetApp.openById(prop_('SHEET_ID'));
  const name=mode==='live'?'Shop Live':'Shop Test v2';
  let s=book.getSheetByName(name);
  if (!s) {
    s=book.insertSheet(name);
    s.appendRow(HEAD);
    s.setFrozenRows(1);
    s.getRange('D:D').setNumberFormat('0.00');
  }
  if (s.getRange(1,1,1,HEAD.length).getValues()[0].join('|')!==HEAD.join('|')) throw new Error('Tabellenstruktur verändert');
  return s;
}
function safe_(v) { return /^[\s]*[=+\-@]/.test(v)||/^[\t\r\n]/.test(v) ? "'"+v : v; }
function cents_(a) { return Math.round(Number(a)*100); }
function update_(s,i,r) {
  r[12]=new Date();
  const values=r.slice();
  values[2]=safe_(String(values[2]));
  values[4]=safe_(String(values[4]));
  s.getRange(i,1,1,HEAD.length).setValues([values]);
  SpreadsheetApp.flush();
}
function rows_(s) { return s.getDataRange().getValues().slice(1); }
function checkoutOk_(u) { return typeof u==='string' && /^https:\/\/(?:[a-z0-9-]+\.)*mollie\.com\//i.test(u); }
function mollie_(mode,path,body,id) {
  const o={headers:{Authorization:'Bearer '+key_(mode)},muteHttpExceptions:true,followRedirects:false};
  if(body){o.method='post';o.contentType='application/json';o.payload=JSON.stringify(body);o.headers['Idempotency-Key']=id;}
  const res=UrlFetchApp.fetch('https://api.mollie.com/v2/'+path,o);
  const n=res.getResponseCode();
  if(n<200||n>=300) throw new Error('Mollie HTTP '+n);
  return JSON.parse(res.getContentText());
}
function matches_(p,r) {
  return p && p.resource==='payment' && p.mode===r[9] &&
    p.amount && p.amount.currency==='EUR' && p.amount.value===Number(r[3]).toFixed(2) &&
    p.metadata && p.metadata.order===r[0] &&
    /^tr_[a-zA-Z0-9]+$/.test(p.id) && (!r[5]||p.id===r[5]);
}
function startVoucherOrder(data) {
  const mode=mode_();
  if(!data || data.mode!==mode) throw new Error('Shop wurde aktualisiert. Bitte Seite neu laden.');
  key_(mode); const thanks=url_('THANKS_URL');
  if(mode==='live') {url_('SHOP_TERMS_URL');url_('SHOP_PRIVACY_URL');}
  const a=data&&data.amount, msg=data&&data.message, id=data&&data.requestId;
  const email=mode==='test'?'office@redsapata.com':String(data&&data.email||'').trim();
  if(!data||typeof a!=='number'||!Number.isFinite(a)||a<MIN||a>MAX||
    Math.abs(a*100-cents_(a))>1e-6||typeof msg!=='string'||msg.length>160||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id||'')||
    email.length>254||!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)||
    (mode==='live'&&data.accepted!==true)) throw new Error('Bitte Eingaben prüfen.');
  const lock=LockService.getScriptLock();lock.waitLock(20000);
  try {
    const s=sheet_(mode), rows=rows_(s);
    const found=rows.findIndex(r=>r[0]===id);
    let r,i;
    if(found>=0) {
      r=rows[found];i=found+2;
      if(r[2]!==email||cents_(r[3])!==cents_(a)||r[4]!==msg||r[9]!==mode) throw new Error('Bestellung stimmt nicht überein.');
      if(r[6]==='offen'&&checkoutOk_(r[10])) return {url:r[10]};
      if(r[6]!=='wird angelegt'||Date.now()-new Date(r[1]).getTime()>45*60000) throw new Error('Bestellung bitte vom Büro prüfen lassen.');
    } else {
      const now=Date.now();
      if(rows.filter(r=>now-new Date(r[1]).getTime()<600000).length>=20 ||
        rows.filter(r=>String(r[2]).toLowerCase()===email.toLowerCase()&&now-new Date(r[1]).getTime()<3600000).length>=5)
        throw new Error('Zu viele Bestellungen. Bitte später erneut versuchen.');
      r=[id,new Date(),email,a,msg,'','wird angelegt','','',mode,'','',new Date()];
      i=s.getLastRow()+1;update_(s,i,r);
    }
    const p=mollie_(mode,'payments',{amount:{currency:'EUR',value:a.toFixed(2)},description:'Gutschein Sonnenstein Loft '+id.slice(0,8),redirectUrl:thanks,method:['eps','creditcard'],metadata:{order:id}},id);
    const url=p._links&&p._links.checkout&&p._links.checkout.href;
    if(!matches_(p,r)||!checkoutOk_(url)||p.status!=='open') throw new Error('Checkout nicht bestätigt.');
    r[5]=p.id;r[6]='offen';r[10]=url;update_(s,i,r);
    return {url};
  } finally {lock.releaseLock();}
}
// Existing one-minute trigger calls this. Browser calls lack the real trigger UID.
function checkOpenOrders(e) {
  if(!e||!e.triggerUid||!ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='checkOpenOrders'&&t.getUniqueId()===String(e.triggerUid))) return;
  const lock=LockService.getScriptLock();if(!lock.tryLock(1000)) return;
  try {
    const book=SpreadsheetApp.openById(prop_('SHEET_ID'));
    const deadline=Date.now()+240000;
    for(const mode of ['live','test']) {
      const s=book.getSheetByName(mode==='live'?'Shop Live':'Shop Test v2');
      if(!s||!(prop_(mode==='live'?'MOLLIE_LIVE_API_KEY':'MOLLIE_API_KEY')||'').startsWith(mode+'_')) continue;
      const rows=rows_(s);
      for(let j=0;j<rows.length&&Date.now()<deadline;j++){
        if(rows[j][6]!=='offen')continue;
        try{process_(s,j+2,rows[j],rows);}catch(err){console.error('Bestellung '+rows[j][0]+': '+String(err.message||err).slice(0,180));}
      }
    }
  } finally {lock.releaseLock();}
}
function process_(s,i,r,rows) {
  if(!/^tr_[a-zA-Z0-9]+$/.test(r[5])) throw new Error('Ungültige Zahlungs-ID');
  const p=mollie_(r[9],'payments/'+r[5]);
  if(!matches_(p,r)||rows.some(x=>x[0]!==r[0]&&x[5]===r[5])) {
    r[6]='manuell prüfen';update_(s,i,r);return;
  }
  if(['canceled','expired','failed'].includes(p.status)){r[6]='abgebrochen';update_(s,i,r);return;}
  if(p.status!=='paid')return;
  if((p.amountRefunded&&Number(p.amountRefunded.value)>0)||(p.amountChargedBack&&Number(p.amountChargedBack.value)>0)){
    r[6]='manuell prüfen';update_(s,i,r);return;
  }
  if(!r[7]){
    let code;
    do {code=(r[9]==='test'?'TEST-':'RS-')+Utilities.getUuid().replace(/-/g,'').slice(0,16).toUpperCase();} while(rows.some(x=>x[7]===code));
    r[7]=code;update_(s,i,r);
  }
  if(!r[11]){r[11]=pdf_(r);update_(s,i,r);}
  const blob=DriveApp.getFileById(r[11]).getBlob().setName('Gutschein-'+r[7]+'.pdf');
  // No automatic resend after an ambiguous mail result. Office reconciles Gmail Sent manually.
  r[6]='wird gesendet';update_(s,i,r);
  const test=r[9]==='test';
  const options={attachments:[blob],name:'Sonnenstein Loft'};
  if(prop_('TEAM_EMAIL'))options.bcc=prop_('TEAM_EMAIL');
  GmailApp.sendEmail(r[2],(test?'TEST – ':'')+'Dein Gutschein für das Sonnenstein Loft',
    'Vielen Dank! Im Anhang findest du deinen Gutschein.\n\nGutscheincode: '+r[7]+'\nBestellnummer: '+r[0]+
    (test?'\nTEST – nicht einlösbar.':'')+'\n\nWiderruf: Öffne den Gutschein-Shop und wähle „Vertrag widerrufen“.\n'+(prop_('SHOP_PUBLIC_URL')||ScriptApp.getService().getUrl()||'https://www.sonnensteinloft.at/tanzgutschein')+'\nAlternativ per E-Mail an office@redsapata.com.\n\nRedSapata / Sonnenstein Loft',options);
  r[6]='gesendet';update_(s,i,r);
}
function pdf_(r){
  const props=PropertiesService.getScriptProperties();
  let folderId=prop_('PDF_FOLDER_ID');
  if(!folderId){folderId=DriveApp.createFolder('Sonnenstein Loft – Gutschein-PDFs (intern)').getId();props.setProperty('PDF_FOLDER_ID',folderId);}
  const folder=DriveApp.getFolderById(folderId);
  const copy=DriveApp.getFileById(prop_('TEMPLATE_ID')).makeCopy('Gutschein-'+r[7],folder);
  try{
    const deck=SlidesApp.openById(copy.getId());
    const values={'{{WERT}}':Number(r[3]).toFixed(2).replace('.',',')+' €','{{CODE}}':r[7]+(r[9]==='test'?' (TEST – nicht einlösbar)':''),'{{DATUM}}':Utilities.formatDate(new Date(r[1]),'Europe/Vienna','dd.MM.yyyy'),'{{WIDMUNG}}':String(r[4])};
    Object.keys(values).forEach(k=>{if(deck.replaceAllText(k,values[k])<1)throw new Error('Vorlagenplatzhalter fehlt: '+k);});
    deck.saveAndClose();
    return folder.createFile(copy.getAs('application/pdf').setName('Gutschein-'+r[7]+'.pdf')).getId();
  } finally {copy.setTrashed(true);}
}
