import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { AsyncLocalStorage } from "node:async_hooks";

// Campañas de email del CRM Bahia Investment sobre Resend Broadcasts.
// La clave de Resend vive en el servidor (secreto de Supabase o variable de Netlify vía el puente); el navegador nunca la ve.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS } });
class Problem extends Error { constructor(message: string, public status = 400) { super(message); } }

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const db = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const RESEND_KEY = Deno.env.get("RESEND_API_KEY") || "";
// Si la clave no está en Supabase, se usa la que está guardada en Netlify a través del puente protegido.
const PROXY_URL = "https://crmbahia.netlify.app/.netlify/functions/resend-proxy";
const requestJwt = new AsyncLocalStorage<string>();
let proxyReady: { ok: boolean; at: number } | null = null;
async function proxyConfigured() {
  if (proxyReady && Date.now() - proxyReady.at < 60000) return proxyReady.ok;
  try {
    const r = await fetch(PROXY_URL, { method: "GET" });
    const j = await r.json();
    proxyReady = { ok: !!j?.configured, at: Date.now() };
  } catch { proxyReady = { ok: false, at: Date.now() }; }
  return proxyReady.ok;
}
const resendConfigured = async () => !!RESEND_KEY || await proxyConfigured();
const MAX_SEGMENTS = 3; // plan gratuito de Resend Marketing
const EMAIL_RE = /^[^@\s<>,;]+@[^@\s<>,;]+\.[^@\s<>,;]{2,}$/;
const UNSUB = "{{{RESEND_UNSUBSCRIBE_URL}}}";

// ---------- Resend ----------
let lastCall = 0;
async function resend(method: string, path: string, body?: unknown): Promise<{ ok: boolean; status: number; data: any }> {
  if (!RESEND_KEY && !(await proxyConfigured())) throw new Problem("Falta conectar Resend: agrega la clave RESEND_API_KEY en Netlify o en Supabase.", 503);
  for (let attempt = 0; attempt < 4; attempt++) {
    const wait = lastCall + 125 - Date.now(); // ≤ 8 llamadas por segundo (límite de Resend: 10)
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    let status: number, data: any = null;
    if (RESEND_KEY) {
      const response = await fetch("https://api.resend.com" + path, {
        method,
        headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      status = response.status;
      const text = await response.text();
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    } else {
      const response = await fetch(PROXY_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${requestJwt.getStore() || ""}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, path, body }),
      });
      const out = await response.json().catch(() => null);
      if (!response.ok || !out || typeof out.status !== "number") {
        throw new Problem("El puente de Resend en Netlify respondió: " + String(out?.error || response.status), 502);
      }
      status = out.status; data = out.data;
    }
    if (status === 429) { await new Promise((r) => setTimeout(r, 1000 * (attempt + 1))); continue; }
    return { ok: status >= 200 && status < 300, status, data };
  }
  return { ok: false, status: 429, data: { message: "Resend está limitando las solicitudes; intenta en un minuto." } };
}
const resendError = (r: { data: any }) => String(r.data?.message || r.data?.error || JSON.stringify(r.data) || "error").slice(0, 300);

// ---------- Utilidades ----------
const norm = (v: unknown) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().replace(/\s+/g, " ").toLowerCase();
const ownerAliases: Record<string, string> = { "maria camila gomez": "maria camila", "maria jose mercado": "maria jose" };
const ownerKey = (v: unknown) => ownerAliases[norm(v)] || norm(v);
const terminal = (stage: unknown) => /^(cerrado|ganado|vendido|perdido|descartado|no interesado)/i.test(String(stage || ""));
const firstName = (name: unknown) => {
  const word = String(name || "").trim().split(/\s+/)[0] || "";
  if (!word || /\d/.test(word)) return "";
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
};
const list = (v: unknown) => Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean).slice(0, 50) : [];

type Filter = { projects: string[]; stages: string[]; owners: string[]; qualifications: string[]; excludeClosed: boolean };
function cleanFilter(f: any): Filter {
  return {
    projects: list(f?.projects),
    stages: list(f?.stages).map(norm),
    owners: list(f?.owners),
    qualifications: list(f?.qualifications).map(norm),
    excludeClosed: f?.excludeClosed !== false,
  };
}

