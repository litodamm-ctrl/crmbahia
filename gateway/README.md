# Pasarela de WhatsApp (Railway)

Servicio Node que mantiene el número vinculado por QR (como WhatsApp Web), guarda los chats en Supabase y envía lo que el CRM deja en `wa_outbox`. El celular sigue funcionando normal.

## Seguridad: sin clave maestra

La pasarela **no usa la clave `service_role`** ni ninguna clave secreta configurada a mano:

1. Al arrancar por primera vez crea un identificador y un token aleatorio y los guarda en `DATA_DIR` (`/data` si existe un disco montado ahí).
2. Se registra en `wa_gateway_devices` como **pendiente** (en la base solo queda el hash del token).
3. Un administrador la autoriza en el CRM: **✆ WhatsApp → Autorizar pasarela**.
4. Desde ahí solo puede usar la función `wa_gw` (sesión, chats, mensajes, bandeja de salida y órdenes) y subir archivos a `wa-media` por la función `wa-gateway-media`. No puede leer ni tocar el resto de la base.

Si se autoriza otra pasarela, la anterior queda revocada. Si una pasarela revocada arranca, crea una identidad nueva y vuelve a pedir autorización.

## Desplegar en Railway

1. Proyecto desde el repo `litodamm-ctrl/crmbahia`, **Root Directory** `/gateway`.
2. Agrega un **Volume** al servicio montado en `/data` (para que la identidad sobreviva a los reinicios; sin disco, cada despliegue pide una autorización nueva).
3. Variables: ninguna obligatoria. `SUPABASE_URL` es opcional (por defecto el proyecto del CRM).
4. Deploy → en el CRM, **✆ WhatsApp → Autorizar pasarela** → **Ver código QR** → escanéalo con WhatsApp Business (Dispositivos vinculados).

## Notas

- Si el servicio se reinicia, la sesión de WhatsApp se recupera sola (queda guardada en Supabase).
- «Desvincular número» desde el CRM cierra la sesión y genera un QR nuevo.
- Railway está conectado al repo por su URL pública: después de cambiar esta carpeta, pulsa **Redeploy** en Railway.
- Conexión tipo WhatsApp Web (no es la API oficial de Meta): úsala para atención a clientes, no para envíos masivos.
