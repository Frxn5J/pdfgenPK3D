// Asistente de calibración de filamento (placa de pruebas en Bambu A1).
// El navegador calcula los ajustes; el servidor solo guarda las medidas.

export const CALIBRATION_FIELDS = ['fil','temp','flow0','chip','tube','x','y','win','gap','bridge','over','str','corn','sf','si'] as const;

export const CALIBRATION_CSS = String.raw`
.cal{--bg:#f3f4f6;--card:#fff;--ink:#1b2027;--mut:#5c6673;--line:#d5dae0;--acc:#c2560c;color:var(--ink)}
.cal h1,.cal h2,.cal h3{font-weight:700;margin:0;line-height:1.15}
.cal .wrap{display:grid;gap:20px;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);align-items:start}
.cal header{grid-column:1/-1}.cal h1{font-size:1.6rem}.cal header p{margin:6px 0 0;color:var(--mut);max-width:65ch}
.cal .card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin-bottom:14px}
.cal .card h2{font-size:1.2rem;margin-bottom:6px}.cal .card ol{margin:0 0 10px;padding-left:20px;list-style:decimal}
.cal svg{display:block;width:100%;max-width:360px;height:auto;margin:6px 0 12px;color:var(--mut);font:600 12px sans-serif}
.cal .row{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
.cal label{display:block;font-weight:600;font-size:.9rem}
.cal input,.cal select{width:100%;margin-top:3px;padding:8px;font:inherit;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:6px;font-variant-numeric:tabular-nums}
.cal :focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.cal aside{position:sticky;top:12px;max-height:calc(100vh - 24px);overflow:auto}
.cal aside h3{font-size:1rem;margin:14px 0 4px;color:var(--acc)}
.cal dl{margin:0}.cal dl div{display:flex;justify-content:space-between;gap:12px;border-bottom:1px solid var(--line);padding:5px 0}
.cal dt{color:var(--mut)}.cal dd{margin:0;font-weight:600;text-align:right;font-variant-numeric:tabular-nums}.cal dd.pend{color:var(--mut);font-weight:400}
.cal .note{font-size:.9rem;color:var(--mut);margin:6px 0 0}
.cal button{font-weight:600;padding:9px 14px;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer;margin:12px 8px 0 0}
.cal button.main{background:var(--acc);border-color:var(--acc);color:#fff}
.cal textarea{width:100%;height:160px;margin-top:8px;border:1px solid var(--line)}
@media (max-width:760px){.cal .wrap{grid-template-columns:minmax(0,1fr)}.cal aside{position:static;max-height:none}}
`;

