'use strict';
// Conexión pública del CRM Bahia Investment (la clave publishable es pública por diseño; RLS protege los datos).
window.SUPABASE_URL='https://tvdppgtvqzbahsmjuaej.supabase.co';
window.SUPABASE_KEY='sb_publishable_JkUcc0h9BUz2YvJ06g25EQ_D1zjXX2P';
window.sb=window.supabase.createClient(window.SUPABASE_URL,window.SUPABASE_KEY,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}});
