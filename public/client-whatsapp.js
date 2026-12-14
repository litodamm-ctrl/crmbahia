'use strict';
// Abre la conversación de WhatsApp de un cliente dentro del CRM (bandeja en vivo), desde Clientes o desde su ficha.
(function(){
function normalizePhone(value){
 let d=String(value||'').replace(/\D/g,'');
 if(d.startsWith('00'))d=d.slice(2);
 if(d.length===10&&d.startsWith('3'))d='57'+d; // celular colombiano sin indicativo
 return d.length>=10&&d.length<=15?d:'';
}
function chatForLead(lead){
 const linked=waChats.find(c=>c.lead_uid===lead.uid&&!waIsGroup(c));
 if(linked)return linked;
 const tail=waDigits(lead.phone).slice(-10);
 if(tail.length<8)return null;
 return waChats.find(c=>!waIsGroup(c)&&waPhoneOf(c).slice(-10)===tail)||null;
}
async function openForLead(uid){
 const lead=state.leads.find(c=>c.uid===uid);
 if(!lead)return;
 if(!waLoaded)await waLoadChats();
 let chat=chatForLead(lead);
 if(!chat){
  const phone=normalizePhone(lead.phone);
  if(!phone){toast('Este cliente no tiene un celular válido. Agrégalo con indicativo en su ficha.');return;}
  const jid=phone+'@s.whatsapp.net';
  chat=waChats.find(c=>c.jid===jid);
  if(!chat){chat={jid,phone,name:lead.name,lead_uid:lead.uid,preview:'',last_at:null,unread:0,isNew:true};waChats.unshift(chat);}
 }
 const dialog=$('#detail');if(dialog?.open)dialog.close();
 waSearch='';waFilter='all';
 view='whatsapp';
 try{history.replaceState(null,'','#whatsapp');}catch{}
 render();
 waOpenChat(chat.jid);
}
window.openLeadWhatsapp=openForLead;

// Botón «✆ WhatsApp» (lista de clientes y ficha)
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-wa-lead]');
 if(!b)return;
 e.preventDefault();
 openForLead(b.dataset.waLead);
});

// Aviso en un chat nuevo, sin mensajes todavía
const baseThread=waRenderThread;
waRenderThread=function(){
 baseThread();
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
 const head=$('#detailBody .detail-title');
 if(!c||!head||head.querySelector('[data-wa-lead]'))return;
 head.insertAdjacentHTML('beforeend',`<button type="button" class="primary wa-lead-open" data-wa-lead="${esc(uid)}" ${normalizePhone(c.phone)?'':'disabled title="Agrega el celular con indicativo para chatear"'}>✆ Abrir chat de WhatsApp</button>`);
};
})();
