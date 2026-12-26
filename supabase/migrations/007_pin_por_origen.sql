-- Bloqueo de PIN por origen (HMAC-SHA256 con sal; la IP nunca se almacena). El PIN actual no cambia.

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

-- ---------- Permisos ----------

revoke execute on function public._origen(), public._auth(text) from public, anon, authenticated;
