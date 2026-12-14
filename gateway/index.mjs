// Pasarela WhatsApp ↔ Supabase para el CRM Bahia Investment.
// Mantiene la sesión vinculada por QR, guarda chats y mensajes, y envía lo que el CRM pone en wa_outbox.
//
// Seguridad: la pasarela NO usa la clave maestra de Supabase. Al arrancar por primera vez crea un
// identificador y un token aleatorio (guardados en DATA_DIR), se registra como "pendiente" y espera a que
// un administrador la autorice desde el CRM. Después solo puede usar la función wa_gw (chats, mensajes,
// sesión, bandeja de salida) y subir archivos a wa-media por la función wa-gateway-media.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import makeWASocket, {
  fetchLatestBaileysVersion, initAuthCreds, BufferJSON, makeCacheableSignalKeyStore,
  DisconnectReason, downloadMediaMessage, jidNormalizedUser, isJidGroup, isJidBroadcast,
  isJidStatusBroadcast, isLidUser, getContentType, normalizeMessageContent, proto, Browsers
} from 'baileys';
import QRCode from 'qrcode';
import pino from 'pino';

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });
// Valores públicos del proyecto (la clave publishable es pública por diseño; RLS y wa_gw protegen los datos).
const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://tvdppgtvqzbahsmjuaej.supabase.co').replace(/\/+$/, '');
const PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_JkUcc0h9BUz2YvJ06g25EQ_D1zjXX2P';
const DATA_DIR = process.env.DATA_DIR || (fs.existsSync('/data') ? '/data' : process.cwd());
const DEVICE_FILE = path.join(DATA_DIR, 'gateway-device.json');

let currentStatus = 'starting';
let device = null;

// Salud para Railway (arranca primero para que el servicio se vea vivo mientras espera autorización)
http.createServer((_, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, status: currentStatus, device: device?.id || null }));
}).listen(process.env.PORT || 8080);

// ---- Identidad de la pasarela y autorización ----
function loadOrCreateDevice() {
  try {
    const saved = JSON.parse(fs.readFileSync(DEVICE_FILE, 'utf8'));
    if (/^[0-9a-f-]{36}$/i.test(saved.id) && /^[0-9a-f]{64}$/.test(saved.token)) return saved;
  } catch {}
  const fresh = { id: crypto.randomUUID(), token: crypto.randomBytes(32).toString('hex'), created_at: new Date().toISOString() };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DEVICE_FILE, JSON.stringify(fresh), { mode: 0o600 });
  logger.info({ device: fresh.id, dir: DATA_DIR }, 'Nueva identidad de pasarela creada');
  return fresh;
}
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

