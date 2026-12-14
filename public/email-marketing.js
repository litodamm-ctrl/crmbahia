'use strict';
// Pestaña «Email marketing»: campañas por Resend con segmentación del CRM, plantilla de marca y métricas.
(function(){
const STATUS={draft:['Borrador','muted'],preparing:['Preparando','warn'],scheduled:['Programada','info'],sending:['Enviando','info'],sent:['Enviada','ok'],failed:['Falló','danger'],canceled:['Cancelada','muted']};
let em={mode:'list',loaded:false,campaigns:[],stats:{},status:null,editing:null,preview:null,previewTimer:null,busy:false};

const navButton=document.createElement('button');
navButton.dataset.view='email';
navButton.innerHTML='✉ <span>Email marketing</span>';
{const nav=$('nav'),after=$('nav [data-view=clientes]');nav.insertBefore(navButton,after?after.nextSibling:null);}

async function call(action,body={}){
 const {data}=await sb.auth.getSession();
 if(!data.session)throw Error('Inicia sesión de nuevo.');
 let response;
 try{response=await fetch(window.SUPABASE_URL+'/functions/v1/crm-email',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+data.session.access_token,apikey:window.SUPABASE_KEY},body:JSON.stringify({action,...body})});}
 catch{throw Error('No se pudo conectar con el servicio de correo.');}
 const out=await response.json().catch(()=>({error:'Respuesta inválida del servicio de correo.'}));
 if(!response.ok){let msg=out.error||'No se pudo completar la operación.';if(/restricted to only send emails/i.test(msg))msg='La clave de Resend guardada solo tiene permiso de envío («Sending access»). Crea una clave con permiso «Full access» en resend.com/api-keys y reemplázala en Netlify.';throw Error(msg);}
 return out;
}
async function loadAll(){
 const [camps,stats,status]=await Promise.all([
  sb.from('email_campaigns').select('*').order('created_at',{ascending:false}).limit(200),
  sb.from('email_campaign_stats').select('*'),
  call('status').catch(e=>({error:e.message}))
 ]);
 em.campaigns=camps.data||[];
 em.stats=Object.fromEntries((stats.data||[]).map(s=>[s.campaign_id,s]));
 em.status=status;
 em.loaded=true;
}
const admin=()=>window.crmIdentity?.role==='admin';
const fmtDate=v=>v?new Date(v).toLocaleString('es-CO',{timeZone:'America/Bogota',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):'';
const pct=(n,d)=>d?Math.round(100*n/d)+'%':'—';
const badge=s=>{const [label,kind]=STATUS[s]||[s,'muted'];return `<span class="em-badge em-${kind}">${esc(label)}</span>`;};

// ---------- Opciones de segmentación desde el CRM ----------
function filterOptions(){
 const leads=state.leads.filter(c=>!c.duplicateOf);
 const uniq=(arr)=>[...new Set(arr.map(v=>String(v||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'es'));
 const projects=uniq(leads.map(c=>c.project));
 const stages=uniq(leads.map(c=>c.stage||'Nuevo')).filter(s=>!/^\d{4}-\d{2}-\d{2}/.test(s));
 const quals=[...new Map(leads.map(c=>String(c.qualification||'').trim()).filter(Boolean).map(q=>[q.toLowerCase(),q.charAt(0).toUpperCase()+q.slice(1).toLowerCase()])).values()].sort((a,b)=>a.localeCompare(b,'es'));
 const owners=[{id:'maria camila',name:'Maria Camila Gómez'},{id:'maria jose',name:'Maria José Mercado'},{id:'__unassigned__',name:'Sin asignar'},{id:'__review__',name:'Otros responsables'}];
 return {projects,stages,quals,owners};
}
const checks=(name,items,selected,labelOf=x=>x,valueOf=x=>x)=>items.map(it=>{const v=valueOf(it);return `<label class="em-check"><input type="checkbox" name="${name}" value="${esc(v)}" ${selected.includes(v)?'checked':''}> ${esc(labelOf(it))}</label>`;}).join('');

// ---------- Vista: lista ----------
function setupNotice(){
 const st=em.status;
 if(!st)return '';
 if(st.error)return `<div class="info-box danger">${esc(st.error)}</div>`;
 const s=st.settings||{};
 if(!st.configured)return `<section class="panel em-setup"><h2>Falta conectar Resend</h2><p>Las campañas salen por Resend (gratis hasta 1.000 contactos). ${admin()?'Para activarlo: crea una clave API en <a href="https://resend.com/api-keys" target="_blank" rel="noopener">resend.com/api-keys</a> (permiso «Full access») y guárdala en Netlify → crmbahia → Environment variables con el nombre <code>RESEND_API_KEY</code>. Puedes ir preparando campañas mientras tanto.':'Pídele al administrador que conecte Resend. Puedes ir preparando campañas mientras tanto.'}</p></section>`;
 if(s.domain_status!=='verified')return `<section class="panel em-setup"><div class="panel-head"><div><h2>Dominio ${esc(s.domain||'')} ${s.resend_domain_id?'pendiente de verificación':'sin conectar'}</h2><p>Hasta que el dominio esté verificado solo se pueden enviar pruebas al correo dueño de la cuenta de Resend.</p></div>${admin()?'<button type="button" class="primary" id="emOpenSettings">Configurar dominio</button>':''}</div></section>`;
 return '';
}
function renderList(){
 const rows=em.campaigns.map(c=>{
  const s=em.stats[c.id]||{};
  const base=s.delivered||s.sent||c.synced_count||0;
  const when=c.status==='scheduled'?'Sale '+fmtDate(c.scheduled_at):c.sent_at?fmtDate(c.sent_at):'Creada '+fmtDate(c.created_at);
  const metrics=['sent','sending'].includes(c.status)?`<span title="Entregados">${s.delivered||0} entregados</span> · <span title="Abrieron">${pct(s.opened||0,base)} abrió</span> · <span title="Hicieron clic">${pct(s.clicked||0,base)} clic</span>${s.bounced?` · ${s.bounced} rebotes`:''}${s.unsubscribed?` · ${s.unsubscribed} bajas`:''}`:'—';
  return `<tr><td><button type="button" class="link-button" data-em-open="${c.id}"><strong>${esc(c.name)}</strong></button><small>${esc(c.subject||'Sin asunto')}</small></td><td>${badge(c.status)}</td><td>${c.recipients_count||'—'}</td><td>${esc(when)}<small>${esc(c.created_by||'')}</small></td><td class="em-metrics">${metrics}</td><td class="em-actions">${c.status==='draft'?`<button type="button" data-em-open="${c.id}">Editar</button>`:`<button type="button" data-em-open="${c.id}">Ver</button>`}<button type="button" data-em-dup="${c.id}">Duplicar</button>${['draft','canceled','failed'].includes(c.status)?`<button type="button" data-em-del="${c.id}" class="danger">Borrar</button>`:''}</td></tr>`;
 }).join('');
 $('#main').innerHTML=title('EMAIL MARKETING','Campañas a tus clientes.','Elige a quién escribir desde el CRM, diseña el correo con la marca y mide aperturas y clics.')+
 setupNotice()+
 `<div class="toolbar"><button type="button" class="primary" id="emNew">+ Nueva campaña</button>${admin()?'<button type="button" id="emSettingsBtn">Remitente y dominio</button>':''}<button type="button" id="emReload">↻ Actualizar métricas</button></div>`+
 `<section class="panel"><div class="table-wrap"><table class="em-table"><thead><tr><th>Campaña</th><th>Estado</th><th>Destinatarios</th><th>Fecha</th><th>Resultados</th><th></th></tr></thead><tbody>${rows||'<tr><td colspan="6" class="empty">Aún no hay campañas. Crea la primera con «+ Nueva campaña».</td></tr>'}</tbody></table></div></section>`;
 $('#emNew').onclick=()=>openEditor(null);
 if($('#emSettingsBtn'))$('#emSettingsBtn').onclick=openSettings;
 if($('#emOpenSettings'))$('#emOpenSettings').onclick=openSettings;
 $('#emReload').onclick=async()=>{$('#emReload').disabled=true;try{await call('refresh');}catch(e){toast(e.message);}await loadAll();render();};
 $$('[data-em-open]').forEach(b=>b.onclick=()=>openEditor(em.campaigns.find(c=>c.id===b.dataset.emOpen)));
 $$('[data-em-dup]').forEach(b=>b.onclick=async()=>{try{const r=await call('duplicate',{id:b.dataset.emDup});await loadAll();openEditor(r.campaign);}catch(e){toast(e.message);}});
 $$('[data-em-del]').forEach(b=>b.onclick=async()=>{if(!confirm('¿Borrar esta campaña?'))return;try{await call('delete',{id:b.dataset.emDel});await loadAll();render();}catch(e){toast(e.message);}});
}

// ---------- Vista: editor ----------
function openEditor(c){
 em.editing=c?JSON.parse(JSON.stringify(c)):{id:null,name:'',subject:'',preview_text:'',content:{...EmailTemplate.defaults},filter:{projects:[],stages:[],owners:[],qualifications:[],excludeClosed:true},status:'draft'};
 em.editing.content={...EmailTemplate.defaults,...(em.editing.content||{})};
 em.preview=null;em.mode='edit';render();
}
function readForm(){
 const f=$('#emForm');if(!f)return em.editing;
 const val=n=>f.elements[n]?f.elements[n].value:'';
 const all=n=>[...f.querySelectorAll(`input[name="${n}"]:checked`)].map(i=>i.value);
 const e=em.editing;
 e.name=val('name').trim();e.subject=val('subject').trim();e.preview_text=val('preview_text').trim();
 e.content={...e.content,title:val('title'),body:val('body'),image_url:val('image_url').trim(),image_alt:val('image_alt'),button_text:val('button_text'),button_kind:val('button_kind'),button_url:val('button_url').trim(),whatsapp_number:val('whatsapp_number').trim(),whatsapp_text:val('whatsapp_text'),signature:val('signature')};
 e.filter={projects:all('f_project'),stages:all('f_stage'),owners:all('f_owner'),qualifications:all('f_qual'),excludeClosed:f.elements.f_closed.checked};
 return e;
}
function updatePreview(){
 const e=readForm();
 const frame=$('#emPreview');
 if(frame)frame.srcdoc=EmailTemplate.render(e.content,{preview:true,subject:e.subject,sampleName:'María'});
 const sub=$('#emPreviewSubject');if(sub)sub.innerHTML=`<strong>${esc(e.subject||'(sin asunto)')}</strong><span>${esc(e.preview_text||'')}</span>`;
}
let recipientsTimer=null,recipientsReq=0;
function scheduleRecipients(){clearTimeout(recipientsTimer);recipientsTimer=setTimeout(updateRecipients,500);}
async function updateRecipients(){
 const box=$('#emRecipients');if(!box)return;
 const id=++recipientsReq;box.innerHTML='<p class="subtle">Calculando destinatarios…</p>';
 try{
  const r=await call('recipients-preview',{filter:readForm().filter});
  if(id!==recipientsReq)return;
  box.innerHTML=`<p class="em-count"><strong>${r.count}</strong> destinatarios con correo válido${r.excludedSuppressed?` · ${r.excludedSuppressed} excluidos por baja o rebote`:''}</p>${r.sample.length?`<ul class="em-sample">${r.sample.map(s=>`<li>${esc(s.name)} <small>${esc(s.email)} · ${esc(s.project)}</small></li>`).join('')}${r.count>r.sample.length?`<li class="subtle">y ${r.count-r.sample.length} más…</li>`:''}</ul>`:''}`;
 }catch(e){if(id===recipientsReq)box.innerHTML=`<p class="danger">${esc(e.message)}</p>`;}
}
async function saveDraft(silent){
 const e=readForm();
 if(!e.name){toast('Ponle un nombre interno a la campaña.');return null;}
 const html=EmailTemplate.render(e.content,{subject:e.subject});
 const r=await call('save',{id:e.id||undefined,name:e.name,subject:e.subject,preview_text:e.preview_text,content:e.content,html,filter:e.filter});
 em.editing={...r.campaign,content:{...EmailTemplate.defaults,...r.campaign.content}};
 if(!silent)toast('Borrador guardado.');
 return em.editing;
}
function renderEditor(){
 const e=em.editing,c=e.content,opt=filterOptions(),locked=e.status!=='draft';
 const s=em.stats[e.id]||{};
 const base=s.delivered||s.sent||e.synced_count||0;
 const meIdentity=window.crmIdentity?.email||'';
 const nowLocal=new Date(Date.now()+60*60*1000-5*3600*1000).toISOString().slice(0,16);
 $('#main').innerHTML=title('EMAIL MARKETING',e.id?(locked?esc(e.name):'Editar campaña'):'Nueva campaña',locked?'Esta campaña ya no se puede editar. Puedes duplicarla para crear otra igual.':'Completa el contenido, elige destinatarios, envía una prueba y luego prográmala o envíala.')+
 `<div class="toolbar"><button type="button" id="emBack">← Volver a campañas</button>${badge(e.status)}${e.error?`<span class="danger">${esc(e.error)}</span>`:''}</div>`+
 (locked?`<section class="panel"><div class="metrics em-kpis">${[['Destinatarios',e.recipients_count||0],['Entregados',s.delivered||0],['Abrieron',`${s.opened||0} · ${pct(s.opened||0,base)}`],['Clics',`${s.clicked||0} · ${pct(s.clicked||0,base)}`],['Rebotes',s.bounced||0],['Bajas',s.unsubscribed||0]].map(([k,v])=>`<div class="metric"><div class="metric-label">${k}</div><div class="metric-value">${v}</div></div>`).join('')}</div><p class="subtle">${e.status==='scheduled'?'Programada para '+esc(fmtDate(e.scheduled_at))+'. ':''}${e.sent_at?'Enviada '+esc(fmtDate(e.sent_at))+'. ':''}Las métricas llegan a medida que los clientes abren el correo.</p>${e.status==='scheduled'?'<button type="button" class="danger" id="emCancel">Cancelar envío programado</button>':''}${e.status==='preparing'?'<button type="button" class="primary" id="emResume">Continuar preparación y enviar</button> <button type="button" id="emCancel">Volver a borrador</button>':''}</section>`:'')+
 `<div class="em-editor"><form id="emForm" class="panel" autocomplete="off"><fieldset ${locked?'disabled':''}>
 <h3>Campaña</h3>
 <label>Nombre interno<input name="name" maxlength="120" required value="${esc(e.name)}" placeholder="Ej.: Veranorte – lanzamiento etapa 2"></label>
 <label>Asunto<input name="subject" maxlength="200" required value="${esc(e.subject)}" placeholder="Lo que verá el cliente en su bandeja"></label>
 <label>Texto de vista previa<input name="preview_text" maxlength="200" value="${esc(e.preview_text)}" placeholder="Frase corta que aparece junto al asunto"></label>
 <h3>Contenido</h3>
 <label>Título<input name="title" maxlength="160" value="${esc(c.title)}" placeholder="Ej.: Tu lote frente al mar te espera"></label>
 <label>Mensaje<textarea name="body" rows="9" maxlength="8000" placeholder="Hola {{nombre}},&#10;&#10;Escribe aquí...">${esc(c.body)}</textarea></label>
 <p class="subtle">Usa <code>{{nombre}}</code> para el nombre del cliente, <code>**texto**</code> para negrita y deja una línea en blanco entre párrafos. Los enlaces se activan solos.</p>
 <div class="form-grid"><label>Imagen (URL)<input name="image_url" value="${esc(c.image_url)}" placeholder="https://..."></label><label>Subir imagen<input type="file" id="emImageFile" accept="image/jpeg,image/png,image/webp,image/gif"></label></div>
 <label>Descripción de la imagen<input name="image_alt" maxlength="160" value="${esc(c.image_alt)}" placeholder="Para quienes no ven imágenes"></label>
 <div class="form-grid"><label>Texto del botón<input name="button_text" maxlength="60" value="${esc(c.button_text)}" placeholder="Déjalo vacío para no mostrar botón"></label><label>El botón lleva a<select name="button_kind"><option value="whatsapp" ${c.button_kind==='whatsapp'?'selected':''}>WhatsApp</option><option value="url" ${c.button_kind==='url'?'selected':''}>Un enlace web</option></select></label></div>
 <div class="em-kind em-kind-whatsapp" ${c.button_kind==='whatsapp'?'':'hidden'}><div class="form-grid"><label>Número de WhatsApp<input name="whatsapp_number" value="${esc(c.whatsapp_number)}" inputmode="numeric"></label><label>Mensaje que se precarga<input name="whatsapp_text" maxlength="300" value="${esc(c.whatsapp_text)}"></label></div></div>
 <div class="em-kind em-kind-url" ${c.button_kind==='url'?'':'hidden'}><label>Enlace del botón<input name="button_url" value="${esc(c.button_url)}" placeholder="https://bahiainmobiliaria.casa/..."></label></div>
 <label>Firma<textarea name="signature" rows="2" maxlength="300">${esc(c.signature)}</textarea></label>
 <h3>Destinatarios</h3>
 <div class="em-filter"><strong>Proyecto</strong><div>${checks('f_project',opt.projects,e.filter.projects||[])}</div></div>
 <div class="em-filter"><strong>Etapa</strong><div>${checks('f_stage',opt.stages,e.filter.stages||[])}</div></div>
 <div class="em-filter"><strong>Asesora</strong><div>${checks('f_owner',opt.owners,e.filter.owners||[],o=>o.name,o=>o.id)}</div></div>
 ${opt.quals.length?`<div class="em-filter"><strong>Calificación</strong><div>${checks('f_qual',opt.quals,(e.filter.qualifications||[]).map(q=>q.charAt(0).toUpperCase()+q.slice(1).toLowerCase()))}</div></div>`:''}
 <label class="em-check"><input type="checkbox" name="f_closed" ${e.filter.excludeClosed!==false?'checked':''}> Excluir clientes cerrados, perdidos o descartados</label>
 <p class="subtle">Sin marcar nada en un grupo se incluyen todos. Siempre se excluyen duplicados, correos inválidos y quienes se dieron de baja.</p>
 </fieldset>
 <div id="emRecipients" class="em-recipients" aria-live="polite"></div>
 ${locked?'':`<div class="em-send"><div class="button-group"><button type="button" id="emSave">Guardar borrador</button></div>
 <div class="em-test"><label>Enviar prueba a<input id="emTestTo" type="email" value="${esc(meIdentity)}"></label><button type="button" id="emTest">Enviar prueba</button></div>
 <div class="em-launch"><label class="em-check"><input type="radio" name="em_when" value="now" checked> Enviar ahora</label><label class="em-check"><input type="radio" name="em_when" value="later"> Programar</label><input type="datetime-local" id="emWhen" min="${nowLocal}" value="${nowLocal}" disabled><span class="subtle">Hora de Colombia</span></div>
 <button type="button" class="primary" id="emLaunch">Enviar campaña</button><div id="emProgress" class="em-progress" hidden><div><span></span></div><p></p></div></div>`}
 </form>
 <aside class="panel em-preview-panel"><div class="em-preview-head"><span class="eyebrow">VISTA PREVIA</span><div id="emPreviewSubject"></div></div><iframe id="emPreview" title="Vista previa del correo" sandbox=""></iframe></aside></div>`;

 $('#emBack').onclick=async()=>{em.mode='list';await loadAll();render();};
 updatePreview();updateRecipients();
 const form=$('#emForm');
 form.addEventListener('input',ev=>{clearTimeout(em.previewTimer);em.previewTimer=setTimeout(updatePreview,250);if(ev.target.name?.startsWith('f_'))scheduleRecipients();});
 form.addEventListener('change',ev=>{
  if(ev.target.name==='button_kind'){$$('.em-kind').forEach(d=>d.hidden=!d.classList.contains('em-kind-'+ev.target.value));}
  if(ev.target.name?.startsWith('f_'))scheduleRecipients();
  if(ev.target.name==='em_when')$('#emWhen').disabled=ev.target.value!=='later';
  updatePreview();
 });
 if($('#emImageFile'))$('#emImageFile').onchange=async ev=>{
  const file=ev.target.files[0];if(!file)return;
  if(file.size>5*1024*1024){toast('La imagen debe pesar menos de 5 MB.');return;}
  const path=`${new Date().toISOString().slice(0,10)}/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g,'').slice(-60)}`;
  toast('Subiendo imagen…');
  const {error}=await sb.storage.from('email-assets').upload(path,file,{contentType:file.type,upsert:false});
  if(error){toast('No se pudo subir la imagen: '+error.message);return;}
  form.elements.image_url.value=sb.storage.from('email-assets').getPublicUrl(path).data.publicUrl;
  updatePreview();toast('Imagen lista.');
 };
 if($('#emSave'))$('#emSave').onclick=async()=>{try{await saveDraft(false);}catch(err){toast(err.message);}};
 if($('#emTest'))$('#emTest').onclick=async()=>{
  const btn=$('#emTest');btn.disabled=true;btn.textContent='Enviando…';
  try{const saved=await saveDraft(true);if(!saved)return;const r=await call('test',{id:saved.id,to:$('#emTestTo').value});toast(`Prueba enviada a ${r.to}.`);}
  catch(err){toast(err.message);}finally{btn.disabled=false;btn.textContent='Enviar prueba';}
 };
 if($('#emLaunch'))$('#emLaunch').onclick=launchFlow;
 if($('#emResume'))$('#emResume').onclick=()=>launchFlow(true);
 if($('#emCancel'))$('#emCancel').onclick=async()=>{
  if(!confirm(e.status==='scheduled'?'¿Cancelar el envío programado? Los clientes no recibirán este correo.':'¿Volver la campaña a borrador?'))return;
  try{const r=await call('cancel',{id:e.id});em.editing={...r.campaign,content:{...EmailTemplate.defaults,...r.campaign.content}};await loadAll();render();toast(e.status==='scheduled'?'Envío cancelado.':'La campaña volvió a borrador.');}catch(err){toast(err.message);}
 };
}

async function launchFlow(resume){
 if(em.busy)return;
 const e=em.editing;
 let scheduledAt=null;
 if(!resume){
  const later=$('#emForm').querySelector('input[name="em_when"]:checked')?.value==='later';
  if(later){const v=$('#emWhen').value;if(!v){toast('Elige la fecha y hora de envío.');return;}scheduledAt=new Date(v+':00-05:00').toISOString();}
  const f=readForm();
  if(!f.subject){toast('Escribe el asunto.');return;}
  if(!String(f.content.body||'').replace(/\{\{\s*nombre\s*\}\}/gi,'').replace(/hola\s*,?/i,'').trim()){toast('Escribe el mensaje del correo.');return;}
  const count=$('#emRecipients .em-count strong')?.textContent||'?';
  if(!confirm(`¿${scheduledAt?'Programar':'Enviar'} «${f.subject}» a ${count} destinatarios${scheduledAt?' para el '+fmtDate(scheduledAt):''}? Después de enviada no se puede deshacer.`))return;
 }else{
  const v=prompt('¿Cuándo enviarla? Escribe «ahora» o una fecha como 2026-12-20 09:00 (hora de Colombia).','ahora');
  if(v===null)return;
  if(v.trim().toLowerCase()!=='ahora'){const m=v.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/);if(!m){toast('Formato de fecha no válido.');return;}scheduledAt=new Date(`${m[1]}T${m[2]}:00-05:00`).toISOString();}
 }
 em.busy=true;
 const prog=$('#emProgress'),bar=prog?.querySelector('span'),msg=prog?.querySelector('p');
 const show=(p,text)=>{if(!prog)return;prog.hidden=false;bar.style.width=Math.max(3,Math.min(100,p))+'%';msg.textContent=text;};
 $$('#emForm button').forEach(b=>b.disabled=true);
 try{
  let id=e.id;
  if(!resume){const saved=await saveDraft(true);if(!saved)return;id=saved.id;}
  show(3,'Preparando destinatarios en Resend… no cierres esta ventana.');
  let r;
  do{r=await call('prepare',{id});show(5+90*(r.synced+r.failed)/Math.max(1,r.total),`Preparando destinatarios: ${r.synced+r.failed} de ${r.total}${r.failed?` (${r.failed} con error)`:''}… no cierres esta ventana.`);}while(!r.done);
  if(r.failed&&!confirm(`${r.failed} destinatarios no se pudieron agregar. ¿Enviar a los ${r.synced} restantes?`)){show(100,'Envío detenido. La campaña quedó en preparación; puedes continuarla o volverla a borrador.');await loadAll();return;}
  show(97,scheduledAt?'Programando…':'Enviando…');
  const out=await call('launch',{id,scheduled_at:scheduledAt||undefined});
  em.editing={...out.campaign,content:{...EmailTemplate.defaults,...out.campaign.content}};
  toast(scheduledAt?'Campaña programada para '+fmtDate(scheduledAt)+'.':'¡Campaña en camino! Las métricas aparecerán en unos minutos.');
  await loadAll();render();
 }catch(err){toast(err.message);show(100,'No se completó: '+err.message);await loadAll();}
 finally{em.busy=false;$$('#emForm button').forEach(b=>b.disabled=false);}
}

// ---------- Vista: remitente y dominio ----------
async function openSettings(){em.mode='settings';render();try{em.status=await call('status');}catch(e){toast(e.message);}if(view==='email'&&em.mode==='settings')render();}
function renderSettings(){
 const st=em.status||{},s=st.settings||{};
 const recs=Array.isArray(s.dns_records)?s.dns_records:[];
 const stLabel={verified:'Verificado ✓',pending:'Pendiente',not_started:'Sin verificar',failed:'Falló la verificación',temporary_failure:'Falla temporal'}[s.domain_status]||(s.domain_status||'Sin conectar');
 $('#main').innerHTML=title('EMAIL MARKETING','Remitente y dominio.','Configura desde qué correo salen las campañas.')+
 `<div class="toolbar"><button type="button" id="emBack">← Volver a campañas</button></div>`+
 (st.configured?'':`<div class="info-box danger"><strong>Falta conectar Resend.</strong> Crea una clave API en <a href="https://resend.com/api-keys" target="_blank" rel="noopener">resend.com/api-keys</a> (permiso «Full access») y guárdala en Netlify → crmbahia → Environment variables como <code>RESEND_API_KEY</code>.</div>`)+
 `<section class="panel"><div class="panel-head"><div><h2>Dominio ${esc(s.domain||'')}</h2><p>Estado: <strong>${esc(stLabel)}</strong></p></div><div class="button-group">${s.resend_domain_id?(s.domain_status==='verified'?'<button type="button" id="emVerify">Revisar estado</button>':'<button type="button" class="primary" id="emVerify">Verificar ahora</button>'):'<button type="button" class="primary" id="emSetup">Conectar dominio</button>'}</div></div>
 ${s.domain_status==='verified'?`<div class="info-box"><strong>✓ Dominio listo.</strong> Las campañas salen desde <strong>${esc(s.from_email||('@'+s.domain))}</strong>, con seguimiento de aperturas y clics. No tienes que hacer nada más aquí.</div>`:''}${recs.length&&s.domain_status!=='verified'?`<p>Agrega estos registros DNS donde administras <strong>${esc(s.domain)}</strong> (por ejemplo en GoDaddy, Hostinger o Cloudflare). Después pulsa «Verificar ahora»; puede tardar desde minutos hasta unas horas.</p><div class="table-wrap"><table class="em-dns"><thead><tr><th>Tipo</th><th>Nombre</th><th>Valor</th><th>Prioridad</th><th>Estado</th></tr></thead><tbody>${recs.map(r=>`<tr><td>${esc(r.type)}</td><td><code>${esc(r.name)}</code></td><td><code class="em-wrap">${esc(r.value)}</code> <button type="button" data-copy="${esc(r.value)}">Copiar</button></td><td>${esc(r.priority??'')}</td><td>${esc(r.status||'')}</td></tr>`).join('')}</tbody></table></div>`:(s.domain_status==='verified'?'':'<p class="subtle">Al conectar el dominio aparecerán aquí los registros DNS que debes agregar.</p>')}
 </section>
 <section class="panel"><h2>Remitente</h2><form id="emSender"><div class="form-grid"><label>Nombre que ven los clientes<input name="from_name" maxlength="80" value="${esc(s.from_name||'')}"></label><label>Correo remitente<input name="from_email" type="email" value="${esc(s.from_email||'')}"></label></div><label>Las respuestas llegan a (opcional)<input name="reply_to" type="email" value="${esc(s.reply_to||'')}" placeholder="ventas@bahiainmobiliaria.casa o un Gmail"></label><button type="submit" class="primary">Guardar remitente</button></form></section>`;
 $('#emBack').onclick=()=>{em.mode='list';render();};
 const act=async(action,btn)=>{btn.disabled=true;try{const r=await call(action);em.status={...em.status,settings:r.settings};render();toast(action==='domain-verify'?(r.settings.domain_status==='verified'?'¡Dominio verificado!':'Aún no se verifica; revisa los registros DNS y vuelve a intentar más tarde.'):'Dominio conectado. Agrega los registros DNS.');}catch(e){toast(e.message);btn.disabled=false;}};
 if($('#emSetup'))$('#emSetup').onclick=()=>act('domain-setup',$('#emSetup'));
 if($('#emVerify'))$('#emVerify').onclick=()=>act('domain-verify',$('#emVerify'));
 $$('[data-copy]').forEach(b=>b.onclick=async()=>{try{await navigator.clipboard.writeText(b.dataset.copy);toast('Copiado.');}catch{toast('No se pudo copiar.');}});
 $('#emSender').onsubmit=async ev=>{ev.preventDefault();const f=Object.fromEntries(new FormData(ev.target));try{const r=await call('settings-save',f);em.status={...em.status,settings:r.settings};toast('Remitente guardado.');}catch(e){toast(e.message);}};
}

// ---------- Integración con el render del CRM ----------
const beforeEmailRender=render;
render=function(){
 if(view==='email'){
  updateProjects();
  if(!em.loaded){$('#main').innerHTML=title('EMAIL MARKETING','Campañas a tus clientes.','Cargando…');loadAll().then(()=>{if(view==='email')render();}).catch(e=>toast(e.message));}
  else if(em.mode==='edit'&&em.editing)renderEditor();
  else if(em.mode==='settings')renderSettings();
  else renderList();
  $$('nav button').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
 }else beforeEmailRender();
};
navButton.addEventListener('click',()=>{em.mode='list';em.loaded=false;});
})();
