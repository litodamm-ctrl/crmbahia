// Pasarela WhatsApp ↔ Supabase para el CRM Bahia Investment.
// Mantiene la sesión vinculada por QR, guarda chats y mensajes, y envía lo que el CRM pone en wa_outbox.
import http from 'node:http';
import makeWASocket, {
  fetchLatestBaileysVersion, initAuthCreds, BufferJSON, makeCacheableSignalKeyStore,
  DisconnectReason, downloadMediaMessage, jidNormalizedUser, isJidGroup, isJidBroadcast,
  isJidStatusBroadcast, isLidUser, getContentType, normalizeMessageContent, proto, Browsers
} from 'baileys';
import { createClient } from '@supabase/supabase-js';
import QRCode from 'qrcode';
import pino from 'pino';

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });
const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SERVICE_KEY) {
  logger.error('Faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en las variables de entorno.');
  process.exit(1);
}
const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

let sock = null;
let currentStatus = 'disconnected';
let restartTimer = null;
let stopping = false;
const groupNames = new Map();

async function setSession(fields) {
  if (fields.status) currentStatus = fields.status;
  const { error } = await sb.from('wa_session').upsert({ id: 'main', updated_at: new Date().toISOString(), ...fields });
  if (error) logger.error({ error: error.message }, 'No se pudo actualizar wa_session');
}

// ---- Estado de autenticación de Baileys guardado en Supabase (tabla wa_auth) ----
const toJson = (value) => JSON.parse(JSON.stringify(value, BufferJSON.replacer));
const fromJson = (value) => value == null ? null : JSON.parse(JSON.stringify(value), BufferJSON.reviver);

async function useSupabaseAuthState() {
  const { data: credsRow, error } = await sb.from('wa_auth').select('data').eq('id', 'creds').maybeSingle();
  if (error) throw new Error('No se pudo leer wa_auth: ' + error.message);
  const creds = fromJson(credsRow?.data) || initAuthCreds();
  const keys = {
    async get(type, ids) {
      const wanted = ids.map(id => `${type}-${id}`);
      const { data, error: e } = await sb.from('wa_auth').select('id,data').in('id', wanted);
      if (e) { logger.error({ error: e.message }, 'wa_auth get'); return {}; }
      const out = {};
      for (const row of data || []) {
        const id = row.id.slice(type.length + 1);
        let value = fromJson(row.data);
        if (type === 'app-state-sync-key' && value) value = proto.Message.AppStateSyncKeyData.fromObject(value);
        out[id] = value;
      }
      return out;
    },
    async set(data) {
      const rows = [], removals = [];
      for (const type of Object.keys(data)) {
        for (const id of Object.keys(data[type])) {
          const value = data[type][id];
          const key = `${type}-${id}`;
          if (value) rows.push({ id: key, data: toJson(value), updated_at: new Date().toISOString() });
          else removals.push(key);
        }
      }
      if (rows.length) { const { error: e } = await sb.from('wa_auth').upsert(rows); if (e) logger.error({ error: e.message }, 'wa_auth set'); }
      if (removals.length) await sb.from('wa_auth').delete().in('id', removals);
    }
  };
  return {
    state: { creds, keys },
    saveCreds: async () => { await sb.from('wa_auth').upsert({ id: 'creds', data: toJson(creds), updated_at: new Date().toISOString() }); }
  };
}
async function clearAuth() { await sb.from('wa_auth').delete().neq('id', ''); }

// ---- Normalización de mensajes ----
function canonicalJid(key) {
  let jid = key.remoteJid || '';
  if (isLidUser(jid) && key.remoteJidAlt) jid = key.remoteJidAlt;
  return isJidGroup(jid) ? jid : jidNormalizedUser(jid);
}
function phoneOf(jid) { return /@s\.whatsapp\.net$/.test(jid) ? jid.split('@')[0].split(':')[0].replace(/\D/g, '') : ''; }
const MEDIA_TYPES = { imageMessage: 'image', videoMessage: 'video', audioMessage: 'audio', documentMessage: 'document', documentWithCaptionMessage: 'document', stickerMessage: 'sticker' };
const SKIP_TYPES = new Set(['protocolMessage', 'reactionMessage', 'pollUpdateMessage', 'senderKeyDistributionMessage', 'messageContextInfo', 'keepInChatMessage', 'pinInChatMessage']);

