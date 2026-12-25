import { before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PIN, createDb, migrate, one, reset, rpc, sell } from './db.mjs';

const MOTIVO = 'La ruleta se giró por error la primera vez';
const PURGE = await readFile(new URL('../supabase/ops/borrar_datos_personales.sql', import.meta.url), 'utf8');

let db;
before(async () => { db = await createDb(); });
beforeEach(() => reset(db));

const draw = (p_motivo, on = db) => rpc(on, 'admin_draw', p_motivo === undefined ? { p_pin: PIN } : { p_pin: PIN, p_motivo });
const voidDraw = (p_id, p_motivo = MOTIVO, on = db) => rpc(on, 'admin_void_draw', { p_pin: PIN, p_id, p_motivo });
const draws = async (on = db) => (await rpc(on, 'admin_list', { p_pin: PIN })).draws;

test('sin boletos vendidos no hay sorteo', async () => {
  assert.equal((await draw()).error, 'sin_vendidos');
  assert.deepEqual(await draws(), []);
  assert.equal((await rpc(db, 'public_config')).sales_open, true);
});

test('el sorteo elige entre los vendidos, guarda participantes y cierra la venta', async () => {
  await sell(db, 25);
  await db.exec(`update tickets set status = 'por_verificar', cuenta_pago = null, vendido_at = null where n = 25`);
  const d = await draw();
  const pool = Array.from({ length: 24 }, (_, i) => i + 1);
  assert.deepEqual(d.pool, pool);
  assert.ok(pool.includes(d.n));
  assert.deepEqual([d.nombre, d.telefono], [`Persona ${d.n}`, String(90000000 + d.n)]);
  assert.deepEqual((await one(db, 'select pool from draws')).pool, pool);
  assert.equal((await one(db, 'select sales_open from admin_cfg')).sales_open, false);
  const [h] = await draws();
  assert.deepEqual([h.id, h.n, h.participantes, h.anulado_at, h.anulado_motivo], [d.id, d.n, 24, null, null]);
});

test('repetir exige motivo; sin él no cambia nada', async () => {
  await sell(db, 25);
  const d = await draw();
  for (const m of [undefined, null, '', 'corto', ' '.repeat(20), 'x'.repeat(301)]) assert.equal((await draw(m)).error, 'MOTIVO');
  const h = await draws();
  assert.deepEqual(h.map((x) => [x.id, x.anulado_at]), [[d.id, null]]);
});

test('repetir con motivo anula el anterior y conserva el historial', async () => {
  await sell(db, 25);
  const a = await draw();
  const b = await draw(`  ${MOTIVO}  `);
  const h = await draws();
  assert.deepEqual(h.map((x) => x.id), [a.id, b.id]);
  assert.ok(h[0].anulado_at);
  assert.equal(h[0].anulado_motivo, MOTIVO);
  assert.equal(h[1].anulado_at, null);
  assert.equal((await voidDraw(b.id)).error, 'sorteo_unico');
  assert.equal((await voidDraw(a.id)).error, 'sorteo');
  assert.equal((await voidDraw(999999)).error, 'sorteo');
});

test('_azar cubre todo el rango y el sorteo no usa random()', async () => {
  const { rows } = await db.query('select _azar(5) v, count(*)::int c from generate_series(1, 5000) group by 1 order by 1');
  assert.deepEqual(rows.map((r) => r.v), [0, 1, 2, 3, 4]);
  for (const r of rows) assert.ok(r.c > 800 && r.c < 1200, `${r.v}: ${r.c}`); // ±7 desviaciones estándar
  assert.equal((await one(db, 'select _azar(1) v')).v, 0);
  const { rows: src } = await db.query(`select proname, prosrc from pg_proc where proname in ('admin_draw', '_azar') order by 1`);
  assert.equal(src.length, 2);
  for (const f of src) assert.doesNotMatch(f.prosrc, /\brandom\s*\(/, f.proname);
});

test('migrar con dos sorteos previos: cierra la venta, no decide cuál vale y permite resolverlo', async () => {
  const old = await createDb({ to: '005' });
  await sell(old, 60);
  await old.exec(`insert into draws (n, nombre, telefono) values (35, 'Persona 35', '90000035'), (53, 'Persona 53', '90000053')`);
  const suma = () => one(old, `select md5(string_agg(concat_ws(',', n, status, nombre, telefono, cuenta_pago, reservado_at, vendido_at), '|' order by n)) m from tickets`);
  const antes = await suma();
  await migrate(old, '006');
  assert.deepEqual(await suma(), antes);
  assert.equal((await rpc(old, 'public_config')).sales_open, false);
  assert.equal((await rpc(old, 'hold_ticket')).error, 'CERRADA');
  const h = await draws(old);
  assert.deepEqual(h.map((d) => [d.n, d.nombre, d.participantes, d.anulado_at]), [[35, 'Persona 35', null, null], [53, 'Persona 53', null, null]]);

  await assert.rejects(old.exec(PURGE), /sorteo/i);
  await old.exec('rollback');
  assert.equal((await one(old, 'select count(nombre)::int c from tickets')).c, 60);

  assert.equal((await voidDraw(h[0].id, 'corto', old)).error, 'MOTIVO');
  assert.deepEqual(await voidDraw(h[0].id, MOTIVO, old), { ok: true });
  assert.equal((await voidDraw(h[1].id, MOTIVO, old)).error, 'sorteo_unico');
  assert.deepEqual((await draws(old)).map((d) => d.anulado_motivo), [MOTIVO, null]);

  // Borrado de datos personales: conserva números, estados y resultado.
  await old.exec(PURGE);
  const r = await one(old, `select (select count(*)::int from tickets where status = 'vendido') vendidos,
    (select count(*)::int from tickets where coalesce(nombre, telefono, cuenta_pago, hold_origin) is not null) datos,
    (select count(*)::int from draws where coalesce(nombre, telefono) is not null) datos_sorteo,
    (select array_agg(n order by id) from draws) sorteos`);
  assert.deepEqual(r, { vendidos: 60, datos: 0, datos_sorteo: 0, sorteos: [35, 53] });
  assert.equal((await rpc(old, 'admin_list', { p_pin: PIN })).tickets.length, 200);
});

test('el borrado de datos se niega con la venta abierta', async () => {
  await sell(db, 5);
  await assert.rejects(db.exec(PURGE), /abierta/i);
  await db.exec('rollback');
  assert.equal((await one(db, 'select count(nombre)::int c from tickets')).c, 5);
});
