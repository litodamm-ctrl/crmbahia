import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Recibe los eventos de Resend (entregas, aperturas, clics, rebotes, bajas) para las métricas del CRM.
// Verifica la firma Svix con el secreto que Resend entregó al crear el webhook (guardado en email_settings).

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const reply = (status: number, text = "") => new Response(text, { status });

function base64ToBytes(b64: string) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToBase64(bytes: Uint8Array) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function validSignature(secret: string, id: string, timestamp: string, body: string, header: string) {
  const ts = Number(timestamp);
  if (!id || !Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const key = await crypto.subtle.importKey("raw", base64ToBytes(secret.replace(/^whsec_/, "")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`)));
  const expected = bytesToBase64(mac);
  return header.split(" ").some((part) => {
    const [version, signature] = part.split(",");
    return version === "v1" && !!signature && sameText(signature, expected);
  });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply(405);
  const body = await req.text();
  if (body.length > 256000) return reply(413);
  const { data: s } = await db.from("email_settings").select("webhook_secret").eq("id", "main").maybeSingle();
  if (!s?.webhook_secret) return reply(503, "Webhook no configurado");
  const id = req.headers.get("svix-id") || "";
  const ok = await validSignature(s.webhook_secret, id, req.headers.get("svix-timestamp") || "", body, req.headers.get("svix-signature") || "");
  if (!ok) return reply(401, "Firma inválida");

  let event: any;
  try { event = JSON.parse(body); } catch { return reply(400); }
  const type = String(event?.type || "");
  const data = event?.data || {};
  const toEmail = String((Array.isArray(data.to) ? data.to[0] : data.to) || data.email || "").trim().toLowerCase() || null;

  if (type.startsWith("email.")) {
    await db.from("email_events").upsert({
      event_id: id,
      type,
      broadcast_id: data.broadcast_id || null,
      email_id: data.email_id || null,
      to_email: toEmail,
      link: data.click?.link || null,
      created_at: event.created_at || new Date().toISOString(),
    }, { onConflict: "event_id", ignoreDuplicates: true });
    if (toEmail && type === "email.complained") {
      await db.from("email_suppressions").upsert({ email: toEmail, reason: "Marcó como spam", source: "resend" }, { onConflict: "email" });
    }
    if (toEmail && type === "email.bounced" && !/transient|temporary/i.test(String(data.bounce?.type || ""))) {
      await db.from("email_suppressions").upsert({ email: toEmail, reason: "Correo rebotado", source: "resend" }, { onConflict: "email" });
    }
  }
  if (type === "contact.updated" || type === "contact.created") {
    const email = String(data.email || "").trim().toLowerCase();
    if (email && data.unsubscribed === true) {
      await db.from("email_suppressions").upsert({ email, reason: "Se dio de baja", source: "resend" }, { onConflict: "email" });
      await db.from("email_events").upsert({ event_id: id, type: "contact.unsubscribed", to_email: email, created_at: event.created_at || new Date().toISOString() }, { onConflict: "event_id", ignoreDuplicates: true });
    } else if (email && data.unsubscribed === false) {
      await db.from("email_suppressions").delete().eq("email", email).eq("reason", "Se dio de baja");
    }
  }
  return reply(200, "ok");
});
