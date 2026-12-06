'use strict';
(function(){
const screen=document.querySelector('#loginScreen'),form=document.querySelector('#loginForm'),error=document.querySelector('#loginError');
let member=null,workspaceStarted=false;
function unlock(name){document.querySelector('#currentAdvisor').textContent=name;document.querySelector('.sidebar-foot .avatar').textContent=name.split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase();document.body.classList.remove('locked');screen.hidden=true;}
function lock(message){document.body.classList.add('locked');screen.hidden=false;if(message)error.textContent=message;}
async function loadMember(session){
 const {data,error:e}=await sb.from('crm_members').select('name,role,active,email').eq('user_id',session.user.id).maybeSingle();
 if(e)throw Error('No se pudo verificar la cuenta: '+e.message);
 if(!data||!data.active)throw Error('Tu cuenta no está autorizada en este CRM. Pide acceso al administrador.');
 member=data;window.crmIdentity={id:session.user.id,email:data.email,name:data.name,role:data.role};
 try{sessionStorage.setItem('bahia-advisor',data.name);}catch{}
 unlock(data.name);
 if(!workspaceStarted&&window.startWorkspace){workspaceStarted=true;window.startWorkspace();}
}
form.addEventListener('submit',async e=>{
 e.preventDefault();error.textContent='';
 const email=document.querySelector('#loginEmail').value.trim(),password=document.querySelector('#loginPassword').value;
 const button=form.querySelector('button[type=submit]');button.disabled=true;
 try{
  const {data,error:e2}=await sb.auth.signInWithPassword({email,password});
  if(e2)throw Error(/invalid login credentials/i.test(e2.message)?'Correo o clave incorrectos.':e2.message);
  await loadMember(data.session);
 }catch(err){error.textContent=err.message;await sb.auth.signOut().catch(()=>{});}
 finally{button.disabled=false;document.querySelector('#loginPassword').value='';}
});
document.querySelector('#logout').addEventListener('click',async()=>{await sb.auth.signOut().catch(()=>{});location.reload();});
sb.auth.getSession().then(async({data})=>{
 if(!data.session){lock('');return;}
 try{await loadMember(data.session);}catch(err){lock(err.message);}
});
window.refreshAdvisorAccess=function(){};

// Cuenta: cambiar clave y (admin) gestionar cuentas del equipo
const accountDialog=document.createElement('dialog');accountDialog.id='accountDialog';document.body.append(accountDialog);
async function adminCall(body){
 const {data:s}=await sb.auth.getSession();
 if(!s.session)throw Error('Inicia sesión de nuevo.');
 let response;
 try{response=await fetch(window.SUPABASE_URL+'/functions/v1/crm-admin',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+s.session.access_token,apikey:window.SUPABASE_KEY},body:JSON.stringify(body)});}
 catch{throw Error('No se pudo conectar con el servicio de cuentas.');}
 const data=await response.json().catch(()=>({error:'Respuesta inválida.'}));
 if(!response.ok)throw Error(data.error||'No se pudo completar la operación.');
 return data;
}
function showAccount(){
 const admin=member?.role==='admin';
 accountDialog.innerHTML=`<div class="dialog-head"><div><span class="eyebrow">TU CUENTA</span><h2>${esc(member?.name||'')}</h2></div><button type="button" class="icon" id="closeAccount" aria-label="Cerrar cuenta">×</button></div><p class="subtle">${esc(member?.email||'')} · ${admin?'Administrador':'Asesora'}</p><form id="passwordForm"><h3>Cambiar mi clave</h3><label>Nueva clave<input name="password" type="password" required minlength="8" maxlength="72" autocomplete="new-password" placeholder="Mínimo 8 caracteres"></label><button class="primary" type="submit">Guardar nueva clave</button><p id="passwordStatus" role="status"></p></form>${admin?`<form id="inviteForm"><h3>Crear cuenta del equipo</h3><div class="form-grid"><label>Nombre<input name="name" required maxlength="80" placeholder="Maria Camila Gómez"></label><label>Correo<input name="email" type="email" required placeholder="correo@ejemplo.com"></label></div><label>Rol<select name="role"><option value="asesora">Asesora</option><option value="admin">Administrador</option></select></label><button class="primary" type="submit">Crear cuenta</button><p id="inviteStatus" role="status"></p></form><form id="resetForm"><h3>Restablecer clave de una cuenta</h3><label>Correo de la cuenta<input name="email" type="email" required placeholder="correo@ejemplo.com"></label><button type="submit">Generar clave temporal</button><p id="resetStatus" role="status"></p></form><section class="panel"><h3>Cuentas registradas</h3><div id="memberList">Cargando…</div></section>`:''}`;
 accountDialog.querySelector('#closeAccount').onclick=()=>accountDialog.close();
 accountDialog.querySelector('#passwordForm').onsubmit=async e=>{
  e.preventDefault();const status=accountDialog.querySelector('#passwordStatus');status.textContent='Guardando…';
  const {error:e2}=await sb.auth.updateUser({password:new FormData(e.target).get('password')});
  status.textContent=e2?('No se pudo cambiar: '+e2.message):'Clave actualizada. Úsala en tu próximo ingreso.';
  if(!e2)e.target.reset();
 };
 if(!admin){accountDialog.showModal();return;}
 const drawMembers=async()=>{
  try{const data=await adminCall({action:'list'});
   accountDialog.querySelector('#memberList').innerHTML=data.members.map(m=>`<div class="connection"><span class="connection-icon">♙</span><div><h3>${esc(m.name)}</h3><p>${esc(m.email)} · ${m.role==='admin'?'Administrador':'Asesora'} · ${m.active?'Activa':'Desactivada'}</p></div><button type="button" data-toggle-member="${esc(m.email)}" data-active="${m.active?'1':''}">${m.active?'Desactivar':'Reactivar'}</button></div>`).join('')||'<p class="subtle">Sin cuentas registradas.</p>';
   accountDialog.querySelectorAll('[data-toggle-member]').forEach(b=>b.onclick=async()=>{
    if(b.dataset.active&&!confirm('¿Desactivar el acceso de '+b.dataset.toggleMember+'?'))return;
    b.disabled=true;try{await adminCall({action:'set-active',email:b.dataset.toggleMember,active:!b.dataset.active});await drawMembers();}catch(err){toast(err.message);b.disabled=false;}
   });
  }catch(err){accountDialog.querySelector('#memberList').textContent=err.message;}
 };
 accountDialog.querySelector('#inviteForm').onsubmit=async e=>{
  e.preventDefault();const status=accountDialog.querySelector('#inviteStatus'),f=Object.fromEntries(new FormData(e.target));
  status.textContent='Creando cuenta…';
  try{const data=await adminCall({action:'invite',email:f.email,name:f.name,role:f.role});
   status.innerHTML=`Cuenta creada. Clave temporal de <strong>${esc(data.email)}</strong>: <code>${esc(data.tempPassword)}</code> — compártela por un canal seguro; la persona puede cambiarla en «Cuenta».`;
   e.target.reset();await drawMembers();
  }catch(err){status.textContent=err.message;}
 };
 accountDialog.querySelector('#resetForm').onsubmit=async e=>{
  e.preventDefault();const status=accountDialog.querySelector('#resetStatus'),email=new FormData(e.target).get('email');
  if(!confirm('¿Restablecer la clave de '+email+'? La clave actual dejará de funcionar.'))return;
  status.textContent='Generando…';
  try{const data=await adminCall({action:'reset',email});status.innerHTML=`Nueva clave temporal de <strong>${esc(data.email)}</strong>: <code>${esc(data.tempPassword)}</code>`;}catch(err){status.textContent=err.message;}
 };
 accountDialog.showModal();drawMembers();
}
document.querySelector('#accountButton').addEventListener('click',showAccount);
})();