export const CALIBRATION_SECTIONS = String.raw`
<section class="card"><h2>1. Datos del filamento</h2><ol><li>Anota marca, color y la temperatura que ganó en tu torre.</li><li>Revisa en tu perfil la relación de flujo actual (Generic PLA trae 0.98).</li></ol><div class="row"><label>Filamento<input id="fil" name="fil" type="text" placeholder="Marca y color"></label><label>Temperatura (°C)<input id="temp" name="temp" type="number" step="any" inputmode="decimal" placeholder="220" value=""></label><label>Flujo actual<input id="flow0" name="flow0" type="number" step="any" inputmode="decimal" placeholder="0.98" value="0.98"></label></div></section>
<section class="card"><h2>2. Flujo</h2><ol><li>Mira la cara de arriba de cada ficha con luz de lado.</li><li>Pasa la uña: busca la más lisa, sin huecos entre líneas ni bordes levantados.</li><li>Si dudas entre dos, elige la que no tenga huecos.</li></ol><svg viewBox="0 0 360 76" role="img" aria-label="Siete fichas de -6 a +6 por ciento" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="8" y="6" width="44" height="44"/><text x="30" y="68" stroke="none" fill="currentColor" text-anchor="middle">-6</text><rect x="58" y="6" width="44" height="44"/><text x="80" y="68" stroke="none" fill="currentColor" text-anchor="middle">-4</text><rect x="108" y="6" width="44" height="44"/><text x="130" y="68" stroke="none" fill="currentColor" text-anchor="middle">-2</text><rect x="158" y="6" width="44" height="44"/><text x="180" y="68" stroke="none" fill="currentColor" text-anchor="middle">0</text><rect x="208" y="6" width="44" height="44"/><text x="230" y="68" stroke="none" fill="currentColor" text-anchor="middle">+2</text><rect x="258" y="6" width="44" height="44"/><text x="280" y="68" stroke="none" fill="currentColor" text-anchor="middle">+4</text><rect x="308" y="6" width="44" height="44"/><text x="330" y="68" stroke="none" fill="currentColor" text-anchor="middle">+6</text></svg><div class="row"><label>Ficha más lisa<select id="chip" name="chip"><option value="">Sin anotar</option><option value="-6">-6 %</option><option value="-4">-4 %</option><option value="-2">-2 %</option><option value="0">0 %</option><option value="2">+2 %</option><option value="4">+4 %</option><option value="6">+6 %</option></select></label></div></section>
<section class="card"><h2>3. Caudal máximo</h2><ol><li>Revisa los tubos de 8 a 23 en orden.</li><li>El primero con huecos, pared débil o cambio de brillo ya falló.</li><li>Anota el último que salió bien.</li></ol><svg viewBox="0 0 360 78" role="img" aria-label="Seis tubos de 8 a 23 milímetros cúbicos por segundo" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="10" y="8" width="46" height="46"/><rect x="13" y="11" width="40" height="40"/><text x="33" y="72" stroke="none" fill="currentColor" text-anchor="middle">8</text><rect x="68" y="8" width="46" height="46"/><rect x="71" y="11" width="40" height="40"/><text x="91" y="72" stroke="none" fill="currentColor" text-anchor="middle">11</text><rect x="126" y="8" width="46" height="46"/><rect x="129" y="11" width="40" height="40"/><text x="149" y="72" stroke="none" fill="currentColor" text-anchor="middle">14</text><rect x="184" y="8" width="46" height="46"/><rect x="187" y="11" width="40" height="40"/><text x="207" y="72" stroke="none" fill="currentColor" text-anchor="middle">17</text><rect x="242" y="8" width="46" height="46"/><rect x="245" y="11" width="40" height="40"/><text x="265" y="72" stroke="none" fill="currentColor" text-anchor="middle">20</text><rect x="300" y="8" width="46" height="46"/><rect x="303" y="11" width="40" height="40"/><text x="323" y="72" stroke="none" fill="currentColor" text-anchor="middle">23</text></svg><div class="row"><label>Último tubo bueno<select id="tube" name="tube"><option value="">Sin anotar</option><option value="0">Ninguno, falló el de 8</option><option value="8">8 mm³/s</option><option value="11">11 mm³/s</option><option value="14">14 mm³/s</option><option value="17">17 mm³/s</option><option value="20">20 mm³/s</option><option value="23">23 mm³/s</option></select></label></div></section>
<section class="card"><h2>4. Regla en L: encogimiento y medidas</h2><ol><li>Mide X y Y de punta a punta, a media altura, sin tocar la primera capa.</li><li>Mide el hueco cuadrado por dentro con las puntas interiores del vernier.</li><li>Mide tres veces y anota el promedio.</li></ol><svg viewBox="0 0 360 175" role="img" aria-label="Regla en L con las medidas X, Y y hueco interior" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M60 130V15H84V106H300V130Z"/><path d="M60 146H300M60 140V152M300 140V152M40 15V130M34 15H46M34 130H46"/><text x="180" y="165" stroke="none" fill="currentColor" text-anchor="middle">X: punta a punta (120)</text><text x="20" y="76" stroke="none" fill="currentColor" text-anchor="middle">Y</text><rect x="66" y="112" width="12" height="12"/><text x="150" y="98" stroke="none" fill="currentColor" text-anchor="middle">hueco interior (10)</text><path d="M108 100L80 115"/></svg><div class="row"><label>Largo X (mm)<input id="x" name="x" type="number" step="any" inputmode="decimal" placeholder="120.00" value=""></label><label>Largo Y (mm)<input id="y" name="y" type="number" step="any" inputmode="decimal" placeholder="120.00" value=""></label><label>Hueco interior (mm)<input id="win" name="win" type="number" step="any" inputmode="decimal" placeholder="10.00" value=""></label></div></section>
<section class="card"><h2>5. Holguras</h2><ol><li>Empuja cada perno con el dedo, sin herramientas.</li><li>Anota la holgura más chica en la que salga.</li></ol><svg viewBox="0 0 360 76" role="img" aria-label="Cinco pernos con holguras de 0.1 a 0.4" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="40" cy="30" r="17"/><circle cx="40" cy="30" r="14" fill="currentColor" fill-opacity=".2"/><text x="40" y="68" stroke="none" fill="currentColor" text-anchor="middle">.1</text><circle cx="110" cy="30" r="18"/><circle cx="110" cy="30" r="14" fill="currentColor" fill-opacity=".2"/><text x="110" y="68" stroke="none" fill="currentColor" text-anchor="middle">.15</text><circle cx="180" cy="30" r="19"/><circle cx="180" cy="30" r="14" fill="currentColor" fill-opacity=".2"/><text x="180" y="68" stroke="none" fill="currentColor" text-anchor="middle">.2</text><circle cx="250" cy="30" r="20"/><circle cx="250" cy="30" r="14" fill="currentColor" fill-opacity=".2"/><text x="250" y="68" stroke="none" fill="currentColor" text-anchor="middle">.3</text><circle cx="320" cy="30" r="21"/><circle cx="320" cy="30" r="14" fill="currentColor" fill-opacity=".2"/><text x="320" y="68" stroke="none" fill="currentColor" text-anchor="middle">.4</text></svg><div class="row"><label>Holgura mínima que sale<select id="gap" name="gap"><option value="">Sin anotar</option><option value="0.1">0.1 mm</option><option value="0.15">0.15 mm</option><option value="0.2">0.2 mm</option><option value="0.3">0.3 mm</option><option value="0.4">0.4 mm</option><option value="no">Ninguna salió</option></select></label></div></section>
<section class="card"><h2>6. Puentes y voladizos</h2><ol><li>Puentes: mira por debajo; anota el más largo sin hilos colgando ni pandeo notorio.</li><li>Voladizos: anota el ángulo más grande con la cara inferior todavía limpia.</li></ol><div class="row"><label>Puente más largo bueno<select id="bridge" name="bridge"><option value="">Sin anotar</option><option value="10">10 mm</option><option value="20">20 mm</option><option value="30">30 mm</option><option value="40">40 mm</option><option value="0">Ninguno</option></select></label><label>Voladizo máximo bueno<select id="over" name="over"><option value="">Sin anotar</option><option value="35">35°</option><option value="45">45°</option><option value="55">55°</option><option value="65">65°</option><option value="70">70°</option><option value="0">Ninguno</option></select></label></div></section>
<section class="card"><h2>7. Hilos y esquinas</h2><ol><li>Hilos: revisa sobre todo la parte de arriba de los picos.</li><li>Esquinas: busca bultos en las puntas, ondas junto a la ranura y una costura muy marcada.</li></ol><div class="row"><label>Hilos<select id="str" name="str"><option value="">Sin anotar</option><option value="no">No hay</option><option value="leve">Muy pocos</option><option value="si">Muchos</option></select></label><label>Esquinas<select id="corn" name="corn"><option value="">Sin anotar</option><option value="ok">Limpias</option><option value="bulto">Con bultos</option><option value="ondas">Con ondas</option></select></label></div></section>
<section class="card"><h2>8. Soportes de árbol orgánico</h2><ol><li>Quita los doce soportes a mano.</li><li>Compara cuál sale más fácil y entero, y cómo queda la cara de abajo.</li><li>Elige una letra para superficie plana y otra para irregular.</li></ol><div class="row"><label>Ganadora plana<select id="sf" name="sf"><option value="">Sin anotar</option><option value="A">A</option><option value="B">B</option><option value="C">C</option><option value="D">D</option><option value="E">E</option><option value="F">F</option></select></label><label>Ganadora irregular<select id="si" name="si"><option value="">Sin anotar</option><option value="A">A</option><option value="B">B</option><option value="C">C</option><option value="D">D</option><option value="E">E</option><option value="F">F</option></select></label></div></section>
`;

