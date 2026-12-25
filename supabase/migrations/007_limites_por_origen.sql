-- Bloqueo de PIN y límite de apartados por origen (HMAC-SHA256 con sal; la IP nunca se almacena).

alter table public.admin_cfg
  add column origen_sal bytea not null default extensions.gen_random_bytes(16),
  drop column fails,
  drop column locked_until;

create table public.pin_fallos (
  id     bigint generated always as identity primary key,
  origen text        not null,
  at     timestamptz not null default now()
);
create index pin_fallos_origen_at_idx on public.pin_fallos (origen, at);

create table public.pin_origenes (
  origen    text        primary key,
  ultimo_ok timestamptz not null
);

alter table public.pin_fallos   enable row level security;
alter table public.pin_origenes enable row level security;
revoke all on public.pin_fallos, public.pin_origenes from public, anon, authenticated;

alter table public.tickets add column hold_origin text;

-- ---------- Ayudantes internos ----------

-- Identifica el origen con HMAC de la IP (IPv6 agrupado por /64); devuelve nulo si falta o es inválida.
create function public._origen()
returns text language plpgsql stable security definer set search_path = public, extensions as $$
declare
  v_raw  text := nullif(current_setting('request.headers', true), '');
  v_hdrs jsonb;
  v_txt  text;
  v_ip   inet;
  v_norm text;
  v_sal  bytea;
begin
  if v_raw is null then return null; end if;
  begin
    v_hdrs := v_raw::jsonb;
  exception when others then
    return null;
  end;
  v_txt := nullif(btrim(v_hdrs->>'cf-connecting-ip'), '');
  if v_txt is null then
    v_txt := nullif(btrim(split_part(coalesce(v_hdrs->>'x-forwarded-for', ''), ',', 1)), '');
  end if;
  if v_txt is null then return null; end if;
  begin
    v_ip := v_txt::inet;
  exception when invalid_text_representation then
    return null;
  end;
  if family(v_ip) = 6 then
    v_norm := network(set_masklen(v_ip, 64))::text;
  else
    v_norm := host(v_ip);
  end if;
  select origen_sal into v_sal from admin_cfg where id = 1;
  return encode(hmac(convert_to(v_norm, 'utf8'), v_sal, 'sha256'), 'hex');
end $$;

