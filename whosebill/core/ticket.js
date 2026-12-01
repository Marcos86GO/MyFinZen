// WhoseBill? — Lector local de tickets de restaurante: todo ocurre en el dispositivo, sin enviar la foto a ningún sitio.
//   1. ticketPrep: busca el papel en la foto, lo recorta, lo pone del derecho (aunque la foto se hiciera con el ticket tumbado
//      o boca abajo), lo endereza, lo escala y lo pasa a blanco y negro con un umbral adaptativo (las sombras del móvil sobre
//      el ticket no tapan el texto).
//   2. ocrText: reconocimiento de texto con Tesseract (whosebill/vendor/ocr, Apache 2.0) en un worker. Se descarga la primera
//      vez (~7 MB) y el service worker lo guarda en su propia caché, que no se borra al actualizar la app.
//   3. parseReceipt: entiende el texto (productos, subtotal, descuento, impuestos, servicio, propina y total).
// Se carga antes de split.js. parseReceipt no usa el DOM (se prueba aparte con textos inventados).
"use strict";
const OCR={w:null,p:null,log:null,idle:null};
const OCR_BASE=(()=>{ try{ return new URL('../vendor/ocr/',document.currentScript.src).href; }catch(e){ return 'whosebill/vendor/ocr/'; } })();   // whosebill/vendor/ocr, se cargue desde donde se cargue
// ¿Admite el navegador WebAssembly SIMD? (el motor que se incluye lo necesita: Chrome 91+, Safari 16.4+, Firefox 89+)
function ocrSimd(){ try{ return WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11])); }catch(e){ return false; } }
function ocrLib(){ if(window.Tesseract) return Promise.resolve();
  return new Promise((res,rej)=>{ const s=document.createElement('script'); s.src=OCR_BASE+'tesseract.min.js'; s.onload=()=>res(); s.onerror=()=>rej(new Error(L('No se ha podido cargar el lector de tickets','The receipt reader could not be loaded'))); document.head.appendChild(s); }); }
async function ocrWorker(){ if(OCR.w) return OCR.w;
  if(!OCR.p) OCR.p=(async()=>{
    if(typeof WebAssembly!=='object'||!ocrSimd()) throw new Error(L('Este navegador es demasiado antiguo para leer tickets. Actualízalo o escribe los importes a mano.','This browser is too old to read receipts. Update it or type the amounts by hand.'));
    await ocrLib(); const base=new URL(OCR_BASE,location.href).href;
    // Sin "blob:" (el worker es un archivo propio) y sin caché en IndexedDB (cacheMethod none: ahí solo está la bóveda)
    const w=await Tesseract.createWorker('eng',1,{workerPath:base+'worker.min.js',corePath:base+'tesseract-core-simd-lstm.wasm.js',langPath:base.replace(/\/$/,''),gzip:true,cacheMethod:'none',workerBlobURL:false,
      logger:m=>{ if(OCR.log) try{ OCR.log(m); }catch(e){} }});
    await w.setParameters({preserve_interword_spaces:'1',user_defined_dpi:'300'});
    OCR.w=w; return w; })();
  try{ return await OCR.p; }catch(e){ OCR.p=null; throw e; } }
// El motor ocupa memoria: se cierra al bloquear o tras 3 minutos sin usarlo
function ocrStop(){ clearTimeout(OCR.idle); const w=OCR.w; OCR.w=null; OCR.p=null; OCR.log=null; if(w) try{ w.terminate(); }catch(e){} }

/* ---------- 1. Preparar la foto ---------- */
// Caja del papel: píxeles claros y poco saturados (el ticket, también a la sombra) frente a una mesa, un mantel de color…
function paperBox(d,w,h){ const m=new Uint8Array(w*h);
  for(let i=0;i<w*h;i++){ const r=d[i*4],g=d[i*4+1],b=d[i*4+2], mx=Math.max(r,g,b), mn=Math.min(r,g,b); m[i]=mx>=70&&(mx-mn)<=mx*0.2?1:0; }
  // cierre: rellena las letras (oscuras) dentro del papel
  const grow=(src,v)=>{ const o=new Uint8Array(w*h); for(let y=0;y<h;y++) for(let x=0;x<w;x++){ let hit=!v; for(let dy=-2;dy<=2&&hit!==v;dy++) for(let dx=-2;dx<=2;dx++){ const xx=x+dx, yy=y+dy; if(xx<0||yy<0||xx>=w||yy>=h) continue; if(src[yy*w+xx]===(v?1:0)){ hit=v; break; } } o[y*w+x]=hit?1:0; } return o; };
  const c=grow(grow(m,true),false);
  // la mancha más grande
  const seen=new Uint8Array(w*h); let best=null;
  for(let s=0;s<w*h;s++){ if(!c[s]||seen[s]) continue; const st=[s]; seen[s]=1; let n=0,x0=w,x1=0,y0=h,y1=0;
    while(st.length){ const p=st.pop(), x=p%w, y=(p-x)/w; n++; if(x<x0)x0=x; if(x>x1)x1=x; if(y<y0)y0=y; if(y>y1)y1=y;
      for(const q of [p-1,p+1,p-w,p+w]){ if(q<0||q>=w*h||seen[q]||!c[q]) continue; if((q===p-1&&x===0)||(q===p+1&&x===w-1)) continue; seen[q]=1; st.push(q); } }
    if(!best||n>best.n) best={n,x0,x1,y0,y1}; }
  if(!best) return null; const bw=best.x1-best.x0+1, bh=best.y1-best.y0+1, a=bw*bh;
  if(best.n<w*h*0.08||a>w*h*0.96) return null;   // no se distingue el papel (o lo llena todo): se usa la foto entera
  return {x:best.x0/w,y:best.y0/h,w:bw/w,h:bh/h}; }