export const CALIBRATION_SCRIPT = String.raw`
(function(){
const $=i=>document.getElementById(i);
const S={A:[.2,2,.5,'Predeterminado (auto)'],B:[.2,2,.8,'Predeterminado (auto)'],C:[.4,2,.5,'Predeterminado (auto)'],D:[.2,2,.2,'Predeterminado (auto)'],E:[.2,3,.2,'Predeterminado (auto)'],F:[.2,2,.5,'Concéntrico']};
const n=i=>{const v=parseFloat($(i).value);return isFinite(v)?v:null};
let text='';
function calc(){
 const g=[],notes=[];
 const fil=[['Temperatura de boquilla',n('temp')!=null?n('temp')+' °C':null]];
 const c=n('chip'),f0=n('flow0');
 fil.push(['Relación de flujo',c!=null&&f0>0?(f0*(1+c/100)).toFixed(3):null]);
 if(Math.abs(c)===6)notes.push('La mejor ficha fue un extremo. Guarda ese flujo y repite la prueba para confirmar.');
 const t=n('tube');
 fil.push(['Velocidad volumétrica máxima',t>0?(t*.85).toFixed(1)+' mm³/s':null]);
 if(t===0)notes.push('Ni 8 mm³/s salió bien. Revisa humedad, temperatura y boquilla. Mientras, no subas la velocidad volumétrica.');
 if(t===23)notes.push('Aguantó todo el rango, así que el límite real puede ser mayor.');
 if(t!=null)notes.push('No dejes guardados los 25 mm³/s que se usaron para imprimir la prueba.');
 const xy=[n('x'),n('y')].filter(v=>v!=null);let sh=null;
 if(xy.length){const s=xy.reduce((a,b)=>a+b)/xy.length/1.2;if(s<97||s>101.5)notes.push('La medida de la regla se ve fuera de lo normal. Vuelve a medir antes de guardar.');else sh=s.toFixed(1)+' %'}
 fil.push(['Contracción (Shrinkage)',sh]);
 g.push(['Perfil de filamento',fil]);
 const sup=[['Tipo de soporte','Árbol (auto)'],['Estilo','Orgánico']];
 const block=(name,l)=>{const v=S[l];const r=v?[['Distancia Z superior',v[0].toFixed(2)+' mm'],['Capas de interfaz superiores',v[1]],['Espaciado de interfaz superior',v[2]+' mm'],['Patrón de interfaz',v[3]]]:[['Letra ganadora',null]];g.push([name,r])};
 g.push(['Soporte (perfil de proceso)',sup]);
 const a=$('sf').value,b=$('si').value;
 if(a&&a===b)block('Interfaz '+a+', plana e irregular',a);else{block('Interfaz para superficie plana'+(a?' ('+a+')':''),a);block('Interfaz para superficie irregular'+(b?' ('+b+')':''),b)}
 const w=n('win');
 if(w!=null){const h=(10-w)/2;if(Math.abs(h)>0.5)notes.push('El hueco interior se ve mal medido; revísalo.');else g.push(['Ajuste dimensional opcional',[['Compensación de agujeros X-Y',Math.abs(h)<.03?'No hace falta':(h>0?'+':'')+h.toFixed(2)+' mm']]])}
 const gap=$('gap').value,br=$('bridge').value,ov=$('over').value;
 g.push(['Para tus diseños',[['Holgura por lado',gap==='no'?'Más de 0.4 mm':gap?gap+' mm':null],['Puente sin soporte',br===''?null:br==='0'?'Menos de 10 mm':'Hasta '+br+' mm'],['Voladizo sin soporte',ov===''?null:ov==='0'?'Menos de 35°':'Hasta '+ov+'° desde la vertical']]]);
 if(gap==='no')notes.push('No salió ningún perno. Revisa flujo y pata de elefante y repite esa pieza.');
 const s=$('str').value;
 if(s==='si')notes.push('Seca el filamento primero. Si siguen los hilos, haz la torre de retracción en OrcaSlicer.');
 if(s==='leve')notes.push('Con muy pocos hilos, secar el filamento suele bastar.');
 if($('corn').value==='bulto')notes.push('Esquinas con bultos: confirma que la calibración de dinámica de flujo estuvo activada al imprimir.');
 if($('corn').value==='ondas')notes.push('Ondas en las paredes: revisa la tensión de las bandas y repite la compensación de vibración de la impresora.');
 if(c!=null&&Math.abs(c)>2)notes.push('El flujo cambió más de 2 %: reimprime la regla y las holguras antes de guardar contracción y holgura.');
 const out=$('out');out.textContent='';text='Calibración '+($('fil').value||'sin nombre')+'\n';
 g.forEach(([h,rows])=>{const t3=document.createElement('h3');t3.textContent=h;const dl=document.createElement('dl');text+='\n'+h+'\n';
  rows.forEach(([k,v])=>{const d=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=k;dd.textContent=v??'Pendiente';if(v==null)dd.className='pend';d.append(dt,dd);dl.append(d);text+='- '+k+': '+(v??'pendiente')+'\n'});out.append(t3,dl)});
 notes.forEach(m=>{const p=document.createElement('p');p.className='note';p.textContent=m;out.append(p);text+='* '+m+'\n'});
}
$('cal-form').addEventListener('input',()=>{calc();$('msg').textContent='Hay cambios sin guardar.'});
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText(text);$('msg').textContent='Copiado.'}catch(e){const a=document.createElement('textarea');a.value=text;a.setAttribute('aria-label','Resumen');$('dump').textContent='';$('dump').append(a);a.select();$('msg').textContent='Selecciona y copia el texto de abajo.'}};
calc();
})();
`;