-- Mantiene FOR UPDATE sobre admin_cfg para serializar operaciones del panel.
-- El tope global frena fuerza bruta distribuida sin expulsar orígenes con acceso reciente.
create or replace function public._auth(p_pin text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare
  c      admin_cfg;
  v_orig text;
begin
  select * into c from admin_cfg where id = 1 for update;
  v_orig := coalesce(_origen(), 'desconocido');

  if (select count(*) from pin_fallos where origen = v_orig and at > now() - interval '10 minutes') >= 5 then
    return 'locked';
  end if;
  if (select count(*) from pin_fallos where at > now() - interval '1 hour') >= 50
     and not exists (select 1 from pin_origenes where origen = v_orig and ultimo_ok > now() - interval '30 days') then
    return 'locked';
  end if;

  if c.pin_hash is not null and coalesce(p_pin, '') ~ '^[0-9]{6}$' and crypt(p_pin, c.pin_hash) = c.pin_hash then
    delete from pin_fallos where origen = v_orig;
    insert into pin_origenes (origen, ultimo_ok) values (v_orig, now())
      on conflict (origen) do update set ultimo_ok = excluded.ultimo_ok;
    return 'ok';
  end if;

  insert into pin_fallos (origen) values (v_orig);
  delete from pin_fallos where at < now() - interval '1 day';
  return 'pin';
end $$;

-- ---------- Público y admin con limpieza de hold_origin ----------

create or replace function public.hold_ticket()
returns json language plpgsql security definer set search_path = public, extensions as $$
declare
  v_n     smallint;
  v_tok   uuid        := gen_random_uuid();
  v_until timestamptz := now() + interval '10 minutes';
  v_orig  text;
begin
  if not _venta_abierta() then
    raise exception 'CERRADA' using errcode = 'P0001';
  end if;
  v_orig := _origen();
  -- Sin origen conocido no se aplica el tope por origen, solo el global de 40.
  if v_orig is not null then
    perform pg_advisory_xact_lock(hashtext(v_orig));
    if (select count(*) from tickets
         where hold_origin = v_orig
           and ((status = 'disponible' and held_until > now())
                or (status = 'por_verificar' and reservado_at > now() - interval '24 hours'))) >= 5 then
      raise exception 'LIMITE' using errcode = 'P0001';
    end if;
  end if;
  -- Freno anti-acaparamiento: máximo 40 apartados activos a la vez.
  if (select count(*) from tickets where status = 'disponible' and held_until > now()) >= 40 then
    raise exception 'OCUPADO' using errcode = 'P0001';
  end if;
  select n into v_n from tickets
   where status = 'disponible' and (held_until is null or held_until < now())
   order by random() limit 1
   for update skip locked;
  if v_n is null then raise exception 'AGOTADO' using errcode = 'P0001'; end if;
  update tickets set hold_token = v_tok, held_until = v_until, hold_origin = v_orig where n = v_n;
  return json_build_object('n', v_n, 'token', v_tok, 'expires', v_until);
end $$;

create or replace function public.admin_add_sale(p_pin text, p_n smallint, p_nombre text, p_tel text, p_cuenta text)
returns json language plpgsql security definer set search_path = public as $$
declare a text := _auth(p_pin); t tickets; v_cta text := _cuenta(p_cuenta);
        v_nom text := btrim(regexp_replace(coalesce(p_nombre, ''), '\s+', ' ', 'g'));
        v_tel text := regexp_replace(coalesce(p_tel, ''), '[^0-9]', '', 'g');
begin
  if a <> 'ok' then return json_build_object('error', a); end if;
  if exists (select 1 from draws) then return json_build_object('error', 'sorteo_hecho'); end if;
  if char_length(v_nom) not between 2 and 80 then return json_build_object('error', 'NOMBRE'); end if;
  if v_tel !~ '^[0-9]{8,15}$' then return json_build_object('error', 'TELEFONO'); end if;
  if v_cta is null or v_cta !~ '^[[:alnum:] .#/-]{4,40}$' then return json_build_object('error', 'CUENTA'); end if;

  if p_n is null then
    select * into t from tickets
     where status = 'disponible' and (held_until is null or held_until < now())
     order by random() limit 1 for update skip locked;
    if t.n is null then return json_build_object('error', 'AGOTADO'); end if;
  else
    select * into t from tickets where n = p_n for update;
    if t.n is null then return json_build_object('error', 'boleto'); end if;
    if t.status <> 'disponible' then return json_build_object('error', 'no_disponible', 'n', t.n, 'status', t.status); end if;
    if t.held_until > now() then return json_build_object('error', 'apartado', 'n', t.n); end if;
  end if;

  update tickets
     set status = 'vendido', nombre = v_nom, telefono = v_tel, cuenta_pago = v_cta,
         reservado_at = now(), vendido_at = now(), hold_token = null, held_until = null, hold_origin = null
   where n = t.n;
  return json_build_object('ok', true, 'n', t.n);
end $$;

create or replace function public.admin_set_status(p_pin text, p_n smallint, p_status text, p_cuenta text default null, p_motivo text default null)
returns json language plpgsql security definer set search_path = public as $$
declare a text := _auth(p_pin); v_cur text; v_cta text := _cuenta(p_cuenta); v_mot text := _motivo(p_motivo);
begin
  if a <> 'ok' then return json_build_object('error', a); end if;
  select status into v_cur from tickets where n = p_n for update;
  if v_cur is null then return json_build_object('error', 'boleto'); end if;
  if p_status = 'vendido' and v_cur = 'por_verificar' then
    if exists (select 1 from draws) then return json_build_object('error', 'sorteo_hecho'); end if;
    if v_cta is null or v_cta !~ '^[[:alnum:] .#/-]{4,40}$' then return json_build_object('error', 'CUENTA'); end if;
    update tickets set status = 'vendido', vendido_at = now(), cuenta_pago = v_cta, hold_origin = null where n = p_n;
  elsif p_status = 'por_verificar' and v_cur = 'vendido' then
    if exists (select 1 from draws) then return json_build_object('error', 'sorteo_hecho'); end if;
    if v_mot is null then return json_build_object('error', 'MOTIVO'); end if;
    update tickets set status = 'por_verificar', vendido_at = null, cuenta_pago = null where n = p_n;
    insert into ticket_log (n, de, a, motivo) values (p_n, 'vendido', 'por_verificar', v_mot);
  elsif p_status = 'disponible' and v_cur = 'por_verificar' then
    if exists (select 1 from draws where n = p_n) then return json_build_object('error', 'ganador'); end if;
    update tickets set status = 'disponible', nombre = null, telefono = null, cuenta_pago = null,
           reservado_at = null, vendido_at = null, hold_token = null, held_until = null, hold_origin = null where n = p_n;
  else
    return json_build_object('error', 'transicion');
  end if;
  return json_build_object('ok', true);
end $$;

-- ---------- Permisos ----------

revoke execute on function
  public._origen(),
  public._auth(text),
  public.hold_ticket(),
  public.admin_add_sale(text, smallint, text, text, text),
  public.admin_set_status(text, smallint, text, text, text)
from public, anon, authenticated;

grant execute on function
  public.hold_ticket(),
  public.admin_add_sale(text, smallint, text, text, text),
  public.admin_set_status(text, smallint, text, text, text)
to anon;
