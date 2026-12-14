'use strict';
// Bandeja de WhatsApp en vivo: recibe y responde desde el CRM vía la pasarela (Supabase Realtime).
let waSession=null,waChats=[],waMessages=[],waActiveJid='',waSearch='',waFilter='all',waLoaded=false,waMessagesLoaded=false,waChannelStarted=false,waMessageRequest=0,waSending=new Map();
const waSignedUrls=new Map();
let waDevices=[];
async function waLoadDevices(){
 const {data,error}=await sb.from('wa_gateway_devices').select('id,label,status,created_at,last_seen').order('created_at',{ascending:false}).limit(5);
 if(!error)waDevices=data||[];
}
function waPendingDevice(){return waDevices.find(d=>d.status==='pending'&&Date.now()-new Date(d.created_at).getTime()<7*24*3600*1000)||null;}
window.waSessionInfo=null;

const waNavButton=document.createElement('button');
waNavButton.dataset.view='whatsapp';
waNavButton.innerHTML='✆ <span>WhatsApp</span><em class="wa-nav-badge" hidden></em>';
// WhatsApp y Clientes van arriba, justo después de «Mi día»: los chats y los clientes son lo primero del día.
{
 const nav=$('nav'),home=$('nav [data-view=inicio]');
 nav.insertBefore(waNavButton,home?home.nextSibling:nav.firstChild);
 const clients=$('nav [data-view=clientes]');
 if(clients)nav.insertBefore(clients,waNavButton.nextSibling);
}

function waDigits(value){return String(value||'').replace(/\D/g,'');}
function waPhoneOf(chat){return waDigits(chat.phone)||(/@s\.whatsapp\.net$/.test(chat.jid)?waDigits(chat.jid.split('@')[0]):'');}
function waIsGroup(chat){return /@g\.us$/.test(chat.jid);}
function waLeadFor(chat){
 if(!chat)return null;
 if(chat.lead_uid){const linked=state.leads.find(x=>x.uid===chat.lead_uid&&!x.duplicateOf);if(linked)return linked;}
 const phone=waPhoneOf(chat);
 if(!phone||phone.length<8)return null;
 const tail=phone.slice(-10);
 return state.leads.find(x=>!x.duplicateOf&&waDigits(x.phone).slice(-10)===tail)||null;
}
function waChatName(chat){const lead=waLeadFor(chat);return chat.name||lead?.name||(waPhoneOf(chat)?'+'+waPhoneOf(chat):chat.jid.split('@')[0]);}
function waTime(ts){
 if(!ts)return '';
 const d=new Date(ts),now=new Date();
 const sameDay=d.toLocaleDateString('es-CO',{timeZone:'America/Bogota'})===now.toLocaleDateString('es-CO',{timeZone:'America/Bogota'});
 return sameDay?d.toLocaleTimeString('es-CO',{hour:'2-digit',minute:'2-digit',timeZone:'America/Bogota'}):d.toLocaleDateString('es-CO',{day:'numeric',month:'short',timeZone:'America/Bogota'});
}
function waStale(){return waSession&&(Date.now()-new Date(waSession.updated_at).getTime())>3*60*1000;}

async function waSignedUrl(path){
 const cached=waSignedUrls.get(path);
 if(cached&&cached.expires>Date.now())return cached.url;
 const {data,error}=await sb.storage.from('wa-media').createSignedUrl(path,3600);
 if(error||!data?.signedUrl)return '';
 waSignedUrls.set(path,{url:data.signedUrl,expires:Date.now()+50*60*1000});
 return data.signedUrl;
}