// Umbral adaptativo (Bradley): cada píxel se compara con la media de su entorno, así una sombra no lo vuelve negro
function binarize(g,w,h){ const I=new Float64Array((w+1)*(h+1)), s=Math.max(15,Math.round(w/14)), r=s>>1, out=new Uint8ClampedArray(w*h*4);
  for(let y=0;y<h;y++){ let row=0; for(let x=0;x<w;x++){ row+=g[y*w+x]; I[(y+1)*(w+1)+x+1]=I[y*(w+1)+x+1]+row; } }
  for(let y=0;y<h;y++){ const y0=Math.max(0,y-r), y1=Math.min(h-1,y+r);
    for(let x=0;x<w;x++){ const x0=Math.max(0,x-r), x1=Math.min(w-1,x+r), n=(x1-x0+1)*(y1-y0+1);
      const sum=I[(y1+1)*(w+1)+x1+1]-I[y0*(w+1)+x1+1]-I[(y1+1)*(w+1)+x0]+I[y0*(w+1)+x0];
      const v=g[y*w+x]*n<=sum*0.82?0:255, k=(y*w+x)*4; out[k]=out[k+1]=out[k+2]=v; out[k+3]=255; } }
  return out; }
// Inclinación del texto: el ángulo con el que las filas de tinta quedan más marcadas (perfil de proyección)
function skewAngle(bin,W,H){ const f=4, w=Math.floor(W/f), h=Math.floor(H/f), xs=[], ys=[];
  for(let y=0;y<h;y++) for(let x=Math.floor(w*0.06);x<w*0.94;x++){ const k=((y*f)*W+x*f)*4; if(bin[k]===0){ xs.push(x); ys.push(y); } }
  if(xs.length<200) return 0;
  const score=a=>{ const s=Math.sin(a*Math.PI/180), c=Math.cos(a*Math.PI/180), off=w, hist=new Float64Array(h+2*w+2);
    for(let i=0;i<xs.length;i++){ const yy=Math.round(-xs[i]*s+ys[i]*c)+off; hist[yy]++; } let v=0; for(let i=1;i<hist.length;i++){ const d=hist[i]-hist[i-1]; v+=d*d; } return v; };
  let best=0, bs=score(0); for(let a=-12;a<=12;a+=0.5){ const v=score(a); if(v>bs){ bs=v; best=a; } }
  for(let a=best-0.4;a<=best+0.41;a+=0.1){ const v=score(a); if(v>bs){ bs=v; best=a; } }
  return Math.round(best*10)/10; }
function grayOf(d,n){ const g=new Float32Array(n); for(let i=0;i<n;i++) g[i]=0.299*d[i*4]+0.587*d[i*4+1]+0.114*d[i*4+2]; return g; }
/* ---------- Orientación: tickets tumbados (90° o 270°), boca abajo (180°) o muy torcidos ----------
   1. textAngle: dirección de las líneas de texto. Cada letra tiene su vecina más cercana en la misma línea (en un ticket las
      letras están más juntas que las líneas): el ángulo más repetido entre vecinas es el de las líneas (docstrum).
   2. flipVotes: ¿del derecho o boca abajo? El punto decimal de los importes («18.00») se apoya en la línea base: abajo de las
      cifras vecinas si el ticket está del derecho y arriba si está boca abajo. Un ticket tiene muchos importes.
   Si el punto decimal no lo deja claro, ocrOrient se lo pregunta al lector; y si al final la lectura no cuadra y la orientación
   era dudosa, ocrText prueba también el ticket girado y se queda con la lectura que cuadra. */
// Manchas de tinta (componentes conexos, 8 vecinos) de una imagen en blanco y negro (RGBA, tinta = 0) en las filas [0, rows)
function inkComps(bin,w,h,rows){ h=Math.min(h,rows||h); const N=w*h, seen=new Uint8Array(N), out=[], st=new Int32Array(N);
  for(let s=0;s<N;s++){ if(seen[s]||bin[s*4]!==0) continue; let sp=0, n=0, x0=w, x1=0, y0=h, y1=0; st[sp++]=s; seen[s]=1;
    while(sp){ const p=st[--sp], x=p%w, y=(p-x)/w; n++; if(x<x0)x0=x; if(x>x1)x1=x; if(y<y0)y0=y; if(y>y1)y1=y;
      for(let dy=-1;dy<=1;dy++){ const yy=y+dy; if(yy<0||yy>=h) continue; for(let dx=-1;dx<=1;dx++){ const xx=x+dx; if(xx<0||xx>=w) continue; const q=yy*w+xx; if(!seen[q]&&bin[q*4]===0){ seen[q]=1; st[sp++]=q; } } } }
    if(n>=4&&out.length<60000) out.push({x0,y0,x1,y1,n,w:x1-x0+1,h:y1-y0+1,cx:(x0+x1)/2,cy:(y0+y1)/2}); }
  return out; }
