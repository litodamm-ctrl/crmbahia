-- Agente IA: respuestas nocturnas automáticas por WhatsApp y reporte diario.
-- Cada trabajo lleva un código aleatorio (nonce) que solo conocen la base y la función de Netlify que lo procesa;
-- con él se lee el contexto de ESE trabajo y se entrega su resultado. No hay claves compartidas.

create table if not exists wa_agent_jobs (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'night' check (kind in ('night','report')),
  chat_jid text,
  nonce text not null default encode(gen_random_bytes(24),'hex'),
  status text not null default 'pending' check (status in ('pending','running','done','skipped','failed')),
  run_after timestamptz not null default now(),
  last_message_id text,
  reply text,
  note text,
  error text,
  handoff boolean not null default false,
  lead_uid text,
  outbox_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists wa_agent_jobs_pending on wa_agent_jobs (status, run_after);
create index if not exists wa_agent_jobs_chat on wa_agent_jobs (chat_jid, created_at desc);
alter table wa_agent_jobs enable row level security;
drop policy if exists wa_agent_jobs_read on wa_agent_jobs;
create policy wa_agent_jobs_read on wa_agent_jobs for select to authenticated using (crm_is_member());
revoke all on wa_agent_jobs from anon;
grant select on wa_agent_jobs (id, kind, chat_jid, status, run_after, reply, note, error, handoff, lead_uid, created_at, updated_at, finished_at) to authenticated;

-- Configuración del agente guardada en el CRM
create or replace function wa_agent_config() returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(payload->'salesAgent','{}'::jsonb) from crm_bi_workspace where id = 'main'
$$;

-- ¿Es horario nocturno ahora? (hora de Colombia)
create or replace function wa_agent_in_window(cfg jsonb) returns boolean language plpgsql stable as $$
declare t time := (now() at time zone 'America/Bogota')::time; s time; e time;
begin
  if coalesce((cfg->>'enabled')::boolean, false) is not true then return false; end if;
  s := coalesce(nullif(cfg->>'start',''),'19:00')::time;
  e := coalesce(nullif(cfg->>'end',''),'07:00')::time;
  if s <= e then return t >= s and t < e; end if;
  return t >= s or t < e;
end $$;

-- Mensaje entrante → programa (o pospone) la respuesta del agente para ese chat
create or replace function wa_agent_on_message() returns trigger language plpgsql security definer set search_path = public as $$
declare cfg jsonb; wait_s int;
begin
  if new.from_me or new.chat_jid like '%@g.us' or new.chat_jid like 'status@%' or new.chat_jid like '%@broadcast' or new.chat_jid like '%@newsletter' then
    return new;
  end if;
  if new.ts < now() - interval '10 minutes' then return new; end if; -- historial importado: no se responde
  cfg := wa_agent_config()->'night';
  if not wa_agent_in_window(cfg) then return new; end if;
  wait_s := least(greatest(coalesce((cfg->>'wait')::int, 45), 0), 300);
  update wa_agent_jobs set run_after = now() + make_interval(secs => wait_s), last_message_id = new.id, updated_at = now()
    where kind = 'night' and chat_jid = new.chat_jid and status = 'pending';
  if not found then
    insert into wa_agent_jobs (kind, chat_jid, run_after, last_message_id) values ('night', new.chat_jid, now() + make_interval(secs => wait_s), new.id);
  end if;
  return new;
end $$;
drop trigger if exists wa_agent_on_message on wa_messages;
create trigger wa_agent_on_message after insert on wa_messages for each row execute function wa_agent_on_message();

-- Reporte diario: crea el trabajo a la hora configurada (una vez por día)
create or replace function wa_agent_report_tick() returns void language plpgsql security definer set search_path = public as $$
declare cfg jsonb := wa_agent_config()->'report'; local_now timestamp := now() at time zone 'America/Bogota'; at_time time;
begin
  if coalesce((cfg->>'enabled')::boolean,false) is not true or coalesce(cfg->>'to','') = '' then return; end if;
  at_time := coalesce(nullif(cfg->>'time',''),'18:00')::time;
  if local_now::time < at_time or local_now::time > at_time + interval '20 minutes' then return; end if;
  if exists (select 1 from wa_agent_jobs where kind = 'report' and (created_at at time zone 'America/Bogota')::date = local_now::date) then return; end if;
  insert into wa_agent_jobs (kind) values ('report');
end $$;

-- Despacha los trabajos vencidos a Netlify
create or replace function wa_agent_dispatch() returns int language plpgsql security definer set search_path = public as $$
declare j record; n int := 0;
begin
  perform wa_agent_report_tick();
  update wa_agent_jobs set status = 'failed', error = coalesce(error,'El agente no respondió a tiempo.'), updated_at = now(), finished_at = now()
    where status = 'running' and updated_at < now() - interval '4 minutes';
  for j in select id, nonce, kind from wa_agent_jobs where status = 'pending' and run_after <= now() order by run_after limit 6 for update skip locked loop
    update wa_agent_jobs set status = 'running', updated_at = now() where id = j.id;
    perform net.http_post(
      url := case when j.kind = 'report' then 'https://crmbahia.netlify.app/api/agent-report' else 'https://crmbahia.netlify.app/api/agent-night' end,
      body := jsonb_build_object('job', j.id, 'nonce', j.nonce),
      headers := '{"Content-Type":"application/json"}'::jsonb,
      timeout_milliseconds := 55000);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Contexto de un trabajo nocturno (solo con su nonce)
create or replace function wa_agent_job_context(p_job uuid, p_nonce text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare j wa_agent_jobs; agent jsonb; ch wa_chats; tail text; lead jsonb; msgs jsonb; mem int; replies int; last_in timestamptz; last_out timestamptz;
begin
  select * into j from wa_agent_jobs where id = p_job and nonce = p_nonce and status = 'running' and kind = 'night' and created_at > now() - interval '1 day';
  if not found then return jsonb_build_object('error','job'); end if;
  agent := wa_agent_config();
  mem := least(greatest(coalesce((agent->>'memory')::int, 60), 10), 100);
  select * into ch from wa_chats where jid = j.chat_jid;
  tail := right(regexp_replace(coalesce(nullif(ch.phone,''), split_part(j.chat_jid,'@',1)), '\D', '', 'g'), 10);
  select l into lead from crm_bi_workspace w, jsonb_array_elements(w.payload->'leads') l
    where w.id = 'main' and l->>'duplicateOf' is null
      and ((ch.lead_uid is not null and l->>'uid' = ch.lead_uid) or (length(tail) >= 8 and right(regexp_replace(coalesce(l->>'phone',''), '\D', '', 'g'), 10) = tail))
    order by (l->>'uid' = coalesce(ch.lead_uid,'')) desc limit 1;
  select jsonb_agg(jsonb_build_object('from_me', m.from_me, 'type', m.type, 'body', left(coalesce(m.body,''), 2000), 'ts', m.ts) order by m.ts) into msgs
    from (select * from wa_messages where chat_jid = j.chat_jid order by ts desc limit mem) m;
  select max(ts) filter (where not from_me), max(ts) filter (where from_me) into last_in, last_out from wa_messages where chat_jid = j.chat_jid;
  select count(*) into replies from wa_agent_jobs where kind = 'night' and chat_jid = j.chat_jid and status = 'done' and created_at > now() - interval '14 hours';
  return jsonb_build_object(
    'agent', (agent - 'resources') || jsonb_build_object('resources', (select coalesce(jsonb_agg(r - 'data'), '[]'::jsonb) from jsonb_array_elements(coalesce(agent->'resources','[]'::jsonb)) r)),
    'inWindow', wa_agent_in_window(agent->'night'),
    'chat', jsonb_build_object('jid', j.chat_jid, 'name', ch.name, 'phone', coalesce(nullif(ch.phone,''), split_part(j.chat_jid,'@',1))),
    'lead', lead - 'raw',
    'messages', coalesce(msgs, '[]'::jsonb),
    'answered', last_out is not null and last_in is not null and last_out > last_in,
    'repliesTonight', replies,
    'now', to_char(now() at time zone 'America/Bogota', 'YYYY-MM-DD HH24:MI'));
end $$;

-- Actualiza (o crea) la ficha del cliente con lo que capturó el agente
create or replace function wa_agent_apply_lead(p_chat text, p_lead jsonb, p_job uuid) returns text language plpgsql security definer set search_path = public as $$
declare w crm_bi_workspace; ch wa_chats; tail text; idx int; cur jsonb; upd jsonb := '{}'::jsonb; k text; v text;
  today text := to_char(now() at time zone 'America/Bogota', 'DD/MM/YYYY'); uid text; phone text; proj text; note text;
begin
  if p_lead is null or jsonb_typeof(p_lead) <> 'object' then return null; end if;
  select * into w from crm_bi_workspace where id = 'main' for update;
  select * into ch from wa_chats where jid = p_chat;
  phone := regexp_replace(coalesce(nullif(ch.phone,''), split_part(p_chat,'@',1)), '\D', '', 'g');
  tail := right(phone, 10);
  select e.ord - 1, e.l into idx, cur from jsonb_array_elements(w.payload->'leads') with ordinality e(l, ord)
    where e.l->>'duplicateOf' is null and ((ch.lead_uid is not null and e.l->>'uid' = ch.lead_uid) or (length(tail) >= 8 and right(regexp_replace(coalesce(e.l->>'phone',''), '\D', '', 'g'), 10) = tail))
    order by (e.l->>'uid' = coalesce(ch.lead_uid,'')) desc limit 1;
  proj := coalesce(p_lead->>'project','');
  proj := case when proj ~* 'veran' then 'Veranorte' when proj ~* '(grand|bar[uú])' then 'Grand Bay Barú' when proj ~* 'altorena' then 'Altorena' when proj ~* 'rosa' then 'Rosa Boreal' when proj ~* 'santillana' then 'Santillana del Mar' else '' end;
  note := left(coalesce(p_lead->>'summary',''), 600);
  if idx is null then
    uid := 'whatsapp|' || phone;
    cur := jsonb_build_object('uid', uid, 'id', 'WA-' || phone, 'sourceId', 'whatsapp', 'sourceRecordKey', phone,
      'name', coalesce(nullif(p_lead->>'name',''), nullif(ch.name,''), '+' || phone), 'phone', phone,
      'email', coalesce(p_lead->>'email',''), 'city', coalesce(p_lead->>'city',''), 'project', proj,
      'purpose', coalesce(p_lead->>'purpose',''), 'budget', coalesce(p_lead->>'budget',''), 'visit', coalesce(p_lead->>'visit',''),
      'stage', 'Nuevo', 'owner', '', 'qualification', '', 'summary', note,
      'action', coalesce(nullif(p_lead->>'next_action',''), 'Contactar: llegó por WhatsApp y lo atendió el agente nocturno'),
      'due', to_char(now() at time zone 'America/Bogota', 'YYYY-MM-DD'), 'last', today, 'notes', '',
      'history', jsonb_build_array(jsonb_build_object('date', today, 'text', 'Agente IA (noche): ' || coalesce(nullif(note,''), 'primer contacto por WhatsApp'))),
      'importedAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
    update crm_bi_workspace set payload = jsonb_set(payload, '{leads}', (payload->'leads') || jsonb_build_array(cur)), revision = revision + 1, updated_at = now() where id = 'main';
    update wa_chats set lead_uid = uid where jid = p_chat;
  else
    uid := cur->>'uid';
    -- Solo completa datos vacíos; el resumen, la próxima acción y la visita propuesta sí se actualizan
    foreach k in array array['name','email','city','purpose','budget'] loop
      v := nullif(trim(coalesce(p_lead->>k,'')), '');
      if v is not null and coalesce(trim(cur->>k),'') = '' then upd := upd || jsonb_build_object(k, left(v, 300)); end if;
    end loop;
    if proj <> '' and coalesce(cur->>'project','') = '' then upd := upd || jsonb_build_object('project', proj); end if;
    v := nullif(trim(coalesce(p_lead->>'visit','')), '');
    if v is not null then upd := upd || jsonb_build_object('visit', left(v, 120), 'visitStatus', 'Propuesta por el agente (confirmar)'); end if;
    v := nullif(trim(coalesce(p_lead->>'next_action','')), '');
    if v is not null then upd := upd || jsonb_build_object('action', left(v, 300), 'due', to_char(now() at time zone 'America/Bogota', 'YYYY-MM-DD')); end if;
    if note <> '' then
      upd := upd || jsonb_build_object('summary', left(coalesce(nullif(cur->>'summary','') || ' · ', '') || '[' || today || ' agente noche] ' || note, 3000),
        'history', coalesce(cur->'history','[]'::jsonb) || jsonb_build_array(jsonb_build_object('date', today, 'text', 'Agente IA (noche): ' || note)));
    end if;
    upd := upd || jsonb_build_object('last', today);
    update crm_bi_workspace set payload = jsonb_set(payload, array['leads', idx::text], cur || upd), revision = revision + 1, updated_at = now() where id = 'main';
    if ch.jid is not null and ch.lead_uid is null then update wa_chats set lead_uid = uid where jid = p_chat; end if;
  end if;
  insert into crm_bi_audit (request_id, revision, actor, created_at, summary)
    select 'agent-' || p_job::text, revision, 'Agente IA (noche)', now(), left('Ficha actualizada por el agente nocturno: ' || coalesce(cur->>'name', uid), 300) from crm_bi_workspace where id = 'main'
    on conflict do nothing;
  return uid;
end $$;

-- Entrega el resultado de un trabajo nocturno (solo con su nonce)
create or replace function wa_agent_job_finish(p_job uuid, p_nonce text, p_status text, p_reply text default null, p_lead jsonb default null, p_handoff boolean default false, p_note text default null, p_error text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare j wa_agent_jobs; agent jsonb; ob uuid; uid text; last_in timestamptz; last_out timestamptz; st text := p_status; nt text := p_note;
begin
  select * into j from wa_agent_jobs where id = p_job and nonce = p_nonce and status = 'running' and kind = 'night' for update;
  if not found then return jsonb_build_object('error','job'); end if;
  if st not in ('done','skipped','failed') then st := 'failed'; end if;
  agent := wa_agent_config();
  if st = 'done' and coalesce(trim(p_reply),'') <> '' then
    select max(ts) filter (where not from_me), max(ts) filter (where from_me) into last_in, last_out from wa_messages where chat_jid = j.chat_jid;
    if last_out is not null and last_in is not null and last_out > last_in then
      st := 'skipped'; nt := 'Una persona del equipo ya respondió.';
    elsif not wa_agent_in_window(agent->'night') then
      st := 'skipped'; nt := 'Terminó el horario nocturno antes de responder.';
    else
      insert into wa_outbox (chat_jid, body, created_by) values (j.chat_jid, left(p_reply, 4000), 'Agente IA · ' || coalesce(agent->>'name','Agente') || ' (noche)') returning id into ob;
    end if;
  elsif st = 'done' then
    st := 'skipped';
  end if;
  if coalesce((agent->'night'->>'updateCrm')::boolean, true) and p_lead is not null and st <> 'failed' then
    begin
      uid := wa_agent_apply_lead(j.chat_jid, p_lead, j.id);
    exception when others then
      nt := coalesce(nt || ' · ', '') || 'No se pudo actualizar la ficha: ' || left(sqlerrm, 200);
    end;
  end if;
  update wa_agent_jobs set status = st, reply = case when ob is not null then left(p_reply, 4000) else null end, outbox_id = ob, handoff = coalesce(p_handoff,false),
    note = left(nt, 500), error = left(p_error, 500), lead_uid = coalesce(uid, lead_uid), updated_at = now(), finished_at = now()
    where id = j.id;
  return jsonb_build_object('status', st, 'outbox', ob, 'lead', uid);
end $$;

-- Datos del reporte diario (solo con el nonce del trabajo)
create or replace function wa_agent_report_context(p_job uuid, p_nonce text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare j wa_agent_jobs; agent jsonb; leads jsonb; today date := (now() at time zone 'America/Bogota')::date; since timestamptz := now() - interval '24 hours';
begin
  select * into j from wa_agent_jobs where id = p_job and nonce = p_nonce and status = 'running' and kind = 'report';
  if not found then return jsonb_build_object('error','job'); end if;
  agent := wa_agent_config();
  select jsonb_agg(jsonb_build_object('uid', l->>'uid', 'name', l->>'name', 'project', l->>'project', 'stage', l->>'stage', 'owner', l->>'owner',
      'due', l->>'due', 'action', l->>'action', 'visit', l->>'visit', 'visitStatus', l->>'visitStatus', 'last', l->>'last', 'importedAt', l->>'importedAt', 'qualification', l->>'qualification'))
    into leads from crm_bi_workspace w, jsonb_array_elements(w.payload->'leads') l where w.id = 'main' and l->>'duplicateOf' is null;
  return jsonb_build_object(
    'agent', jsonb_build_object('name', agent->>'name', 'businessName', agent->>'businessName', 'report', agent->'report', 'model', agent->>'model'),
    'today', to_char(today, 'YYYY-MM-DD'),
    'leads', coalesce(leads, '[]'::jsonb),
    'whatsapp', jsonb_build_object(
      'incoming24h', (select count(*) from wa_messages where not from_me and ts > since and chat_jid not like '%@g.us'),
      'outgoing24h', (select count(*) from wa_messages where from_me and ts > since and chat_jid not like '%@g.us'),
      'chats24h', (select count(distinct chat_jid) from wa_messages where ts > since and chat_jid not like '%@g.us'),
      'unanswered', (select count(*) from wa_chats c where coalesce(c.unread,0) > 0 and c.jid not like '%@g.us')),
    'night', (select jsonb_build_object('done', count(*) filter (where status='done'), 'skipped', count(*) filter (where status='skipped'), 'failed', count(*) filter (where status='failed'), 'handoff', count(*) filter (where handoff))
              from wa_agent_jobs where kind = 'night' and created_at > since));
end $$;

create or replace function wa_agent_report_finish(p_job uuid, p_nonce text, p_status text, p_note text default null, p_error text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  update wa_agent_jobs set status = case when p_status in ('done','skipped','failed') then p_status else 'failed' end, note = left(p_note, 500), error = left(p_error, 500), updated_at = now(), finished_at = now()
    where id = p_job and nonce = p_nonce and status = 'running' and kind = 'report';
  return jsonb_build_object('ok', found);
end $$;

revoke all on function wa_agent_config() from public, anon, authenticated;
revoke all on function wa_agent_apply_lead(text, jsonb, uuid) from public, anon, authenticated;
revoke all on function wa_agent_dispatch() from public, anon, authenticated;
revoke all on function wa_agent_report_tick() from public, anon, authenticated;
grant execute on function wa_agent_job_context(uuid, text) to anon, authenticated;
grant execute on function wa_agent_job_finish(uuid, text, text, text, jsonb, boolean, text, text) to anon, authenticated;
grant execute on function wa_agent_report_context(uuid, text) to anon, authenticated;
grant execute on function wa_agent_report_finish(uuid, text, text, text, text) to anon, authenticated;

-- Cada 30 segundos
select cron.unschedule(jobid) from cron.job where jobname = 'wa-agent-dispatch';
select cron.schedule('wa-agent-dispatch', '30 seconds', 'select wa_agent_dispatch()');
