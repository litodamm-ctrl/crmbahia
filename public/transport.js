(function(root){'use strict';
function validState(data){return !!data&&Number.isInteger(data.revision)&&data.revision>=0&&(data.state===null||!!data.state&&Array.isArray(data.state.leads)&&Array.isArray(data.state.sources));}
function fail(message,extra){throw Object.assign(Error(message),{crm:true,...extra});}
function pgError(e){
 const message=String(e?.message||'No se pudo completar la operación.');
 if(message.startsWith('CONFLICT:'))fail(message.slice(9).trim(),{conflict:true,status:409});
 if(/JWT|token|not authenticated|session/i.test(message))fail('Es necesario verificar de nuevo el acceso.',{code:'ACCESS_REQUIRED',status:401});
 fail(message,{status:400});
}
async function requireSession(){
 let data;
 try{data=(await sb.auth.getSession()).data;}catch{fail('No se pudo conectar con el CRM. Revisa la conexión e inténtalo de nuevo.',{code:'NETWORK'});}
 if(!data.session)fail('Es necesario iniciar sesión de nuevo.',{code:'ACCESS_REQUIRED',status:401});
 return data.session;
}
async function request(path,options={}){
 const session=await requireSession();
 const method=options.method||'GET';
 const url=new URL(path,location.origin),route=url.pathname;
 let body=null;
 if(options.body){try{body=JSON.parse(options.body);}catch{fail('Datos inválidos.',{status:400});}}
 try{
  if(route==='/api/health')return {storage:'Supabase',ready:true};
  if(route==='/api/state'&&method==='GET'){
   const {data,error}=await sb.from('crm_bi_workspace').select('revision,payload').eq('id','main').maybeSingle();
   if(error)pgError(error);
   const result={revision:data?.revision||0,state:data?data.payload:null,identity:root.crmIdentity||null};
   if(!validState(result))fail('El servidor no devolvió una base de clientes válida. No se reemplazaron tus datos.',{code:'INVALID_STATE'});
   return result;
  }
  if(route==='/api/state'&&method==='POST'){
   if(!body||typeof body.requestId!=='string'||!Number.isInteger(body.revision))fail('Falta la versión del CRM.',{status:400});
   const {data,error}=await sb.rpc('crm_bi_save_state',{p_request_id:body.requestId,p_revision:body.revision,p_state:body.state,p_summary:String(body.summary||'Actualización de CRM')});
   if(error)pgError(error);
   return data;
  }
  if(route==='/api/audit'){
   const {data,error}=await sb.from('crm_bi_audit').select('actor,created_at,summary').order('created_at',{ascending:false}).limit(100);
   if(error)pgError(error);
   return {entries:data};
  }
  if(route==='/api/conversations'&&method==='GET'){
   const lead=url.searchParams.get('lead');
   if(!lead){const {data,error}=await sb.from('crm_bi_conversation_threads').select('lead_uid,last_at,entries');if(error)pgError(error);return {threads:data};}
   const {data,error}=await sb.from('crm_bi_conversation_entries').select('id,lead_uid,channel,kind,body,actor,created_at').eq('lead_uid',lead).order('created_at',{ascending:false}).order('id',{ascending:false}).limit(100);
   if(error)pgError(error);
   return {entries:data.reverse(),limit:100};
  }
  if(route==='/api/conversations'&&method==='POST'){
   const entry=body;
   if(!entry||typeof entry.id!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(entry.id)||typeof entry.leadUid!=='string'||!['whatsapp','instagram','messenger','other'].includes(entry.channel)||!['received_manual','note','draft'].includes(entry.kind)||typeof entry.body!=='string'||!entry.body.trim()||entry.body.length>6000)fail('Completa cliente, canal y texto; máximo 6000 caracteres.',{status:400});
   const row={id:entry.id,lead_uid:entry.leadUid,channel:entry.channel,kind:entry.kind,body:entry.body.trim(),actor:root.crmIdentity?.name||root.crmIdentity?.email||'Asesora',created_at:new Date().toISOString()};
   const {error}=await sb.from('crm_bi_conversation_entries').insert(row);
   if(error){
    if(error.code==='23505'){
     const {data:previous}=await sb.from('crm_bi_conversation_entries').select('*').eq('id',entry.id).maybeSingle();
     if(previous&&previous.lead_uid===row.lead_uid&&previous.body===row.body&&previous.channel===row.channel&&previous.kind===row.kind)return {entry:previous,duplicate:true};
     fail('Identificador utilizado por otro registro.',{status:409});
    }
    pgError(error);
   }
   return {entry:row};
  }
  if(route==='/api/refresh'&&method==='GET'){
   const {data,error}=await sb.from('crm_bi_workspace').select('revision,payload').eq('id','main').maybeSingle();
   if(error)pgError(error);
   const s=data?.payload;
   return {revision:data?.revision||0,request:s?.refreshRequest||null,lastSyncAt:s?.lastSyncAt||null,summary:s?.syncSummary||null,checkIntervalMinutes:5};
  }
  if(route==='/api/refresh')fail('La actualización automática desde Sheets no está conectada en esta versión. Usa «Importar CSV» en Todos los CRM.',{status:400});
  if(route==='/api/agent'){
   let response;
   try{response=await fetch('/api/agent',{method,cache:'no-store',headers:{Accept:'application/json',Authorization:'Bearer '+session.access_token,...(options.body?{'Content-Type':'application/json'}:{})},body:options.body});}
   catch{fail('No se pudo conectar con el asistente. Revisa la conexión.',{code:'NETWORK'});}
   const data=await response.json().catch(()=>null);
   if(!data)fail('La respuesta del asistente llegó incompleta.',{code:'INVALID_JSON',status:response.status});
   if(!response.ok)fail(data.error||'No se pudo completar la operación.',{status:response.status});
   return data;
  }
  fail('Ruta no disponible.',{status:404});
 }catch(e){
  if(e&&e.crm)throw e;
  throw Object.assign(Error('No se pudo conectar con el CRM. Revisa la conexión e inténtalo de nuevo.'),{code:'NETWORK'});
 }
}
async function loadInitial(){try{return await request('/api/state');}catch{return null;}}
root.CRMTransport={validState,takeInitial:()=>null,loadInitial,request};
})(typeof window!=='undefined'?window:globalThis);