const rcMed=a=>{ if(!a.length) return 0; const b=a.slice().sort((p,q)=>p-q); return b[b.length>>1]; };
// Busca, para cada mancha, la más cercana (por el centro) en una rejilla de celdas de tamaño cell
function nearPairs(cs,cell,fn){ const G=new Map(), key=(i,j)=>i*100003+j;
  cs.forEach((c,i)=>{ const k=key(Math.floor(c.cx/cell),Math.floor(c.cy/cell)); if(!G.has(k)) G.set(k,[]); G.get(k).push(i); });
  cs.forEach((c,i)=>{ const gi=Math.floor(c.cx/cell), gj=Math.floor(c.cy/cell); let best=-1, bd=Infinity;
    for(let a=-1;a<=1;a++) for(let b=-1;b<=1;b++){ const l=G.get(key(gi+a,gj+b)); if(!l) continue; for(const j of l){ if(j===i) continue; const d=(cs[j].cx-c.cx)**2+(cs[j].cy-c.cy)**2; if(d<bd){ bd=d; best=j; } } }
    if(best>=0&&bd<=cell*cell) fn(c,cs[best]); }); }
// Ángulo de las líneas de texto en grados (-90, 90] (0 = horizontales) y cuánto se repite (conf, 0-1)
function textAngle(cs){ const big=cs.filter(c=>c.n>=8), ms=rcMed(big.map(c=>Math.max(c.w,c.h))); if(!ms||big.length<20) return {ang:0,conf:0,n:0};
  const ch=big.filter(c=>{ const M=Math.max(c.w,c.h), m=Math.min(c.w,c.h); return M>=ms*0.45&&M<=ms*2.2&&M/m<=6; });
  const hist=new Float64Array(180); let n=0;
  nearPairs(ch,ms*2.5,(c,d)=>{ let a=Math.round(Math.atan2(d.cy-c.cy,d.cx-c.cx)*180/Math.PI); a=((a%180)+180)%180; hist[a]++; n++; });
  if(n<20) return {ang:0,conf:0,n};
  let best=0, bv=-1; const win=a=>{ let v=0; for(let d=-8;d<=8;d++) v+=hist[(a+d+180)%180]; return v; };
  for(let a=0;a<180;a++){ const v=win(a); if(v>bv){ bv=v; best=a; } }
  // ajuste fino: media ponderada alrededor del pico
  let sw=0, sa=0; for(let d=-8;d<=8;d++){ const v=hist[(best+d+180)%180]; sw+=v; sa+=v*(best+d); }
  let ang=sw?sa/sw:best; if(ang>90) ang-=180; if(ang<=-90) ang+=180;
  return {ang:Math.round(ang*10)/10,conf:bv/n,cross:win((best+90)%180)/n,n}; }
// Votos del punto decimal: up = abajo de sus vecinas (del derecho), down = arriba (boca abajo). Texto ya horizontal.
function flipVotes(cs){ const big=cs.filter(c=>c.n>=10&&c.w<=c.h*1.6&&c.h>=6), mh=rcMed(big.map(c=>c.h)); let up=0, down=0; if(!mh) return {up,down};
  const chars=big.filter(c=>c.h>=mh*0.7&&c.h<=mh*1.5), isChar=new Set(chars), dots=cs.filter(c=>c.w<=mh*0.38&&c.h<=mh*0.38&&c.w>=2&&c.h>=2&&c.w<=c.h*1.8&&c.h<=c.w*1.8&&c.n>=c.w*c.h*0.45);
  const cell=Math.max(8,mh*1.6), G=new Map(), key=(i,j)=>i*100003+j, put=(c,o)=>{ for(let i=Math.floor(c.x0/cell);i<=Math.floor(c.x1/cell);i++) for(let j=Math.floor(c.y0/cell);j<=Math.floor(c.y1/cell);j++){ const k=key(i,j); if(!G.has(k)) G.set(k,[]); G.get(k).push(o); } };
  chars.forEach(c=>put(c,c)); dots.forEach(c=>put(c,c));
  const near=c=>{ const r=new Set(); const gi=Math.floor(c.cx/cell), gj=Math.floor(c.cy/cell); for(let a=-1;a<=1;a++) for(let b=-1;b<=1;b++){ const l=G.get(key(gi+a,gj+b)); if(l) l.forEach(o=>r.add(o)); } r.delete(c); return [...r]; };
  for(const d of dots){ const nb=near(d);
    // ni la i, ni los dos puntos, ni la j: nada justo encima o debajo del punto
    if(nb.some(o=>Math.min(o.x1,d.x1)-Math.max(o.x0,d.x0)>=d.w*0.5&&Math.max(o.y0-d.y1,d.y0-o.y1)<mh*0.5)) continue;
    // cifras a la izquierda y a la derecha, pegadas al punto y en su misma línea
    const side=nb.filter(o=>isChar.has(o)&&d.cy>=o.y0-mh*0.25&&d.cy<=o.y1+mh*0.25&&Math.max(o.x0-d.x1,d.x0-o.x1)>=-1&&Math.max(o.x0-d.x1,d.x0-o.x1)<=mh*0.7);
    const L=side.filter(o=>o.cx<d.cx), R=side.filter(o=>o.cx>d.cx); if(!L.length||!R.length) continue;
    const ref=[...L,...R], top=rcMed(ref.map(o=>o.y0)), bot=rcMed(ref.map(o=>o.y1)), rel=(d.cy-top)/Math.max(1,bot-top);
    if(rel>=0.68) up++; else if(rel<=0.32) down++; }
  return {up,down}; }
