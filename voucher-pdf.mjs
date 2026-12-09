// Dependency-free A4 voucher renderer, staging only. Artwork reconstructed from the supplied design.
const W=595.28,H=841.89;
const extras={'€':128,'‚':130,'ƒ':131,'„':132,'…':133,'†':134,'‡':135,'ˆ':136,'‰':137,'Š':138,'‹':139,'Œ':140,'Ž':142,'‘':145,'’':146,'“':147,'”':148,'•':149,'–':150,'—':151,'˜':152,'™':153,'š':154,'›':155,'œ':156,'ž':158,'Ÿ':159};
function byte(ch){const n=ch.codePointAt(0);return n>=32&&n<=126||n>=160&&n<=255?n:extras[ch];}
export function normalizeMessage(value){
 if(value==null)return '';
 if(typeof value!=='string')throw Error('Ungültiger Widmungstext.');
 const msg=value.replace(/\r\n?/g,'\n').trim().normalize('NFC');
 if(msg.length>160||msg.split('\n').length>5)throw Error('Bitte maximal 160 Zeichen und 5 Zeilen eingeben.');
 for(const ch of msg)if(ch!=='\n'&&byte(ch)===undefined)throw Error('Bitte einen Text ohne Emoji oder nicht unterstützte Sonderzeichen eingeben.');
 return msg;
}
function pdfString(s){return '('+[...s].map(ch=>{const n=byte(ch);if(n===undefined)throw Error('Unsupported PDF character');return '\\'+n.toString(8).padStart(3,'0')}).join('')+')';}
function width(s,size,bold=false){return [...s].reduce((a,c)=>a+(' ilI.,:;!|'.includes(c)?.28:'MW@%'.includes(c)?.88:'ABCDEFGHKNOPQRSTUVXYZ'.includes(c)?.70:.57),0)*size*(bold?1.03:1);}
function wrapText(msg,size,max){
 const out=[];for(const paragraph of msg.split('\n')){let line='';for(const word of paragraph.split(/ +/)){if(!word)continue;const candidate=line?line+' '+word:word;if(width(candidate,size)<=max){line=candidate;continue;}if(line){out.push(line);line='';}for(const ch of word){if(width(line+ch,size)>max){out.push(line);line='';}line+=ch;}}out.push(line);}return out;
}
export function makeTestVoucher({cents,code,message='',createdAt}){
 if(!Number.isSafeInteger(cents)||cents<100||cents>50000||!/^TEST-[A-F0-9-]{36}$/.test(code))throw Error('Test voucher required');
 message=normalizeMessage(message);
 const commands=[];const num=n=>Number(n.toFixed(2));const txt=(s,x,y,size,bold=false)=>commands.push('BT /'+(bold?'F2':'F1')+' '+size+' Tf 0 g 1 0 0 1 '+num(x)+' '+num(H-y)+' Tm '+pdfString(s)+' Tj ET');
 const center=(s,y,size,bold=false)=>txt(s,(W-width(s,size,bold))/2,y,size,bold);
 const poly=(points,x,y,scale,gray,line)=>{commands.push(gray+' G '+line+' w '+points.map(([a,b],i)=>num(x+a*scale)+' '+num(H-y-b*scale)+(i?' l':' m')).join(' ')+' h S');};
 const motif=[[[0,30],[36,0],[64,32],[28,62]],[[24,0],[55,-28],[87,4],[55,36]],[[32,40],[88,40],[88,96],[32,96]],[[48,15],[100,15],[100,68],[48,68]],[[4,45],[40,9],[76,45],[40,81]]];
 commands.push('1 g 0 0 '+W+' '+H+' re f');
 for(const [x,y,s] of [[-60,-18,2.4],[-109,159,2.5],[350,495,3.2],[327,736,2.4]])for(const p of motif)poly(p,x,y,s,.87,3.1);
 for(const p of motif)poly(p,426,55,.98,0,1.55);
 center('GUTSCHEIN',211,39,true);
 center('REDSAPATA – KUNST-, KULTUR UND',258,14,true);
 center('TANZINITIATIVE',278,14,true);
 center('WERTGUTSCHEIN FÜR KURSE & WORKSHOPS',325,15,true);
 let lines=wrapText(message||'Viel Freude mit deinem Gutschein!',17,450),size=17;
 if(lines.length>7){size=14;lines=wrapText(message||'Viel Freude mit deinem Gutschein!',size,450);}
 const start=417-(lines.length-1)*(size+8)/2;lines.forEach((s,i)=>center(s,start+i*(size+8),size));
 center('VOR ORT EINLÖSBAR',526,15,true);
 center('PROGRAMM ONLINE UNTER:',556,13,true);
 center('SONNENSTEINLOFT.AT/KURSE-WORKSHOPS',576,13,true);
 center('TESTGUTSCHEIN – NICHT EINLÖSBAR',623,16,true);
 const date=new Intl.DateTimeFormat('de-AT',{timeZone:'Europe/Vienna',day:'2-digit',month:'2-digit',year:'numeric'}).format(new Date(createdAt));
 const eur=new Intl.NumberFormat('de-AT',{style:'currency',currency:'EUR'}).format(cents/100).replace(/\u00a0/g,' ');
 txt('Wert: '+eur,48,671,21,true);
 txt('Gutscheincode: '+code,48,699,11.5);
 txt('Ausgestellt am: '+date+' (Test)',48,724,15);
 txt('Gültig für von RedSapata / Sonnenstein Loft veranstaltete Kurse & Workshops.',48,775,10.5);
 txt('Der Gutschein kann nur eingelöst werden, solange das jeweilige Angebot verfügbar ist.',48,793,10.5);
 const stream=commands.join('\n')+'\n';
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+W+' '+H+'] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>','<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'endstream'];
 let result='%PDF-1.4\n',offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(result));result+=(i+1)+' 0 obj\n'+objects[i]+'\nendobj\n';}
 const xref=Buffer.byteLength(result);result+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(x=>String(x).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
 return Buffer.from(result,'ascii');
}