async function waLoadChats(){
 const {data,error}=await sb.from('wa_chats').select('*').order('last_at',{ascending:false,nullsFirst:false}).limit(400);
 if(!error){waChats=data||[];waLoaded=true;}
}
async function waLoadSession(){
 const {data}=await sb.from('wa_session').select('*').eq('id','main').maybeSingle();
 waSession=data||null;window.waSessionInfo=waSession;
}
async function waLoadMessages(jid){
 const requestId=++waMessageRequest;
 waMessagesLoaded=false;
 const {data,error}=await sb.from('wa_messages').select('*').eq('chat_jid',jid).order('ts',{ascending:false}).limit(200);
 if(requestId!==waMessageRequest)return;
 waMessages=error?[]:(data||[]).reverse();
 waMessagesLoaded=true;
 if(view==='whatsapp')waRenderThread();
}
function waUnreadTotal(){return waChats.reduce((total,c)=>total+(c.unread||0),0);}
function waUpdateNavBadge(){
 const badge=waNavButton.querySelector('.wa-nav-badge'),total=waUnreadTotal();
 badge.textContent=total>99?'99+':String(total);
 badge.hidden=!total;
}

function waStartRealtime(){
 if(waChannelStarted)return;
 waChannelStarted=true;
 sb.channel('wa-ui')
  .on('postgres_changes',{event:'*',schema:'public',table:'wa_session'},payload=>{
   waSession=payload.new||waSession;window.waSessionInfo=waSession;
   if(waQrDialog.open){if(waSession?.status==='connected'){waQrDialog.close();toast('¡WhatsApp vinculado! Los chats empezarán a llegar.');}else if(waSession?.status==='qr'&&waSession.qr)waShowQrDialog();}
   if(view==='whatsapp')render();
  })
  .on('postgres_changes',{event:'*',schema:'public',table:'wa_chats'},payload=>{
   const row=payload.new;
   if(!row?.jid)return;
   const index=waChats.findIndex(c=>c.jid===row.jid);
   if(index>=0)waChats[index]=row;else waChats.unshift(row);
   waChats.sort((a,b)=>String(b.last_at||'').localeCompare(String(a.last_at||'')));
   waUpdateNavBadge();
   if(view==='whatsapp')waRenderContacts();
  })
  .on('postgres_changes',{event:'INSERT',schema:'public',table:'wa_messages'},payload=>{
   const m=payload.new;
   if(m.chat_jid!==waActiveJid)return;
   if(!waMessages.some(x=>x.id===m.id)){
    waMessages.push(m);
    for(const [key,value] of waSending)if(value.body===m.body&&m.from_me)waSending.delete(key);
    if(view==='whatsapp')waRenderThread();
   }
   if(view==='whatsapp'&&document.hasFocus())waMarkRead(m.chat_jid);
  })
  .on('postgres_changes',{event:'UPDATE',schema:'public',table:'wa_messages'},payload=>{
   const m=payload.new;
   if(m.chat_jid!==waActiveJid)return;
   const index=waMessages.findIndex(x=>x.id===m.id);
   if(index>=0){waMessages[index]=m;if(view==='whatsapp')waRenderThread();}
  })
  .on('postgres_changes',{event:'UPDATE',schema:'public',table:'wa_outbox'},payload=>{
   const row=payload.new;
   const pending=waSending.get(row.id);
   if(!pending)return;
   if(row.status==='failed'){pending.status='failed';pending.error=row.error;if(view==='whatsapp')waRenderThread();toast('No se pudo enviar el mensaje: '+(row.error||'revisa la conexión de WhatsApp.'));}
   if(row.status==='sent'){waSending.delete(row.id);if(view==='whatsapp')waRenderThread();}
  })
  .subscribe();
 Promise.all([waLoadSession(),waLoadDevices()]).then(()=>{if(view==='whatsapp'||['conversaciones','canales'].includes(view))render();});
 setInterval(()=>{if(view!=='whatsapp'||(waSession?.status==='connected'&&!waPendingDevice()))return;Promise.all([waLoadSession(),waLoadDevices()]).then(()=>{if($('#waStatusStrip'))waRenderStatus();});},15000);
 waLoadChats().then(()=>{waUpdateNavBadge();if(view==='whatsapp')render();});
 setInterval(()=>{if(view==='whatsapp')waLoadSession().then(()=>{const banner=$('#waStatusStrip');if(banner)waRenderStatus();});},60000);
}
const waPrevStart=window.startWorkspace;
window.startWorkspace=function(){if(waPrevStart)waPrevStart();waStartRealtime();};

