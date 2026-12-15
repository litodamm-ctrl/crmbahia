'use strict';
// Todo lo de WhatsApp dentro del CRM abre la pestaña «WhatsApp» de la app (bandeja en vivo),
// nunca el WhatsApp del celular ni WhatsApp Web: botones de Clientes, ficha y enlaces con borrador.
(function(){
function normalizePhone(value){
 let d=String(value||'').replace(/\D/g,'');
 if(d.startsWith('00'))d=d.slice(2);
 if(d.length===10&&d.startsWith('3'))d='57'+d; // celular colombiano sin indicativo
 return d.length>=10&&d.length<=15?d:'';
}
function chatForPhone(phone){
 const tail=waDigits(phone).slice(-10);
 if(tail.length<8)return null;
 return waChats.find(c=>!waIsGroup(c)&&waPhoneOf(c).slice(-10)===tail)||null;
}
function chatForLead(lead){
 return waChats.find(c=>c.lead_uid===lead.uid&&!waIsGroup(c))||chatForPhone(lead.phone);
}
function leadForPhone(phone){
 const tail=waDigits(phone).slice(-10);
 if(tail.length<8)return null;
 return state.leads.find(c=>!c.duplicateOf&&waDigits(c.phone).slice(-10)===tail)||null;
}

// Todos los clientes con celular aparecen en la bandeja como un chat, aunque todavía no haya mensajes.
function virtualChats(){
 const tails=new Set(),uids=new Set();
 for(const c of waChats){
  if(waIsGroup(c))continue;
  const t=waPhoneOf(c).slice(-10);if(t)tails.add(t);
  if(c.lead_uid)uids.add(c.lead_uid);
  const l=waLeadFor(c);if(l)uids.add(l.uid);
 }
 const out=[],seen=new Set();
 for(const lead of state.leads){
  if(lead.duplicateOf||uids.has(lead.uid))continue;
  const phone=normalizePhone(lead.phone);if(!phone)continue;
  const tail=phone.slice(-10);if(tails.has(tail)||seen.has(tail))continue;
  seen.add(tail);
  out.push({jid:phone+'@s.whatsapp.net',phone,name:lead.name,lead_uid:lead.uid,preview:'Sin mensajes todavía · '+(lead.stage||'Nuevo'),last_at:null,unread:0,isNew:true,virtual:true,_last:Date.parse(lead.last)||0});
 }
 return out.sort((a,b)=>b._last-a._last||String(a.name).localeCompare(String(b.name),'es'));
}
const baseFiltered=waFilteredChats;
waFilteredChats=function(){
 const real=waFilter==='nochat'?[]:baseFiltered();
 if(waFilter==='unread'||waFilter==='unlinked')return real;
 const query=CRM.norm(waSearch);
 let virt=virtualChats();
 if(query)virt=virt.filter(c=>{const lead=state.leads.find(l=>l.uid===c.lead_uid);return CRM.norm([c.name,c.phone,lead?.project,lead?.owner].join(' ')).includes(query);});
 return real.concat(virt);
};
const baseOpenChat=waOpenChat;
waOpenChat=function(jid){
 if(!waChats.some(c=>c.jid===jid)){
  const v=virtualChats().find(c=>c.jid===jid);
  if(v){delete v._last;waChats.push(v);}
 }
 baseOpenChat(jid);
};
const baseRenderWhatsapp=renderWhatsapp;
renderWhatsapp=function(){
 baseRenderWhatsapp();
 const sel=$('#waFilterBox');
 if(sel&&!sel.querySelector('option[value="nochat"]'))sel.insertAdjacentHTML('beforeend',`<option value="nochat" ${waFilter==='nochat'?'selected':''}>Clientes sin conversación</option>`);
};

// Borradores por chat: no se pierden cuando llega un mensaje o se cambia de chat.
const drafts=new Map();

async function openChat({lead,phone,draft}){
 if(!waLoaded)await waLoadChats();
 let chat=lead?chatForLead(lead):chatForPhone(phone);
 if(!chat){
  const number=normalizePhone(lead?.phone||phone);
  if(!number){toast('Este cliente no tiene un celular válido. Agrégalo con indicativo en su ficha.');return;}
  const jid=number+'@s.whatsapp.net';
  chat=waChats.find(c=>c.jid===jid);
  if(!chat){chat={jid,phone:number,name:lead?.name||'',lead_uid:lead?.uid||null,preview:'',last_at:null,unread:0,isNew:true};waChats.unshift(chat);}
 }
 if(draft)drafts.set(chat.jid,draft);
 const dialog=$('#detail');if(dialog?.open)dialog.close();
 waSearch='';waFilter='all';
 view='whatsapp';
 try{history.replaceState(null,'','#whatsapp');}catch{}
 render();
 waOpenChat(chat.jid);
 if(draft)setTimeout(()=>$('#waComposer textarea')?.focus(),50);
}
window.openLeadWhatsapp=uid=>{const lead=state.leads.find(c=>c.uid===uid);if(lead)openChat({lead});};

// Botones «✆ WhatsApp» (lista de clientes y ficha)
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-wa-lead]');
 if(!b)return;
 e.preventDefault();
 const lead=state.leads.find(c=>c.uid===b.dataset.waLead);
 if(lead)openChat({lead});
});

