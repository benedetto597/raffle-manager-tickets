-- Borra nombres, teléfonos y cuentas de pago. NO SE PUEDE DESHACER.
-- Conserva números, estados, fechas y el resultado del sorteo.
-- Antes: 1) exporta boletos y sorteos a CSV, 2) confirma que el premio se entregó.
-- Uso: Supabase → SQL Editor → pegar todo → Run. Se niega si la venta está abierta o si falta resolver el sorteo.
begin;

do $$
begin
  if (select sales_open from public.admin_cfg where id = 1) then
    raise exception 'La venta sigue abierta: ciérrala antes de borrar datos.';
  end if;
  if (select count(*) from public.draws where anulado_at is null) <> 1 then
    raise exception 'Debe quedar exactamente un sorteo vigente antes de borrar datos.';
  end if;
end $$;

update public.tickets
   set nombre = null, telefono = null, cuenta_pago = null, hold_origin = null, hold_token = null, held_until = null;
update public.draws set nombre = null, telefono = null;
delete from public.ticket_log;   -- los motivos son texto libre y pueden incluir nombres
delete from public.pin_fallos;
delete from public.pin_origenes;

commit;
