import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';

// Las reglas del agente (public/agent-rules.js) se comparten con el navegador.
function loadRules() {
  const candidates = [new URL('../../public/agent-rules.js', import.meta.url), process.cwd() + '/public/agent-rules.js', '/var/task/public/agent-rules.js'];
  for (const candidate of candidates) { try { return readFileSync(candidate, 'utf8'); } catch {} }
  throw new Error('No se encontraron las reglas del agente.');
}
const sandbox = vm.createContext({ URL });
vm.runInContext(loadRules() + '\n;globalThis.__AgentKit = AgentKit;', sandbox);
export const AgentKit = sandbox.__AgentKit;

export const SUPABASE_URL = 'https://tvdppgtvqzbahsmjuaej.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_JkUcc0h9BUz2YvJ06g25EQ_D1zjXX2P';
export const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' } });

// La IA llega por el AI Gateway de Netlify (credenciales inyectadas) o por una clave propia si existe.
export function aiStatus() {
  const key = process.env.OPENAI_API_KEY || '';
  // Clave propia: Netlify no inyecta OPENAI_BASE_URL cuando el cliente definió su OPENAI_API_KEY.
  const ownOpenAI = !!key && !process.env.OPENAI_BASE_URL;
  return { openai: !!key, ownOpenAI, ownKeyLooksValid: ownOpenAI ? /^sk-[A-Za-z0-9_-]{20,}$/.test(key.trim()) : null, anthropic: !!process.env.ANTHROPIC_API_KEY, gateway: !!(process.env.OPENAI_BASE_URL || process.env.NETLIFY_AI_GATEWAY_URL) };
}
export function modelFor(agent) {
  const wanted = process.env.CRM_AGENT_MODEL || agent.model || 'gpt-5.4-mini';
  const s = aiStatus();
  if (wanted.startsWith('claude') && s.anthropic) return wanted;
  if (!wanted.startsWith('claude') && s.openai) return wanted;
  if (s.openai) return 'gpt-5.4-mini';
  if (s.anthropic) return 'claude-haiku-5-5';
  return '';
}
export const aiReady = () => { const s = aiStatus(); return s.openai || s.anthropic; };

export function bogotaNow() {
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date());
}

const LEAD_KEYS = ['name', 'phone', 'email', 'city', 'project', 'purpose', 'budget', 'payment', 'timeframe', 'canVisit', 'preference', 'qualification', 'stage', 'visit', 'visitStatus', 'summary', 'objections', 'action', 'owner', 'notes'];
export function leadCard(lead) {
  if (!lead) return null;
  const out = {};
  for (const k of LEAD_KEYS) if (lead[k]) out[k] = String(lead[k]).slice(0, 1200);
  return out;
}
export function missingCapture(agent, lead) {
  const map = AgentKit.LEAD_FIELD;
  return agent.capture.filter(k => !lead || !String(lead[map[k]] || '').trim()).map(k => AgentKit.CAPTURE[k]);
}
export function transcript(messages) {
  return (messages || []).map(m => {
    const who = m.from_me ? 'Nosotros' : 'Cliente';
    const media = m.type && m.type !== 'text' ? `[${m.type === 'audio' ? 'nota de voz' : m.type === 'image' ? 'imagen' : m.type === 'video' ? 'video' : m.type === 'document' ? 'documento' : m.type}] ` : '';
    return `${who}: ${media}${(m.body || '').trim()}`.trim();
  }).filter(Boolean).join('\n');
}

// Genera texto (o JSON con el esquema dado) con el modelo configurado.
export async function generate({ model, instructions, input, schema, maxTokens = 1400 }) {
  if (!model) throw new Error('La IA no está disponible en este momento.');
  if (model.startsWith('claude')) {
    const client = new Anthropic();
    const system = schema ? instructions + '\n\nResponde ÚNICAMENTE con un objeto JSON válido con estas claves: ' + JSON.stringify(schema.properties) : instructions;
    const msg = await client.messages.create({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: input }] });
    const text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
    if (!schema) return text;
    const raw = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
    return JSON.parse(raw);
  }
  const client = new OpenAI();
  const base = { model, instructions, input, max_output_tokens: maxTokens };
  if (schema) base.text = { format: { type: 'json_schema', name: 'respuesta_agente', schema, strict: true } };
  let res;
  try { res = await client.responses.create({ ...base, reasoning: { effort: 'low' } }); }
  catch (e) { if (e?.status === 400) res = await client.responses.create(base); else throw e; }
  const text = (res.output_text || '').trim();
  if (!text) throw new Error('La IA no devolvió texto.');
  return schema ? JSON.parse(text) : text;
}

export const NIGHT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['reply', 'skip', 'handoff', 'lead'],
  properties: {
    reply: { type: 'string', description: 'Mensaje de WhatsApp para el cliente. Vacío si skip es true.' },
    skip: { type: 'boolean', description: 'true si el último mensaje no necesita respuesta.' },
    handoff: { type: 'boolean', description: 'true si el caso necesita a una persona del equipo.' },
    lead: {
      type: 'object', additionalProperties: false,
      required: ['name', 'email', 'city', 'project', 'purpose', 'budget', 'visit', 'summary', 'next_action'],
      properties: {
        name: { type: 'string' }, email: { type: 'string' }, city: { type: 'string' }, project: { type: 'string' },
        purpose: { type: 'string' }, budget: { type: 'string' }, visit: { type: 'string', description: 'Fecha y hora de visita que el cliente propuso o aceptó, si existe.' },
        summary: { type: 'string', description: 'Una o dos frases con lo nuevo que se supo en esta conversación.' },
        next_action: { type: 'string', description: 'Qué debe hacer el asesor humano mañana con este cliente.' }
      }
    }
  }
};