const flipSure=v=>v.up+v.down>=3&&(v.up>=2*v.down||v.down>=2*v.up);
// Copia girada (deg grados, sentido del reloj) y escalada de un trozo de la imagen, con fondo blanco
function rotCanvas(src,sx,sy,sw,sh,deg,scale){ const r=deg*Math.PI/180, c=Math.abs(Math.cos(r)), s=Math.abs(Math.sin(r)), w=sw*scale, h=sh*scale;
  const cv=document.createElement('canvas'); cv.width=Math.max(1,Math.round(w*c+h*s)); cv.height=Math.max(1,Math.round(w*s+h*c)); const x=cv.getContext('2d');
  x.fillStyle='#fff'; x.fillRect(0,0,cv.width,cv.height); x.imageSmoothingQuality='high'; x.translate(cv.width/2,cv.height/2); x.rotate(r); x.drawImage(src,sx,sy,sw,sh,-w/2,-h/2,w,h); return cv; }
async function photoBitmap(file){ try{ return await createImageBitmap(file,{imageOrientation:'from-image'}); }catch(e){ return createImageBitmap(file); } }   // con la orientación EXIF de la cámara
// Devuelve dos versiones listas para el OCR: bin (blanco y negro adaptativo) y gray (grises con el contraste estirado), ya
// enderezadas. opt.rot fuerza un giro (0/90/180/270) sin detectarlo. rot = giro aplicado; sure.lines / sure.flip = si están claras
// la dirección de las líneas y si el ticket estaba boca abajo.
async function ticketPrep(file,opt){ opt=opt||{}; const bmp=await photoBitmap(file);
  const k0=Math.min(1,360/Math.max(bmp.width,bmp.height)), sw=Math.max(1,Math.round(bmp.width*k0)), sh=Math.max(1,Math.round(bmp.height*k0));
  const sc=document.createElement('canvas'); sc.width=sw; sc.height=sh; const sx=sc.getContext('2d',{willReadFrequently:true}); sx.drawImage(bmp,0,0,sw,sh);
  const box=paperBox(sx.getImageData(0,0,sw,sh).data,sw,sh)||{x:0,y:0,w:1,h:1};
  const pad=0.01, bx=Math.max(0,box.x-pad), by=Math.max(0,box.y-pad), bw=Math.min(1-bx,box.w+2*pad), bh=Math.min(1-by,box.h+2*pad);
  let src=bmp, cx=bx*bmp.width, cy=by*bmp.height, cw=bw*bmp.width, ch=bh*bmp.height;
  // ¿Hacia dónde van las líneas? Se mira el papel con unos 900 px en el lado corto
  let rot=0, lines={conf:1}, sure={lines:true,flip:true};
  if(opt.rot!=null) rot=((Math.round(opt.rot)%360)+360)%360;
  else { const ka=Math.min(1.5,900/Math.min(cw,ch),Math.sqrt(3e6/(cw*ch))), aw=Math.max(1,Math.round(cw*ka)), ah=Math.max(1,Math.round(ch*ka));
    const ac=document.createElement('canvas'); ac.width=aw; ac.height=ah; const ax=ac.getContext('2d',{willReadFrequently:true}); ax.imageSmoothingQuality='high'; ax.drawImage(bmp,cx,cy,cw,ch,0,0,aw,ah);
    lines=textAngle(inkComps(binarize(grayOf(ax.getImageData(0,0,aw,ah).data,aw*ah),aw,ah),aw,ah)); ac.width=ac.height=1;
    const a=lines.ang;
    if(lines.conf<0.3||lines.n<30) sure={lines:false,flip:false};   // no se ve texto claro: se deja como está (ocrText probará otros giros si no cuadra)
    else if(Math.abs(a)<=12) rot=0;               // el resto lo endereza skewAngle
    else if(Math.abs(Math.abs(a)-90)<=12) rot=a>0?-90:90;
    else rot=-a; }                                // muy torcido: se endereza ya aquí
  if(rot){ const r=rot*Math.PI/180, nw=cw*Math.abs(Math.cos(r))+ch*Math.abs(Math.sin(r));
    src=rotCanvas(bmp,cx,cy,cw,ch,rot,Math.min(1,1400/nw)); cx=cy=0; cw=src.width; ch=src.height; }
  // ~1.400 px de ancho de papel: unas 30-40 px por carácter en un ticket de 40 columnas
  const k=Math.max(0.4,Math.min(4,1400/cw)), W=Math.round(cw*k), H=Math.min(12000,Math.round(ch*k));
  let cv=document.createElement('canvas'); cv.width=W; cv.height=H; const x=cv.getContext('2d',{willReadFrequently:true});
  x.imageSmoothingQuality='high'; x.fillStyle='#fff'; x.fillRect(0,0,W,H); x.drawImage(src,cx,cy,cw,ch,0,0,W,H);
  let id=x.getImageData(0,0,W,H), bin=binarize(grayOf(id.data,W*H),W,H);
  const ang=skewAngle(bin,W,H);
  if(Math.abs(ang)>=0.3){ x.save(); x.fillStyle='#fff'; x.fillRect(0,0,W,H); x.translate(W/2,H/2); x.rotate(-ang*Math.PI/180); x.drawImage(src,cx,cy,cw,ch,-W/2,-H/2,W,H); x.restore();
    id=x.getImageData(0,0,W,H); bin=binarize(grayOf(id.data,W*H),W,H); }
  if(bmp.close) bmp.close(); if(src!==bmp){ src.width=src.height=1; }
  // ¿Boca abajo? (solo si las líneas ya están horizontales: con el giro forzado no se mira)
  let flip={up:0,down:0};
  if(opt.rot==null&&sure.lines){ flip=flipVotes(inkComps(bin,W,H,Math.round(4e6/W))); if(!flipSure(flip)) sure.flip=false; }
  const g=grayOf(id.data,W*H), gv=document.createElement('canvas'); gv.width=W; gv.height=H; const gx=gv.getContext('2d'), gd=gx.createImageData(W,H);
  const srt=Array.from(g.filter((v,i)=>i%7===0)).sort((a,b)=>a-b), lo=srt[Math.floor(srt.length*0.02)]||0, hi=srt[Math.floor(srt.length*0.9)]||255, sp=Math.max(1,hi-lo);
  for(let i=0;i<W*H;i++){ const v=Math.max(0,Math.min(255,(g[i]-lo)/sp*255)); gd.data[i*4]=gd.data[i*4+1]=gd.data[i*4+2]=v; gd.data[i*4+3]=255; } gx.putImageData(gd,0,0);
  id.data.set(bin); x.putImageData(id,0,0);
  let out={bin:cv,gray:gv};
  const P={...out,angle:ang,rot:((Math.round(rot)%360)+360)%360,sure,lines,flip};
  if(flip.down>flip.up&&flipSure(flip)) prepFlip(P);
  return P; }