async function rest(pathname, body, extraHeaders = {}) {
  const response = await fetch(SUPABASE_URL + pathname, {
    method: 'POST',
    headers: { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000)
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: response.ok, status: response.status, data };
}

async function register() {
  const label = `Railway ${process.env.RAILWAY_PROJECT_NAME || ''} ${process.env.RAILWAY_SERVICE_NAME || ''} · ${process.env.RAILWAY_SERVICE_ID || os.hostname()}`.replace(/\s+/g, ' ').trim().slice(0, 200);
  const r = await rest('/rest/v1/wa_gateway_devices', { id: device.id, token_hash: sha256(device.token), label }, { Prefer: 'return=minimal' });
  if (r.ok || r.status === 409) return true;
  logger.error({ status: r.status, error: r.data }, 'No se pudo registrar la pasarela');
  return false;
}
async function deviceStatus() {
  const r = await rest('/rest/v1/rpc/wa_gw_status', { p_device: device.id, p_token: device.token });
  return r.ok ? r.data : 'error';
}
async function waitForApproval() {
  device = loadOrCreateDevice();
  let registered = false, lastLog = 0;
  for (;;) {
    const status = await deviceStatus().catch(() => 'error');
    if (status === 'approved') { logger.info({ device: device.id }, 'Pasarela autorizada'); return; }
    if (status === 'revoked') {
      logger.warn('Esta pasarela fue revocada; se crea una identidad nueva que deberá autorizarse.');
      try { fs.unlinkSync(DEVICE_FILE); } catch {}
      device = loadOrCreateDevice(); registered = false;
      continue;
    }
    if (status === 'unknown' && !registered) registered = await register().catch(() => false);
    currentStatus = 'awaiting_approval';
    if (Date.now() - lastLog > 60000) {
      lastLog = Date.now();
      logger.info({ device: device.id }, 'Esperando autorización: abre el CRM → ✆ WhatsApp → «Autorizar pasarela».');
    }
    await new Promise((r) => setTimeout(r, 10000));
  }
}

// Única puerta a la base: máximo 6 llamadas simultáneas y reintentos ante fallos de red.
let gwActive = 0;
const gwWaiting = [];
async function gwSlot() {
  if (gwActive < 6) { gwActive++; return; }
  await new Promise((resolve) => gwWaiting.push(resolve));
  gwActive++;
}
function gwRelease() { gwActive--; const next = gwWaiting.shift(); if (next) next(); }
async function restRetry(pathname, body, extraHeaders) {
  const delays = [300, 1000, 2500, 5000];
  for (let attempt = 0; ; attempt++) {
    await gwSlot();
    try { return await rest(pathname, body, extraHeaders); }
    catch (e) {
      if (attempt >= delays.length) throw e;
      await new Promise((r) => setTimeout(r, delays[attempt]));
    } finally { gwRelease(); }
  }
}
async function gw(op, args = {}) {
  const r = await restRetry('/rest/v1/rpc/wa_gw', { p_device: device.id, p_token: device.token, p_op: op, p_args: args });
  if (!r.ok) {
    const message = typeof r.data === 'object' && r.data ? r.data.message || JSON.stringify(r.data) : String(r.data);
    if (/GATEWAY_UNAUTHORIZED/.test(message)) {
      logger.error('La autorización de la pasarela fue retirada. Reiniciando para pedirla de nuevo.');
      process.exit(1);
    }
    throw new Error(`wa_gw ${op}: ${message}`);
  }
  return r.data;
}
async function uploadMedia(mediaPath, buffer, mime) {
  const response = await fetch(`${SUPABASE_URL}/functions/v1/wa-gateway-media`, {
    method: 'POST',
    headers: { apikey: PUBLISHABLE_KEY, 'Content-Type': mime, 'x-device-id': device.id, 'x-device-token': device.token, 'x-media-path': mediaPath },
    body: buffer,
    signal: AbortSignal.timeout(60000)
  });
  if (!response.ok) throw new Error('Subida de archivo rechazada: ' + response.status);
}

let sock = null;
let restartTimer = null;
let stopping = false;
const groupNames = new Map();

async function setSession(fields) {
  if (fields.status) currentStatus = fields.status;
  try { await gw('session_set', fields); }
  catch (e) { logger.error({ error: e.message }, 'No se pudo actualizar el estado'); }
}

// ---- Estado de autenticación de Baileys ----
// Se carga completo en memoria al arrancar (las lecturas no tocan la red: WhatsApp pide cientos de claves a la vez
// al sincronizar) y los cambios se guardan en Supabase por lotes, con reintentos.
const toJson = (value) => JSON.parse(JSON.stringify(value, BufferJSON.replacer));
const fromJson = (value) => value == null ? null : JSON.parse(JSON.stringify(value), BufferJSON.reviver);
const authCache = new Map();          // id -> JSON (formato BufferJSON)
const authPending = new Map();        // id -> JSON | null (null = borrar)
let authLoaded = false, authFlushing = null, authFlushTimer = null;

async function loadAllAuth() {
  authCache.clear();
  let after = '', total = 0;
  for (;;) {
    const page = await gw('auth_page', { after, limit: 500 });
    for (const row of page || []) authCache.set(row.id, row.data);
    total += (page || []).length;
    if (!page || page.length < 500) break;
    after = page[page.length - 1].id;
  }
  authLoaded = true;
  logger.info({ keys: total }, 'Claves de WhatsApp cargadas en memoria');
}
function authWrite(id, json) {
  if (json == null) authCache.delete(id); else authCache.set(id, json);
  authPending.set(id, json);
  if (!authFlushTimer) authFlushTimer = setTimeout(() => { authFlushTimer = null; flushAuth(); }, 300);
}
async function flushAuth() {
  if (authFlushing) return authFlushing;
  authFlushing = (async () => {
    let failures = 0;
    while (authPending.size) {
      const batch = [...authPending.entries()].slice(0, 200);
      const rows = batch.filter(([, v]) => v != null).map(([id, data]) => ({ id, data }));
      const remove = batch.filter(([, v]) => v == null).map(([id]) => id);
      try {
        await gw('auth_set', { rows, remove });
        for (const [id, v] of batch) if (authPending.get(id) === v) authPending.delete(id);
        failures = 0;
      } catch (e) {
        failures++;
        logger.error({ error: e.message, pending: authPending.size }, 'No se pudieron guardar claves; reintentando');
        await new Promise((r) => setTimeout(r, Math.min(30000, 1000 * 2 ** failures)));
      }
    }
  })().finally(() => { authFlushing = null; });
  return authFlushing;
}

async function useSupabaseAuthState() {
  if (!authLoaded) await loadAllAuth();
  const creds = fromJson(authCache.get('creds')) || initAuthCreds();
  const keys = {
    async get(type, ids) {
      const out = {};
      for (const id of ids) {
        const raw = authCache.get(`${type}-${id}`);
        if (raw === undefined) continue;
        let value = fromJson(raw);
        if (type === 'app-state-sync-key' && value) value = proto.Message.AppStateSyncKeyData.fromObject(value);
        out[id] = value;
      }
      return out;
    },
    async set(data) {
      for (const type of Object.keys(data)) {
        for (const id of Object.keys(data[type])) {
          const value = data[type][id];
          authWrite(`${type}-${id}`, value ? toJson(value) : null);
        }
      }
    }
  };
  return {
    state: { creds, keys },
    saveCreds: async () => { authWrite('creds', toJson(creds)); await flushAuth(); }
  };
}
async function clearAuth() {
  authPending.clear();
  authCache.clear();
  await gw('auth_clear').catch(e => logger.error({ error: e.message }, 'auth_clear'));
}

// ---- Normalización de mensajes ----
function canonicalJid(key) {
  let jid = key.remoteJid || '';
  if (isLidUser(jid) && key.remoteJidAlt) jid = key.remoteJidAlt;
  return isJidGroup(jid) ? jid : jidNormalizedUser(jid);
}
// Prefiere siempre el número de teléfono: WhatsApp a veces identifica al contacto con un ID interno (LID).
async function resolveJid(jidOrKey) {
  let jid = typeof jidOrKey === 'string' ? jidOrKey : canonicalJid(jidOrKey);
  if (isLidUser(jid)) {
    try {
      const pn = await sock?.signalRepository?.lidMapping?.getPNForLID(jid);
      if (pn) jid = jidNormalizedUser(pn);
    } catch {}
  }
  return isJidGroup(jid) ? jid : jidNormalizedUser(jid);
}
function phoneOf(jid) { return /@s\.whatsapp\.net$/.test(jid) ? jid.split('@')[0].split(':')[0].replace(/\D/g, '') : ''; }
const MEDIA_TYPES = { imageMessage: 'image', videoMessage: 'video', audioMessage: 'audio', documentMessage: 'document', documentWithCaptionMessage: 'document', stickerMessage: 'sticker' };
const SKIP_TYPES = new Set(['protocolMessage', 'reactionMessage', 'pollUpdateMessage', 'senderKeyDistributionMessage', 'messageContextInfo', 'keepInChatMessage', 'pinInChatMessage']);
const ignoredJid = (jid) => !jid || isJidStatusBroadcast(jid) || isJidBroadcast(jid) || jid.endsWith('@newsletter');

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
  return map[base] || (base.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8) || 'bin';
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
const touchChat = (jid, name, ts, preview, inc) => gw('chat_touch', { jid, name: name || '', phone: phoneOf(jid), last_at: ts, preview, inc: !!inc });

async function storeMessage(m, { incrementUnread }) {
  const key = m.key;
  if (!m.message || ignoredJid(key.remoteJid || '')) return;
  const described = describe(m.message);
  if (!described) return;
  const chatJid = await resolveJid(key);
  const ts = new Date(Number(m.messageTimestamp || Math.floor(Date.now() / 1000)) * 1000).toISOString();

  let mediaPath = null, mediaMime = null;
  if (described.media && described.media.size <= 30 * 1024 * 1024) {
    try {
      const buffer = await downloadMediaMessage(m, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
      mediaMime = String(described.media.mimetype || 'application/octet-stream').split(';')[0].trim();
      const candidate = `${chatJid}/${String(key.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128)}.${extFor(mediaMime)}`;
      await uploadMedia(candidate, buffer, mediaMime);
      mediaPath = candidate;
    } catch (e) { logger.warn({ error: e.message }, 'No se pudo guardar el archivo'); mediaMime = null; }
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
  await gw('msg_upsert', { row, ignore: false });
  const name = isJidGroup(chatJid) ? await groupName(chatJid) : (!key.fromMe ? (m.pushName || '') : '');
  await touchChat(chatJid, name, ts, (row.from_me ? 'Tú: ' : '') + previewOf(described.kind, row.body), incrementUnread && !key.fromMe);
}

// ---- Historial inicial (texto, sin archivos) ----
async function storeHistory({ chats, messages, contacts, syncType, progress }) {
  let saved = 0;
  logger.info({ syncType, progress, chats: (chats || []).length, messages: (messages || []).length, contacts: (contacts || []).length }, 'Historial recibido');
  try {
    for (const m of messages || []) {
      if (!m.message || ignoredJid(m.key?.remoteJid || '')) continue;
      const described = describe(m.message);
      if (!described) continue;
      const chatJid = await resolveJid(m.key);
      const ts = new Date(Number(m.messageTimestamp || 0) * 1000).toISOString();
      await gw('msg_upsert', { ignore: true, row: {
        chat_jid: chatJid, id: String(m.key.id), from_me: !!m.key.fromMe,
        sender: m.key.fromMe ? null : (m.pushName || null),
        body: String(described.body || '').slice(0, 20000), type: described.kind,
        status: m.key.fromMe ? 'sent' : null, ts
      } });
      await touchChat(chatJid, '', ts, (m.key.fromMe ? 'Tú: ' : '') + previewOf(described.kind, described.body), false);
      saved++;
    }
    for (const c of chats || []) {
      if (!c.id || ignoredJid(c.id) || !c.name) continue;
      await gw('chat_name', { jid: await resolveJid(c.id), name: c.name });
    }
    logger.info({ messages: saved }, 'Historial inicial guardado');
  } catch (e) { logger.error({ error: e.message }, 'Error guardando historial'); }
}

// ---- Bandeja de salida ----
let sendingOutbox = false;
async function processOutbox() {
  if (sendingOutbox || currentStatus !== 'connected' || !sock) return;
  sendingOutbox = true;
  try {
    const pending = await gw('outbox_pending', { limit: 10 });
    for (const item of pending || []) {
      const digits = String(item.to_phone || '').replace(/\D/g, '');
      const jid = item.chat_jid || (digits ? digits + '@s.whatsapp.net' : '');
      if (!jid || !item.body) { await gw('outbox_done', { id: item.id, status: 'failed', error: 'Destino o texto vacío.' }); continue; }
      // Reclamar el envío antes de enviar, para no duplicar
      if (!(await gw('outbox_claim', { id: item.id }))) continue;
      try {
        const sent = await sock.sendMessage(jid, { text: item.body });
        const messageId = sent?.key?.id || null;
        const ts = new Date().toISOString();
        if (messageId) {
          const chatJid = await resolveJid(sent.key);
          await gw('msg_upsert', { ignore: true, row: { chat_jid: chatJid, id: messageId, from_me: true, body: item.body, type: 'text', status: 'sent', ts } });
          await touchChat(chatJid, '', ts, 'Tú: ' + item.body, false);
        }
        await gw('outbox_done', { id: item.id, status: 'sent', message_id: messageId });
      } catch (e) {
        logger.error({ error: e.message }, 'Fallo enviando mensaje');
        await gw('outbox_done', { id: item.id, status: 'failed', error: String(e.message || 'Error de envío').slice(0, 300) });
      }
    }
  } catch (e) { logger.error({ error: e.message }, 'Bandeja de salida'); }
  finally { sendingOutbox = false; }
}

async function processCommands() {
  let commands = [];
  try { commands = await gw('commands_take'); } catch (e) { logger.error({ error: e.message }, 'Órdenes'); return; }
  for (const command of commands || []) {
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
    const undecrypted = messages.filter(m => !m.message && m.messageStubType).length;
    if (undecrypted) logger.warn({ undecrypted, type }, 'Mensajes que WhatsApp entregó sin poder descifrar (se pedirá reenvío)');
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
      await gw('msg_status', { chat_jid: await resolveJid(key), id: String(key.id), status }).catch(() => {});
    }
  });

  const nameContacts = async (contacts) => {
    for (const c of contacts || []) {
      const name = c.name || c.notify || c.verifiedName;
      if (!c.id || !name || ignoredJid(c.id)) continue;
      const jid = await resolveJid(c.id);
      await gw('chat_name', { jid, name, only_if_null: !c.name }).catch(() => {});
      if (c.phoneNumber && isLidUser(c.id)) await gw('chat_name', { jid: jidNormalizedUser(c.phoneNumber), name, only_if_null: !c.name }).catch(() => {});
    }
  };
  sock.ev.on('contacts.upsert', nameContacts);
  sock.ev.on('contacts.update', async (contacts) => {
    for (const c of contacts) {
      if (!c.id || !c.notify || ignoredJid(c.id)) continue;
      await gw('chat_name', { jid: isJidGroup(c.id) ? c.id : jidNormalizedUser(c.id), name: c.notify, only_if_null: true }).catch(() => {});
    }
  });
}

process.on('SIGTERM', async () => {
  stopping = true;
  await Promise.race([flushAuth(), new Promise((r) => setTimeout(r, 8000))]).catch(() => {});
  if (device && currentStatus !== 'awaiting_approval') await setSession({ status: 'disconnected', message: 'Pasarela reiniciándose…' });
  process.exit(0);
});

await waitForApproval();
await setSession({ status: 'disconnected', qr: null, message: 'Pasarela iniciando…' });
setInterval(processOutbox, 4000);
setInterval(processCommands, 5000);
setInterval(() => { setSession({ status: currentStatus }); }, 60000);
start().catch(e => { logger.error({ error: e.message }, 'Fallo al iniciar'); scheduleRestart(8000); });
