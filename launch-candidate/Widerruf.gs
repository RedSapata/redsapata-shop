// Withdrawal declarations are independent of payment mode and payment status.
const WITHDRAW_HEAD = ['ID','Eingang','Name','Vertragsangaben','E-Mail','Bearbeitung','E-Mail-Status'];
function submitWithdrawal(data) {
  const clean = (value,max) => {
    if(typeof value!=='string'||!value.trim()||value.trim().length>max) throw new Error('Eingaben prüfen.');
    return value.trim();
  };
  if(!data||typeof data.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.id)) throw new Error('Eingaben prüfen.');
  const id=data.id, name=clean(data.name,150), contract=clean(data.contract,500), email=clean(data.email,254);
  if(!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) throw new Error('E-Mail prüfen.');
  const received=new Date();
  const lock=LockService.getScriptLock();
  lock.waitLock(20000);
  let s,row;
  try {
    const book=SpreadsheetApp.openById(prop_('SHEET_ID'));
    s=book.getSheetByName('Widerrufe');
    if(!s){s=book.insertSheet('Widerrufe');s.appendRow(WITHDRAW_HEAD);s.setFrozenRows(1);}
    if(s.getRange(1,1,1,WITHDRAW_HEAD.length).getValues()[0].join('|')!==WITHDRAW_HEAD.join('|')) throw new Error('Tabellenstruktur verändert');
    const rows=s.getDataRange().getValues().slice(1);
    const old=rows.find(r=>r[0]===id);
    if(old){
      if(old[2]!==name||old[3]!==contract||old[4]!==email) throw new Error('Angaben stimmen nicht überein.');
      return {id:id, received:new Date(old[1]).toISOString(), confirmed:old[6]==='gesendet'};
    }
    const now=received.getTime();
    if(rows.filter(r=>now-new Date(r[1]).getTime()<600000).length>=15 ||
       rows.filter(r=>String(r[4]).toLowerCase()===email.toLowerCase()&&now-new Date(r[1]).getTime()<3600000).length>=5)
      throw new Error('Bitte alternative E-Mail nutzen.');
    row=s.getLastRow()+1;
    s.getRange(row,1,1,7).setValues([[id,received,safe_(name),safe_(contract),safe_(email),'eingegangen','ausstehend']]);
    SpreadsheetApp.flush();
  } finally {lock.releaseLock();}
  const stamp=Utilities.formatDate(received,'Europe/Vienna','dd.MM.yyyy HH:mm:ss z');
  const body='Hiermit bestätigen wir den Eingang deiner folgenden Rücktrittserklärung.\n\n'+
    'Erklärung: Hiermit widerrufe ich den angegebenen Vertrag.\n'+
    'Name: '+name+'\nVertragsangaben: '+contract+'\nE-Mail: '+email+
    '\nEingang: '+stamp+' (Europe/Vienna)\nReferenz: '+id+
    '\n\nDie Bestätigung dokumentiert den Eingang, nicht die abschließende Bearbeitung.\nKontakt: office@redsapata.com\nRedSapata / Sonnenstein Loft';
  let confirmed=false;
  try {
    GmailApp.sendEmail(email,'Eingangsbestätigung – Widerruf Sonnenstein Loft',body,{name:'Sonnenstein Loft',bcc:'office@redsapata.com'});
    confirmed=true;
  } catch(err){console.error('Widerruf '+id+': Bestätigung nicht versendet');}
  // Find again by ID in case office sorted the sheet meanwhile.
  try {
    const cell=s.getRange(2,1,s.getLastRow()-1,1).createTextFinder(id).matchEntireCell(true).findNext();
    if(cell)s.getRange(cell.getRow(),7).setValue(confirmed?'gesendet':'manuell bestätigen');
  } catch(err){console.error('Widerruf '+id+': E-Mail-Status prüfen');}
  return {id:id,received:received.toISOString(),confirmed:confirmed};
}
