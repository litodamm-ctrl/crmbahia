# Bahia Investment · CRM

CRM para venta de lotes con oportunidades por proyecto y asesora, embudo comercial, ventas por mes y **bandeja de WhatsApp en vivo**: los mensajes del número del negocio llegan al CRM y se responden desde ahí.

## Aplicación

**https://crmbahia.netlify.app** — app estática en Netlify sobre Supabase (base de datos, cuentas y tiempo real).

- **Cuentas**: cada asesora entra con correo y clave (Supabase Auth). El administrador crea cuentas y restablece claves desde el botón **Cuenta**.
- **Datos**: el estado del CRM vive en Supabase (`crm_bi_workspace`, con versión y auditoría en `crm_bi_audit`). Los registros manuales de conversación van en `crm_bi_conversation_entries`.
- **WhatsApp**: la pasarela de `gateway/` (desplegada en Railway) mantiene el número vinculado por QR, guarda chats y mensajes (`wa_chats`, `wa_messages`, medios en el bucket `wa-media`) y envía lo que el CRM pone en `wa_outbox`. No usa la clave maestra: el administrador la autoriza desde la bandeja y solo puede usar la función `wa_gw`. Ver `gateway/README.md`.
- **Asistente IA**: `netlify/functions/agent.mjs` genera borradores para revisión humana (requiere `OPENAI_API_KEY` y `CRM_AGENT_MODEL` en Netlify; sin ellas, la app ofrece borradores guiados).

## Estructura

- `public/` — interfaz (publicada por Netlify).
- `netlify/functions/` — función del asistente IA (`/api/agent`).
- `gateway/` — pasarela de WhatsApp para Railway.
- `worker/`, `drizzle/`, `.openai/`, `scripts/build-worker.cjs` — **versión anterior** alojada en ChatGPT (lotes-gestion-comercial-marru.litodamm.chatgpt.site). Se conserva para exportar los datos históricos; no recibe mejoras.

## Migrar los datos de la versión anterior

En el CRM viejo: filtra un proyecto → **Exportar CRM** (CSV). En el nuevo: **Todos los CRM → Importar CSV de un CRM**, un CSV por proyecto. La hoja original de Google Sheets no cambia.

## Construcción

`npm run verify` valida lo publicado (lo ejecuta Netlify). `npm test` prueba el asistente. La base y las políticas están migradas en el proyecto Supabase "Bahia Padel Project". Ninguna clave secreta vive en el repo ni en Railway.

## Seguridad

- Sin PIN compartido: acceso por cuenta individual con RLS (solo miembros activos leen o escriben).
- La clave publicable de Supabase en `public/supabase-config.js` es pública por diseño; los datos los protege RLS.
- No publiques registros de clientes ni incorpores credenciales secretas al repositorio.
