// MyFinZen — limpieza de documentos del dispositivo (se carga después de app.js).
// Los extractos, actividades e imágenes de las cuentas que se descargan se quedan en el dispositivo SIN cifrar.
// Una vez importados, MyFinZen ya guarda (cifrado) lo que necesita, así que la app ayuda a borrarlos:
//  · Tras una importación correcta (settings.clean.after): ofrece borrar del dispositivo los archivos importados
//    (o los que ya estaban importados). En el ordenador con Chrome/Edge los borra ella: por el handle del archivo
//    soltado o abierto con la app (FILE_H) o buscándolo en la carpeta de limpieza (mismo nombre, tamaño y SHA-256).
//  · Revisión periódica (settings.clean.freq: d/w/m/q): revisa la carpeta elegida (normalmente Descargas) y propone
//    borrar lo ya importado (marcado) y lo que parece un extracto o un recibo (sin marcar).
//  · En Android el sistema no deja a ninguna app (tampoco a Chrome) abrir la carpeta Descargas entera, pero sí elegir
//    archivos sueltos de ella con showOpenFilePicker y borrarlos con handle.remove(): modo 'pick' (cleanMode). Al
//    importar, los selectores de archivos de importación usan ese selector (cleanPickInto) para tener el handle y poder
//    borrar después; en la revisión, eliges los archivos de Descargas (puedes marcarlos todos) y la app dice cuáles
//    ya están importados. Sin ninguna API (iPhone, Firefox, Safari) la app solo puede recordarlo y explicar cómo.
// Nada se borra sin que lo confirmes. Fuera de la bóveda solo queda el handle de la carpeta (IDB 'cleanDir', sin
// datos). Los nombres de los archivos encontrados viven solo en memoria (CLEAN) y se descartan al bloquear.
// La fecha de la última revisión es de cada dispositivo: S.secret.cleanLast (cifrada, no se sincroniza).
"use strict";
const CLEAN={dir:undefined,res:null,recent:[],busy:false,auto:'',msg:''};
const CLEAN_FS=typeof window.showDirectoryPicker==='function'&&typeof window.FileSystemHandle==='function';
const CLEAN_PICK=typeof window.showOpenFilePicker==='function'&&typeof window.FileSystemHandle==='function'&&typeof FileSystemHandle.prototype.remove==='function';
let CLEAN_DEV=DEVICE; // (las pruebas lo cambian para simular Android)
// 'dir' = revisa una carpeta (ordenador) · 'pick' = eliges los archivos (Android) · '' = solo instrucciones
function cleanMode(){ return CLEAN_DEV==='android'?(CLEAN_PICK?'pick':''):CLEAN_FS?'dir':CLEAN_PICK?'pick':''; }
const cleanWhere=()=>CLEAN_DEV==='android'||CLEAN_DEV==='ios'?L('del teléfono','from the phone'):L('del ordenador','from the computer');
// Handles de los archivos elegidos con el selector del sistema (solo en memoria): por objeto y por nombre|tamaño|fecha,
// porque el File que llega al <input> por DataTransfer no tiene por qué ser el mismo objeto
const CLEAN_KEY=new Map(), cleanKey=f=>f.name+'|'+f.size+'|'+(f.lastModified||0);
function cleanRemember(f,h){ FILE_H.set(f,h); CLEAN_KEY.delete(cleanKey(f)); CLEAN_KEY.set(cleanKey(f),h); if(CLEAN_KEY.size>200) CLEAN_KEY.delete(CLEAN_KEY.keys().next().value); }
function cleanHandleOf(f){ return f&&(FILE_H.get(f)||CLEAN_KEY.get(cleanKey(f)))||null; }
// Borra el archivo de un handle; si falta el permiso de escritura, lo pide (hace falta un gesto del usuario) y lo reintenta
async function cleanRemove(h){ if(!h||typeof h.remove!=='function') return false; try{ await h.remove(); return true; }catch(e){}
  try{ if(h.requestPermission&&(await h.requestPermission({mode:'readwrite'}))==='granted'){ await h.remove(); return true; } }catch(e){} return false; }
