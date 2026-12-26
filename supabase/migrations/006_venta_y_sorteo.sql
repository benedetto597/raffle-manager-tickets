-- Cierre de venta, información configurable de la rifa, sorteo único con historial y registro de reversiones.

alter table public.admin_cfg
  add column sales_open boolean not null default true,
  add column prize      text    not null default 'Televisor Hisense Smart TV 32" HD'
                        check (char_length(prize) between 3 and 80),
  add column draw_date  date    not null default '2026-12-22',
  add column aviso      text    check (char_length(aviso) <= 500);

-- Si ya hubo sorteos antes de esta migración, la venta arranca cerrada.
update public.admin_cfg
   set sales_open = false
 where id = 1 and exists (select 1 from public.draws);

alter table public.draws
  add column pool           smallint[],
  add column anulado_at     timestamptz,
  add column anulado_motivo text,
  add constraint draws_anulado_check check ((anulado_at is null) = (anulado_motivo is null)),
  alter column nombre drop not null,
  alter column telefono drop not null;

-- Sin FK a tickets: cambiar la meta puede eliminar boletos libres.
create table public.ticket_log (
  id     bigint generated always as identity primary key,
  n      smallint    not null,
  de     text        not null,
  a      text        not null,
  motivo text,
  at     timestamptz not null default now()
);
alter table public.ticket_log enable row level security;
revoke all on public.ticket_log from public, anon, authenticated;

-- ---------- Ayudantes internos ----------

create function public._venta_abierta()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select sales_open from admin_cfg where id = 1), false)
     and not exists (select 1 from draws);
$$;

create function public._motivo(p text)
returns text language sql immutable set search_path = public as $$
  select case when char_length(v) between 10 and 300 then v end
  from (select btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')) as v) s;
$$;

-- Entero uniforme en [0, p_n) por rechazo sobre 32 bits criptográficos (sin sesgo de módulo).
create function public._azar(p_n int)
returns int language plpgsql security definer set search_path = public, extensions as $$
declare
  v_lim bigint;
  v_val bigint;
begin
  if p_n is null or p_n < 1 then
    raise exception 'rango inválido' using errcode = '22023';
  end if;
  if p_n = 1 then return 0; end if;
  v_lim := (4294967296::bigint / p_n) * p_n;
  loop
    v_val := ('x' || encode(gen_random_bytes(4), 'hex'))::bit(32)::bigint;
    if v_val < v_lim then
      return (v_val % p_n)::int;
    end if;
  end loop;
end $$;

-- ---------- Público ----------

create or replace function public.public_config()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'whatsapp', whatsapp,
    'goal', goal,
    'price', price,
    'total', (select count(*) from tickets),
    'sales_open', _venta_abierta(),
    'prize', prize,
    'draw_date', draw_date,
    'aviso', aviso
  )
  from admin_cfg where id = 1;
$$;

create or replace function public.hold_ticket()
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_n smallint; v_tok uuid := gen_random_uuid(); v_until timestamptz := now() + interval '10 minutes';
begin
  if not _venta_abierta() then
    raise exception 'CERRADA' using errcode = 'P0001';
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
  update tickets set hold_token = v_tok, held_until = v_until where n = v_n;
  return json_build_object('n', v_n, 'token', v_tok, 'expires', v_until);
end $$;

create or replace function public.confirm_ticket(p_token uuid, p_nombre text, p_tel text)
returns smallint language plpgsql security definer set search_path = public as $$
declare v_n smallint; v_nom text := btrim(regexp_replace(coalesce(p_nombre, ''), '\s+', ' ', 'g'));
        v_tel text := regexp_replace(coalesce(p_tel, ''), '[^0-9]', '', 'g');
begin
  if not _venta_abierta() then raise exception 'CERRADA' using errcode = 'P0001'; end if;
  if char_length(v_nom) not between 2 and 80 then raise exception 'NOMBRE' using errcode = 'P0001'; end if;
  if v_tel !~ '^[0-9]{8,15}$' then raise exception 'TELEFONO' using errcode = 'P0001'; end if;
  update tickets
     set status = 'por_verificar', nombre = v_nom, telefono = v_tel, reservado_at = now(),
         hold_token = null, held_until = null
   where hold_token = p_token and held_until > now() and status = 'disponible'
  returning n into v_n;
  if v_n is null then raise exception 'EXPIRADO' using errcode = 'P0001'; end if;
  return v_n;
