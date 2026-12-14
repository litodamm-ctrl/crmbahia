'use strict';
// Evita que un filtro global (proyecto, asesor o canal) parezca pérdida de datos:
// el portafolio cuenta cada proyecto completo y un aviso visible permite quitar el filtro.
(function(){
const scopeLeads=()=>state.leads.filter(c=>!c.duplicateOf&&Advisor.matches(c.owner,assignedAdvisor)&&(!assignedChannel||Channels.kind(c)===assignedChannel));

renderProjects=function(){
 const all=scopeLeads();
 $('#main').innerHTML=title('PORTAFOLIO COMERCIAL','Todos los proyectos, sin duplicar.','Cada CRM conserva su origen. Las variantes de escritura del proyecto se unifican.')+
 `<div class="project-grid">${projectCatalog().map(p=>{
  const a=all.filter(c=>CRM.norm(c.project)===CRM.norm(p.name)),active=a.filter(c=>!CRM.terminal(c)),selectedNow=project&&CRM.norm(project)===CRM.norm(p.name);
  return `<article class="project-card${selectedNow?' fg-selected':''}"><div class="project-cover">${esc(p.name)}</div><div class="project-content"><span class="eyebrow">CRM POR PROYECTO${selectedNow?' · <span class="fg-pill">Filtro activo</span>':''}</span><div class="project-stats"><div><strong>${active.length}</strong><small>Activas</small></div><div><strong>${active.filter(c=>CRM.urgency(c,today())===3).length}</strong><small>Vencidas</small></div><div><strong>${a.filter(c=>group(c)==='Cerrado').length}</strong><small>Cierres</small></div></div><div class="button-group"><button class="primary" data-project="${esc(p.name)}">Ver oportunidades</button>${p.sources.map(s=>`<a href="${esc(s.url)}" target="_blank" rel="noopener">Abrir CRM · ${esc(s.sheet)}</a>`).join('')}</div></div></article>`;
 }).join('')}</div>`;
};

const SKIP=new Set(['whatsapp','email']);
const guardedRender=render;
render=function(){
 guardedRender();
 if(SKIP.has(view)||!(project||assignedAdvisor||assignedChannel))return;
 const parts=[];
 if(project)parts.push('proyecto <strong>'+esc(project)+'</strong>');
 if(assignedAdvisor)parts.push('asesor <strong>'+esc($('#advisorFilter')?.selectedOptions[0]?.textContent||assignedAdvisor)+'</strong>');
 if(assignedChannel)parts.push('canal <strong>'+esc(Channels.label(assignedChannel))+'</strong>');
 const hidden=state.leads.filter(c=>!c.duplicateOf).length-leads().length;
 const bar=document.createElement('div');
 bar.className='fg-alert';
 bar.innerHTML=`<span>🔎 Estás viendo solo ${parts.join(' · ')}.${hidden>0?` Hay <strong>${hidden}</strong> clientes más guardados que no se muestran con este filtro.`:''}</span><button type="button" class="primary" id="fgClear">Ver todo</button>`;
 const anchor=$('#main .title-row');
 if(anchor)anchor.after(bar);else $('#main').prepend(bar);
 $('#fgClear').onclick=()=>{
  project='';assignedAdvisor='';assignedChannel='';
  try{sessionStorage.removeItem('bahia-advisor-filter');}catch{}
  if($('#channelFilter'))$('#channelFilter').value='';
  if($('#advisorFilter'))$('#advisorFilter').value='';
  render();toast('Mostrando todos los proyectos, asesores y canales.');
 };
};
render();
})();