// Da la vuelta (180°) a las dos versiones preparadas
function prepFlip(P){ for(const v of ['bin','gray']){ const c=P[v]; P[v]=rotCanvas(c,0,0,c.width,c.height,180,1); c.width=c.height=1; } P.rot=((Math.round(P.rot+180)%360)+360)%360; return P; }
// Con el lector: ¿del derecho o boca abajo? Lee una franja con texto en los dos sentidos y se queda con la de más confianza
// (al revés, Tesseract apenas reconoce nada). Solo si el punto decimal no lo ha dejado claro.
async function ocrOrient(w,P){ const c=P.bin, W=c.width, H=c.height, bh=Math.min(H,Math.max(260,Math.round(W*0.45)));
  const d=c.getContext('2d',{willReadFrequently:true}).getImageData(0,0,W,H).data, row=new Float64Array(H);
  for(let y=0;y<H;y++){ let n=0; for(let x=0;x<W;x+=2) if(d[(y*W+x)*4]===0) n++; row[y]=n; }
  let y0=0, best=-1, run=0; for(let y=0;y<H;y++){ run+=row[y]-(y>=bh?row[y-bh]:0); if(y>=bh-1&&run>best){ best=run; y0=y-bh+1; } }
  const band=document.createElement('canvas'); band.width=W; band.height=bh; band.getContext('2d').drawImage(c,0,y0,W,bh,0,0,W,bh);
  await w.setParameters({tessedit_pageseg_mode:'6'});
  const conf=async cv=>{ const r=await w.recognize(cv); const t=String(r&&r.data&&r.data.text||''); return {c:+(r&&r.data&&r.data.confidence)||0,t}; };
  const a=await conf(band), b=await conf(rotCanvas(band,0,0,W,bh,180,1)); band.width=band.height=1;
  P.ocrConf=[Math.round(a.c),Math.round(b.c)];
  if(b.c>a.c+8) prepFlip(P);
  P.sure={...P.sure,flip:Math.abs(b.c-a.c)>8}; return P; }


/* ---------- 2. Reconocer el texto ---------- */
// ¿Cuadra lo leído? Los productos suman el subtotal impreso y el subtotal con impuestos y cargos da el total
function rcScore(R){ const sum=R.items.reduce((a,x)=>a+x.price,0), okSub=R.sub!=null&&R.items.length>0&&Math.abs(sum-R.sub)<0.011;
  const base=R.sub!=null?R.sub:sum, okTot=R.tot!=null&&(Math.abs(base-R.disc+R.tax+R.svc-R.tot)<0.011||Math.abs(base-R.disc+R.tax+R.svc+(R.tip||0)-R.tot)<0.011);
  return {ok:okSub&&okTot,s:(okSub?400:0)+(okTot?300:0)+R.items.length*5+(R.sub!=null?20:0)+(R.tot!=null?20:0)+(R.tax?10:0)}; }