end $$;

-- ---------- Admin ----------

create or replace function public.admin_list(p_pin text)
returns json language plpgsql security definer set search_path = public as $$
declare a text := _auth(p_pin);
begin
  if a <> 'ok' then return json_build_object('error', a); end if;
  return json_build_object(
    'tickets', (select coalesce(json_agg(json_build_object(
        'n', n, 'status', status, 'nombre', nombre, 'telefono', telefono, 'cuenta_pago', cuenta_pago,
        'reservado_at', reservado_at, 'vendido_at', vendido_at) order by n), '[]'::json) from tickets),
    'draws', (select coalesce(json_agg(json_build_object(
        'id', id, 'n', n, 'nombre', nombre, 'telefono', telefono, 'drawn_at', drawn_at,
        'participantes', cardinality(pool), 'anulado_at', anulado_at, 'anulado_motivo', anulado_motivo
      ) order by id), '[]'::json) from draws));
end $$;

-- Con la venta cerrada pero sin sorteo se permite registrar pagos recibidos antes del cierre.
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
         reservado_at = now(), vendido_at = now(), hold_token = null, held_until = null
   where n = t.n;
  return json_build_object('ok', true, 'n', t.n);
end $$;

-- Revertir un vendido exige motivo y paso previo por 'por_verificar'; tras el sorteo solo se liberan impagos.
drop function public.admin_set_status(text, smallint, text, text);
create function public.admin_set_status(p_pin text, p_n smallint, p_status text, p_cuenta text default null, p_motivo text default null)
returns json language plpgsql security definer set search_path = public as $$
declare a text := _auth(p_pin); v_cur text; v_cta text := _cuenta(p_cuenta); v_mot text := _motivo(p_motivo);
begin
  if a <> 'ok' then return json_build_object('error', a); end if;
  select status into v_cur from tickets where n = p_n for update;
  if v_cur is null then return json_build_object('error', 'boleto'); end if;
  if p_status = 'vendido' and v_cur = 'por_verificar' then
    if exists (select 1 from draws) then return json_build_object('error', 'sorteo_hecho'); end if;
    if v_cta is null or v_cta !~ '^[[:alnum:] .#/-]{4,40}$' then return json_build_object('error', 'CUENTA'); end if;
    update tickets set status = 'vendido', vendido_at = now(), cuenta_pago = v_cta where n = p_n;
  elsif p_status = 'por_verificar' and v_cur = 'vendido' then
    if exists (select 1 from draws) then return json_build_object('error', 'sorteo_hecho'); end if;
    if v_mot is null then return json_build_object('error', 'MOTIVO'); end if;
    update tickets set status = 'por_verificar', vendido_at = null, cuenta_pago = null where n = p_n;
    insert into ticket_log (n, de, a, motivo) values (p_n, 'vendido', 'por_verificar', v_mot);
  elsif p_status = 'disponible' and v_cur = 'por_verificar' then
    if exists (select 1 from draws where n = p_n) then return json_build_object('error', 'ganador'); end if;
    update tickets set status = 'disponible', nombre = null, telefono = null, cuenta_pago = null,
           reservado_at = null, vendido_at = null, hold_token = null, held_until = null where n = p_n;
  else
    return json_build_object('error', 'transicion');
  end if;
  return json_build_object('ok', true);
end $$;

