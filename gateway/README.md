# Pasarela de WhatsApp (Railway)

Servicio Node que mantiene el número vinculado por QR (como WhatsApp Web), guarda los chats en Supabase y envía lo que el CRM deja en `wa_outbox`. El celular sigue funcionando normal.

## Desplegar en Railway (una sola vez)

1. Entra a [railway.app](https://railway.app) e inicia sesión con GitHub.
2. **New Project → Deploy from GitHub repo** → elige `litodamm-ctrl/crmbahia`.
3. En el servicio: **Settings → Root Directory** → escribe `gateway`.
4. En **Variables**, agrega:
   - `SUPABASE_URL` = `https://tvdppgtvqzbahsmjuaej.supabase.co`
   - `SUPABASE_SERVICE_ROLE_KEY` = la clave **service_role** (Supabase → Project Settings → API keys → `service_role`). Es secreta: solo va aquí, nunca en el repo ni en el navegador.
5. Deploy. En 1–2 minutos el CRM (crmbahia.netlify.app → bandeja ✆ WhatsApp) mostrará el botón **Ver código QR**.
6. En el celular del negocio: WhatsApp Business → Dispositivos vinculados → Vincular un dispositivo → escanea.

## Notas

- Si el servicio se reinicia, la sesión se recupera sola (queda guardada en Supabase); no hay que escanear de nuevo.
- «Desvincular número» desde el CRM cierra la sesión y genera un QR nuevo.
- Conexión tipo WhatsApp Web (no es la API oficial de Meta): úsala para atención a clientes, no para envíos masivos, para cuidar el número.