// Primero en blanco y negro (modo "bloque de texto"); si no cuadra, en grises y luego por columnas, y se queda la mejor lectura.
// Si aun así no cuadra y la orientación de alguna foto no estaba clara, la lee también girada (boca abajo y, si ni siquiera se
// veía hacia dónde van las líneas, tumbada a un lado y al otro).
const OCR_PASSES=[['bin','6'],['gray','6'],['bin','4']];
// onProg(estado, avance 0-1, {pass, of, turn}): estado = 'prep' (enderezando), 'orient' (¿boca abajo?) o los de Tesseract
async function ocrText(files,onProg){ const prog=(st,pr,x)=>{ if(onProg) try{ onProg(st,pr,x||{}); }catch(e){} };
  const preps=[]; for(let i=0;i<files.length;i++){ prog('prep',i/files.length); preps.push(await ticketPrep(files[i])); }
  const w=await ocrWorker();
  for(const P of preps) if(P.sure.lines&&!P.sure.flip){ prog('orient',0); OCR.log=null; await ocrOrient(w,P); }
  const read=async(list,v,psm,x)=>{ await w.setParameters({tessedit_pageseg_mode:psm}); let text='';
    for(let i=0;i<list.length;i++){ OCR.log=m=>{ if(m&&m.status) prog(m.status,m.status==='recognizing text'?(i+m.progress)/list.length:0,x); };
      const r=await w.recognize(list[i][v]); text+=(text?'\n':'')+String(r&&r.data&&r.data.text||''); }
    return text; };
  const unsure=preps.filter(P=>!P.sure.lines||!P.sure.flip), turns=!unsure.length?[]:unsure.some(P=>!P.sure.lines)?[180,90,270]:[180];
  const of=OCR_PASSES.length+turns.length; let best=null;
  const keep=text=>{ const sc=rcScore(parseReceipt(text)); if(!best||sc.s>best.sc.s) best={text,sc}; return best.sc.ok; };
  for(let p=0;p<OCR_PASSES.length;p++){ const [v,psm]=OCR_PASSES[p]; if(keep(await read(preps,v,psm,{pass:p,of}))) break; }
  for(let t=0;t<turns.length&&!best.sc.ok;t++){ const alt=[];
    for(let i=0;i<preps.length;i++){ const P=preps[i]; alt.push(unsure.includes(P)?await ticketPrep(files[i],{rot:P.rot+turns[t]}):P); }
    keep(await read(alt,'bin','6',{pass:OCR_PASSES.length+t,of,turn:true})); }
  OCR.log=null; clearTimeout(OCR.idle); OCR.idle=setTimeout(ocrStop,180000); return best?best.text:''; }

