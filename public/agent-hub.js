'use strict';
// Agente IA: página de configuración completa (prompt, conocimiento, P&R, captura, modo nocturno, reporte),
// prueba del agente, actividad nocturna y recomendaciones automáticas en la pestaña WhatsApp.
(function(){
let aiInfo=null,aiLoading=null,hubTab='config',hubDraft=null,testHistory=[];
const recoCache=new Map();const jobsByChat=new Map();const forced=new Set();
let aiCheckedAt=0;
function loadAi(){
 if(aiInfo?.ready)return Promise.resolve(aiInfo);
 if(aiLoading)return aiLoading;
 if(aiInfo&&Date.now()-aiCheckedAt<60000)return Promise.resolve(aiInfo);
 aiLoading=callAPI('/api/agent').then(r=>r).catch(e=>({ready:false,error:e.message})).then(r=>{aiInfo=r;aiCheckedAt=Date.now();aiLoading=null;return r;});
 return aiLoading;
}
const chip=(kind,text)=>`<span class="ag-chip ag-${kind}">${esc(text)}</span>`;
const cfg=()=>AgentKit.config(state.salesAgent);

// ---------- Página del agente ----------
function readForm(){
 const f=$('#agForm');if(!f||!hubDraft)return hubDraft;
 const v=n=>f.elements[n]?f.elements[n].value:'';const on=n=>!!f.elements[n]?.checked;const num=(n,d)=>{const x=parseInt(v(n),10);return Number.isFinite(x)?x:d;};
 Object.assign(hubDraft,{name:v('name').trim()||hubDraft.name,businessName:v('businessName').trim(),tone:v('tone')||hubDraft.tone,model:v('model')||hubDraft.model,memory:num('memory',60),signature:v('signature'),
  systemPrompt:v('systemPrompt'),knowledge:v('knowledge'),personality:v('personality'),instructions:v('instructions'),recommend:on('recommend'),
  capture:[...f.querySelectorAll('input[name=capture]:checked')].map(i=>i.value),
  night:{enabled:on('nightEnabled'),start:v('nightStart')||'19:00',end:v('nightEnd')||'07:00',wait:num('nightWait',45),maxPerChat:num('nightMax',12),unknown:on('nightUnknown'),updateCrm:on('nightCrm')},
  report:{enabled:on('reportEnabled'),time:v('reportTime')||'18:00',to:v('reportTo').trim()}});
 hubDraft.faqs=[...f.querySelectorAll('.ag-faq')].map(row=>({id:row.dataset.id,q:row.querySelector('[data-q]').value.trim(),a:row.querySelector('[data-a]').value.trim()})).filter(x=>x.q&&x.a);
 return hubDraft;
}
const counter=(id,max)=>`<small class="ag-count" data-count="${id}" data-max="${max}"></small>`;
function configHTML(d){
 const models=AgentKit.MODELS.map(([m,t])=>`<option value="${m}" ${d.model===m?'selected':''}>${esc(t)}</option>`).join('');
 const caps=Object.entries(AgentKit.CAPTURE).map(([k,t])=>`<label class="em-check"><input type="checkbox" name="capture" value="${k}" ${d.capture.includes(k)?'checked':''}> ${esc(t)}</label>`).join('');
 const faqs=d.faqs.map(f=>`<div class="ag-faq" data-id="${esc(f.id)}"><textarea data-q rows="2" maxlength="600" placeholder="Pregunta del cliente">${esc(f.q)}</textarea><textarea data-a rows="3" maxlength="2500" placeholder="Respuesta aprobada">${esc(f.a)}</textarea><button type="button" class="ag-del" title="Quitar">×</button></div>`).join('');
 return `<form id="agForm" class="ag-form" autocomplete="off">
 <details class="panel" open><summary><h3>Identidad y modelo</h3></summary><div class="form-grid">
  <label>Nombre del agente<input name="name" maxlength="60" required value="${esc(d.name)}"></label>
  <label>Nombre del negocio<input name="businessName" maxlength="80" value="${esc(d.businessName)}"></label>
  <label>Modelo de IA<select name="model">${models}</select></label>
  <label>Memoria (mensajes que lee del chat)<input name="memory" type="number" min="10" max="100" value="${d.memory}"></label>
  <label>Tono<select name="tone">${[['cercano','Cercano y cálido'],['formal','Formal y profesional'],['consultivo','Consultivo y directo']].map(([k,t])=>`<option value="${k}" ${d.tone===k?'selected':''}>${t}</option>`).join('')}</select></label>
  <label>Firma (opcional)<input name="signature" maxlength="150" value="${esc(d.signature)}"></label></div></details>
 <details class="panel" open><summary><h3>Prompt principal</h3></summary><p class="subtle">Identidad, misión, reglas, flujo de venta y forma de responder. Es lo primero que lee el agente en cada mensaje.</p>
  <textarea name="systemPrompt" class="ag-big" rows="16" maxlength="40000" placeholder="# IDENTIDAD&#10;Eres …">${esc(d.systemPrompt)}</textarea>${counter('systemPrompt',40000)}</details>
 <details class="panel" open><summary><h3>Base de conocimiento</h3></summary><p class="subtle">Fichas de los proyectos, precios vigentes, ubicación, amenidades y condiciones. El agente no inventa nada fuera de esto.</p>
  <textarea name="knowledge" class="ag-big" rows="12" maxlength="20000" placeholder="BASE DE CONOCIMIENTO …">${esc(d.knowledge)}</textarea>${counter('knowledge',20000)}</details>
 <details class="panel"><summary><h3>Preguntas y respuestas aprobadas <small>(${d.faqs.length})</small></h3></summary><p class="subtle">Respuestas que el agente usa tal cual cuando el cliente pregunta algo parecido.</p><div id="agFaqs">${faqs}</div><button type="button" id="agAddFaq">+ Agregar pregunta</button></details>
 <details class="panel"><summary><h3>Captura de datos del cliente</h3></summary><p class="subtle">Lo que el agente va pidiendo de forma natural. En la noche, lo que el cliente responda se guarda en su ficha del CRM.</p><div class="em-filter"><div>${caps}</div></div></details>
 <details class="panel" open><summary><h3>Durante el día: recomendar respuestas</h3></summary><label class="em-check"><input type="checkbox" name="recommend" ${d.recommend?'checked':''}> Mostrar una respuesta recomendada en cada chat de WhatsApp con mensaje del cliente sin responder</label><p class="subtle">El asesor la revisa, la ajusta y la envía. El agente no envía nada de día.</p></details>
 <details class="panel" open><summary><h3>En la noche: responder solo</h3></summary>
  <label class="em-check"><input type="checkbox" name="nightEnabled" ${d.night.enabled?'checked':''}> Activar respuestas automáticas por WhatsApp en este horario</label>
  <div class="form-grid"><label>Desde (hora Colombia)<input type="time" name="nightStart" value="${esc(d.night.start)}"></label><label>Hasta<input type="time" name="nightEnd" value="${esc(d.night.end)}"></label>
  <label>Esperar antes de responder (segundos)<input type="number" name="nightWait" min="0" max="300" value="${d.night.wait}"></label><label>Máximo de respuestas por chat en una noche<input type="number" name="nightMax" min="1" max="40" value="${d.night.maxPerChat}"></label></div>
  <label class="em-check"><input type="checkbox" name="nightUnknown" ${d.night.unknown?'checked':''}> Responder también a números que no están en el CRM (y crearles su ficha)</label>
  <label class="em-check"><input type="checkbox" name="nightCrm" ${d.night.updateCrm?'checked':''}> Guardar en la ficha del cliente lo que se averigua (datos, resumen, próxima acción)</label>
  <p class="subtle">El agente espera unos segundos por si el cliente envía varios mensajes seguidos, no responde si alguien del equipo ya contestó, no escribe a grupos y deja para una persona los casos delicados o a quien pida no ser contactado.</p></details>
 <details class="panel"><summary><h3>Reporte diario por correo</h3></summary>
  <label class="em-check"><input type="checkbox" name="reportEnabled" ${d.report.enabled?'checked':''}> Enviar cada día un resumen: lo realizado, pendientes y alertas</label>
  <div class="form-grid"><label>Hora (Colombia)<input type="time" name="reportTime" value="${esc(d.report.time)}"></label><label>Enviar a<input type="email" name="reportTo" value="${esc(d.report.to)}" placeholder="correo@ejemplo.com"></label></div></details>
 <details class="panel"><summary><h3>Respaldo si no hay prompt principal</h3></summary><label>Personalidad<textarea name="personality" rows="3" maxlength="2000">${esc(d.personality)}</textarea></label><label>Instrucciones de venta<textarea name="instructions" rows="4" maxlength="4000">${esc(d.instructions)}</textarea></label></details>
 <p id="agStatus" role="status"></p><div class="dialog-actions"><button type="button" id="agDiscard">Descartar cambios</button><button type="submit" class="primary">Guardar agente</button></div></form>`;
}
function updateCounters(){$$('[data-count]').forEach(el=>{const f=$('#agForm')?.elements[el.dataset.count];if(f)el.textContent=`${f.value.length.toLocaleString('es-CO')} / ${Number(el.dataset.max).toLocaleString('es-CO')} caracteres`;});}
function bindConfig(){
 const f=$('#agForm');updateCounters();f.addEventListener('input',updateCounters);
 const addFaqRow=()=>{const row=document.createElement('div');row.className='ag-faq';row.dataset.id='faq-'+Date.now().toString(36);row.innerHTML='<textarea data-q rows="2" maxlength="600" placeholder="Pregunta del cliente"></textarea><textarea data-a rows="3" maxlength="2500" placeholder="Respuesta aprobada"></textarea><button type="button" class="ag-del" title="Quitar">×</button>';$('#agFaqs').append(row);row.querySelector('textarea').focus();};
 $('#agAddFaq').onclick=addFaqRow;
 $('#agFaqs').addEventListener('click',e=>{if(e.target.matches('.ag-del'))e.target.closest('.ag-faq').remove();});
 $('#agDiscard').onclick=()=>{if(!confirm('¿Descartar los cambios sin guardar?'))return;hubDraft=null;render();};
 f.onsubmit=async e=>{
  e.preventDefault();
  const next=readForm(),status=$('#agStatus');
  if(next.report.enabled&&!next.report.to){status.textContent='Escribe el correo que recibe el reporte diario.';return;}
  if(!AgentKit.valid(next)){status.textContent='Revisa los campos: algún texto es demasiado largo o falta un dato.';return;}
  if(!remoteReady){status.textContent='Sin conexión con el CRM. Tus cambios siguen aquí; reintenta en un momento.';return;}
  const button=f.querySelector('button[type=submit]');button.disabled=true;status.textContent='Guardando…';
  state.salesAgent=structuredClone(next);save('Configuración del agente IA');await saveQueue;button.disabled=false;
  if(!remoteReady){status.textContent='No se confirmó el guardado. Tus cambios siguen aquí.';return;}
  hubDraft=null;toast('Agente guardado.');render();
 };
}
function testHTML(){
 const a=cfg();
 const leads=state.leads.filter(c=>!c.duplicateOf).slice(0,600);
 return `<section class="panel ag-test"><h3>Probar a ${esc(a.name)}</h3><p class="subtle">Escribe como si fueras un cliente. Nada se envía por WhatsApp: solo ves lo que respondería.</p>
 <label>Simular como cliente del CRM (opcional)<select id="agTestLead"><option value="">Cliente nuevo (número desconocido)</option>${leads.map(c=>`<option value="${esc(c.uid)}">${esc(c.name)} · ${esc(c.project)}</option>`).join('')}</select></label>
 <div id="agTestLog" class="ag-log">${testHistory.map(m=>`<div class="wa-bubble ${m.from_me?'mine':'theirs'}"><p>${esc(m.body)}</p></div>`).join('')||'<p class="subtle">La conversación de prueba aparecerá aquí.</p>'}</div>
 <form id="agTestForm" class="wa-compose-row"><textarea name="msg" rows="2" maxlength="3000" placeholder="Hola, quiero información de los lotes de Veranorte" required></textarea><button class="primary" type="submit">Enviar prueba</button></form>
 <div class="button-group"><button type="button" id="agTestReset">Reiniciar conversación</button></div><p id="agTestStatus" role="status" class="subtle"></p></section>`;
}
function bindTest(){
 $('#agTestReset').onclick=()=>{testHistory=[];render();};
 $('#agTestForm').onsubmit=async e=>{
  e.preventDefault();const msg=e.target.elements.msg.value.trim();if(!msg)return;
  const status=$('#agTestStatus'),button=e.target.querySelector('button');button.disabled=true;status.textContent='Pensando…';
  try{
   const r=await callAPI('/api/agent',{method:'POST',body:JSON.stringify({mode:'test',message:msg,history:testHistory,leadUid:$('#agTestLead').value||undefined})});
   testHistory.push({from_me:false,body:msg},{from_me:true,body:r.draft});render();
  }catch(err){status.textContent=err.message;button.disabled=false;}
 };
}
async function activityHTML(){
 const {data,error}=await sb.from('wa_agent_jobs').select('id,kind,chat_jid,status,reply,note,error,handoff,lead_uid,created_at,finished_at').order('created_at',{ascending:false}).limit(150);
 if(error)return `<div class="info-box danger">${esc(error.message)}</div>`;
 const name=jid=>{const c=waChats.find(x=>x.jid===jid);const l=c?waLeadFor(c):null;return l?.name||c?.name||('+'+String(jid||'').split('@')[0]);};
 const label={done:['Respondió','ok'],skipped:['No respondió','muted'],failed:['Falló','danger'],running:['Respondiendo…','info'],pending:['En espera','warn']};
 const rows=(data||[]).map(j=>{const [t,k]=label[j.status]||[j.status,'muted'];const when=new Date(j.created_at).toLocaleString('es-CO',{timeZone:'America/Bogota',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  return `<tr><td>${esc(when)}</td><td>${j.kind==='report'?'<strong>Reporte diario</strong>':`<button type="button" class="link-button" data-ag-chat="${esc(j.chat_jid)}">${esc(name(j.chat_jid))}</button>`}${j.handoff?' <span class="ag-chip ag-warn">Requiere persona</span>':''}</td><td><span class="em-badge em-${k}">${esc(t)}</span></td><td class="ag-reply">${esc(j.reply||j.note||j.error||'')}</td></tr>`;}).join('');
 return `<section class="panel"><div class="panel-head"><div><h3>Actividad del agente</h3><p class="subtle">Respuestas automáticas nocturnas y reportes diarios. Las recomendaciones del día no se registran aquí porque las envía el asesor.</p></div><button type="button" id="agActRefresh">↻ Actualizar</button></div>
 <div class="table-wrap"><table class="em-table"><thead><tr><th>Fecha</th><th>Chat</th><th>Resultado</th><th>Respuesta o motivo</th></tr></thead><tbody>${rows||'<tr><td colspan="4" class="empty">Aún no hay actividad. Cuando el modo nocturno esté activo, aquí verás cada respuesta.</td></tr>'}</tbody></table></div></section>`;
}
renderAgent=function(){
 const a=cfg();
 if(!hubDraft)hubDraft=structuredClone(a);
 const night=AgentKit.inNight(a);
 $('#main').innerHTML=title('AGENTE IA',`${esc(a.name)} · asesora virtual de ${esc(a.businessName)}`,'De día recomienda la respuesta de cada chat; de noche atiende sola el WhatsApp con esta configuración.')+
 `<div class="ag-status">${aiInfo?chip(aiInfo.ready?'ok':'danger',aiInfo.ready?'IA activa':'IA no disponible'):chip('muted','Revisando IA…')}${chip(a.recommend?'ok':'muted',a.recommend?'Recomienda respuestas de día':'Recomendaciones apagadas')}${chip(a.night.enabled?'ok':'muted',a.night.enabled?`Responde sola de ${a.night.start} a ${a.night.end}`:'Modo nocturno apagado')}${a.night.enabled?chip(night?'info':'muted',night?'Ahora: atendiendo sola':'Ahora: solo recomienda'):''}${chip(a.report.enabled?'ok':'muted',a.report.enabled?`Reporte diario ${a.report.time} → ${a.report.to}`:'Reporte diario apagado')}</div>`+
 `<div class="toolbar ag-tabs">${[['config','Configuración'],['test','Probar agente'],['activity','Actividad']].map(([k,t])=>`<button type="button" class="${hubTab===k?'primary':''}" data-ag-tab="${k}">${t}</button>`).join('')}<button type="button" id="agLibrary">Biblioteca de material</button></div><div id="agBody"></div>`;
 $$('[data-ag-tab]').forEach(b=>b.onclick=()=>{if(hubTab==='config')readForm();hubTab=b.dataset.agTab;render();});
 $('#agLibrary').onclick=()=>{if(hubTab==='config')readForm();openAgentConfig();};
 const body=$('#agBody');
 if(hubTab==='test'){body.innerHTML=testHTML();bindTest();}
 else if(hubTab==='activity'){body.innerHTML='<p class="subtle">Cargando actividad…</p>';activityHTML().then(html=>{if(view!=='agente'||hubTab!=='activity')return;body.innerHTML=html;$('#agActRefresh').onclick=()=>render();body.querySelectorAll('[data-ag-chat]').forEach(b=>b.onclick=()=>{view='whatsapp';render();waOpenChat(b.dataset.agChat);});});}
 else{body.innerHTML=configHTML(hubDraft);bindConfig();}
 if(!aiInfo)loadAi().then(()=>{if(view==='agente')render();});
};
window.agentHubSet=(fields)=>{hubDraft={...(hubDraft||structuredClone(cfg())),...fields};if(view==='agente')render();};

// ---------- Recomendaciones en la pestaña WhatsApp ----------
async function recommend(chat,force){
 const lastAny=waMessages[waMessages.length-1];
 const key=chat.jid+'|'+(lastAny?.id||'nuevo');
 if(force)forced.add(key);
 if(!force&&recoCache.has(key))return;
 recoCache.set(key,{loading:true});paintReco();
 try{
  const lead=waLeadFor(chat);
  const r=await callAPI('/api/agent',{method:'POST',body:JSON.stringify({chatJid:chat.jid,leadUid:lead?.uid,goal:'reply'})});
  recoCache.set(key,{text:r.draft});
 }catch(e){recoCache.set(key,{error:e.message});}
 paintReco();
}
function paintReco(){
 const chat=waChats.find(c=>c.jid===waActiveJid);const form=$('#waComposer');
 if(!chat||!form||!waMessagesLoaded)return;
 const lastAny=waMessages[waMessages.length-1];
 const key=chat.jid+'|'+(lastAny?.id||'nuevo');
 $('#agReco')?.remove();
 // Se muestra sola cuando el cliente escribió de último; si no, solo al pedirla con el botón
 if(!forced.has(key)&&(!lastAny||lastAny.from_me))return;
 const state_=recoCache.get(key)||{};
 const a=cfg();
 const box=document.createElement('div');box.id='agReco';box.className='ag-reco';
 const what=!lastAny?'Primer mensaje sugerido':lastAny.from_me?'Seguimiento sugerido':'Respuesta recomendada';
 box.innerHTML=`<div class="ag-reco-head"><strong>✧ ${what} por ${esc(a.name)}</strong><span class="subtle">${state_.loading?'Escribiendo…':''}</span></div>${state_.text?`<p>${esc(state_.text)}</p><div class="button-group"><button type="button" class="primary" data-reco="use">Usar respuesta</button><button type="button" data-reco="again">Otra opción</button></div>`:state_.error?`<p class="danger">${esc(state_.error)}</p><button type="button" data-reco="again">Reintentar</button>`:state_.loading?'':`<button type="button" class="primary" data-reco="again">Recomendar respuesta</button>`}`;
 form.parentNode.insertBefore(box,form);
 box.querySelector('[data-reco=use]')?.addEventListener('click',()=>{const ta=form.elements.body;if(ta.value.trim()&&!confirm('¿Reemplazar el texto que ya escribiste?'))return;ta.value=state_.text;ta.dispatchEvent(new Event('input'));ta.focus();});
 box.querySelector('[data-reco=again]')?.addEventListener('click',()=>recommend(chat,true));
}
// Quién envió cada mensaje saliente: bot, persona desde el CRM o celular
const LAUNCH=Date.parse('2026-12-15T01:00:00Z');
function labelSenders(){
 const bubbles=[...document.querySelectorAll('#waTimeline .wa-bubble')];
 const name=cfg().name;
 waMessages.forEach((m,i)=>{
  const b=bubbles[i];if(!b||!m.from_me||b.querySelector('.ag-tag'))return;
  const who=String(m.sender||'');let html='';
  if(/^Agente IA/i.test(who))html=`<small class="ag-tag ag-tag-bot">🤖 ${esc(name)} · bot</small>`;
  else if(who==='WhatsApp del celular')html='<small class="ag-tag ag-tag-phone">📱 Enviado desde el celular</small>';
  else if(who)html=`<small class="ag-tag ag-tag-person">👤 ${esc(who)}</small>`;
  else if(Date.parse(m.ts)>LAUNCH)html='<small class="ag-tag ag-tag-phone">📱 Enviado desde el celular</small>';
  if(html)b.insertAdjacentHTML('afterbegin',html);
 });
 bubbles.slice(waMessages.length).forEach(b=>{if(b.classList.contains('mine')&&!b.querySelector('.ag-tag'))b.insertAdjacentHTML('afterbegin',`<small class="ag-tag ag-tag-person">👤 ${esc(window.crmIdentity?.name||'Tú')}</small>`);});
}
// Pausar / reanudar el bot en un chat
function pauseButton(chat){
 const head=$('#waThread .wa-thread-head');if(!head||waIsGroup(chat)||head.querySelector('.ag-pause'))return;
 const paused=!!chat.agent_paused;
 head.insertAdjacentHTML('beforeend',`<button type="button" class="ag-pause ${paused?'is-paused':''}" title="${paused?'El bot no responderá este chat en la noche. Pulsa para reactivarlo.':'El bot puede responder este chat en la noche. Pulsa para pausarlo solo aquí.'}">${paused?'⏸ Bot pausado en este chat':'🤖 Bot activo en este chat'}</button>`);
 head.querySelector('.ag-pause').onclick=async()=>{
  const {error}=await sb.rpc('wa_chat_set_agent',{p_jid:chat.jid,p_paused:!paused});
  if(error){toast('No se pudo cambiar: '+error.message);return;}
  chat.agent_paused=!paused;const real=waChats.find(c=>c.jid===chat.jid);if(real)real.agent_paused=!paused;
  toast(!paused?'Bot pausado en este chat. Solo responderá el equipo.':'Bot reactivado en este chat.');waRenderThread();
 };
}
// Llamar al cliente: abre su chat en la app de WhatsApp (ahí se toca el ícono de llamada) o una llamada normal
function callButton(chat){
 const head=$('#waThread .wa-thread-head');if(!head||waIsGroup(chat)||head.querySelector('.ag-call'))return;
 let n=String(waPhoneOf(chat)||'').replace(/\D/g,'');
 if(n.length===10&&n.startsWith('3'))n='57'+n;
 if(n.length<10)return;
 const mobile=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
 head.insertAdjacentHTML('beforeend',`<span class="ag-call"><button type="button" class="ag-call-main" title="Abre este chat en tu app de WhatsApp; ahí toca el ícono 📞 para llamar">📞 Llamar por WhatsApp</button><button type="button" class="ag-call-alt" title="Llamada telefónica normal al +${n}">☎</button></span>`);
 head.querySelector('.ag-call-main').onclick=()=>{
  if(mobile)window.open('https://api.whatsapp.com/send?phone='+n,'_blank');
  else window.location.href='whatsapp://send?phone='+n;
  toast('Se abrió el chat en WhatsApp: toca el ícono 📞 para llamar. Si no se abre, instala WhatsApp para escritorio y vincúlalo al número del negocio.');
 };
 head.querySelector('.ag-call-alt').onclick=()=>{window.location.href='tel:+'+n;};
}
const prevThread=waRenderThread;
waRenderThread=function(){
 prevThread();
 const chat=waChats.find(c=>c.jid===waActiveJid);
 if(!chat||!$('#waComposer'))return;
 const a=cfg();
 const old=$('#waAiDraft');if(old){old.textContent='✧ Recomendar respuesta';old.onclick=e=>{e.preventDefault();recommend(chat,true);};}
 else{const bar=$('#waComposer .chat-quick-actions');if(bar){bar.insertAdjacentHTML('beforeend','<button type="button" id="waAiDraft">✧ Recomendar respuesta</button>');$('#waAiDraft').onclick=e=>{e.preventDefault();recommend(chat,true);};}}
 paintReco();labelSenders();pauseButton(chat);callButton(chat);
 if(waMessagesLoaded&&a.recommend){
  const last=[...waMessages].reverse().find(m=>!m.from_me),lastAny=waMessages[waMessages.length-1];
  if(last&&!lastAny?.from_me&&!recoCache.has(chat.jid+'|'+last.id))loadAi().then(info=>{if(info?.ready&&waActiveJid===chat.jid)recommend(chat,false);});
 }
};
// Aviso del estado del agente en la bandeja
const prevRenderWa=renderWhatsapp;
renderWhatsapp=function(){
 prevRenderWa();
 const a=cfg(),strip=$('#waStatusStrip');if(!strip)return;
 const night=AgentKit.inNight(a);
 strip.insertAdjacentHTML('afterend',`<div class="ag-wa-note ${a.night.enabled?'':'is-off'}"><span>${night?'🌙':'✧'} <strong>${esc(a.name)}</strong> ${night?`está atendiendo sola hasta las ${esc(a.night.end)}.`:a.night.enabled?`recomienda respuestas; atiende sola de ${esc(a.night.start)} a ${esc(a.night.end)}.`:'recomienda respuestas. <strong>Bot nocturno apagado.</strong>'}</span><span class="button-group"><button type="button" class="${a.night.enabled?'ag-off':'primary'}" id="agToggleBot">${a.night.enabled?'⏻ Apagar bot':'⏻ Encender bot'}</button><button type="button" class="link-button" id="agOpenHub">Configurar agente</button></span></div>`);
 $('#agOpenHub').onclick=()=>{view='agente';render();};
 $('#agToggleBot').onclick=async()=>{
  const base=AgentKit.config(state.salesAgent),on=!base.night.enabled;
  if(!remoteReady){toast('Sin conexión con el CRM; intenta de nuevo.');return;}
  $('#agToggleBot').disabled=true;
  state.salesAgent={...base,night:{...base.night,enabled:on}};
  save(on?'Bot nocturno encendido':'Bot nocturno apagado');await saveQueue;
  toast(on?`Bot encendido: responderá solo de ${base.night.start} a ${base.night.end}.`:'Bot apagado: ya no responderá solo. Las recomendaciones de día siguen activas.');
  render();
 };
};
})();
