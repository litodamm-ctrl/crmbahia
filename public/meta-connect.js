'use strict';
// Tarjeta de estado de WhatsApp en las vistas de canales y conversaciones.
const beforeWaEntryRender=render;
render=function(){
 beforeWaEntryRender();
 if(!['conversaciones','canales'].includes(view)||$('#waEntryCard'))return;
 const s=window.waSessionInfo;
 const connected=s?.status==='connected';
 const section=document.createElement('section');
 section.className='panel';section.id='waEntryCard';
 section.innerHTML=`<div class="panel-head"><div><h2>WhatsApp en vivo</h2><p>${connected?'Conectado'+(s?.phone?' · +'+esc(s.phone):'')+'. Responde a tus clientes desde la bandeja WhatsApp.':'WhatsApp aún no está vinculado. Escanea el código QR desde el teléfono del negocio.'}</p></div><button type="button" class="primary" id="openWaInbox">${connected?'Abrir bandeja WhatsApp':'Vincular WhatsApp'}</button></div>`;
 const titleRow=$('#main .title-row');
 if(titleRow)titleRow.after(section);else $('#main').prepend(section);
 $('#openWaInbox').onclick=()=>{view='whatsapp';render();};
};
render();