/* ---------- 3. Entender el ticket ---------- */
const RC_KEY={
  sub:/\b(sub\s*-?\s*[tT\[|lI1]ota[l1I]|subtota[l1I]|base\s+imponible|importe\s+neto|food\s*(?:&|and)\s*bev(?:erage)?s?\s+total)\b/i,
  tax:/(?:^|\s|\b)((?:sales|state|city|local|county)\s+tax|[tT\[|lI1]ax(?:es)?|iva|i\.v\.a|vat|igic|hst|gst|pst|impuestos?)\b/i,
  svc:/\b(service\s*(?:charge|fee)?|serv\.?\s*(?:chg|charge|fee)|gratuity|auto\s*grat|surcharge|kitchen\s*(?:fee|appreciation|charge)|living\s*wage|health(?:care)?\s*(?:fee|surcharge|mandate)|sf\s*mandate|wellness|cargo\s+(?:de|por)\s+servicio|servicio)\b/i,
  disc:/\b(discount|disc\.?|descuento|dto\.?|coupon|cup[oó]n|promo(?:tion)?|comp(?:ed)?|happy\s*hour\s*disc|loyalty|reward)\b/i,
  tip:/\b(tip|propina|add\s*tip)\b/i,
  tot:/(?:^|\s|\b)([tT\[|lI1]ota[l1I]|amount\s+due|balance\s+due|total\s+due|grand\s+total|a\s+pagar|importe\s+total|to\s+pay)\b/i,
  pay:/\b(visa|master\s*card|mastercard|amex|american\s+express|discover|debit|credit|cash|change|cambio|tender(?:ed)?|efectivo|tarjeta|auth(?:orization)?|approval|approved|entry\s+method|chip|contactless|card\s*(?:#|no|type)|acct|account|ref(?:erence)?\s*#?|trans(?:action)?|terminal|merchant|signature|aid\b)/i,
  sugg:/\b(suggested|sugerid[ao]|tip\s+guide|gratuity\s+guide|for\s+your\s+convenience|tip\s+percentages?)\b/i,
  head:/\b(server|cashier|camarer[oa]|mesa|table|tbl|check\s*#?|chk|order\s*#?|ordered|guests?|covers?|pax|comensales|station|terminal|tel|phone|www\.|https?|\.com\b|thank\s+you|gracias)\b/i};
// Corrige lo que el OCR suele confundir dentro de un importe (O→0, l→1, S→$…) y devuelve el número
function rcAmt(tok){ let t=String(tok).trim().replace(/^[S§]\s*(?=\d)/,'$').replace(/[Oo](?=[\d.,]|$)/g,'0').replace(/(?<=\d)[Oo]/g,'0').replace(/[lI|](?=\d)/g,'1').replace(/(?<=\d)[lI|]/g,'1');
  const neg=/^-|^\(|-$|\)$/.test(t)||/^\$\s*-/.test(t); t=t.replace(/[^\d.,]/g,''); if(!t) return null;
  let v;
  if(/[.,]\d{2}$/.test(t)) v=parseFloat(t.slice(0,-3).replace(/[.,]/g,'')+'.'+t.slice(-2));
  else if(/^\d{3,6}$/.test(t)) v=parseInt(t,10)/100;   // se perdió el punto: los tickets siempre llevan céntimos
  else return null;
  return Number.isFinite(v)?(neg?-v:v):null; }
// Último importe de una línea: "2 HH Calamari Rings $15.90", "Tax 10.45", "Burger 12.50 T" (letra de impuesto), "-$3.00"
const RC_PRICE=/(-?\s*\(?\s*[$S§€£]?\s*-?\s*[\dOolI|]{1,6}(?:[.,]\s?[\dOo]{2})?\)?-?)\s*(?:[A-Z]{1,2}|\*|€|EUR|USD)?\s*$/;
const RC_PRICE_ALL=/[$S§€£]?\s*-?\d{1,6}[.,]\d{2}\b/g;
// loose: también "1590" sin punto (el OCR a veces lo pierde); solo una vez empezados los productos, nunca en la cabecera (código postal, teléfono)
function rcSplit(line,loose){ const m=line.match(RC_PRICE); if(!m) return null; const raw=m[1].trim();
  const cents=/[.,]\s?[\dOo]{2}\)?-?$/.test(raw);
  if(!cents&&!(loose&&/^\D*\d{3,5}\D*$/.test(raw))) return null;
  if(!cents&&/\b(?:#|no\.?|n[ºo°])\s*$/i.test(line.slice(0,m.index))) return null;
  const v=rcAmt(raw.replace(/\s+/g,'')); if(v==null) return null;
  return {v,label:line.slice(0,m.index).replace(/[\s.:·_=*-]+$/,'').trim()}; }
function rcDate(text){ let m=text.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/); if(m) return isoOr(m[1],m[2],m[3]);
  m=text.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/);
  if(m){ let a=+m[1], b=+m[2], y=+m[3]; if(y<100) y+=2000; return a>12?isoOr(y,b,a):isoOr(y,a,b); }
  const MON='jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|ene|abr|ago|dic'; m=text.match(new RegExp(`\\b(${MON})[a-z]*\\.?\\s+(\\d{1,2}),?\\s+(20\\d{2})\\b`,'i'));
  if(m){ const i=MON.split('|').indexOf(m[1].toLowerCase().slice(0,3)); return isoOr(m[3],[1,2,3,4,5,6,7,8,9,10,11,12,1,4,8,12][i],m[2]); }
  return null; }
function isoOr(y,m,d){ const s=`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`; return typeof isoDate==='function'?isoDate(s):(/^\d{4}-\d{2}-\d{2}$/.test(s)?s:null); }
// Quita el ruido de los bordes del papel que el OCR pega a una línea: "§ 2 HH Mug", "3     2 HH Salad", "$15.90     3"
function rcClean(l){ l=String(l).replace(/[“”«»]/g,'"').replace(/[‘’`´]/g,"'").replace(/[—–]/g,'-');
  l=l.replace(/^\s*[^\sA-Za-z0-9$(\-]{1,2}\s+/,'').replace(/^\s*(?!\d{1,2}\s{1,2}\S)\S{1,2}\s{3,}(?=\S)/,'').replace(/^\s*\d\s{3,}(?=\d)/,'');
  l=l.replace(/(\d[.,]\d{2}\)?)\s{2,}\S{1,3}\s*$/,'$1').replace(/(\d[.,]\d{2}\)?)\s+[^\s\d$€£]{1,3}\s*$/,'$1').replace(/([$S]\d{3,6})\s{3,}\S{1,2}\s*$/,'$1').replace(/\s{3,}[^\s$\d]{1,2}\s*$/,'');
  return l.replace(/\s+/g,' ').trim(); }
const rcLetters=s=>(s.match(/[A-Za-zÀ-ÿ]/g)||[]).length;
const rcTitle=s=>s===s.toUpperCase()?s.toLowerCase().replace(/(^|[\s&'-])([a-zà-ÿ])/g,(a,p,c)=>p+c.toUpperCase()):s;
function parseReceipt(text){
  const lines=String(text||'').split(/\r?\n/).map(rcClean).filter(l=>l.length>1);
  const R={place:'',date:rcDate(lines.join('\n')),cur:/€|\bEUR\b/.test(text)?'EUR':/£|\bGBP\b/.test(text)?'GBP':'USD',guests:null,items:[],sub:null,disc:0,tax:0,svc:0,tip:null,tot:null};
  const g=String(text).match(/\b(?:guests?|covers?|pax|comensales|personas)\s*[:#]?\s*(\d{1,2})\b/i); if(g&&+g[1]>=1) R.guests=+g[1];
  let phase='head', pending=null;
  for(const l of lines){
    if(RC_KEY.sugg.test(l)){ if(phase==='head') continue; break; }               // tabla de propina sugerida: lo que importa ya ha salido
    if(/\d{1,2}\s*%.*\btip\b|\btip\b.*\d{1,2}\s*%/i.test(l)&&(l.match(RC_PRICE_ALL)||[]).length>1) continue;   // "18%: (Tip $26.24 Total $171.99)"
    if(phase==='pay') continue;
    const lp=l.replace(/\d{1,2}(?:[.,]\d{1,3})?\s*%/g,'%'), p=rcSplit(lp,phase!=='head'), many=(lp.match(RC_PRICE_ALL)||[]).length>1&&!/@/.test(l);   // "Tax 7.75% 5.15": el % no es un importe
    const inclTax=/\b(incl\.?|inc\.|included|incluid[oa]s?)\b/i.test(l);
    const isSub=RC_KEY.sub.test(l), isTaxW=RC_KEY.tax.test(l)&&!inclTax&&!/\btax\s*(?:id|#|no)\b/i.test(l);
    const isTot=!isSub&&!isTaxW&&RC_KEY.tot.test(l), isSvc=!isSub&&!isTot&&RC_KEY.svc.test(l), isTip=!isTot&&!isSvc&&RC_KEY.tip.test(l), isDisc=!isTot&&!isSub&&RC_KEY.disc.test(l);
    if(!p){
      if(phase==='head'){ const n=rcLetters(l);
        const cl=l.split(' ').map(w=>w.replace(/^[^\p{L}\p{N}&]+|[^\p{L}\p{N}&.']+$/gu,'')).filter(w=>rcLetters(w)>=2).join(' ');
        if(!R.place&&rcLetters(cl)>=4&&rcLetters(cl)>=cl.replace(/\s/g,'').length*0.8&&!RC_KEY.head.test(l)&&!/\d{3,}/.test(l)&&/\p{L}{4,}/u.test(cl)&&!/\b(st|street|ave|avenue|rd|road|blvd|dr|drive|suite|ste|calle|avda?|plaza|c\/)\b\.?|\bc\//i.test(l))
          R.place=rcTitle(cl).slice(0,60); }
      else if(phase==='items'&&rcLetters(l)>=3&&!RC_KEY.head.test(l)) pending=l;  // nombre partido en dos líneas o un modificador sin precio
      continue; }
    if(isSub){ R.sub=Math.abs(p.v); phase='sum'; continue; }
    if(isTot){ R.tot=Math.abs(p.v); phase=R.tip!=null?'pay':'tot'; continue; }
    if(phase==='tot'&&RC_KEY.pay.test(l)){ phase='pay'; continue; }
    if(isTip&&!many){ R.tip=Math.abs(p.v); phase='tip'; continue; }
    if(phase==='tot'||phase==='tip') continue;
    if(many) continue;
    if(isTaxW){ R.tax=r2c(R.tax+Math.abs(p.v)); phase='sum'; continue; }
    if(isSvc){ R.svc=r2c(R.svc+Math.abs(p.v)); continue; }
    if(isDisc){ R.disc=r2c(R.disc+Math.abs(p.v)); continue; }
    if(phase==='sum'||RC_KEY.pay.test(l)) continue;
    // producto
    let label=p.label; if(rcLetters(label)<2&&pending) label=pending; pending=null;
    if(rcLetters(label)<2) continue;
    if(phase==='head'&&RC_KEY.head.test(label)&&!/^\d{1,2}\s/.test(label)) continue;
    { const dd=label.match(/^\d\s+(\d{1,2}\s+(?!(?:oz|pcs?|lbs?|ml|cl|kg|g|in|pc)\b)[A-Za-zÀ-ÿ]{3,})/i); if(dd) label=dd[1]; }   // "8 1 Churros": una mancha leída como cifra
    let qty=1; const q=label.match(/^(\d{1,2})\s*(?:[xX]\s*|@\s*)?(?=[A-Za-zÀ-ÿ]|\d[A-Za-z])/);
    if(q&&+q[1]>=1&&+q[1]<=50){ qty=+q[1]; label=label.slice(q[0].length); }
    const at=label.match(/\s+(\d{1,2})\s*@\s*[$S]?\s*\d+[.,]\d{2}$/); if(at){ qty=+at[1]; label=label.slice(0,at.index); }
    label=label.replace(/\s*@\s*[$S]?\s*\d+[.,]\d{2}\s*$/,'').replace(/^[^A-Za-zÀ-ÿ0-9+]+/,'').replace(/\s+[.·_]{2,}.*$/,'').trim();
    phase='items'; R.items.push({name:label.slice(0,80),qty,price:r2c(p.v)}); }
  const sum=()=>r2c(R.items.reduce((a,x)=>a+x.price,0));
  if(R.sub!=null&&R.items.length){
    // Subtotal impreso después del descuento: el subtotal de la app es el de antes (el descuento va aparte)
    if(R.disc&&Math.abs(sum()-R.disc-R.sub)<=0.011) R.sub=sum();
    // Precios con el IVA incluido (tickets europeos: "Base imponible" + "IVA"): los productos ya suman el total
    if(Math.abs(sum()-R.sub)>0.02&&Math.abs(sum()-(R.sub+R.tax))<=0.02){ R.sub=sum(); R.tax=0; }
    // Un importe con la coma mal leída se arregla con el subtotal impreso (x10, x100…)
    else if(Math.abs(sum()-R.sub)>0.005){ const s0=sum(); outer: for(const it of R.items) for(const f of [10,100,0.1,0.01]){ const nv=r2c(it.price*f); if(Math.abs(r2c(s0-it.price+nv)-R.sub)<0.005){ it.price=nv; break outer; } } } }
  else if(R.sub==null&&R.tot!=null&&R.items.length&&Math.abs(sum()-R.tot)<=0.02&&R.tax){ R.tax=0; }  // total = productos: el impuesto ya iba incluido
  return R; }
const r2c=x=>Math.round(x*100)/100;
