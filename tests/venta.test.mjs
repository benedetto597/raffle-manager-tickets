import { before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { PIN, createDb, one, reset, rpc, sell } from './db.mjs';

let db;
before(async () => { db = await createDb(); });
beforeEach(() => reset(db));

const MOTIVO = 'Se verificó el boleto equivocado';
const ticket = (n) => one(db, 'select * from tickets where n = $1', [n]);
const setStatus = (n, status, extra = {}) => rpc(db, 'admin_set_status', { p_pin: PIN, p_n: n, p_status: status, ...extra });
const buy = async (nombre = 'Persona Prueba', tel = '9999-0000') => {
  const h = await rpc(db, 'hold_ticket');
  return rpc(db, 'confirm_ticket', { p_token: h.token, p_nombre: nombre, p_tel: tel });
};

test('comprar, verificar y ver el boleto vendido en el panel', async () => {
  const n = await buy('  Persona   Prueba ');
  assert.equal((await ticket(n)).status, 'por_verificar');
  assert.equal((await setStatus(n, 'vendido')).error, 'CUENTA');
  assert.deepEqual(await setStatus(n, 'vendido', { p_cuenta: '1234-5678' }), { ok: true });
  const { tickets, draws } = await rpc(db, 'admin_list', { p_pin: PIN });
  const t = tickets.find((x) => x.n === n);
  assert.equal(tickets.length, 200);
  assert.deepEqual([t.status, t.nombre, t.telefono, t.cuenta_pago], ['vendido', 'Persona Prueba', '99990000', '1234-5678']);
  assert.deepEqual(draws, []);
  assert.equal((await rpc(db, 'available_numbers')).length, 199);
});

test('un apartado vencido no se puede confirmar y vuelve a estar libre', async () => {
  const h = await rpc(db, 'hold_ticket');
  await db.query(`update tickets set held_until = now() - interval '1 second' where n = $1`, [h.n]);
  assert.equal((await rpc(db, 'confirm_ticket', { p_token: h.token, p_nombre: 'Persona', p_tel: '99990000' })).error, 'EXPIRADO');
  assert.equal((await rpc(db, 'available_numbers')).length, 200);
});

test('venta cerrada: no aparta ni confirma, pero permite la venta manual y reabrir', async () => {
  const h = await rpc(db, 'hold_ticket');
  assert.deepEqual(await rpc(db, 'admin_set_sales', { p_pin: PIN, p_open: false }), { ok: true, sales_open: false });
  assert.equal((await rpc(db, 'public_config')).sales_open, false);
  assert.equal((await rpc(db, 'hold_ticket')).error, 'CERRADA');
  assert.equal((await rpc(db, 'confirm_ticket', { p_token: h.token, p_nombre: 'Persona', p_tel: '99990000' })).error, 'CERRADA');
  assert.equal((await ticket(h.n)).status, 'disponible');
  const n = h.n === 7 ? 8 : 7;
  const sale = await rpc(db, 'admin_add_sale', { p_pin: PIN, p_n: n, p_nombre: 'Persona', p_tel: '99990000', p_cuenta: 'Efectivo' });
  assert.deepEqual(sale, { ok: true, n });
  assert.equal((await rpc(db, 'admin_set_sales', { p_pin: PIN, p_open: null })).error, 'transicion');
  assert.deepEqual(await rpc(db, 'admin_set_sales', { p_pin: PIN, p_open: true }), { ok: true, sales_open: true });
  assert.equal(typeof (await rpc(db, 'hold_ticket')).n, 'number');
});

test('después del sorteo quedan congelados la venta y los boletos', async () => {
  await sell(db, 10);
  const pendiente = await buy();
  const h = await rpc(db, 'hold_ticket');
  assert.ok((await rpc(db, 'admin_draw', { p_pin: PIN })).n);
  assert.equal((await rpc(db, 'public_config')).sales_open, false);
  assert.equal((await rpc(db, 'hold_ticket')).error, 'CERRADA');
  assert.equal((await rpc(db, 'confirm_ticket', { p_token: h.token, p_nombre: 'Persona', p_tel: '99990000' })).error, 'CERRADA');
  assert.equal((await rpc(db, 'admin_add_sale', { p_pin: PIN, p_n: null, p_nombre: 'Persona', p_tel: '99990000', p_cuenta: 'Efectivo' })).error, 'sorteo_hecho');
  assert.equal((await setStatus(pendiente, 'vendido', { p_cuenta: 'Efectivo' })).error, 'sorteo_hecho');
  assert.equal((await setStatus(1, 'por_verificar', { p_motivo: MOTIVO })).error, 'sorteo_hecho');
  assert.equal((await rpc(db, 'admin_set_sales', { p_pin: PIN, p_open: true })).error, 'sorteo_hecho');
  // Aunque alguien reabra la bandera a mano, la base sigue cerrada.
  await db.exec('update admin_cfg set sales_open = true');
  assert.equal((await rpc(db, 'hold_ticket')).error, 'CERRADA');
  assert.equal((await rpc(db, 'public_config')).sales_open, false);
  // Liberar uno sin pagar sí se permite: no participó.
  assert.deepEqual(await setStatus(pendiente, 'disponible'), { ok: true });
});

test('un vendido solo vuelve a «por verificar» con motivo, y queda registrado', async () => {
  await sell(db, 3);
  for (const p_motivo of [undefined, null, '', 'corto', '          ', 'x'.repeat(301)]) {
    assert.equal((await setStatus(2, 'por_verificar', p_motivo === undefined ? {} : { p_motivo })).error, 'MOTIVO');
  }
  assert.equal((await ticket(2)).status, 'vendido');
  assert.equal((await setStatus(2, 'disponible')).error, 'transicion');
  assert.deepEqual(await setStatus(2, 'por_verificar', { p_motivo: `  ${MOTIVO.replace(' ', '   ')} ` }), { ok: true });
  const t = await ticket(2);
  assert.deepEqual([t.status, t.vendido_at, t.cuenta_pago, t.nombre], ['por_verificar', null, null, 'Persona 2']);
  const { rows } = await db.query('select n, de, a, motivo from ticket_log');
  assert.deepEqual(rows, [{ n: 2, de: 'vendido', a: 'por_verificar', motivo: MOTIVO }]);
  assert.deepEqual(await setStatus(2, 'disponible'), { ok: true });
  assert.equal((await ticket(2)).nombre, null);
});

test('premio, fecha y aviso se configuran desde el panel', async () => {
  const info = (p_prize, p_draw_date, p_aviso) => rpc(db, 'admin_set_info', { p_pin: PIN, p_prize, p_draw_date, p_aviso });
  const cfg = await rpc(db, 'public_config');
  assert.deepEqual([cfg.prize, cfg.draw_date, cfg.aviso, cfg.sales_open], ['Televisor Hisense Smart TV 32" HD', '2026-12-22', null, true]);
  assert.deepEqual([cfg.price, cfg.total, cfg.whatsapp], [100, 200, '50400000000']);
  assert.equal((await info('ab', '2027-01-31', null)).error, 'PREMIO');
  assert.equal((await info('x'.repeat(81), '2027-01-31', null)).error, 'PREMIO');
  assert.equal((await info('Bicicleta', null, null)).error, 'FECHA');
  assert.equal((await info('Bicicleta', '2027-01-31', 'x'.repeat(501))).error, 'AVISO');
  assert.deepEqual(await info(' Bicicleta ', '2027-01-31', ' Aviso de prueba '), { ok: true });
  const c2 = await rpc(db, 'public_config');
  assert.deepEqual([c2.prize, c2.draw_date, c2.aviso], ['Bicicleta', '2027-01-31', 'Aviso de prueba']);
  assert.deepEqual(await info(cfg.prize, cfg.draw_date, '  '), { ok: true });
  assert.equal((await rpc(db, 'public_config')).aviso, null);
});

test('ninguna función del panel actúa con un PIN incorrecto', async () => {
  await sell(db, 3);
  const bad = '999999';
  const calls = [
    ['admin_list', {}], ['admin_draw', { p_motivo: MOTIVO }], ['admin_void_draw', { p_id: 1, p_motivo: MOTIVO }],
    ['admin_set_status', { p_n: 1, p_status: 'por_verificar', p_motivo: MOTIVO }],
    ['admin_add_sale', { p_n: 9, p_nombre: 'Persona', p_tel: '99990000', p_cuenta: 'Efectivo' }],
    ['admin_set_sales', { p_open: false }], ['admin_set_info', { p_prize: 'Otro premio', p_draw_date: '2027-01-01', p_aviso: 'x' }],
    ['admin_set_goal', { p_goal: 10000 }], ['admin_set_whatsapp', { p_whatsapp: '50411111111' }], ['admin_change_pin', { p_new: '111111' }],
  ];
  const estado = () => one(db, `select (select md5(string_agg(t::text, '|' order by n)) from tickets t) t,
    (select count(*)::int from draws) d, (select md5(c::text) from admin_cfg c) c`);
  const antes = await estado();
  for (const [i, [fn, args]] of calls.entries()) {
    assert.deepEqual(await rpc(db, fn, { p_pin: bad, ...args }, { ip: `198.51.100.${i + 1}` }), { error: 'pin' }, fn);
  }
  assert.deepEqual(await estado(), antes);
});

test('anon solo puede ejecutar la API y no lee tablas', async () => {
  const { rows } = await db.query(`
    select p.proname, count(*) over (partition by p.proname)::int firmas,
           has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth
      from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1`);
  assert.deepEqual(rows.filter((r) => r.anon).map((r) => r.proname), [
    'admin_add_sale', 'admin_change_pin', 'admin_draw', 'admin_list', 'admin_set_goal', 'admin_set_info', 'admin_set_sales',
    'admin_set_status', 'admin_set_whatsapp', 'admin_void_draw', 'available_numbers', 'confirm_ticket', 'hold_ticket', 'public_config']);
  assert.deepEqual(rows.filter((r) => r.auth || r.firmas > 1), []);
  const { rows: tablas } = await db.query(`
    select c.relname, c.relrowsecurity rls, r.rol from pg_class c, (values ('anon'), ('authenticated')) r(rol)
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
       and (not c.relrowsecurity or has_table_privilege(r.rol, c.oid, 'select,insert,update,delete,truncate'))`);
  assert.deepEqual(tablas, []);
});