const CLEAN_EXT=/\.(pdf|csv|ofx|qfx|qbo|xlsx?|jpe?g|png|heic|heif|webp)$/i, CLEAN_IMG=/\.(jpe?g|png|heic|heif|webp)$/i;
const CLEAN_SKIPDIR=/^(node_modules|Library|AppData|Applications|\$RECYCLE\.BIN|System Volume Information)$/i;
const CLEAN_WORDS=/(statement|stmt|estado|extracto|activity|actividad|transaction|transacc|movimiento|holdings|positions|1099|1098|5498|w-?2(?![0-9])|\btax|impuesto|bank|checking|savings|credit|card|tarjeta|account|acct|cuenta|recibo|receipt|ticket|factura|invoice|n[oó]mina|payroll|paystub|mortgage|hipoteca|escrow|brokerage|401k|\bira\b|chase|bofa|bankofamerica|amex|citi|schwab|fidelity|vanguard|empower|pennymac|wells ?fargo|robinhood|discover|capital ?one|sofi|\bally\b|(?:^|[^a-z0-9])m1(?:[^a-z0-9]|$))/i;
const CLEAN_DOC=/(statement period|account (number|summary)|beginning balance|ending balance|closing balance|new balance|previous balance|minimum payment|payment due|total portfolio|holdings|form\s*(1099|1098|w-?2|5498)|wage and tax|estado de cuenta|saldo (inicial|final|anterior)|n[uú]mero de cuenta|loan number|escrow)/i;
const CLEAN_FREQ=()=>[['',L('Nunca','Never')],['d',L('Diaria','Daily')],['w',L('Semanal','Weekly')],['m',L('Mensual','Monthly')],['q',L('Trimestral','Quarterly')]];
function cleanPrefs(){ if(!S.settings.clean) S.settings.clean={after:true,freq:''}; return S.settings.clean; }
function cleanLast(){ return S&&S.secret&&S.secret.cleanLast||null; }
function cleanSetLast(d){ S.secret=Object.assign({},S.secret,{cleanLast:d||today()}); save(); }
const cleanAddM=(iso,n)=>{ const d=new Date(iso+'T00:00:00Z'), day=d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth()+n); const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate(); d.setUTCDate(Math.min(day,last)); return d.toISOString().slice(0,10); };
// Próxima revisión: un día, una semana, un mes o tres meses después de la última
function cleanNext(){ const f=S&&cleanPrefs().freq, l=cleanLast(); if(!f) return null; if(!l) return today();
  return f==='d'?addDays(l,1):f==='w'?addDays(l,7):cleanAddM(l,f==='m'?1:3); }
function cleanDue(){ const n=cleanNext(); return !!n&&n<=today(); }
// Periodo actual (para la clave del aviso: si lo ignoras, vuelve en el periodo siguiente)
function cleanPeriod(){ const f=cleanPrefs().freq, t=today(); if(f==='d') return t; if(f==='w'){ const d=new Date(t+'T00:00:00Z'); return addDays(t,-((d.getUTCDay()+6)%7)); }
  if(f==='m') return t.slice(0,7); return t.slice(0,4)+'q'+(Math.floor((+t.slice(5,7)-1)/3)+1); }
function cleanTip(){ return DEVICE==='ios'?L('En el iPhone, abre <b>Archivos</b> → <b>Descargas</b> (o «Recientes»), mantén pulsado cada extracto y elige <b>Eliminar</b>; después vacía «Eliminado recientemente». Las fotos de tickets y recibos, en <b>Fotos</b>.','On iPhone, open <b>Files</b> → <b>Downloads</b> (or "Recents"), press and hold each statement and choose <b>Delete</b>; then empty "Recently Deleted". Photos of receipts are in <b>Photos</b>.')
  :DEVICE==='android'?L('O a mano: en Android, abre <b>Archivos</b> (Files de Google) → <b>Descargas</b>, mantén pulsado para elegir los PDF, CSV e imágenes de tus cuentas y toca <b>Eliminar</b>; vacía también la <b>Papelera</b>.','Or by hand: on Android, open <b>Files</b> (Files by Google) → <b>Downloads</b>, press and hold to pick the PDFs, CSVs and images of your accounts and tap <b>Delete</b>; empty the <b>Trash</b> too.')
  :L('Este navegador no deja a las apps web borrar archivos. Con <b>Chrome</b> o <b>Edge</b>, MyFinZen revisa la carpeta y los borra por ti; si no, abre tu carpeta de <b>Descargas</b>, bórralos a mano y vacía la papelera.','This browser doesn\'t let web apps delete files. With <b>Chrome</b> or <b>Edge</b>, MyFinZen checks the folder and deletes them for you; otherwise open your <b>Downloads</b> folder, delete them by hand and empty the trash.'); }
function cleanOnLock(){ CLEAN.res=null; CLEAN.recent=[]; CLEAN.auto=''; CLEAN.msg=''; CLEAN_KEY.clear(); }

/* ---------- Carpeta de limpieza y permisos ---------- */
async function cleanDirGet(){ if(CLEAN.dir===undefined){ try{ CLEAN.dir=(await IDB.get('cleanDir'))||null; }catch(e){ CLEAN.dir=null; } } return CLEAN.dir; }
async function cleanPickDir(){ const h=await window.showDirectoryPicker({id:'mfz-clean',mode:'readwrite',startIn:'downloads'}); await IDB.set('cleanDir',h); CLEAN.dir=h; CLEAN.res=null; return h; }
async function cleanPerm(h,ask){ try{ if(await h.queryPermission({mode:'readwrite'})==='granted') return true; return ask?(await h.requestPermission({mode:'readwrite'}))==='granted':false; }catch(e){ return false; } }
// Archivos de la carpeta y de sus subcarpetas (2 niveles), sin carpetas ocultas ni de sistema
async function cleanWalk(dir,cb,depth=2,path='',st={n:0}){
  for await (const [name,h] of dir.entries()){ if(++st.n>8000) return; if(name.startsWith('.')) continue;
    if(h.kind==='file') await cb({dir,name,h,path:path+name}); else if(depth>0&&!CLEAN_SKIPDIR.test(name)) await cleanWalk(h,cb,depth-1,path+name+'/',st); } }

