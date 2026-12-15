import { createClient } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_KEY, json, aiReady, modelFor, generate, AgentKit } from '../lib/agent-core.mjs';

// Reporte diario del agente: lo realizado, pendientes y alertas. Lo invoca la base con el id y el nonce del trabajo.
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const TERMINAL = /^(cerrado|ganado|vendido|perdido|descartado|no interesado)/i;
function parseDate(v) {
  const s = String(v || '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}

export default async (request) => {
  if (request.method !== 'POST') return json({ error: 'Método no disponible.' }, 405);
  let body; try { body = await request.json(); } catch { return json({ error: 'Datos inválidos.' }, 400); }
  if (!/^[0-9a-f-]{36}$/i.test(String(body?.job || '')) || !/^[0-9a-f]{48}$/i.test(String(body?.nonce || ''))) return json({ error: 'Trabajo inválido.' }, 400);
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } });
  const finish = (status, note, error) => sb.rpc('wa_agent_report_finish', { p_job: body.job, p_nonce: body.nonce, p_status: status, p_note: note || null, p_error: error || null });
  const { data: ctx, error } = await sb.rpc('wa_agent_report_context', { p_job: body.job, p_nonce: body.nonce });
  if (error || !ctx || ctx.error) return json({ error: 'Trabajo no encontrado.' }, 404);
  const to = ctx.agent?.report?.to;
  if (!to) { await finish('skipped', 'Sin correo de destino.'); return json({ status: 'skipped' }); }
  if (!process.env.RESEND_API_KEY) { await finish('failed', null, 'Falta RESEND_API_KEY en Netlify.'); return json({ error: 'Sin Resend' }, 503); }

  const today = ctx.today;
  const leads = (ctx.leads || []).filter(l => l.name);
  const active = leads.filter(l => !TERMINAL.test(l.stage || ''));
  const newToday = leads.filter(l => String(l.importedAt || '').slice(0, 10) === today || parseDate(l.last) === today && /^whatsapp\|/.test(l.uid));
  const dueToday = active.filter(l => parseDate(l.due) === today);
  const overdue = active.filter(l => { const d = parseDate(l.due); return d && d < today; });
  const visits = active.filter(l => l.visit).slice(0, 30);
  const byProject = {};
  for (const l of active) { const p = l.project || 'Sin proyecto'; (byProject[p] ||= { total: 0, stages: {} }).total++; const s = l.stage || 'Nuevo'; byProject[p].stages[s] = (byProject[p].stages[s] || 0) + 1; }
  const byOwner = {};
  for (const l of overdue) { const o = (l.owner || 'Sin asignar').trim(); byOwner[o] = (byOwner[o] || 0) + 1; }
  const wa = ctx.whatsapp || {}, night = ctx.night || {};
  const name = ctx.agent?.name || 'Agente', biz = ctx.agent?.businessName || 'Bahía Inmobiliaria';

  const alerts = [];
  if (overdue.length) alerts.push(`${overdue.length} clientes tienen la próxima acción vencida.`);
  if (wa.unanswered) alerts.push(`${wa.unanswered} chats de WhatsApp tienen mensajes sin leer.`);
  if (night.handoff) alerts.push(`${night.handoff} conversaciones de la noche necesitan a una persona.`);
  if (night.failed) alerts.push(`${night.failed} respuestas automáticas fallaron.`);

  let intro = '';
  if (aiReady()) {
    try {
      intro = await generate({ model: modelFor(AgentKit.config({ model: ctx.agent?.model })), instructions: `Eres ${name}, asistente comercial de ${biz}. Escribe en español un párrafo breve (máximo 5 frases) para el equipo comercial resumiendo el día con los datos dados: qué se logró, qué queda pendiente y qué es urgente. Sin saludos ni despedidas, sin inventar datos.`, input: JSON.stringify({ hoy: today, nuevos: newToday.length, conAccionHoy: dueToday.length, vencidos: overdue.length, visitas: visits.length, whatsapp: wa, agenteNoche: night, vencidosPorAsesor: byOwner, proyectos: Object.fromEntries(Object.entries(byProject).map(([p, v]) => [p, v.total])) }), maxTokens: 500 });
    } catch {}
  }

  const list = (rows, fmt) => rows.length ? `<ul style="margin:6px 0 0;padding-left:18px">${rows.slice(0, 25).map(r => `<li style="margin:3px 0">${fmt(r)}</li>`).join('')}${rows.length > 25 ? `<li>y ${rows.length - 25} más…</li>` : ''}</ul>` : '<p style="margin:6px 0 0;color:#6b7a72">Nada por aquí.</p>';
  const section = (title, inner) => `<h2 style="font-size:16px;color:#173d32;margin:24px 0 4px">${title}</h2>${inner}`;
  const html = `<!DOCTYPE html><html lang="es"><body style="margin:0;background:#f4f6f1;font-family:Helvetica,Arial,sans-serif;color:#24332d"><div style="max-width:640px;margin:0 auto;padding:24px 12px"><div style="background:#fff;border:1px solid #e2e7df;border-radius:14px;overflow:hidden">
  <div style="background:#173d32;padding:20px 28px"><span style="color:#dce9a9;font-size:20px;font-weight:700">Reporte diario · ${esc(today)}</span><br><span style="color:#b8cdbf;font-size:12px">${esc(name)} · ${esc(biz)}</span></div>
  <div style="padding:8px 28px 24px">
  ${intro ? `<p style="font-size:15px;line-height:1.6;margin:18px 0 0">${esc(intro)}</p>` : ''}
  ${section('Lo realizado', `<ul style="margin:6px 0 0;padding-left:18px"><li>${newToday.length} clientes nuevos hoy.</li><li>WhatsApp (24 h): ${wa.incoming24h || 0} mensajes recibidos, ${wa.outgoing24h || 0} enviados, ${wa.chats24h || 0} chats activos.</li><li>Agente nocturno: ${night.done || 0} respuestas enviadas, ${night.skipped || 0} sin necesidad de respuesta.</li></ul>`)}
  ${section('Alertas', alerts.length ? `<ul style="margin:6px 0 0;padding-left:18px;color:#9a3b1f">${alerts.map(a => `<li>${esc(a)}</li>`).join('')}</ul>` : '<p style="margin:6px 0 0;color:#1f7a4d">Sin alertas.</p>')}
  ${section(`Pendientes para hoy (${dueToday.length})`, list(dueToday, l => `<strong>${esc(l.name)}</strong> · ${esc(l.project)} · ${esc(l.owner || 'Sin asignar')} — ${esc(l.action || 'Sin acción definida')}`))}
  ${section(`Acciones vencidas (${overdue.length})`, (Object.keys(byOwner).length ? `<p style="margin:6px 0 0">${Object.entries(byOwner).map(([o, n]) => `${esc(o)}: <strong>${n}</strong>`).join(' · ')}</p>` : '') + list(overdue.sort((a, b) => parseDate(a.due).localeCompare(parseDate(b.due))), l => `<strong>${esc(l.name)}</strong> · ${esc(l.project)} · vence ${esc(l.due)} — ${esc(l.action || '')}`))}
  ${section(`Visitas registradas (${visits.length})`, list(visits, l => `<strong>${esc(l.name)}</strong> · ${esc(l.project)} — ${esc(l.visit)}${l.visitStatus ? ' (' + esc(l.visitStatus) + ')' : ''}`))}
  ${section('Clientes activos por proyecto', `<ul style="margin:6px 0 0;padding-left:18px">${Object.entries(byProject).sort((a, b) => b[1].total - a[1].total).map(([p, v]) => `<li><strong>${esc(p)}</strong>: ${v.total} · ${Object.entries(v.stages).map(([s, n]) => `${esc(s)} ${n}`).join(', ')}</li>`).join('')}</ul>`)}
  <p style="margin:24px 0 0;font-size:12px;color:#6b7a72">Generado automáticamente desde el CRM <a href="https://crmbahia.netlify.app" style="color:#173d32">crmbahia.netlify.app</a>.</p>
  </div></div></div></body></html>`;

  if (ctx.dryRun) { await finish('done', `PRUEBA: reporte generado (${html.length} caracteres, ${dueToday.length} pendientes hoy, ${overdue.length} vencidos, ${newToday.length} nuevos). No se envió.`); return json({ status: 'done', dryRun: true }); }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: `${name} · ${biz} <novedades@bahiainmobiliaria.casa>`, to: [to], subject: `Reporte diario CRM · ${today}`, html })
  });
  if (!r.ok) { const t = await r.text(); await finish('failed', null, 'Resend: ' + t.slice(0, 300)); return json({ error: 'No se envió' }, 502); }
  await finish('done', `Enviado a ${to}`);
  return json({ status: 'done' });
};

export const config = { path: '/api/agent-report' };