function describe(message) {
  const content = normalizeMessageContent(message);
  const type = getContentType(content);
  if (!type || SKIP_TYPES.has(type)) return null;
  const inner = content?.[type] || {};
  if (type === 'conversation') return { kind: 'text', body: content.conversation || '', media: null };
  if (type === 'extendedTextMessage') return { kind: 'text', body: inner.text || '', media: null };
  if (MEDIA_TYPES[type]) {
    const doc = type === 'documentWithCaptionMessage' ? inner.message?.documentMessage || {} : inner;
    return { kind: MEDIA_TYPES[type], body: doc.caption || inner.caption || doc.fileName || '', media: { mimetype: doc.mimetype || inner.mimetype || '', size: Number(doc.fileLength || inner.fileLength || 0) } };
  }
  if (type === 'locationMessage') return { kind: 'location', body: `Ubicación: https://maps.google.com/?q=${inner.degreesLatitude},${inner.degreesLongitude}`, media: null };
  if (type === 'contactMessage') return { kind: 'contact', body: 'Contacto: ' + (inner.displayName || ''), media: null };
  if (type === 'contactsArrayMessage') return { kind: 'contact', body: 'Contactos compartidos', media: null };
  if (type === 'pollCreationMessage' || type === 'pollCreationMessageV3') return { kind: 'poll', body: 'Encuesta: ' + (inner.name || ''), media: null };
  return { kind: type.replace(/Message$/, ''), body: inner.caption || inner.text || '', media: null };
}
function extFor(mime) {
  const base = String(mime || '').split(';')[0].trim();
  const map = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'application/pdf': 'pdf' };
  return map[base] || (base.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin';
}
function previewOf(kind, body) {
  if (kind === 'text') return body;
  const labels = { image: '📷 Foto', video: '🎬 Video', audio: '🎙 Audio', document: '📄 Documento', sticker: 'Sticker', location: '📍 Ubicación', contact: '👤 Contacto', poll: '📊 Encuesta' };
  return (labels[kind] || kind) + (body ? ' · ' + body : '');
}

async function groupName(jid) {
  if (groupNames.has(jid)) return groupNames.get(jid);
  try { const meta = await sock.groupMetadata(jid); groupNames.set(jid, meta.subject || ''); return meta.subject || ''; }
  catch { groupNames.set(jid, ''); return ''; }
}