async function waMarkRead(jid){
 const chat=waChats.find(c=>c.jid===jid);
 if(!chat||!chat.unread)return;
 chat.unread=0;waUpdateNavBadge();waRenderContacts();
 await sb.from('wa_chats').update({unread:0}).eq('jid',jid);
}

function waStatusHTML(){
 const pending=waPendingDevice();
 if(pending&&waSession?.status!=='connected')return window.crmIdentity?.role==='admin'?'<strong>La pasarela de WhatsApp pide autorización.</strong> Se encendió en Railway (a las '+esc(waTime(pending.created_at))+'). Autorízala para que aparezca el código QR; solo podrá manejar los chats de esta bandeja.':'<strong>La pasarela de WhatsApp espera autorización.</strong> Pídele al administrador que la autorice desde esta bandeja.';
 if(!waSession)return '<strong>Pasarela de WhatsApp sin iniciar.</strong> Falta encender el servicio de conexión (Railway). El CRM funciona normalmente.';
 if(waSession.status==='connected'){
  if(waStale())return '<strong>Conexión por verificar.</strong> La pasarela no reporta señal en los últimos minutos. Los mensajes pueden tardar; revisa el servicio si persiste.';
  return '<strong>WhatsApp conectado'+(waSession.phone?' · +'+esc(waSession.phone):'')+'.</strong> Recibe y responde desde esta bandeja; el celular sigue funcionando normal.';
 }
 if(waSession.status==='qr')return '<strong>Listo para vincular.</strong> Abre WhatsApp Business en el celular → Dispositivos vinculados → Vincular un dispositivo, y escanea el código.';
 return '<strong>WhatsApp desconectado.</strong> '+esc(waSession.message||'Espera el código QR para vincular de nuevo.');
}
function waRenderStatus(){
 const strip=$('#waStatusStrip');
 if(!strip)return;
 strip.innerHTML=`<div class="info-box ${waSession?.status==='connected'&&!waStale()?'':'danger'}" style="margin:0">${waStatusHTML()}</div><div class="button-group">${waPendingDevice()&&waSession?.status!=='connected'&&window.crmIdentity?.role==='admin'?'<button type="button" class="primary" id="waApproveDevice">Autorizar pasarela</button><button type="button" id="waRejectDevice">Rechazar</button>':''}${waSession?.status==='qr'&&waSession.qr?'<button type="button" class="primary" id="waShowQr">Ver código QR</button>':''}${waSession?.status==='connected'&&window.crmIdentity?.role==='admin'?'<button type="button" id="waLogout">Desvincular número</button>':''}</div>`;
 if($('#waShowQr'))$('#waShowQr').onclick=waShowQrDialog;
 const decide=async approve=>{
  const pending=waPendingDevice();
  if(!pending)return;
  if(!approve&&!confirm('¿Rechazar esta pasarela? No podrá conectarse al CRM.'))return;
  $$('#waStatusStrip button').forEach(b=>b.disabled=true);
  const {error}=await sb.rpc('wa_gateway_decide',{p_id:pending.id,p_approve:approve});
  if(error){toast(error.message);}
  else toast(approve?'Pasarela autorizada. En unos segundos aparecerá el código QR.':'Pasarela rechazada.');
  await waLoadDevices();waRenderStatus();
 };
 if($('#waApproveDevice'))$('#waApproveDevice').onclick=()=>decide(true);
 if($('#waRejectDevice'))$('#waRejectDevice').onclick=()=>decide(false);
 if($('#waLogout'))$('#waLogout').onclick=async()=>{
  if(!confirm('¿Desvincular este número del CRM? Dejarán de llegar mensajes a la bandeja hasta escanear un nuevo QR.'))return;
  await sb.from('wa_commands').insert({action:'logout',created_by:window.crmIdentity?.email||''});
  toast('Orden enviada. En unos segundos aparecerá un nuevo código QR.');
 };
}
const waQrDialog=document.createElement('dialog');waQrDialog.id='waQrDialog';document.body.append(waQrDialog);
function waShowQrDialog(){
 if(!waSession?.qr){toast('Todavía no hay un código QR disponible.');return;}
 waQrDialog.innerHTML=`<div class="dialog-head"><div><span class="eyebrow">VINCULAR WHATSAPP</span><h2>Escanea con el celular del negocio</h2></div><button type="button" class="icon" id="closeWaQr" aria-label="Cerrar código QR">×</button></div><img src="${waSession.qr}" alt="Código QR de WhatsApp" style="width:280px;height:280px;display:block;margin:0 auto;border-radius:12px"><ol><li>Abre <strong>WhatsApp Business</strong> en el celular.</li><li>Menú (⋮) → <strong>Dispositivos vinculados</strong>.</li><li><strong>Vincular un dispositivo</strong> y escanea este código.</li></ol><p class="subtle">El código cambia cada cierto tiempo; si expira, se actualiza solo. El celular sigue funcionando normal después de vincular.</p>`;
 waQrDialog.querySelector('#closeWaQr').onclick=()=>waQrDialog.close();
 if(!waQrDialog.open)waQrDialog.showModal();
}

