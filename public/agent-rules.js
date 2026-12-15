var AgentKit=(function(){
 const CAPTURE={name:'Nombre',email:'Correo',telefono:'Teléfono',ciudad:'Ciudad / país',proyecto_interes:'Proyecto de interés',motivo_compra:'Motivo de compra',presupuesto:'Presupuesto',fecha_visita:'Fecha de visita'};
 const LEAD_FIELD={name:'name',email:'email',telefono:'phone',ciudad:'city',proyecto_interes:'project',motivo_compra:'purpose',presupuesto:'budget',fecha_visita:'visit'};
 const MODELS=[['gpt-5.4-mini','GPT-5.4 mini (el de Luisa, rápido y económico)'],['gpt-5.5','GPT-5.5 (más preciso)'],['claude-haiku-5-5','Claude Haiku 5.5 (rápido)'],['claude-sonnet-5-5','Claude Sonnet 5.5 (mejor redacción)']];
 const defaults={name:'Bahía',businessName:'Bahia Investment',tone:'cercano',personality:'Asesora cálida, clara y profesional. Escucha primero, entiende el propósito de compra y ayuda a dar el siguiente paso sin presionar.',instructions:'Pregunta por presupuesto, propósito de compra, plazo y forma de pago cuando falten. Propón una visita o videollamada. Confirma precios, disponibilidad y condiciones con la asesora responsable.',signature:'Equipo Bahia Investment',
  systemPrompt:'',knowledge:'',faqs:[],capture:Object.keys(CAPTURE),model:'gpt-5.4-mini',memory:60,
  recommend:true,
  night:{enabled:false,start:'19:00',end:'07:00',wait:45,maxPerChat:12,unknown:true,updateCrm:true},
  report:{enabled:false,time:'18:00',to:''},
  resources:[]};
 const goals={reply:'Responder al mensaje',qualify:'Completar perfil del cliente',visit:'Proponer visita o videollamada',followup:'Retomar seguimiento',objection:'Entender una objeción'};
 function config(value){
  const v=value||{};
  return {...defaults,...v,
   faqs:Array.isArray(v.faqs)?v.faqs:[],
   capture:Array.isArray(v.capture)?v.capture.filter(k=>CAPTURE[k]):defaults.capture,
   night:{...defaults.night,...(v.night||{})},
   report:{...defaults.report,...(v.report||{})},
   resources:Array.isArray(v.resources)?v.resources:[]};
 }
 function safeURL(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:'';}catch{return '';}}
 const hhmm=v=>typeof v==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v);
 const email=v=>!v||typeof v==='string'&&/^[^@\s<>,;]+@[^@\s<>,;]+\.[^@\s<>,;]{2,}$/.test(v)&&v.length<=200;
 function valid(a){
  if(!a||typeof a.name!=='string'||!a.name.trim()||a.name.length>60)return false;
  if(a.businessName!==undefined&&(typeof a.businessName!=='string'||a.businessName.length>80))return false;
  if(!['cercano','formal','consultivo'].includes(a.tone))return false;
  if(typeof a.personality!=='string'||a.personality.length>2000||typeof a.instructions!=='string'||a.instructions.length>4000||typeof a.signature!=='string'||a.signature.length>150)return false;
  if(a.systemPrompt!==undefined&&(typeof a.systemPrompt!=='string'||a.systemPrompt.length>40000))return false;
  if(a.knowledge!==undefined&&(typeof a.knowledge!=='string'||a.knowledge.length>20000))return false;
  if(a.faqs!==undefined&&(!Array.isArray(a.faqs)||a.faqs.length>100||!a.faqs.every(f=>f&&typeof f.id==='string'&&f.id.length<=80&&typeof f.q==='string'&&f.q.trim()&&f.q.length<=600&&typeof f.a==='string'&&f.a.trim()&&f.a.length<=2500)))return false;
  if(a.capture!==undefined&&(!Array.isArray(a.capture)||!a.capture.every(k=>CAPTURE[k])))return false;
  if(a.model!==undefined&&!MODELS.some(([m])=>m===a.model))return false;
  if(a.memory!==undefined&&!(Number.isInteger(a.memory)&&a.memory>=10&&a.memory<=100))return false;
  const n=a.night;
  if(n!==undefined&&(!n||typeof n.enabled!=='boolean'||!hhmm(n.start)||!hhmm(n.end)||!(Number.isInteger(n.wait)&&n.wait>=0&&n.wait<=300)||!(Number.isInteger(n.maxPerChat)&&n.maxPerChat>=1&&n.maxPerChat<=40)||typeof n.unknown!=='boolean'||typeof n.updateCrm!=='boolean'))return false;
  const r=a.report;
  if(r!==undefined&&(!r||typeof r.enabled!=='boolean'||!hhmm(r.time)||!email(r.to)||(r.enabled&&!r.to)))return false;
  if(!Array.isArray(a.resources)||a.resources.length>30||a.resources.filter(r=>r.data).length>6)return false;
  return a.resources.every(r=>r&&typeof r.id==='string'&&r.id.length<=80&&typeof r.title==='string'&&r.title.trim()&&r.title.length<=120&&typeof r.project==='string'&&r.project.length<=150&&['link','drive','photo','note'].includes(r.type)&&typeof r.notes==='string'&&r.notes.length<=4000&&(!r.url||safeURL(r.url))&&(!r.data||r.type==='photo'&&/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(r.data)&&r.data.length<=110000))&&new Set(a.resources.map(r=>r.id)).size===a.resources.length;
 }
 function available(a,c){return config(a).resources.filter(r=>!r.project||!c||r.project===c.project);}
 // ¿Estamos en el horario nocturno? (hora de Colombia)
 function bogotaTime(date){const d=new Date((date||new Date()).getTime()-5*3600*1000);return String(d.getUTCHours()).padStart(2,'0')+':'+String(d.getUTCMinutes()).padStart(2,'0');}
 function inNight(a,date){const n=config(a).night;if(!n.enabled)return false;const t=bogotaTime(date);return n.start<=n.end?(t>=n.start&&t<n.end):(t>=n.start||t<n.end);}
 // Instrucciones completas del agente (las usa el servidor; el navegador solo las muestra)
 function instructions(a,mode,now){
  a=config(a);
  const parts=[];
  if(a.systemPrompt.trim())parts.push(a.systemPrompt.trim());
  else parts.push(`# IDENTIDAD\nEres ${a.name}, asesora comercial de ${a.businessName}. Tono: ${a.tone}.\n${a.personality}\n\n# INSTRUCCIONES DE VENTA\n${a.instructions}\n\nFirma cuando corresponda: ${a.signature}`);
  if(a.knowledge.trim())parts.push('# BASE DE CONOCIMIENTO\n'+a.knowledge.trim());
  if(a.faqs.length)parts.push('# PREGUNTAS Y RESPUESTAS APROBADAS (úsalas tal cual cuando apliquen)\n'+a.faqs.map((f,i)=>`${i+1}. P: ${f.q}\n   R: ${f.a}`).join('\n'));
  const notes=a.resources.filter(r=>r.notes||r.url).map(r=>`- ${r.title}${r.project?' ('+r.project+')':''}: ${r.notes||''}${r.url?' '+r.url:''}`);
  if(notes.length)parts.push('# MATERIAL DE VENTA\n'+notes.join('\n'));
  const capture=a.capture.map(k=>CAPTURE[k]).join(', ');
  const ctx=[`# CONTEXTO DEL CANAL\nAtiendes el WhatsApp comercial desde el CRM de ${a.businessName}. Fecha y hora actual en Colombia: ${now||''}.`,
   `Datos que debes ir obteniendo de forma natural, uno o dos por mensaje, sin interrogar: ${capture}.`,
   '# REGLA PRIORITARIA SOBRE LOS DATOS DEL CLIENTE (prevalece sobre cualquier otra instrucción de este prompt, incluido el orden de perfilamiento)\nNunca preguntes ni pidas confirmar un dato que ya aparece en los datos registrados del cliente o que el cliente ya dijo en esta conversación: nombre o apellidos, celular, correo, ciudad, proyecto de interés, motivo de compra, presupuesto, forma de pago, plazo ni visita. Si ya los tienes, úsalos con naturalidad (salúdalo por su nombre, habla del proyecto que le interesa) y avanza al siguiente paso de la venta. El celular siempre lo conoces porque es el número de WhatsApp. Pregunta solo lo que aparece en la lista de datos que todavía faltan.',
   'Escribe mensajes cortos de WhatsApp, en español, sin markdown ni encabezados. No inventes precios, disponibilidad, plazos ni condiciones que no estén en tus instrucciones o en la base de conocimiento; si no sabes algo, di que el asesor lo confirma.'];
  if(mode==='night')ctx.push('# MODO NOCTURNO\nAhora estás respondiendo AUTOMÁTICAMENTE, sin revisión humana, porque el equipo está fuera de horario. Responde directamente al cliente como lo harías en horario normal. No confirmes visitas, reservas ni pagos como hechos: propón el horario permitido y di que el asesor lo confirma a primera hora del siguiente día hábil. Si el cliente pide hablar con una persona, está molesto, pide no ser contactado o el tema requiere un humano, responde con amabilidad y marca handoff=true. Si el último mensaje del cliente no necesita respuesta (por ejemplo solo "ok", "gracias" o un emoji después de despedirse), marca skip=true.');
  else ctx.push('# MODO RECOMENDACIÓN\nPropón la mejor respuesta para que el asesor humano la revise y la envíe. Devuelve solo el texto del mensaje para el cliente, listo para enviar.');
  parts.push(ctx.join('\n'));
  return parts.join('\n\n');
 }
 function draft(a,c,goal,message,resources){a=config(a);const formal=a.tone==='formal',first=String(c.name||'').trim().split(/\s+/)[0]||'';const hello=formal?'Buen día':'Hola';let line=goal==='visit'?`¿${formal?'Le':'Te'} gustaría coordinar una visita o una videollamada para conocer ${c.project}? ¿Qué día y horario ${formal?'le':'te'} convienen?`:goal==='qualify'?`Para orientarte sobre ${c.project}, ¿qué presupuesto tienes previsto y buscas construir, invertir o una casa de descanso?`:goal==='objection'?'¿Cuál es la principal inquietud que quisieras resolver antes de avanzar? Podemos revisarla con tu asesora.':goal==='followup'?`Quisiera saber si sigues considerando ${c.project}. ¿Qué información necesitas para dar el siguiente paso?`:`Gracias por escribirnos sobre ${c.project}. ¿Qué información te gustaría revisar primero?`;
  if(/no (me )?(contact|escrib)|no estoy interes|elimina.*datos|dar.*baja/i.test(message||''))return 'Gracias por avisarnos. Respetaremos tu solicitud. La asesora debe registrar y confirmar la preferencia de no contacto antes de cualquier nuevo seguimiento.';
  return `${hello}${first?' '+first:''}, soy ${a.name} de ${a.businessName}.\n\n${line}`+(resources?.length?'\n\nMaterial para revisar:\n'+resources.filter(r=>r.url).map(r=>r.title+': '+r.url).join('\n'):'')+`\n\n${a.signature}`;
 }
 return {defaults,goals,CAPTURE,LEAD_FIELD,MODELS,config,safeURL,valid,available,inNight,bogotaTime,instructions,draft};
})();
if(typeof module!=='undefined')module.exports=AgentKit;