async function computeRecipients(filter: Filter) {
  const { data: ws, error } = await db.from("crm_bi_workspace").select("payload").eq("id", "main").maybeSingle();
  if (error || !ws) throw new Problem("No se pudo leer la base de clientes.", 500);
  const { data: sup } = await db.from("email_suppressions").select("email");
  const suppressed = new Set((sup || []).map((s) => s.email));
  const seen = new Set<string>();
  const out: { email: string; first_name: string; lead_uid: string; project: string; name: string }[] = [];
  let excludedSuppressed = 0;
  for (const c of (ws.payload?.leads || []) as any[]) {
    if (c.duplicateOf) continue;
    const email = String(c.email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(email)) continue;
    if (filter.projects.length && !filter.projects.includes(c.project)) continue;
    if (filter.stages.length && !filter.stages.includes(norm(c.stage || "Nuevo"))) continue;
    if (filter.owners.length) {
      const k = ownerKey(c.owner);
      const ok = filter.owners.some((o) => o === "__unassigned__" ? !k : o === "__review__" ? !!k && !["maria camila", "maria jose"].includes(k) : o === k);
      if (!ok) continue;
    }
    if (filter.qualifications.length && !filter.qualifications.includes(norm(c.qualification))) continue;
    if (filter.excludeClosed && terminal(c.stage)) continue;
    if (seen.has(email)) continue;
    seen.add(email);
    if (suppressed.has(email)) { excludedSuppressed++; continue; }
    out.push({ email, first_name: firstName(c.name), lead_uid: c.uid, project: c.project, name: c.name });
  }
  return { recipients: out, excludedSuppressed };
}

async function settings() {
  const { data } = await db.from("email_settings").select("*").eq("id", "main").maybeSingle();
  return data || {};
}
const publicSettings = (s: any) => { const { webhook_secret: _secret, ...rest } = s || {}; return rest; };