/* ---------- Qué es cada archivo ---------- */
function cleanAccWords(){ const w=new Set(); (S.accounts||[]).forEach(a=>{ if(a.last4) w.add('#'+a.last4); }); return w; }
function cleanNameHit(name,W){ if(CLEAN_WORDS.test(name)) return true; for(const k of W){ if(k[0]==='#'&&new RegExp('(^|\\D)'+k.slice(1)+'(\\D|$)').test(name)) return true; } return false; }
async function cleanSniff(f){
  if(/\.pdf$/i.test(f.name)){ if(!window.pdfjsLib||f.size>15e6) return false;
    try{ const doc=await pdfjsLib.getDocument({data:await f.arrayBuffer(),isEvalSupported:false}).promise; const pg=await doc.getPage(1); const tc=await pg.getTextContent(); const t=tc.items.map(i=>i.str).join(' '); try{ await doc.destroy(); }catch(e){} return CLEAN_DOC.test(t); }catch(e){ return false; } }
  if(/\.csv$/i.test(f.name)){ try{ const t=(await f.slice(0,4096).text()).split(/\r?\n/).slice(0,6).join('\n'); return (/date|fecha|posted/i.test(t)&&/amount|debit|credit|importe|cargo|abono|balance/i.test(t))||(/symbol/i.test(t)&&/quantity|shares/i.test(t)); }catch(e){ return false; } }
  return /\.(ofx|qfx|qbo)$/i.test(f.name); }
// Revisa la carpeta: 'imp' = ya importado (mismo SHA-256 que una importación), 'stmt' = parece un documento de
// una cuenta, 'img' = imagen con nombre de recibo, ticket, extracto o banco. Nada se borra aquí.
function cleanCtx(){ return {imp:new Set((S.imports||[]).map(e=>e.hash).filter(Boolean)),W:cleanAccWords(),hashed:0,bytes:0,sniffed:0}; }
async function cleanKind(f,name,C){ let kind=null;
  if(f.size<=40e6&&C.hashed<400&&C.bytes<8e8){ C.hashed++; C.bytes+=f.size; const h=await fileHash(f); if(h&&C.imp.has(h)) kind='imp'; }
  if(!kind){ const hit=cleanNameHit(name,C.W); if(CLEAN_IMG.test(name)) kind=hit?'img':null; else if(hit) kind='stmt'; else if(C.sniffed<60){ C.sniffed++; if(await cleanSniff(f)) kind='stmt'; } }
  return kind; }
const CLEAN_ORD={imp:0,stmt:1,img:2,other:3}, cleanSort=out=>out.sort((a,b)=>CLEAN_ORD[a.kind]-CLEAN_ORD[b.kind]||b.mod-a.mod);
async function cleanScan(dir,onProg){
  const C=cleanCtx(), out=[]; let seen=0;
  await cleanWalk(dir,async e=>{ seen++; if(!CLEAN_EXT.test(e.name)||out.length>=400) return; let f; try{ f=await e.h.getFile(); }catch(x){ return; } if(!f.size) return;
    if(onProg&&seen%20===0) onProg(seen);
    const kind=await cleanKind(f,e.name,C);
    if(kind) out.push({id:out.length,kind,name:e.name,path:e.path,size:f.size,mod:f.lastModified||0,dir:e.dir,h:e.h,sel:kind==='imp'}); });
  return {at:today(),dir:dir.name,items:cleanSort(out),seen}; }
// Android: el usuario elige los archivos (de Descargas, puede marcarlos todos) y la app dice cuáles ya están importados.
// Lo que no es un extracto sin importar va marcado: los ha elegido él para borrarlos.
async function cleanPickRun(){ if(CLEAN.busy) return; let hs;
  try{ hs=await window.showOpenFilePicker({multiple:true,startIn:'downloads',id:'mfz-clean'}); }catch(e){ if(e&&e.name!=='AbortError') toast(e.message||String(e)); return; }
  CLEAN.busy=true; const box=document.getElementById('clOut'); if(box) box.innerHTML=`<p class="muted">${L(`Revisando ${hs.length} archivos…`,`Checking ${hs.length} files…`)}</p>`;
  const C=cleanCtx(), out=[];
  try{ for(const h of hs.slice(0,400)){ let f; try{ f=await h.getFile(); }catch(x){ continue; } const kind=(await cleanKind(f,f.name,C))||'other';
    out.push({id:out.length,kind,name:f.name,path:f.name,size:f.size,mod:f.lastModified||0,h,sel:kind!=='stmt'}); } }finally{ CLEAN.busy=false; if(box) box.innerHTML=''; }
  if(!S) return; cleanSetLast(); if(!out.length) return; CLEAN.res={at:today(),dir:'',pick:true,items:cleanSort(out),seen:hs.length}; cleanReview(); }