function waFilteredChats(){
 const query=CRM.norm(waSearch);
 return waChats.filter(c=>{
  if(c.archived)return false;
  if(waFilter==='unread'&&!c.unread)return false;
  const lead=waLeadFor(c);
  if(waFilter==='linked'&&!lead)return false;
  if(waFilter==='unlinked'&&(lead||waIsGroup(c)))return false;
  if(!query)return true;
  return CRM.norm([waChatName(c),waPhoneOf(c),lead?.name,lead?.project].join(' ')).includes(query);
 });
}
function waRenderContacts(){
 const box=$('#waContacts');
 if(!box)return;
 const list=waFilteredChats();
 box.innerHTML=list.map(c=>{
  const lead=waLeadFor(c),name=waChatName(c);
  return `<button class="inbox-contact wa-contact ${c.jid===waActiveJid?'selected':''}" data-wa-chat="${esc(c.jid)}"><span class="chat-avatar">${esc(name.split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase())}</span><div class="wa-contact-body"><strong>${esc(name)}</strong><small>${lead?esc(lead.project)+' · '+esc(Advisor.display(lead.owner)):waIsGroup(c)?'Grupo':'Sin oportunidad vinculada'}</small><span>${esc(c.preview||'')}</span></div><div class="wa-contact-meta"><small>${esc(waTime(c.last_at))}</small>${c.unread?`<em class="wa-unread">${c.unread}</em>`:''}</div></button>`;
 }).join('')||'<p class="empty">No hay chats todavía. Cuando un cliente escriba al WhatsApp vinculado, aparecerá aquí.</p>';
 box.querySelectorAll('[data-wa-chat]').forEach(b=>b.onclick=()=>waOpenChat(b.dataset.waChat));
}
function waOpenChat(jid){
 waActiveJid=jid;
 waMessages=[];waMessagesLoaded=false;
 waRenderContacts();waRenderThread();waRenderSide();
 waLoadMessages(jid);
 waMarkRead(jid);
}
function waTick(status){return status==='read'?'✓✓':status==='delivered'?'✓✓':status==='sent'?'✓':'·';}
function waMediaHTML(m){
 if(!m.media_path){
  if(m.type!=='text')return `<p class="subtle">[${esc(m.type)}] ${esc(m.body||'Contenido no descargado')}</p>`;
  return '';
 }
 const id='media-'+m.id.replace(/[^a-zA-Z0-9]/g,'');
 waSignedUrl(m.media_path).then(url=>{
  const el=document.getElementById(id);
  if(!el||!url)return;
  if(m.type==='image'||m.type==='sticker')el.innerHTML=`<a href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}" alt="Imagen recibida" loading="lazy"></a>`;
  else if(m.type==='audio')el.innerHTML=`<audio controls src="${esc(url)}"></audio>`;
  else if(m.type==='video')el.innerHTML=`<video controls src="${esc(url)}"></video>`;
  else el.innerHTML=`<a class="channel-link" href="${esc(url)}" target="_blank" rel="noopener">Descargar ${esc(m.type==='document'?'documento':'archivo')} ↗</a>`;
 });
 return `<div class="wa-media" id="${id}"><span class="subtle">Cargando ${esc(m.type)}…</span></div>`;
}
function waRenderThread(){
 const panel=$('#waThread');
 if(!panel)return;
 const chat=waChats.find(c=>c.jid===waActiveJid);
 if(!chat){panel.innerHTML='<div class="empty">Selecciona un chat para ver la conversación.</div>';return;}
 const lead=waLeadFor(chat);
 const pending=[...waSending.values()].filter(x=>x.jid===chat.jid);
 panel.innerHTML=`<div class="panel-head wa-thread-head"><div><h2>${esc(waChatName(chat))}</h2><p>${waPhoneOf(chat)?'+'+esc(waPhoneOf(chat)):'Grupo'}${lead?' · '+esc(lead.project):''}</p></div>${lead?`<button data-open="${esc(lead.uid)}">Abrir ficha</button>`:''}</div><div id="waTimeline" role="log" aria-label="Mensajes de WhatsApp">${waMessagesLoaded?(waMessages.map(m=>`<div class="wa-bubble ${m.from_me?'mine':'theirs'}">${waIsGroup(chat)&&!m.from_me&&m.sender?`<small class="wa-sender">${esc(m.sender)}</small>`:''}${waMediaHTML(m)}${m.body?`<p>${esc(m.body)}</p>`:''}<small>${esc(waTime(m.ts))} ${m.from_me?waTick(m.status):''}</small></div>`).join('')||'<p class="subtle">Sin mensajes guardados en este chat.</p>'):'<p class="subtle">Cargando mensajes…</p>'}${pending.map(p=>`<div class="wa-bubble mine ${p.status==='failed'?'failed':'pending'}"><p>${esc(p.body)}</p><small>${p.status==='failed'?'No enviado · '+esc(p.error||'reintenta'):'Enviando…'}</small></div>`).join('')}</div><form id="waComposer"><div class="chat-quick-actions">${lead?'<button type="button" data-wa-template="visit">Proponer visita</button><button type="button" data-wa-template="qualify">Conocer necesidad</button><button type="button" data-wa-template="followup">Retomar contacto</button>':''}${lead?'<button type="button" id="waAiDraft">✧ Borrador IA</button>':''}</div><div class="wa-compose-row"><textarea name="body" rows="2" maxlength="6000" placeholder="Escribe una respuesta…" required></textarea><button class="primary" type="submit" ${waSession?.status==='connected'?'':'disabled title="WhatsApp no está conectado"'}>Enviar</button></div><p class="subtle" id="waComposeStatus">${waSession?.status==='connected'?'El mensaje sale por el WhatsApp del negocio.':'Vincula WhatsApp para poder enviar.'}</p></form>`;
 const timeline=$('#waTimeline');timeline.scrollTop=timeline.scrollHeight;
 const form=$('#waComposer');
 form.querySelectorAll('[data-wa-template]').forEach(b=>b.onclick=()=>{
  const name=(lead?.name||waChatName(chat)).split(' ')[0];
  const templates={
   visit:`Hola ${name}, ¿te gustaría coordinar una visita a ${lead?.project||'nuestro proyecto'}? Cuéntame qué día y horario te funcionan.`,
   qualify:`Hola ${name}, para orientarte mejor sobre ${lead?.project||'el proyecto'}, ¿buscas un lote para invertir o construir? ¿Qué presupuesto tienes en mente?`,
   followup:`Hola ${name}, retomo nuestra conversación sobre ${lead?.project||'el proyecto'}. ¿Qué información necesitas para dar el siguiente paso?`
  };
  if(form.elements.body.value.trim()&&!confirm('¿Reemplazar el texto actual por esta plantilla?'))return;
  form.elements.body.value=templates[b.dataset.waTemplate];form.elements.body.focus();
 });
 if($('#waAiDraft'))$('#waAiDraft').onclick=async()=>{
  const button=$('#waAiDraft');button.disabled=true;button.textContent='Generando…';
  try{
   const lastIncoming=[...waMessages].reverse().find(m=>!m.from_me&&m.body)?.body||'';
   const result=await callAPI('/api/agent',{method:'POST',body:JSON.stringify({leadUid:lead.uid,goal:'reply',message:lastIncoming,resources:[],consent:true,chatJid:chat.jid})});
   form.elements.body.value=result.draft||'';
   $('#waComposeStatus').textContent='Borrador generado por IA. Revísalo y ajústalo antes de enviar.';
  }catch(e){toast(e.message);}
  finally{if(form.isConnected){button.disabled=false;button.textContent='✧ Borrador IA';}}
 };
 form.onsubmit=async e=>{
  e.preventDefault();
  const body=form.elements.body.value.trim();
  if(!body)return;
  if(waSession?.status!=='connected'){toast('WhatsApp no está conectado todavía.');return;}
  const {data,error}=await sb.from('wa_outbox').insert({chat_jid:chat.jid,body,created_by:window.crmIdentity?.name||window.crmIdentity?.email||''}).select('id').single();
  if(error){toast('No se pudo encolar el mensaje: '+error.message);return;}
  waSending.set(data.id,{jid:chat.jid,body,status:'pending'});
  form.elements.body.value='';
  waRenderThread();
 };
}
function waRenderSide(){
 const side=$('#waSide');
 if(!side)return;
 const chat=waChats.find(c=>c.jid===waActiveJid);
 if(!chat){side.innerHTML='';return;}
 const lead=waLeadFor(chat);
 if(lead){
  const explicit=chat.lead_uid===lead.uid;
  side.innerHTML=`<span class="eyebrow">SEGUIMIENTO COMERCIAL</span><h2>${esc(lead.name)}</h2><p>${esc(lead.project)}${explicit?'':' · vinculado por teléfono'}</p><div class="chat-profile"><span>Responsable<strong>${esc(Advisor.display(lead.owner))}</strong></span><span>Etapa<strong>${esc(lead.stage||'Por revisar')}</strong></span><span>Presupuesto<strong>${esc(lead.budget||'Por confirmar')}</strong></span><span>Próxima acción<strong>${esc(lead.action||'Por definir')} · ${esc(lead.due||'sin fecha')}</strong></span></div><div class="button-group"><button type="button" data-open="${esc(lead.uid)}">Editar ficha completa</button>${explicit?'':`<button type="button" id="waLinkLead">Fijar vínculo</button>`}</div><form id="waFollowupForm"><h3>Guardar seguimiento</h3><label>Próxima acción<input name="action" required maxlength="500" value="${esc(lead.action||'')}"></label><label>Fecha<input name="due" required type="date" value="${esc(lead.due||'')}"></label><label>Resultado del contacto<textarea name="result" rows="2" maxlength="8000" placeholder="Qué se habló y qué quedó acordado (opcional)"></textarea></label><button class="primary" type="submit">Guardar en el CRM</button><p id="waFollowupStatus" role="status"></p></form>`;
  if($('#waLinkLead'))$('#waLinkLead').onclick=async()=>{await sb.from('wa_chats').update({lead_uid:lead.uid}).eq('jid',chat.jid);chat.lead_uid=lead.uid;toast('Chat vinculado a la oportunidad.');waRenderSide();};
  $('#waFollowupForm').onsubmit=async e=>{
   e.preventDefault();
   if(!remoteReady){toast('La base del CRM no está disponible; reintenta en un momento.');return;}
   const values=Object.fromEntries(new FormData(e.target));
   const latest=state.leads.find(x=>x.uid===lead.uid&&!x.duplicateOf);
   if(!latest||!values.action.trim()||!values.due)return;
   latest.action=values.action.trim();latest.due=values.due;
   if(values.result.trim()){latest.history=latest.history||[];latest.history.push({date:today(),text:values.result.trim()+' (WhatsApp)'});latest.last=today();}
   save('Seguimiento desde bandeja WhatsApp');
   await saveQueue;
   if($('#waFollowupStatus'))$('#waFollowupStatus').textContent=remoteReady?'Seguimiento guardado en el CRM.':'No se pudo confirmar el guardado; revisa la conexión.';
  };
  return;
 }
 const options=state.leads.filter(x=>!x.duplicateOf&&!CRM.terminal(x)).slice(0,500);
 side.innerHTML=`<span class="eyebrow">SIN OPORTUNIDAD</span><h2>${esc(waChatName(chat))}</h2><p>Este chat no está vinculado a ninguna oportunidad del CRM.</p><div class="button-group"><button type="button" class="primary" id="waCreateLead">+ Crear oportunidad</button></div><form id="waLinkForm"><h3>Vincular con una oportunidad existente</h3><label>Buscar<input id="waLinkSearch" maxlength="80" placeholder="Nombre del cliente"></label><select id="waLinkSelect" size="6">${options.map(x=>`<option value="${esc(x.uid)}">${esc(x.name)} · ${esc(x.project)}</option>`).join('')}</select><button type="submit">Vincular chat</button></form>`;
 $('#waCreateLead').onclick=()=>{
  $('#leadForm').reset();
  $('#leadForm [name=name]').value=chat.name||'';
  $('#leadForm [name=phone]').value=waPhoneOf(chat)?'+'+waPhoneOf(chat):'';
  $('#leadForm [name=owner]').value=window.crmIdentity?.name||'';
  $('#leadForm [name=due]').value=today();
  $('#leadForm [name=action]').value='Responder chat de WhatsApp';
  $('#leadDialog').showModal();
 };
 $('#waLinkSearch').oninput=e=>{
  const query=CRM.norm(e.target.value);
  $('#waLinkSelect').innerHTML=options.filter(x=>!query||CRM.norm(x.name+' '+x.project).includes(query)).slice(0,100).map(x=>`<option value="${esc(x.uid)}">${esc(x.name)} · ${esc(x.project)}</option>`).join('');
 };
 $('#waLinkForm').onsubmit=async e=>{
  e.preventDefault();
  const uid=$('#waLinkSelect').value;
  if(!uid){toast('Selecciona una oportunidad.');return;}
  await sb.from('wa_chats').update({lead_uid:uid}).eq('jid',chat.jid);
  chat.lead_uid=uid;
  toast('Chat vinculado.');
  waRenderSide();waRenderContacts();waRenderThread();
 };
}
function renderWhatsapp(){
 $('#main').classList.remove('multichat-page');
 $('#main').innerHTML=title('ATENCIÓN EN VIVO','Bandeja de WhatsApp.','Cada chat llega con su cliente, proyecto y próxima acción al lado.')+
 `<div id="waStatusStrip" class="wa-status"></div>`+
 `<div class="toolbar"><input id="waSearchBox" aria-label="Buscar chats" placeholder="Nombre, teléfono o proyecto" value="${esc(waSearch)}"><select id="waFilterBox" aria-label="Filtrar chats"><option value="all">Todos los chats</option><option value="unread" ${waFilter==='unread'?'selected':''}>No leídos</option><option value="linked" ${waFilter==='linked'?'selected':''}>Con oportunidad</option><option value="unlinked" ${waFilter==='unlinked'?'selected':''}>Sin oportunidad</option></select><span>${waChats.filter(c=>!c.archived).length} chats</span></div>`+
 `<div class="wa-layout"><section class="panel inbox-contacts" id="waContacts" aria-label="Chats de WhatsApp"></section><section class="panel inbox-conversation" id="waThread"></section><aside class="panel chat-followup" id="waSide" aria-label="Cliente del chat"></aside></div>`;
 waRenderStatus();waRenderContacts();waRenderThread();waRenderSide();
 $('#waSearchBox').oninput=e=>{waSearch=e.target.value;waRenderContacts();};
 $('#waFilterBox').onchange=e=>{waFilter=e.target.value;waRenderContacts();};
 if(!waLoaded)waLoadChats().then(()=>{waUpdateNavBadge();if(view==='whatsapp')waRenderContacts();});
 if(!waSession)waLoadSession().then(()=>{if(view==='whatsapp')waRenderStatus();});
}
const beforeWhatsappRender=render;
render=function(){
 if(view==='whatsapp'){
  updateProjects();
  renderWhatsapp();
  $$('nav button').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
 }else beforeWhatsappRender();
 waUpdateNavBadge();
};
render();