async function loadCampaign(id: unknown) {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new Problem("Campaña inválida.");
  const { data } = await db.from("email_campaigns").select("*").eq("id", id).maybeSingle();
  if (!data) throw new Problem("No encontré esa campaña.", 404);
  return data;
}
async function patchCampaign(id: string, fields: Record<string, unknown>) {
  const { error } = await db.from("email_campaigns").update({ ...fields, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Problem("No se pudo actualizar la campaña: " + error.message, 500);
}

async function deleteSegment(c: any) {
  if (!c.resend_segment_id || c.segment_deleted) return;
  const r = await resend("DELETE", `/segments/${c.resend_segment_id}`);
  if (r.ok || r.status === 404) await patchCampaign(c.id, { segment_deleted: true });
}

// Revisa en Resend las campañas en curso, marca las enviadas y libera sus segmentos.
async function refreshActive() {
  const { data: active } = await db.from("email_campaigns").select("*")
    .not("resend_segment_id", "is", null).eq("segment_deleted", false);
  for (const c of active || []) {
    if (["sent", "canceled", "failed"].includes(c.status)) { await deleteSegment(c); continue; }
    if (c.resend_broadcast_id && ["scheduled", "sending"].includes(c.status)) {
      const r = await resend("GET", `/broadcasts/${c.resend_broadcast_id}`);
      const status = r.data?.status;
      if (r.ok && status === "sent") {
        await patchCampaign(c.id, { status: "sent", sent_at: r.data?.sent_at || new Date().toISOString() });
        await deleteSegment({ ...c, status: "sent" });
      } else if (r.ok && ["queued", "sending"].includes(status) && c.status !== "sending") {
        await patchCampaign(c.id, { status: "sending" });
      }
    }
  }
}

function personalize(html: string, name: string, unsub: string) {
  return html.split("{{{contact.first_name|}}}").join(name).split(UNSUB).join(unsub);
}

// ---------- Acciones ----------
async function handle(action: string, body: any, me: { name: string; email: string; role: string }) {
  const admin = me.role === "admin";
  switch (action) {
    case "status": {
      const s = await settings();
      return { configured: await resendConfigured(), settings: publicSettings(s), role: me.role };
    }

    case "settings-save": {
      if (!admin) throw new Problem("Solo el administrador puede cambiar el remitente.", 403);
      const s = await settings();
      const fromName = String(body.from_name || "").trim().slice(0, 80);
      const fromEmail = String(body.from_email || "").trim().toLowerCase();
      const replyTo = String(body.reply_to || "").trim().toLowerCase();
      if (!fromName) throw new Problem("Escribe el nombre del remitente.");
      if (!EMAIL_RE.test(fromEmail) || !fromEmail.endsWith("@" + s.domain)) throw new Problem(`El correo del remitente debe terminar en @${s.domain}.`);
      if (replyTo && !EMAIL_RE.test(replyTo)) throw new Problem("Revisa el correo de respuesta.");
      await db.from("email_settings").update({ from_name: fromName, from_email: fromEmail, reply_to: replyTo || null, updated_at: new Date().toISOString() }).eq("id", "main");
      return { settings: publicSettings(await settings()) };
    }

    case "domain-setup": {
      if (!admin) throw new Problem("Solo el administrador puede configurar el dominio.", 403);
      let s = await settings();
      if (!s.resend_domain_id) {
        // Primero se reutiliza el dominio si ya existe en Resend (de preferencia el verificado); solo si no existe se crea.
        const all = await resend("GET", "/domains");
        const same = (all.data?.data || []).filter((d: any) => d.name === s.domain);
        const found = same.find((d: any) => d.status === "verified") || same[0];
        let r = found
          ? await resend("GET", `/domains/${found.id}`)
          : await resend("POST", "/domains", { name: s.domain, open_tracking: true, click_tracking: true });
        if (!found && !r.ok && r.status === 422) r = await resend("POST", "/domains", { name: s.domain });
        if (!r.ok) throw new Problem("Resend no aceptó el dominio: " + resendError(r) + ".");
        await db.from("email_settings").update({ resend_domain_id: r.data.id, domain_status: r.data.status, dns_records: r.data.records || [], updated_at: new Date().toISOString() }).eq("id", "main");
        s = await settings();
      }
      if (!s.webhook_id) {
        const r = await resend("POST", "/webhooks", {
          endpoint: `${SUPABASE_URL}/functions/v1/resend-webhook`,
          events: ["email.sent", "email.delivered", "email.opened", "email.clicked", "email.bounced", "email.complained", "contact.updated", "contact.deleted"],
        });
        if (r.ok && r.data?.signing_secret) {
          await db.from("email_settings").update({ webhook_id: r.data.id, webhook_secret: r.data.signing_secret, updated_at: new Date().toISOString() }).eq("id", "main");
        }
      }
      return { settings: publicSettings(await settings()) };
    }

    case "domain-verify": {
      if (!admin) throw new Problem("Solo el administrador puede verificar el dominio.", 403);
      const s = await settings();
      if (!s.resend_domain_id) throw new Problem("Primero conecta el dominio.");
      // Si ya está verificado no se fuerza otra revisión (Resend lo pondría «pendiente» mientras revisa).
      let r = await resend("GET", `/domains/${s.resend_domain_id}`);
      if (r.ok && r.data?.status !== "verified") {
        await resend("POST", `/domains/${s.resend_domain_id}/verify`);
        await new Promise((done) => setTimeout(done, 4000));
        r = await resend("GET", `/domains/${s.resend_domain_id}`);
      }
      if (!r.ok) throw new Problem("No se pudo consultar el dominio: " + resendError(r), 502);
      await db.from("email_settings").update({ domain_status: r.data.status, dns_records: r.data.records || [], updated_at: new Date().toISOString() }).eq("id", "main");
      return { settings: publicSettings(await settings()) };
    }

    case "recipients-preview": {
      const { recipients, excludedSuppressed } = await computeRecipients(cleanFilter(body.filter));
      return { count: recipients.length, excludedSuppressed, sample: recipients.slice(0, 8).map((r) => ({ name: r.name, email: r.email, project: r.project })) };
    }

    case "save": {
      const name = String(body.name || "").trim().slice(0, 120);
      if (!name) throw new Problem("Ponle un nombre a la campaña.");
      const html = String(body.html || "");
      if (html.length > 200000) throw new Problem("El correo es demasiado grande.");
      const fields = {
        name,
        subject: String(body.subject || "").trim().slice(0, 200),
        preview_text: String(body.preview_text || "").trim().slice(0, 200),
        content: body.content && typeof body.content === "object" ? body.content : {},
        html,
        filter: cleanFilter(body.filter),
      };
      if (body.id) {
        const c = await loadCampaign(body.id);
        if (c.status !== "draft") throw new Problem("Solo se pueden editar campañas en borrador.");
        await patchCampaign(c.id, fields);
        return { campaign: await loadCampaign(c.id) };
      }
      const { data, error } = await db.from("email_campaigns").insert({ ...fields, created_by: me.name }).select("*").single();
      if (error) throw new Problem("No se pudo crear la campaña: " + error.message, 500);
      return { campaign: data };
    }

    case "duplicate": {
      const c = await loadCampaign(body.id);
      const { data, error } = await db.from("email_campaigns").insert({
        name: (c.name + " (copia)").slice(0, 120), subject: c.subject, preview_text: c.preview_text,
        content: c.content, html: c.html, filter: c.filter, created_by: me.name,
      }).select("*").single();
      if (error) throw new Problem(error.message, 500);
      return { campaign: data };
    }

    case "delete": {
      const c = await loadCampaign(body.id);
      if (!["draft", "canceled", "failed"].includes(c.status)) throw new Problem("Solo se pueden borrar borradores o campañas canceladas.");
      await deleteSegment(c);
      await db.from("email_campaigns").delete().eq("id", c.id);
      return { deleted: true };
    }

    case "test": {
      const c = await loadCampaign(body.id);
      const to = String(body.to || me.email).trim().toLowerCase();
      if (!EMAIL_RE.test(to)) throw new Problem("Revisa el correo de prueba.");
      if (!c.html || !c.subject) throw new Problem("Completa el asunto y el contenido antes de probar.");
      const s = await settings();
      const verified = s.domain_status === "verified";
      const from = verified ? `${s.from_name} <${s.from_email}>` : `${s.from_name} <onboarding@resend.dev>`;
      const r = await resend("POST", "/emails", {
        from, to: [to], subject: `[Prueba] ${c.subject}`,
        html: personalize(c.html, firstName(me.name) || "Cliente", "#"),
        ...(s.reply_to ? { reply_to: s.reply_to } : {}),
      });
      if (!r.ok) {
        const hint = verified ? "" : " Mientras el dominio no esté verificado, Resend solo deja enviar pruebas al correo dueño de la cuenta de Resend.";
        throw new Problem("Resend no envió la prueba: " + resendError(r) + "." + hint, 502);
      }
      return { sent: true, to, from };
    }

    case "prepare": {
      const started = Date.now();
      let c = await loadCampaign(body.id);
      if (!["draft", "preparing"].includes(c.status)) throw new Problem("Esta campaña ya fue lanzada.");
      if (c.status === "draft") {
        if (!c.subject || !c.html) throw new Problem("Completa el asunto y el contenido.");
        if (!c.html.includes(UNSUB)) throw new Problem("Falta el enlace para darse de baja en el correo.");
        const s = await settings();
        if (s.domain_status !== "verified") throw new Problem(`El dominio ${s.domain} aún no está verificado en Resend. Configúralo en «Remitente y dominio».`);
        const { recipients } = await computeRecipients(cleanFilter(c.filter));
        if (!recipients.length) throw new Problem("No hay destinatarios con correo válido para ese filtro.");
        if (recipients.length > 1000) throw new Problem(`Son ${recipients.length} destinatarios; el plan gratis de Resend permite 1.000 contactos.`);
        await refreshActive();
        const { count } = await db.from("email_campaigns").select("id", { count: "exact", head: true })
          .not("resend_segment_id", "is", null).eq("segment_deleted", false);
        if ((count || 0) >= MAX_SEGMENTS) throw new Problem("Ya hay 3 campañas en curso (límite del plan gratis de Resend). Espera a que se envíen o cancela una programada.");
        const seg = await resend("POST", "/segments", { name: `CRM · ${c.name}`.slice(0, 60) + " · " + c.id.slice(0, 8) });
        if (!seg.ok) throw new Problem("Resend no creó el segmento: " + resendError(seg), 502);
        await db.from("email_campaign_recipients").delete().eq("campaign_id", c.id);
        for (let i = 0; i < recipients.length; i += 500) {
          const { error } = await db.from("email_campaign_recipients").insert(recipients.slice(i, i + 500).map((r) => ({ campaign_id: c.id, email: r.email, first_name: r.first_name, lead_uid: r.lead_uid })));
          if (error) throw new Problem("No se guardaron los destinatarios: " + error.message, 500);
        }
        await patchCampaign(c.id, { status: "preparing", resend_segment_id: seg.data.id, segment_deleted: false, recipients_count: recipients.length, synced_count: 0, error: null });
        c = await loadCampaign(c.id);
      }
      // Agrega los contactos al segmento por tandas (cada llamada procesa ~40 s)
      const { data: pending } = await db.from("email_campaign_recipients").select("email, first_name")
        .eq("campaign_id", c.id).eq("status", "pending").limit(400);
      for (const p of pending || []) {
        if (Date.now() - started > 40000) break;
        let r = await resend("POST", "/contacts", { email: p.email, first_name: p.first_name || undefined, segments: [{ id: c.resend_segment_id }] });
        if (!r.ok) r = await resend("POST", `/contacts/${encodeURIComponent(p.email)}/segments/${c.resend_segment_id}`);
        await db.from("email_campaign_recipients").update(r.ok ? { status: "synced", error: null } : { status: "failed", error: resendError(r) })
          .eq("campaign_id", c.id).eq("email", p.email);
      }
      const counts = async (status: string) => (await db.from("email_campaign_recipients").select("email", { count: "exact", head: true }).eq("campaign_id", c.id).eq("status", status)).count || 0;
      const synced = await counts("synced"), failed = await counts("failed"), left = await counts("pending");
      await patchCampaign(c.id, { synced_count: synced });
      return { total: c.recipients_count, synced, failed, pending: left, done: left === 0 };
    }

    case "launch": {
      const c = await loadCampaign(body.id);
      if (c.status !== "preparing") throw new Problem("Primero prepara los destinatarios.");
      const { count: left } = await db.from("email_campaign_recipients").select("email", { count: "exact", head: true }).eq("campaign_id", c.id).eq("status", "pending");
      if (left) throw new Problem("Aún faltan destinatarios por preparar.");
      if (!c.synced_count) throw new Problem("Ningún destinatario quedó listo; revisa los errores.");
      let scheduledAt: string | undefined;
      if (body.scheduled_at) {
        const when = new Date(String(body.scheduled_at));
        if (isNaN(when.getTime()) || when.getTime() < Date.now() + 60000) throw new Problem("La fecha de envío debe ser al menos un minuto en el futuro.");
        if (when.getTime() > Date.now() + 30 * 24 * 3600 * 1000) throw new Problem("Se puede programar hasta 30 días adelante.");
        scheduledAt = when.toISOString();
      }
      const s = await settings();
      const r = await resend("POST", "/broadcasts", {
        segment_id: c.resend_segment_id,
        from: `${s.from_name} <${s.from_email}>`,
        subject: c.subject,
        html: c.html,
        name: c.name,
        ...(c.preview_text ? { preview_text: c.preview_text } : {}),
        ...(s.reply_to ? { reply_to: s.reply_to } : {}),
        send: true,
        ...(scheduledAt ? { scheduled_at: scheduledAt } : {}),
      });
      if (!r.ok) {
        await patchCampaign(c.id, { error: resendError(r) });
        throw new Problem("Resend no lanzó la campaña: " + resendError(r), 502);
      }
      await patchCampaign(c.id, { status: scheduledAt ? "scheduled" : "sending", resend_broadcast_id: r.data.id, scheduled_at: scheduledAt || null, error: null });
      return { campaign: await loadCampaign(c.id) };
    }

    case "cancel": {
      const c = await loadCampaign(body.id);
      if (c.status === "preparing") {
        await deleteSegment(c);
        await db.from("email_campaign_recipients").delete().eq("campaign_id", c.id);
        await patchCampaign(c.id, { status: "draft", resend_segment_id: null, segment_deleted: false, recipients_count: 0, synced_count: 0 });
        return { campaign: await loadCampaign(c.id) };
      }
      if (c.status !== "scheduled") throw new Problem("Solo se pueden cancelar campañas programadas que aún no salen.");
      const r = await resend("DELETE", `/broadcasts/${c.resend_broadcast_id}`);
      if (!r.ok && r.status !== 404) throw new Problem("Resend no canceló el envío: " + resendError(r), 502);
      await patchCampaign(c.id, { status: "canceled" });
      await deleteSegment({ ...c, status: "canceled" });
      return { campaign: await loadCampaign(c.id) };
    }

    case "refresh": {
      await refreshActive();
      return { ok: true };
    }
  }
  throw new Problem("Acción no disponible.", 404);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no disponible." }, 405);
  try {
    const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = await db.auth.getUser(jwt);
    if (!u?.user) throw new Problem("Inicia sesión de nuevo.", 401);
    const { data: m } = await db.from("crm_members").select("name,email,role,active").eq("user_id", u.user.id).maybeSingle();
    if (!m?.active) throw new Problem("Tu cuenta no está autorizada en el CRM.", 403);
    let body: any;
    try { body = await req.json(); } catch { throw new Problem("Datos inválidos."); }
    return json(await requestJwt.run(jwt, () => handle(String(body?.action || ""), body, { name: m.name || m.email, email: m.email, role: m.role })));
  } catch (e) {
    if (e instanceof Problem) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "Error inesperado: " + String((e as Error)?.message || e).slice(0, 200) }, 500);
  }
});
