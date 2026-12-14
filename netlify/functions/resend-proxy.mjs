import { createClient } from '@supabase/supabase-js';

// Puente protegido hacia Resend: la clave vive solo en las variables de entorno de Netlify.
// Solo lo usan miembros activos del CRM (con su sesión de Supabase) y solo para las operaciones de campañas.
const SUPABASE_URL = 'https://tvdppgtvqzbahsmjuaej.supabase.co';
const SUPABASE_KEY = 'sb_publishable_JkUcc0h9BUz2YvJ06g25EQ_D1zjXX2P';
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' } });

function resendKey() {
  if (process.env.RESEND_API_KEY) return process.env.RESEND_API_KEY;
  const name = Object.keys(process.env).find((k) => /resend/i.test(k) && /^re_/.test(String(process.env[k] || '').trim()));
  return name ? String(process.env[name]).trim() : '';
}

// Operaciones permitidas (método + ruta). Las de dominio y webhook son solo para el administrador.
const ID = '[A-Za-z0-9-]{8,64}';
const RULES = [
  ['POST', /^\/segments$/],
  ['DELETE', new RegExp(`^/segments/${ID}$`)],
  ['POST', /^\/contacts$/],
  ['POST', new RegExp(`^/contacts/[^/?#]{3,320}/segments/${ID}$`)],
  ['POST', /^\/broadcasts$/],
  ['GET', new RegExp(`^/broadcasts/${ID}$`)],
  ['DELETE', new RegExp(`^/broadcasts/${ID}$`)],
  ['POST', /^\/emails$/],
  ['POST', /^\/domains$/, 'admin'],
  ['GET', /^\/domains$/, 'admin'],
  ['GET', new RegExp(`^/domains/${ID}$`), 'admin'],
  ['POST', new RegExp(`^/domains/${ID}/verify$`), 'admin'],
  ['POST', /^\/webhooks$/, 'admin'],
];

const sessions = new Map(); // token → { role, until }
async function member(jwt) {
  const hit = sessions.get(jwt);
  if (hit && hit.until > Date.now()) return hit;
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { global: { headers: { Authorization: 'Bearer ' + jwt } }, auth: { persistSession: false } });
  const { data: u, error } = await sb.auth.getUser(jwt);
  if (error || !u?.user) return null;
  const { data: m } = await sb.from('crm_members').select('role,active').eq('user_id', u.user.id).maybeSingle();
  if (!m?.active) return null;
  const info = { role: m.role, until: Date.now() + 5 * 60 * 1000 };
  if (sessions.size > 200) sessions.clear();
  sessions.set(jwt, info);
  return info;
}

export default async (request) => {
  const key = resendKey();
  if (request.method === 'GET') return json({ configured: !!key });
  if (request.method !== 'POST') return json({ error: 'Método no disponible.' }, 405);
  const jwt = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return json({ error: 'Inicia sesión de nuevo.' }, 401);
  const who = await member(jwt);
  if (!who) return json({ error: 'Tu cuenta no está autorizada en el CRM.' }, 403);
  if (!key) return json({ error: 'Falta la clave de Resend en Netlify.' }, 503);

  let input;
  try { input = await request.json(); } catch { return json({ error: 'Datos inválidos.' }, 400); }
  const method = String(input?.method || '').toUpperCase();
  const path = String(input?.path || '');
  const rule = RULES.find(([m, re]) => m === method && re.test(path));
  if (!rule) return json({ error: 'Operación no permitida.' }, 403);
  if (rule[2] === 'admin' && who.role !== 'admin') return json({ error: 'Solo el administrador puede hacer esto.' }, 403);

  const response = await fetch('https://api.resend.com' + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: input.body === undefined || method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(input.body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return json({ status: response.status, data });
};
