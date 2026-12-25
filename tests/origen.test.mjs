import { before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { PIN, createDb, one, reset, rpc } from './db.mjs';

let db;
before(async () => { db = await createDb(); });
beforeEach(() => reset(db));

const login = async (pin, opts) => (await rpc(db, 'admin_list', { p_pin: pin }, opts)).error ?? 'ok';
const fail = async (times, opts) => { for (let i = 0; i < times; i++) assert.equal(await login('999999', opts), 'pin'); };
const hold = (opts) => rpc(db, 'hold_ticket', {}, opts);
const A = { ip: '203.0.113.1' }, B = { ip: '203.0.113.2' };

test('cinco fallos bloquean solo a ese origen, 10 minutos', async () => {
  await fail(5, A);
  assert.equal(await login(PIN, A), 'locked');
  assert.equal(await login(PIN, B), 'ok');
  assert.equal((await one(db, 'select count(*)::int c from pin_fallos')).c, 5); // el intento bloqueado no suma
  await db.exec(`update pin_fallos set at = at - interval '10 minutes 1 second'`);
  assert.equal(await login(PIN, A), 'ok');
});

test('un acceso correcto reinicia la cuenta de ese origen', async () => {
  await fail(4, A);
  assert.equal(await login(PIN, A), 'ok');
  await fail(4, A);
  assert.equal(await login(PIN, A), 'ok');
});

test('muchos orígenes a la vez: se frena a los desconocidos, no a la encargada', async () => {
  assert.equal(await login(PIN, A), 'ok');
  for (let i = 0; i < 10; i++) await fail(5, { ip: `198.51.100.${i + 1}` });
  assert.equal(await login(PIN, B), 'locked');
  assert.equal(await login(PIN, A), 'ok');
  await db.exec(`update pin_origenes set ultimo_ok = now() - interval '31 days'`);
  assert.equal(await login(PIN, A), 'locked');
  await db.exec(`update pin_fallos set at = at - interval '61 minutes'`);
  assert.equal(await login(PIN, B), 'ok');
});

test('IPv6 se agrupa por /64 y x-forwarded-for sirve de respaldo', async () => {
  await fail(5, { ip: '2001:db8:1:2::1' });
  assert.equal(await login(PIN, { ip: '2001:db8:1:2:aaaa::9' }), 'locked');
  assert.equal(await login(PIN, { ip: '2001:db8:1:3::1' }), 'ok');
  await fail(5, { headers: { 'x-forwarded-for': '192.0.2.7, 10.0.0.1' } });
  assert.equal(await login(PIN, { headers: { 'x-forwarded-for': '192.0.2.7' } }), 'locked');
  assert.equal(await login(PIN, { headers: { 'x-forwarded-for': '192.0.2.8, 10.0.0.1' } }), 'ok');
});

test('sin IP o con una inválida hay un contador común', async () => {
  await fail(3, { headers: {} });
  await fail(2, { headers: { 'cf-connecting-ip': 'no-es-una-ip' } });
  assert.equal(await login(PIN, { headers: {} }), 'locked');
  assert.equal(await login(PIN, A), 'ok');
});

test('apartar no tiene tope por origen, solo el global de 40', async () => {
  for (let i = 0; i < 40; i++) assert.equal(typeof (await hold(A)).n, 'number');
  assert.equal((await hold(A)).error, 'OCUPADO');
});

test('la IP nunca se guarda en claro', async () => {
  await fail(1, A);
  await login(PIN, A);
  await fail(1, A);
  const { rows } = await db.query(`select origen v from pin_fallos union all select origen from pin_origenes`);
  assert.equal(rows.length, 2);
  for (const { v } of rows) assert.match(v, /^[0-9a-f]{64}$/);
  assert.equal(new Set(rows.map((r) => r.v)).size, 1);
});