async function storeMessage(m, { incrementUnread }) {
  const key = m.key;
  const rawJid = key.remoteJid || '';
  if (!m.message || !rawJid || isJidStatusBroadcast(rawJid) || isJidBroadcast(rawJid) || rawJid.endsWith('@newsletter')) return;
  const described = describe(m.message);
  if (!described) return;
  const chatJid = canonicalJid(key);
  const ts = new Date(Number(m.messageTimestamp || Math.floor(Date.now() / 1000)) * 1000).toISOString();

  let mediaPath = null, mediaMime = null;
  if (described.media && described.media.size <= 30 * 1024 * 1024) {
    try {
      const buffer = await downloadMediaMessage(m, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
      mediaMime = String(described.media.mimetype || 'application/octet-stream').split(';')[0].trim();
      mediaPath = `${chatJid}/${String(key.id).replace(/[^a-zA-Z0-9_-]/g, '')}.${extFor(mediaMime)}`;
      const { error: uploadError } = await sb.storage.from('wa-media').upload(mediaPath, buffer, { contentType: mediaMime, upsert: true });
      if (uploadError) { logger.warn({ error: uploadError.message }, 'No se pudo subir el medio'); mediaPath = null; mediaMime = null; }
    } catch (e) { logger.warn({ error: e.message }, 'No se pudo descargar el medio'); }
  } else if (described.media) {
    described.body = described.body || 'Archivo grande no descargado';
  }

  const row = {
    chat_jid: chatJid, id: String(key.id), from_me: !!key.fromMe,
    sender: key.fromMe ? null : (m.pushName || null),
    body: String(described.body || '').slice(0, 20000), type: described.kind,
    media_path: mediaPath, media_mime: mediaMime,
    status: key.fromMe ? 'sent' : null, ts
  };
  const { error } = await sb.from('wa_messages').upsert(row, { onConflict: 'chat_jid,id', ignoreDuplicates: false });
  if (error) { logger.error({ error: error.message }, 'No se pudo guardar el mensaje'); return; }

  const name = isJidGroup(chatJid) ? await groupName(chatJid) : (!key.fromMe ? (m.pushName || '') : '');
  await sb.rpc('wa_touch_chat', {
    p_jid: chatJid, p_name: name, p_phone: phoneOf(chatJid), p_last_at: ts,
    p_preview: (row.from_me ? 'Tú: ' : '') + previewOf(described.kind, row.body), p_inc: incrementUnread && !key.fromMe
  });
}

// ---- Historial inicial (texto, sin medios) ----
async function storeHistory({ chats, messages }) {
  try {
    for (const m of messages || []) {
      const rawJid = m.key?.remoteJid || '';
      if (!m.message || !rawJid || isJidStatusBroadcast(rawJid) || isJidBroadcast(rawJid) || rawJid.endsWith('@newsletter')) continue;
      const described = describe(m.message);
      if (!described) continue;
      const chatJid = canonicalJid(m.key);
      const ts = new Date(Number(m.messageTimestamp || 0) * 1000).toISOString();
      await sb.from('wa_messages').upsert({
        chat_jid: chatJid, id: String(m.key.id), from_me: !!m.key.fromMe,
        sender: m.key.fromMe ? null : (m.pushName || null),
        body: String(described.body || '').slice(0, 20000), type: described.kind,
        status: m.key.fromMe ? 'sent' : null, ts
      }, { onConflict: 'chat_jid,id', ignoreDuplicates: true });
      await sb.rpc('wa_touch_chat', { p_jid: chatJid, p_name: '', p_phone: phoneOf(chatJid), p_last_at: ts, p_preview: (m.key.fromMe ? 'Tú: ' : '') + previewOf(described.kind, described.body), p_inc: false });
    }
    for (const c of chats || []) {
      if (!c.id || isJidBroadcast(c.id) || isJidStatusBroadcast(c.id) || c.id.endsWith('@newsletter')) continue;
      if (c.name) await sb.from('wa_chats').update({ name: c.name }).eq('jid', isJidGroup(c.id) ? c.id : jidNormalizedUser(c.id));
    }
    logger.info({ messages: (messages || []).length }, 'Historial inicial guardado');
  } catch (e) { logger.error({ error: e.message }, 'Error guardando historial'); }
}

// ---- Bandeja de salida ----
let sendingOutbox = false;
async function processOutbox() {
  if (sendingOutbox || currentStatus !== 'connected' || !sock) return;
  sendingOutbox = true;
  try {
    const { data: pending } = await sb.from('wa_outbox').select('*').eq('status', 'pending').order('created_at').limit(10);
    for (const item of pending || []) {
      const digits = String(item.to_phone || '').replace(/\D/g, '');
      const jid = item.chat_jid || (digits ? digits + '@s.whatsapp.net' : '');
      if (!jid || !item.body) { await sb.from('wa_outbox').update({ status: 'failed', error: 'Destino o texto vacío.' }).eq('id', item.id); continue; }
      // Reclamar el envío antes de enviar, para no duplicar si hay dos pasarelas por error
      const { data: claimed } = await sb.from('wa_outbox').update({ status: 'sending' }).eq('id', item.id).eq('status', 'pending').select('id');
      if (!claimed?.length) continue;
      try {
        const sent = await sock.sendMessage(jid, { text: item.body });
        const messageId = sent?.key?.id || null;
        const ts = new Date().toISOString();
        if (messageId) {
          await sb.from('wa_messages').upsert({ chat_jid: canonicalJid(sent.key), id: messageId, from_me: true, body: item.body, type: 'text', status: 'sent', ts }, { onConflict: 'chat_jid,id', ignoreDuplicates: true });
          await sb.rpc('wa_touch_chat', { p_jid: canonicalJid(sent.key), p_name: '', p_phone: phoneOf(canonicalJid(sent.key)), p_last_at: ts, p_preview: 'Tú: ' + item.body, p_inc: false });
        }
        await sb.from('wa_outbox').update({ status: 'sent', message_id: messageId, sent_at: ts, error: null }).eq('id', item.id);
      } catch (e) {
        logger.error({ error: e.message }, 'Fallo enviando mensaje');
        await sb.from('wa_outbox').update({ status: 'failed', error: String(e.message || 'Error de envío').slice(0, 300) }).eq('id', item.id);
      }
    }
  } finally { sendingOutbox = false; }
}

async function processCommands() {
  const { data: pending } = await sb.from('wa_commands').select('*').eq('status', 'pending').order('created_at').limit(5);
  for (const command of pending || []) {
    await sb.from('wa_commands').update({ status: 'done' }).eq('id', command.id);
    if (command.action === 'logout' && sock) {
      logger.info('Orden de desvinculación recibida');
      try { await sock.logout(); } catch {}
      await clearAuth();
    }
    if (command.action === 'restart' && sock) {
      // Cerrar el socket actual dispara connection.update(close) y el reinicio normal, sin dejar dos sockets vivos.
      try { sock.end(new Error('Reinicio solicitado desde el CRM')); } catch { scheduleRestart(500); }
    }
  }
}

function scheduleRestart(delay = 3000) {
  if (restartTimer || stopping) return;
  restartTimer = setTimeout(() => { restartTimer = null; start().catch(e => { logger.error({ error: e.message }, 'Fallo al reiniciar'); scheduleRestart(10000); }); }, delay);
}

async function start() {
  const { state, saveCreds } = await useSupabaseAuthState();
  let version;
  try { ({ version } = await fetchLatestBaileysVersion()); } catch {}
  sock = makeWASocket({
    version,
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
    logger: logger.child({ module: 'baileys' }, { level: 'warn' }),
    browser: Browsers.ubuntu('Chrome'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      const dataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 560 }).catch(() => null);
      await setSession({ status: 'qr', qr: dataUrl, phone: null, message: 'Escanea el código desde WhatsApp Business → Dispositivos vinculados.' });
      logger.info('Nuevo código QR disponible');
    }
    if (connection === 'open') {
      const phone = phoneOf(jidNormalizedUser(sock.user?.id || ''));
      await setSession({ status: 'connected', qr: null, phone, message: 'WhatsApp conectado.' });
      logger.info({ phone }, 'Conexión abierta');
    }
    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut || statusCode === DisconnectReason.forbidden;
      logger.warn({ statusCode }, 'Conexión cerrada');
      if (loggedOut) {
        await clearAuth();
        await setSession({ status: 'disconnected', qr: null, phone: null, message: 'El número se desvinculó. En unos segundos aparecerá un nuevo código QR.' });
      } else {
        await setSession({ status: 'disconnected', qr: null, message: 'Conexión perdida. Reintentando…' });
      }
      scheduleRestart(loggedOut ? 2000 : 4000);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    for (const m of messages) {
      try { await storeMessage(m, { incrementUnread: type === 'notify' }); }
      catch (e) { logger.error({ error: e.message }, 'Error procesando mensaje'); }
    }
  });

  sock.ev.on('messaging-history.set', storeHistory);

  sock.ev.on('messages.update', async (updates) => {
    for (const { key, update } of updates) {
      const ack = update?.status;
      if (!ack || !key?.id) continue;
      const status = ack >= 4 ? 'read' : ack === 3 ? 'delivered' : ack === 2 ? 'sent' : null;
      if (!status) continue;
      await sb.from('wa_messages').update({ status }).eq('chat_jid', canonicalJid(key)).eq('id', String(key.id));
    }
  });

  sock.ev.on('contacts.update', async (contacts) => {
    for (const c of contacts) {
      if (!c.id || !c.notify) continue;
      const jid = isJidGroup(c.id) ? c.id : jidNormalizedUser(c.id);
      await sb.from('wa_chats').update({ name: c.notify }).eq('jid', jid).is('name', null);
    }
  });
}

// Lazos de trabajo
setInterval(processOutbox, 4000);
setInterval(processCommands, 5000);
setInterval(() => { setSession({ status: currentStatus }); }, 60000);

// Salud para Railway
http.createServer((_, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, status: currentStatus })); }).listen(process.env.PORT || 8080);

process.on('SIGTERM', async () => { stopping = true; await setSession({ status: 'disconnected', message: 'Pasarela apagándose.' }); process.exit(0); });

await setSession({ status: 'disconnected', qr: null, message: 'Pasarela iniciando…' });
start().catch(e => { logger.error({ error: e.message }, 'Fallo al iniciar'); scheduleRestart(8000); });