-- Repetir un sorteo anula los vigentes con motivo; nunca deja sorteos activos sin haber vendidos.
drop function public.admin_draw(text);
create function public.admin_draw(p_pin text, p_motivo text default null)
returns json language plpgsql security definer set search_path = public as $$
declare a text := _auth(p_pin); v_pool smallint[]; v_mot text := _motivo(p_motivo); v_win smallint; t tickets; d draws;
begin
  if a <> 'ok' then return json_build_object('error', a); end if;
  select array_agg(n order by n) into v_pool from tickets where status = 'vendido';
  if v_pool is null then return json_build_object('error', 'sin_vendidos'); end if;
  if exists (select 1 from draws) then
    if v_mot is null then return json_build_object('error', 'MOTIVO'); end if;
    update draws set anulado_at = now(), anulado_motivo = v_mot where anulado_at is null;
  end if;
  v_win := v_pool[1 + _azar(cardinality(v_pool))];
  select * into t from tickets where n = v_win;
  insert into draws (n, nombre, telefono, pool) values (t.n, t.nombre, t.telefono, v_pool) returning * into d;
  update admin_cfg set sales_open = false where id = 1;
  return json_build_object('id', d.id, 'n', d.n, 'nombre', d.nombre, 'telefono', d.telefono,
                           'drawn_at', d.drawn_at, 'pool', d.pool);
end $$;

-- Permite resolver sorteos duplicados sin dejar la rifa sin sorteo vigente.
create function public.admin_void_draw(p_pin text, p_id bigint, p_motivo text)
returns json language plpgsql security definer set search_path = public as $$
declare a text := _auth(p_pin); v_mot text := _motivo(p_motivo); v_anulado timestamptz;
begin
  if a <> 'ok' then return json_build_object('error', a); end if;
  if v_mot is null then return json_build_object('error', 'MOTIVO'); end if;
  select anulado_at into v_anulado from draws where id = p_id;
  if not found or v_anulado is not null then return json_build_object('error', 'sorteo'); end if;
  if (select count(*) from draws where anulado_at is null) <= 1 then
    return json_build_object('error', 'sorteo_unico');
  end if;
  update draws set anulado_at = now(), anulado_motivo = v_mot where id = p_id;
  return json_build_object('ok', true);
end $$;

create function public.admin_set_sales(p_pin text, p_open boolean)
returns json language plpgsql security definer set search_path = public as $$
declare a text := _auth(p_pin);
begin
  if a <> 'ok' then return json_build_object('error', a); end if;
  if p_open is null then return json_build_object('error', 'transicion'); end if;
  if p_open and exists (select 1 from draws) then return json_build_object('error', 'sorteo_hecho'); end if;
  update admin_cfg set sales_open = p_open where id = 1;
  return json_build_object('ok', true, 'sales_open', p_open);
end $$;

create function public.admin_set_info(p_pin text, p_prize text, p_draw_date date, p_aviso text)
returns json language plpgsql security definer set search_path = public as $$
declare a text := _auth(p_pin);
        v_prize text := btrim(coalesce(p_prize, ''));
        v_aviso text := nullif(btrim(coalesce(p_aviso, '')), '');
begin
  if a <> 'ok' then return json_build_object('error', a); end if;
  if char_length(v_prize) not between 3 and 80 then return json_build_object('error', 'PREMIO'); end if;
  if p_draw_date is null then return json_build_object('error', 'FECHA'); end if;
  if v_aviso is not null and char_length(v_aviso) > 500 then return json_build_object('error', 'AVISO'); end if;
  update admin_cfg set prize = v_prize, draw_date = p_draw_date, aviso = v_aviso where id = 1;
  return json_build_object('ok', true);
end $$;

-- ---------- Permisos ----------

revoke execute on function
  public._venta_abierta(),
  public._motivo(text),
  public._azar(int),
  public.public_config(),
  public.hold_ticket(),
  public.confirm_ticket(uuid, text, text),
  public.admin_list(text),
  public.admin_add_sale(text, smallint, text, text, text),
  public.admin_set_status(text, smallint, text, text, text),
  public.admin_draw(text, text),
  public.admin_void_draw(text, bigint, text),
  public.admin_set_sales(text, boolean),
  public.admin_set_info(text, text, date, text)
from public, anon, authenticated;

grant execute on function
  public.public_config(),
  public.hold_ticket(),
  public.confirm_ticket(uuid, text, text),
  public.admin_list(text),
  public.admin_add_sale(text, smallint, text, text, text),
  public.admin_set_status(text, smallint, text, text, text),
  public.admin_draw(text, text),
  public.admin_void_draw(text, bigint, text),
  public.admin_set_sales(text, boolean),
  public.admin_set_info(text, text, date, text)
to anon;
