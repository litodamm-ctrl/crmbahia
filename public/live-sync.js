'use strict';
// Mantiene la pantalla al día: si alguien guarda una versión más nueva del CRM (otra asesora o una
// actualización desde Sheets), se carga sola. Nunca pisa cambios propios sin guardar.
(function(){
 let checking=false,warnedRevision=0;
 async function checkNewerVersion(){
  if(checking||document.hidden||typeof remoteReady==='undefined'||!remoteReady||workspaceLoading)return;
  checking=true;
  try{
   const {data,error}=await sb.from('crm_bi_workspace').select('revision').eq('id','main').maybeSingle();
   if(error||!data||!(data.revision>remoteRevision))return;
   await saveQueue;
   const dirty=baseline!==JSON.stringify(state);
   if(dirty){
    if(warnedRevision!==data.revision){warnedRevision=data.revision;toast('Hay una versión más nueva del CRM. Guarda tus cambios y recarga la página para verla.');}
    return;
   }
   const before=state.leads.length;
   await bootCloud();
   const diff=state.leads.length-before;
   toast('CRM actualizado a la versión '+remoteRevision+(diff>0?' · '+diff+' clientes nuevos':'')+'.');
  }catch{}finally{checking=false;}
 }
 setInterval(checkNewerVersion,60000);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkNewerVersion();});
 window.checkNewerVersion=checkNewerVersion;
})();
