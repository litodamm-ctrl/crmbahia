// Plantilla de correo de marca para las campañas (la misma para la vista previa y el envío real).
(function(root){
'use strict';
const NAME_TOKEN='{{{contact.first_name|}}}';
const UNSUB='{{{RESEND_UNSUBSCRIBE_URL}}}';
const C={green:'#173d32',accent:'#dce9a9',paper:'#f4f6f1',ink:'#24332d',muted:'#6b7a72',line:'#e2e7df'};
const FONT="Helvetica,Arial,sans-serif";
const defaults={
 title:'',body:'Hola {{nombre}},\n\n',image_url:'',image_alt:'',
 button_text:'Escríbenos por WhatsApp',button_kind:'whatsapp',button_url:'',whatsapp_number:'573042710744',whatsapp_text:'Hola, recibí el correo de Bahía Inmobiliaria y quiero más información.',
 signature:'Equipo comercial\nBahía Inmobiliaria',website:'https://bahiainmobiliaria.casa'
};
const esc=v=>String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const safeUrl=u=>{const s=String(u||'').trim();return /^(https?:\/\/|mailto:|tel:)/i.test(s)?s:'';};
function inline(text){
 let t=esc(text);
 t=t.replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>');
 t=t.replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g,`<a href="$1" style="color:${C.green};text-decoration:underline">$1</a>`);
 t=t.replace(/\{\{\s*nombre\s*\}\}/gi,NAME_TOKEN);
 return t;
}
function paragraphs(text){
 return String(text||'').split(/\n\s*\n/).map(p=>p.trim()).filter(Boolean)
  .map(p=>`<p style="margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:1.6;color:${C.ink}">${inline(p).replace(/\n/g,'<br>')}</p>`).join('');
}
function buttonUrl(c){
 if(c.button_kind==='whatsapp'){
  const n=String(c.whatsapp_number||defaults.whatsapp_number).replace(/\D/g,'');
  return n?`https://wa.me/${n}${c.whatsapp_text?'?text='+encodeURIComponent(c.whatsapp_text):''}`:'';
 }
 return safeUrl(c.button_url);
}
function render(content,opts={}){
 const c={...defaults,...(content||{})};
 const img=safeUrl(c.image_url);
 const btnUrl=c.button_text?buttonUrl(c):'';
 const site=safeUrl(c.website);
 let html=`<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(opts.subject||c.title||'Bahía Inmobiliaria')}</title></head>
<body style="margin:0;padding:0;background:${C.paper}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.paper}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid ${C.line}">
<tr><td style="background:${C.green};padding:22px 32px"><span style="font-family:${FONT};font-size:22px;font-weight:700;color:${C.accent};letter-spacing:.3px">Bahía Inmobiliaria</span><br><span style="font-family:${FONT};font-size:11px;letter-spacing:2px;color:#b8cdbf;text-transform:uppercase">Lotes en Cartagena</span></td></tr>
${img?`<tr><td style="padding:0"><img src="${esc(img)}" alt="${esc(c.image_alt||c.title||'')}" width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0"></td></tr>`:''}
<tr><td style="padding:32px 32px 8px">
${c.title?`<h1 style="margin:0 0 18px;font-family:${FONT};font-size:26px;line-height:1.25;color:${C.green}">${inline(c.title)}</h1>`:''}
${paragraphs(c.body)}
${btnUrl?`<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="border-radius:999px;background:${C.green}"><a href="${esc(btnUrl)}" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:999px">${esc(c.button_text)}</a></td></tr></table>`:''}
${c.signature?`<p style="margin:8px 0 24px;font-family:${FONT};font-size:15px;line-height:1.5;color:${C.muted}">${inline(c.signature).replace(/\n/g,'<br>')}</p>`:''}
</td></tr>
<tr><td style="padding:20px 32px;background:${C.paper};border-top:1px solid ${C.line}">
<p style="margin:0 0 6px;font-family:${FONT};font-size:12px;line-height:1.5;color:${C.muted}">Bahía Inmobiliaria · Cartagena de Indias, Colombia${site?` · <a href="${esc(site)}" style="color:${C.muted}">${esc(site.replace(/^https?:\/\//,''))}</a>`:''}</p>
<p style="margin:0;font-family:${FONT};font-size:12px;line-height:1.5;color:${C.muted}">Recibes este correo porque pediste información sobre nuestros proyectos. <a href="${UNSUB}" style="color:${C.muted};text-decoration:underline">Darme de baja</a></p>
</td></tr>
</table></td></tr></table></body></html>`;
 if(opts.preview){html=html.split(NAME_TOKEN).join(opts.sampleName||'María').split(UNSUB).join('#');}
 return html;
}
root.EmailTemplate={render,defaults,buttonUrl,NAME_TOKEN,UNSUB};
if(typeof module!=='undefined')module.exports=root.EmailTemplate;
})(typeof window!=='undefined'?window:globalThis);