/* ---------- Revisión periódica ---------- */
// Al cambiar de pantalla: si toca revisar y la carpeta ya tiene permiso, la revisa sin preguntar y avisa de lo que encuentre
function cleanTick(){ if(!S||cleanMode()!=='dir'||CLEAN.busy||document.hidden||!cleanDue()) return; const k=cleanPeriod()+cleanPrefs().freq; if(CLEAN.auto===k) return; CLEAN.auto=k;
  setTimeout(async()=>{ try{ const d=await cleanDirGet(); if(!S||!d||!(await cleanPerm(d,false))) return; CLEAN.busy=true; const r=await cleanScan(d); CLEAN.busy=false; if(!S) return;
    if(r.items.length){ CLEAN.res=r; if(['','#resumen','#ajustes'].includes(location.hash)) route(); } else cleanSetLast(); }catch(e){ CLEAN.busy=false; } },800); }
function cleanAlerts(A){ if(!cleanDue()) return; const f=cleanPrefs().freq, key='clean:'+f+':'+cleanPeriod(), R=CLEAN.res, mode=cleanMode();
  if(R&&!R.pick&&R.items.length){ const n=R.items.length, ni=R.items.filter(x=>x.kind==='imp').length;
    A.push({lvl:'warn',key,go:{h:'ajustes',el:'cleanCard',clean:'review'},t:L(`<b>Limpieza: ${n} ${n>1?'documentos':'documento'} de tus cuentas en «${esc(R.dir)}»</b>${ni?` (${ni} ya importado${ni>1?'s':''})`:''}. Siguen sin cifrar en el dispositivo: toca para revisarlos y borrarlos.`,`<b>Clean-up: ${n} account document${n>1?'s':''} in "${esc(R.dir)}"</b>${ni?` (${ni} already imported)`:''}. They are still unencrypted on the device: tap to review and delete them.`)}); return; }
  A.push({lvl:'info',key,go:{h:'ajustes',el:'cleanCard',clean:'scan'},t:mode==='dir'?L('<b>Toca revisar los documentos del dispositivo.</b> Busca extractos, actividades e imágenes de tus cuentas que ya no necesitas y bórralos.','<b>Time to check the documents on this device.</b> Find statements, activity files and images of your accounts you no longer need and delete them.')
    :mode==='pick'?L('<b>Toca limpiar el teléfono:</b> elige en Descargas los extractos, actividades e imágenes de tus cuentas; MyFinZen te dice cuáles ya importaste y los borra.','<b>Time to clean up the phone:</b> choose the statements, activity files and images of your accounts in Downloads; MyFinZen tells you which ones you already imported and deletes them.'):L('<b>Toca limpiar el dispositivo:</b> borra los extractos, actividades e imágenes de tus cuentas que ya importaste. Toca para ver cómo.','<b>Time to clean up the device:</b> delete the statements, activity files and images of your accounts you already imported. Tap to see how.')}); }
// Desde el aviso (el toque cuenta como gesto del usuario, así que se puede pedir el permiso de la carpeta)
async function cleanGo(what){ if(what==='review'&&CLEAN.res) return cleanReview(); if(what==='scan'){ const m=cleanMode(); if(m==='dir') return cleanRun(); if(m==='pick') return cleanPickRun(); } }
async function cleanRun(){ if(CLEAN.busy) return; let d=await cleanDirGet();
  try{ if(!d) d=await cleanPickDir(); }catch(e){ if(e&&e.name!=='AbortError') toast(e.message||String(e)); return; }
  if(!(await cleanPerm(d,true))) return toast(L('Sin permiso para esa carpeta','No permission for that folder'));
  CLEAN.busy=true; const box=document.getElementById('clOut'); const prog=n=>{ if(box) box.innerHTML=`<p class="muted">${L(`Revisando «${esc(d.name)}»… ${n} archivos`,`Checking "${esc(d.name)}"… ${n} files`)}</p>`; }; prog(0);
  let r; try{ r=await cleanScan(d,prog); }catch(e){ CLEAN.busy=false; if(box) box.innerHTML=`<p class="neg">${esc(e.message||String(e))}</p>`; return; }
  CLEAN.busy=false; if(!S) return; CLEAN.res=r.items.length?r:null; if(box) box.innerHTML=''; cleanSetLast();
  if(!r.items.length){ toast(L(`Nada que limpiar en «${d.name}» (${r.seen} archivos revisados)`,`Nothing to clean in "${d.name}" (${r.seen} files checked)`)); if(location.hash==='#ajustes') route(); return; }
  cleanReview(); }