// Cualquier enlace de WhatsApp (wa.me) del CRM se abre en la pestaña WhatsApp, con su borrador.
document.addEventListener('click',e=>{
 const a=e.target.closest('a[href^="https://wa.me/"],a[href^="https://api.whatsapp.com/"]');
 if(!a)return;
 let url;try{url=new URL(a.href);}catch{return;}
 const phone=(url.pathname.replace(/\D/g,''))||url.searchParams.get('phone')||'';
 const draft=url.searchParams.get('text')||'';
 e.preventDefault();e.stopPropagation();
 const detailUid=a.closest('#detail')?$('#detailForm')?.dataset.uid:'';
 const lead=(detailUid&&state.leads.find(c=>c.uid===detailUid))||leadForPhone(phone);
 openChat({lead,phone,draft});
},true);

// Hilo: conserva el borrador y avisa cuando el chat todavía no tiene mensajes
const baseThread=waRenderThread;
waRenderThread=function(){
 const prev=$('#waComposer');
 if(prev?.dataset.jid)drafts.set(prev.dataset.jid,prev.elements.body?.value||'');
 baseThread();
 const form=$('#waComposer');
 if(form&&waActiveJid){
  form.dataset.jid=waActiveJid;
  const text=drafts.get(waActiveJid);
  if(text&&form.elements.body&&!form.elements.body.value)form.elements.body.value=text;
  form.elements.body?.addEventListener('input',()=>drafts.set(waActiveJid,form.elements.body.value));
  form.addEventListener('submit',()=>drafts.delete(waActiveJid),true);
 }
 const chat=waChats.find(c=>c.jid===waActiveJid);
 const timeline=$('#waTimeline');
 if(chat?.isNew&&waMessagesLoaded&&!waMessages.length&&timeline){
  timeline.innerHTML=`<div class="empty wa-new-chat">Aún no hay mensajes con <strong>${esc(chat.name||'este cliente')}</strong> en el WhatsApp vinculado.<br>Escribe el primero abajo: el chat queda guardado al enviarlo.</div>`;
 }
};

// Botón en la ficha del cliente
const baseDetail=openDetail;
openDetail=function(uid){
 baseDetail(uid);
 const c=state.leads.find(x=>x.uid===uid);
 const form=$('#detailForm');if(form)form.dataset.uid=uid;
 const head=$('#detailBody .detail-title');
 if(!c||!head||head.querySelector('[data-wa-lead]'))return;
 head.insertAdjacentHTML('beforeend',`<button type="button" class="primary wa-lead-open" data-wa-lead="${esc(uid)}" ${normalizePhone(c.phone)?'':'disabled title="Agrega el celular con indicativo para chatear"'}>✆ Abrir chat de WhatsApp</button>`);
};
})();
