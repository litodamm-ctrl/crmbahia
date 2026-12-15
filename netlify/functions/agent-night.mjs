import { createClient } from '@supabase/supabase-js';
import { AgentKit, SUPABASE_URL, SUPABASE_KEY, json, aiReady, modelFor, bogotaNow, leadCard, missingCapture, transcript, generate, NIGHT_SCHEMA } from '../lib/agent-core.mjs';

// Respuesta automática nocturna. La invoca la base de datos con el id y el código (nonce) de un trabajo;
// solo con ese par se puede leer el contexto de ese chat y entregar su respuesta.
const TERMINAL = /^(cerrado|ganado|vendido|perdido|descartado|no interesado|no contactar)/i;
const OPT_OUT = /(no me (vuelvan a )?(escrib|contact|llam))|(no (estoy|me) interes)|(dejen de escribir)|(borr|elimin)[a-z]* mis datos|(dar(me)? de baja)/i;

export default async (request) => {
  if (request.method !== 'POST') return json({ error: 'Método no disponible.' }, 405);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Datos inválidos.' }, 400); }
  if (!/^[0-9a-f-]{36}$/i.test(String(body?.job || '')) || !/^[0-9a-f]{48}$/i.test(String(body?.nonce || ''))) return json({ error: 'Trabajo inválido.' }, 400);
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } });
  const finish = (args) => sb.rpc('wa_agent_job_finish', { p_job: body.job, p_nonce: body.nonce, p_reply: null, p_lead: null, p_handoff: false, p_note: null, p_error: null, ...args });

  const { data: ctx, error } = await sb.rpc('wa_agent_job_context', { p_job: body.job, p_nonce: body.nonce });
  if (error || !ctx || ctx.error) return json({ error: 'Trabajo no encontrado.' }, 404);

  const agent = AgentKit.config(ctx.agent);
  const messages = ctx.messages || [];
  const lastIncoming = [...messages].reverse().find(m => !m.from_me);
  const skip = async (note) => { await finish({ p_status: 'skipped', p_note: note }); return json({ status: 'skipped', note }); };
  if (!ctx.inWindow) return skip('Fuera del horario nocturno.');
  if (ctx.answered) return skip('Una persona del equipo ya respondió.');
  if (!lastIncoming) return skip('No hay mensaje del cliente.');
  if (ctx.repliesTonight >= agent.night.maxPerChat) return skip('Se alcanzó el máximo de respuestas automáticas para este chat esta noche.');
  if (!ctx.lead && !agent.night.unknown) return skip('Número no registrado en el CRM (desactivado en la configuración).');
  if (ctx.lead && TERMINAL.test(String(ctx.lead.stage || ''))) return skip('Cliente cerrado o descartado.');
  if (OPT_OUT.test(lastIncoming.body || '')) { await finish({ p_status: 'skipped', p_handoff: true, p_note: 'El cliente pidió no ser contactado: lo revisa una persona.' }); return json({ status: 'skipped' }); }
  if (!aiReady()) { await finish({ p_status: 'failed', p_error: 'La IA no está activa en Netlify.' }); return json({ error: 'IA no disponible' }, 503); }

  const input = [
    ctx.lead ? 'FICHA DEL CLIENTE EN EL CRM:\n' + JSON.stringify(leadCard(ctx.lead)) : `Este número (+${String(ctx.chat?.phone || '').replace(/\D/g, '')}) no está registrado en el CRM. Es un cliente nuevo: preséntate y empieza a perfilarlo.`,
    'DATOS QUE AÚN FALTAN: ' + (missingCapture(agent, ctx.lead).join(', ') || 'ninguno'),
    `Respuestas automáticas ya enviadas a este chat esta noche: ${ctx.repliesTonight} de ${agent.night.maxPerChat}.`,
    'CONVERSACIÓN (de la más antigua a la más reciente):\n' + transcript(messages),
    'Responde el último mensaje del cliente y devuelve también los datos que se conocen del cliente (deja vacío lo que no se sepa).'
  ].join('\n\n');

  try {
    const model = modelFor(agent);
    const out = await generate({ model, instructions: AgentKit.instructions(agent, 'night', ctx.now || bogotaNow()), input, schema: NIGHT_SCHEMA, maxTokens: 1600 });
    const reply = String(out?.reply || '').trim().slice(0, 4000);
    const lead = out?.lead && typeof out.lead === 'object' ? out.lead : null;
    const status = out?.skip || !reply ? 'skipped' : 'done';
    const { data: result } = await finish({ p_status: status, p_reply: status === 'done' ? reply : null, p_lead: agent.night.updateCrm ? lead : null, p_handoff: !!out?.handoff, p_note: status === 'skipped' ? 'El mensaje no necesitaba respuesta.' : (out?.handoff ? 'Requiere atención de una persona.' : null) });
    return json({ status: result?.status || status });
  } catch (e) {
    await finish({ p_status: 'failed', p_error: String(e?.message || e).slice(0, 300) });
    return json({ error: 'No se pudo generar la respuesta.' }, 502);
  }
};

export const config = { path: '/api/agent-night' };
