import { createClient } from '@supabase/supabase-js';
import { AgentKit, SUPABASE_URL, SUPABASE_KEY, json, aiStatus, aiReady, modelFor, bogotaNow, leadCard, missingCapture, transcript, generate } from '../lib/agent-core.mjs';

// Recomendaciones de respuesta del agente para el equipo (no envía nada).
export default async (request) => {
  const jwt = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return json({ error: 'Inicia sesión para usar el agente.' }, 401);
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { global: { headers: { Authorization: 'Bearer ' + jwt } }, auth: { persistSession: false } });
  const { data: userData, error: userError } = await sb.auth.getUser(jwt);
  if (userError || !userData?.user) return json({ error: 'Inicia sesión para usar el agente.' }, 401);

  if (request.method === 'GET') return json({ ready: aiReady(), mode: aiReady() ? 'ai' : 'guided', ai: aiStatus() });
  if (request.method !== 'POST') return json({ error: 'Método no disponible.' }, 405);
  if (!aiReady()) return json({ error: 'La inteligencia artificial aún no está activa en Netlify.' }, 503);

  const raw = await request.text();
  if (raw.length > 20000) return json({ error: 'El mensaje supera el límite.' }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'Datos inválidos.' }, 400); }

  const { data: row, error: stateError } = await sb.from('crm_bi_workspace').select('payload').eq('id', 'main').maybeSingle();
  if (stateError || !row) return json({ error: 'No se pudo leer el CRM.' }, 500);
  const state = row.payload || {};
  const agent = AgentKit.config(state.salesAgent);
  const leads = (state.leads || []).filter(x => !x.duplicateOf);

  const chatJid = typeof body.chatJid === 'string' && body.chatJid.length < 100 ? body.chatJid : '';
  let lead = typeof body.leadUid === 'string' ? leads.find(x => x.uid === body.leadUid) : null;
  let messages = [];
  if (chatJid) {
    const memory = Math.min(Math.max(agent.memory || 60, 10), 100);
    const { data: rows } = await sb.from('wa_messages').select('from_me,body,type,ts').eq('chat_jid', chatJid).order('ts', { ascending: false }).limit(memory);
    messages = (rows || []).reverse();
    if (!lead) {
      const { data: chat } = await sb.from('wa_chats').select('lead_uid,phone').eq('jid', chatJid).maybeSingle();
      const tail = String(chat?.phone || chatJid.split('@')[0]).replace(/\D/g, '').slice(-10);
      lead = leads.find(x => x.uid === chat?.lead_uid) || (tail.length >= 8 ? leads.find(x => String(x.phone || '').replace(/\D/g, '').slice(-10) === tail) : null) || null;
    }
  }
  // Modo prueba: un mensaje de ejemplo escrito en la página del agente
  if (body.mode === 'test') {
    const sample = String(body.message || '').slice(0, 3000).trim();
    if (!sample) return json({ error: 'Escribe un mensaje de prueba.' }, 400);
    messages = [...(Array.isArray(body.history) ? body.history.slice(-20).map(m => ({ from_me: !!m.from_me, type: 'text', body: String(m.body || '').slice(0, 1500) })) : []), { from_me: false, type: 'text', body: sample }];
  } else if (!messages.length && typeof body.message === 'string' && body.message.trim()) {
    messages = [{ from_me: false, type: 'text', body: body.message.slice(0, 3000) }];
  }

  const goal = AgentKit.goals[body.goal] || '';
  const input = [
    lead ? 'FICHA DEL CLIENTE EN EL CRM:\n' + JSON.stringify(leadCard(lead)) : 'Este número no está registrado en el CRM todavía.',
    'DATOS QUE AÚN FALTAN: ' + (missingCapture(agent, lead).join(', ') || 'ninguno'),
    goal ? 'OBJETIVO DEL ASESOR PARA ESTE MENSAJE: ' + goal : '',
    messages.length ? 'CONVERSACIÓN (de la más antigua a la más reciente):\n' + transcript(messages) : 'Todavía no hay conversación por este WhatsApp con este cliente.',
    !messages.length
      ? (lead ? 'Escribe el PRIMER mensaje para iniciar el contacto con este cliente: preséntate y retoma su interés según su ficha (proyecto, motivo, lo que pidió). Termina con una pregunta fácil de responder.' : 'Escribe un primer mensaje de presentación breve y amable para iniciar el contacto.')
      : messages[messages.length - 1].from_me
        ? 'El último mensaje lo enviamos nosotros y el cliente no ha respondido. Escribe un mensaje breve de seguimiento, distinto al anterior, que invite a responder.'
        : 'Escribe la respuesta recomendada para el último mensaje del cliente.'
  ].filter(Boolean).join('\n\n');
  try {
    const model = modelFor(agent);
    const text = await generate({ model, instructions: AgentKit.instructions(agent, 'recommend', bogotaNow()), input, maxTokens: 1200 });
    return json({ draft: text.slice(0, 6000), model, mode: 'ai', lead: lead?.uid || null });
  } catch (e) {
    return json({ error: 'No se pudo generar la recomendación: ' + String(e?.message || e).slice(0, 200) }, 502);
  }
};

export const config = { path: '/api/agent' };