const cleanSize=n=>n>=1e6?(n/1e6).toFixed(1)+' MB':Math.max(1,Math.round(n/1e3))+' KB';
function cleanReview(){ const R=CLEAN.res; if(!R) return; cleanSetLast();
  const G=[['imp',L('Ya importados en MyFinZen','Already imported into MyFinZen'),L('MyFinZen ya guarda, cifrado, lo que tienen: puedes borrarlos.','MyFinZen already keeps what they contain, encrypted: you can delete them.')],
    ['stmt',L('Parecen extractos o documentos de tus cuentas (sin importar)','Look like statements or account documents (not imported)'),L('Revísalos: impórtalos antes de borrarlos si los necesitas.','Check them: import them before deleting if you need them.')],
    ['img',L('Imágenes que parecen recibos, tickets o de tus cuentas','Images that look like receipts, tickets or account documents'),L('Solo por el nombre del archivo: míralas antes de borrarlas.','Based only on the file name: look at them before deleting.')],
    ['other',L('Otros archivos que elegiste','Other files you chose'),L('No parecen de tus cuentas.','They don\'t look like your accounts\'.')]];
  const row=x=>`<label style="display:flex;gap:8px;align-items:flex-start;margin:6px 0"><input type="checkbox" data-cl="${x.id}" style="width:auto;margin-top:3px" ${x.sel?'checked':''}><span style="min-width:0;overflow-wrap:anywhere"><b>${esc(x.name)}</b><span class="muted" style="display:block">${esc(x.path!==x.name?x.path:'')}${x.path!==x.name?' · ':''}${cleanSize(x.size)}${x.mod?' · '+dLabel(new Date(x.mod).toISOString().slice(0,10)):''}</span></span></label>`;
  openModal(`<h2>${L('Limpieza de documentos','Document clean-up')}</h2><p class="sub">${R.pick?L(`Has elegido ${R.items.length} ${R.items.length>1?'archivos':'archivo'}. Marca los que quieras borrar.`,`You chose ${R.items.length} file${R.items.length>1?'s':''}. Tick the ones to delete.`):L(`En «${esc(R.dir)}»: ${R.items.length} ${R.items.length>1?'archivos':'archivo'} que parecen de tus cuentas. Marca los que quieras borrar.`,`In "${esc(R.dir)}": ${R.items.length} file${R.items.length>1?'s':''} that look like your accounts'. Tick the ones to delete.`)}</p>
    <div style="max-height:52vh;overflow:auto">${G.map(([k,t,d])=>{ const it=R.items.filter(x=>x.kind===k); return it.length?`<h3 class="sec" style="margin-top:10px">${t} (${it.length})</h3><p class="muted" style="margin:0 0 4px">${d}</p>${it.map(row).join('')}`:''; }).join('')}</div>
    <p class="muted" style="margin-top:10px">${L('Se borran del todo: no van a la papelera. MyFinZen no borra nada que no marques.','They are deleted for good: they don\'t go to the trash. MyFinZen deletes nothing you don\'t tick.')}</p>
    <div class="row" style="margin-top:8px"><button id="clClose">${L('Cerrar','Close')}</button><button id="clImp" hidden>${L('Importar los marcados sin importar','Import the ticked ones not imported')}</button><button class="dan" id="clDel">${L('Borrar marcados','Delete ticked')}</button></div>`);
  const M=document.getElementById('modal'), sel=()=>R.items.filter(x=>{ const c=M.querySelector(`[data-cl="${x.id}"]`); return c&&c.checked; });
  const upd=()=>{ const s=sel(); $('#clDel').textContent=L(`Borrar marcados (${s.length})`,`Delete ticked (${s.length})`); $('#clDel').disabled=!s.length; $('#clImp').hidden=!s.some(x=>x.kind==='stmt'); };
  M.querySelectorAll('[data-cl]').forEach(c=>c.onchange=upd); upd();
  $('#clClose').onclick=()=>{ if(R.pick) CLEAN.res=null; closeModal(); if(location.hash==='#ajustes') route(); };
  $('#clImp').onclick=async()=>{ const fs=[]; for(const x of sel()) if(x.kind==='stmt'){ try{ const f=await x.h.getFile(); cleanRemember(f,x.h); fs.push(f); }catch(e){} } closeModal(); CLEAN.res=null; if(fs.length) importFiles(fs); };
  $('#clDel').onclick=async()=>{ const s=sel(); if(!s.length) return; if(!await confirmModal(L(`¿Borrar ${s.length} ${s.length>1?'archivos':'archivo'}?`,`Delete ${s.length} file${s.length>1?'s':''}?`),`<p>${L('Se borran del dispositivo para siempre (no van a la papelera):','They are deleted from the device for good (not to the trash):')}</p><ul style="max-height:30vh;overflow:auto">${s.slice(0,30).map(x=>`<li>${esc(x.path)}</li>`).join('')}${s.length>30?`<li>${L(`y ${s.length-30} más`,`and ${s.length-30} more`)}</li>`:''}</ul>`)) return cleanReview();
    let ok=0; const bad=[]; for(const x of s){ try{ if(x.dir) await x.dir.removeEntry(x.name); else if(!await cleanRemove(x.h)) throw 0; ok++; }catch(e){ bad.push(x.name); } }
    const gone=new Set(s.filter(x=>!bad.includes(x.name)).map(x=>x.id)); R.items=R.items.filter(x=>!gone.has(x.id)); CLEAN.res=R.items.length?R:null;
    toast(L(`${ok} ${ok===1?'archivo borrado':'archivos borrados'}${bad.length?` · ${bad.length} no se pudieron borrar`:''}`,`${ok} file${ok===1?'':'s'} deleted${bad.length?` · ${bad.length} couldn't be deleted`:''}`));
    if(CLEAN.res) cleanReview(); else { closeModal(); if(location.hash==='#ajustes'||location.hash==='#resumen'||!location.hash) route(); } };
}

/* ---------- Después de importar ---------- */
// regImport (app.js) avisa de cada importación guardada; importBatch, de los archivos que ya estaban importados
function cleanNote(C){ if(!S||!C||!C.name||!(C.file instanceof Blob)) return; const f=C.file; if(CLEAN.recent.some(x=>x.name===C.name&&x.hash===(C.hash||''))) return;
  CLEAN.recent.push({name:String(C.name).slice(0,200),hash:C.hash||'',size:f?f.size:0,file:f,done:false}); if(CLEAN.recent.length>60) CLEAN.recent=CLEAN.recent.slice(-60);
  clearTimeout(CLEAN.rt); CLEAN.rt=setTimeout(cleanRefresh,0); }
function cleanPending(){ return S&&cleanPrefs().after?CLEAN.recent.filter(x=>!x.done):[]; }
function cleanRefresh(){ const b=document.getElementById('cleanBar'); if(!b||!S) return; const P=cleanPending(); if(BATCH&&BATCH.running){ b.innerHTML=''; return; }
  if(!P.length){ b.innerHTML=CLEAN.msg?`<div class="alert warn" style="margin-top:10px"><span class="ic">!</span><div style="overflow-wrap:anywhere">${CLEAN.msg}</div></div>`:''; return; } CLEAN.msg='';
  const names=P.slice().reverse().slice(0,6).map(x=>`<li>${esc(x.name)}</li>`).join('')+(P.length>6?`<li>${L(`y ${P.length-6} más`,`and ${P.length-6} more`)}</li>`:'');
  b.innerHTML=`<div class="alert info" style="margin-top:10px"><span class="ic">i</span><div style="flex:1;min-width:0"><b>${L(`${P.length===1?'El archivo importado sigue':`Los ${P.length} archivos importados siguen`} en tu dispositivo, sin cifrar.`,`${P.length===1?'The imported file is':`The ${P.length} imported files are`} still on your device, unencrypted.`)}</b> ${L('MyFinZen ya guarda lo que necesita: puedes borrarlos.','MyFinZen already keeps what it needs: you can delete them.')}
    <ul style="margin:6px 0;overflow-wrap:anywhere">${names}</ul>${cleanMode()?'':`<p class="muted" style="margin:4px 0">${cleanTip()}</p>`}
    <div class="row" style="justify-content:flex-start;margin-top:6px">${cleanMode()?`<button class="sm pri" id="clRecDel">${L('Borrarlos','Delete them')} ${cleanWhere()}</button>`:`<button class="sm pri" id="clRecDone">${L('Hecho, ya los borré','Done, I deleted them')}</button>`}<button class="sm" id="clRecNo">${L('Dejarlos','Keep them')}</button></div></div></div>`;
  const done=()=>{ P.forEach(x=>{ x.done=true; }); cleanRefresh(); };
  if($('#clRecNo')) $('#clRecNo').onclick=done; if($('#clRecDone')) $('#clRecDone').onclick=done;
  if($('#clRecDel')) $('#clRecDel').onclick=()=>cleanRecentDelete(P); }
async function cleanRecentDelete(P){
  if(!await confirmModal(L(`¿Borrar ${P.length===1?'el archivo':`los ${P.length} archivos`} ${cleanWhere()}?`,`Delete ${P.length===1?'the file':`the ${P.length} files`} ${cleanWhere()}?`),`<p>${L('Se borran para siempre (no van a la papelera). Lo importado sigue en MyFinZen.','They are deleted for good (not to the trash). What was imported stays in MyFinZen.')}</p><ul>${P.slice(0,20).map(x=>`<li>${esc(x.name)}</li>`).join('')}</ul>`)) return;
  const viaH=x=>{ const h=cleanHandleOf(x.file); return h&&typeof h.remove==='function'?h:null; };
  let dir=null, picked=null; const mode=cleanMode();
  // Android: los que no tienen handle (compartidos desde la app del banco, por ejemplo) se eligen en Descargas
  if(mode==='pick'&&P.some(x=>!viaH(x))){ toast(L('Elige esos archivos en Descargas para borrarlos','Choose those files in Downloads to delete them'));
    try{ picked=await window.showOpenFilePicker({multiple:true,startIn:'downloads',id:'mfz-clean'}); }catch(e){ if(e&&e.name==='AbortError'&&!P.some(viaH)) return; picked=[]; } }
  if(mode==='dir'&&P.some(x=>!viaH(x))){ dir=await cleanDirGet(); if(!dir){ toast(L('Elige la carpeta donde están (normalmente Descargas)','Choose the folder they are in (usually Downloads)')); try{ dir=await cleanPickDir(); }catch(e){ if(e&&e.name==='AbortError') return; dir=null; } } if(dir&&!(await cleanPerm(dir,true))) dir=null; }
  let idx=null; const find=async name=>{ if(!idx){ idx=new Map(); const add=e=>{ if(!idx.has(e.name)) idx.set(e.name,[]); idx.get(e.name).push(e); };
    if(dir) await cleanWalk(dir,async e=>add(e)); for(const h of picked||[]) add({name:h.name,h}); } return idx.get(name)||[]; };
  let ok=0; const miss=[];
  for(const x of P){ let gone=false; const h=viaH(x);
    if(h) gone=await cleanRemove(h);
    if(!gone&&(dir||picked)) for(const c of await find(x.name)){ try{ const f=await c.h.getFile(); if((!x.size||f.size===x.size)&&(!x.hash||await fileHash(f)===x.hash)){ if(c.dir) await c.dir.removeEntry(c.name); else if(!await cleanRemove(c.h)) continue; gone=true; break; } }catch(e){} }
    x.done=true; if(gone) ok++; else miss.push(x.name); }
  // Los que no encuentra se dan por revisados: queda un aviso con sus nombres hasta la siguiente importación
  CLEAN.msg=miss.length?L(`${ok?`${ok} ${ok===1?'archivo borrado':'archivos borrados'}. `:''}No encontré ${miss.length===1?'este archivo':`estos ${miss.length} archivos`}${dir?` en «${esc(dir.name)}»`:''}: ${miss.slice(0,10).map(esc).join(', ')}${miss.length>10?'…':''}. Quizá ya no están; si siguen, bórra${miss.length===1?'lo':'los'} a mano o elige su carpeta en Ajustes → Limpieza de documentos.`,`${ok?`${ok} file${ok===1?'':'s'} deleted. `:''}I couldn't find ${miss.length===1?'this file':`these ${miss.length} files`}${dir?` in "${esc(dir.name)}"`:''}: ${miss.slice(0,10).map(esc).join(', ')}${miss.length>10?'…':''}. Maybe they are gone already; if not, delete ${miss.length===1?'it':'them'} by hand or choose their folder in Settings → Document clean-up.`):'';
  if(miss.length&&mode==='pick') CLEAN.msg=L(`${ok?`${ok} ${ok===1?'archivo borrado':'archivos borrados'}. `:''}Quedan sin borrar: ${miss.slice(0,10).map(esc).join(', ')}${miss.length>10?'…':''}. Bórralos en Ajustes → Limpieza de documentos → «Elegir archivos de Descargas», o a mano.`,`${ok?`${ok} file${ok===1?'':'s'} deleted. `:''}Not deleted yet: ${miss.slice(0,10).map(esc).join(', ')}${miss.length>10?'…':''}. Delete them in Settings → Document clean-up → "Choose files in Downloads", or by hand.`);
  cleanRefresh(); toast(L(`${ok} ${ok===1?'archivo borrado':'archivos borrados'}`,`${ok} file${ok===1?'':'s'} deleted`)); }

/* ---------- Tarjeta de Ajustes ---------- */
function cleanCardHTML(){ const c=cleanPrefs(), l=cleanLast(), n=cleanNext();
  return `<div class="card" id="cleanCard" style="margin-bottom:12px">${helpBtn('clean')}<h2>${L('Limpieza de documentos','Document clean-up')}</h2>
   <p class="sub">${L('Los extractos, actividades (CSV) e imágenes de tus cuentas que descargas se quedan en el dispositivo <b>sin cifrar</b>. Cuando ya están importados, MyFinZen guarda cifrado lo que necesita y puedes borrarlos.','The statements, activity files (CSV) and images of your accounts you download stay on the device <b>unencrypted</b>. Once imported, MyFinZen keeps what it needs encrypted and you can delete them.')}</p>
   <label class="f" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="clAfter" style="width:auto" ${c.after?'checked':''}> ${L('Ofrecer borrar los archivos del dispositivo después de importarlos','Offer to delete the files from the device after importing them')}</label>
   <div class="row" style="justify-content:flex-start;align-items:flex-end"><label class="f" style="max-width:240px">${L('Revisión de limpieza','Clean-up check')}<select id="clFreq">${CLEAN_FREQ().map(([k,t])=>`<option value="${k}" ${c.freq===k?'selected':''}>${t}</option>`).join('')}</select></label></div>
   ${c.freq?`<p class="muted" style="margin:0 0 8px">${l?L(`Última revisión en este dispositivo: ${dLabel(l)}`,`Last check on this device: ${dLabel(l)}`)+' · ':''}${n?(n<=today()?`<b>${L('toca ahora','due now')}</b>`:L(`próxima: ${dLabel(n)}`,`next: ${dLabel(n)}`)):''}</p>`:''}
   ${cleanMode()==='pick'?`<p class="muted" style="margin:6px 0">${L('Android no deja a ninguna app abrir la carpeta Descargas entera, así que eliges tú los archivos (puedes marcarlos todos): MyFinZen te dice cuáles ya importaste y borra los que marques. Nada se borra sin tu confirmación y no van a la papelera. Al importar con «Elegir extractos», MyFinZen puede borrarlos después sin que los vuelvas a buscar.','Android doesn\'t let any app open the whole Downloads folder, so you choose the files (you can select them all): MyFinZen tells you which ones you already imported and deletes the ones you tick. Nothing is deleted without your confirmation and they don\'t go to the trash. When you import with "Choose statements", MyFinZen can delete them afterwards without you looking for them again.')}</p>
     <div class="row" style="justify-content:flex-start"><button class="pri" id="clPick">${L('Elegir archivos de Descargas','Choose files in Downloads')}</button></div>`
   :cleanMode()==='dir'?`<p style="margin:6px 0">${L('Carpeta que revisar:','Folder to check:')} <b id="clDirName">—</b></p>
     <div class="row" style="justify-content:flex-start"><button id="clDir">${L('Elegir carpeta (normalmente Descargas)','Choose folder (usually Downloads)')}</button><button class="pri" id="clScan">${L('Revisar ahora','Check now')}</button><button id="clDirOff" hidden>${L('Quitar carpeta','Remove folder')}</button></div>
     <p class="muted" style="margin-top:6px">${L('La app busca en esa carpeta (y en sus subcarpetas) los PDF, CSV e imágenes de tus cuentas: marca los que ya importaste y te deja elegir qué borrar. Nada se borra sin tu confirmación y no van a la papelera.','The app looks in that folder (and its subfolders) for PDFs, CSVs and images of your accounts: it ticks the ones you already imported and lets you choose what to delete. Nothing is deleted without your confirmation and they don\'t go to the trash.')}</p>`
   :`<div class="alert info"><span class="ic">i</span><div>${cleanTip()}${c.freq?` ${L('Cuando toque, la app te lo recordará en los avisos.','When it is due, the app will remind you in the alerts.')}`:''}</div></div>${c.freq?`<div class="row" style="justify-content:flex-start"><button id="clDone">${L('Hecho, ya lo revisé','Done, I checked')}</button></div>`:''}`}
   <div id="clOut" style="margin-top:6px"></div></div>`; }
function wireCleanCard(el){ const c=cleanPrefs();
  const a=el.querySelector('#clAfter'); if(a) a.onchange=()=>{ c.after=a.checked; save(); if(!c.after) CLEAN.recent.forEach(x=>{ x.done=true; }); toast(L('Guardado','Saved')); };
  const f=el.querySelector('#clFreq'); if(f) f.onchange=()=>{ c.freq=f.value; if(c.freq&&!cleanLast()) cleanSetLast(); CLEAN.auto=''; save(); route(); setTimeout(()=>{ const e=document.getElementById('cleanCard'); if(e) e.scrollIntoView({block:'center'}); },60); };
  const dn=el.querySelector('#clDone'); if(dn) dn.onclick=()=>{ cleanSetLast(); toast(L('Anotado','Noted')); route(); };
  const pk=el.querySelector('#clPick'); if(pk) pk.onclick=()=>cleanPickRun();
  if(cleanMode()!=='dir') return;
  cleanDirGet().then(d=>{ const n=el.querySelector('#clDirName'); if(n) n.textContent=d?d.name:L('ninguna','none'); const off=el.querySelector('#clDirOff'); if(off) off.hidden=!d; const b=el.querySelector('#clDir'); if(b&&d) b.textContent=L('Cambiar carpeta','Change folder'); });
  el.querySelector('#clDir').onclick=async()=>{ try{ await cleanPickDir(); route(); }catch(e){ if(e&&e.name!=='AbortError') toast(e.message||String(e)); } };
  el.querySelector('#clDirOff').onclick=async()=>{ await IDB.del('cleanDir'); CLEAN.dir=null; CLEAN.res=null; route(); };
  el.querySelector('#clScan').onclick=()=>cleanRun(); }

/* ---------- Android: elegir los archivos que se importan con el selector del sistema ---------- */
// Con <input type=file> la página recibe una copia sin handle y no puede borrar el original. En modo 'pick' se usa
// showOpenFilePicker y los archivos llegan al mismo <input> (DataTransfer + 'change'), así el resto no cambia.
// Si el selector falla por otra cosa que cancelar, se vuelve al <input> de siempre (CLEAN.native) desde el siguiente toque.
const CLEAN_INPUTS=/^(fNew|fFirst|fAll|fPDF|fCSV|fAcc|fRoutine|fInvF)$/;
document.addEventListener('click',e=>{ const i=e.target;
  if(!(i instanceof HTMLInputElement)||i.type!=='file'||CLEAN.native||!S||cleanMode()!=='pick'||!cleanPrefs().after) return;
  if(!CLEAN_INPUTS.test(i.id)&&!i.classList.contains('mPick')) return;
  e.preventDefault(); cleanPickInto(i); },true);
async function cleanPickInto(i){ let hs;
  try{ hs=await window.showOpenFilePicker({multiple:i.multiple,startIn:'downloads',id:'mfz-imp'}); }
  catch(e){ if(e&&e.name==='AbortError') return; CLEAN.native=true; toast(L('Vuelve a tocar para elegir los archivos','Tap again to choose the files')); return; }
  const dt=new DataTransfer(); for(const h of hs){ try{ const f=await h.getFile(); cleanRemember(f,h); dt.items.add(f); }catch(e){} }
  if(!dt.files.length) return; i.files=dt.files; i.dispatchEvent(new Event('change',{bubbles:true})); }
