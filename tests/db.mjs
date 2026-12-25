// Postgres 17 embebido (PGlite) con las migraciones reales. No toca producción.
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

export const PIN = '024680'; // solo para pruebas
const MIGRATIONS = new URL('../supabase/migrations/', import.meta.url);

/** Aplica las migraciones con prefijo entre `from` y `to` (inclusive). */
export async function migrate(db, from = '001', to = '999') {
  const files = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const id = f.slice(0, 3);
    if (id >= from && id <= to) await db.exec(await readFile(new URL(f, MIGRATIONS), 'utf8'));
  }
}

/** Base nueva con los roles y permisos por defecto de Supabase. */
export async function createDb({ to } = {}) {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec(`
    create schema extensions;
    create role anon; create role authenticated; create role service_role;
    grant usage on schema public, extensions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
  await migrate(db, '001', to);
  await db.query(`update public.admin_cfg set whatsapp = '50400000000',
    pin_hash = extensions.crypt($1, extensions.gen_salt('bf', 4)) where id = 1`, [PIN]);
  return db;
}

/** Deja la rifa como recién creada (200 boletos libres, sin sorteos ni fallos de PIN). */
export const reset = (db) => db.exec(`
  delete from draws; delete from ticket_log; delete from pin_fallos; delete from pin_origenes;
  update tickets set status = 'disponible', nombre = null, telefono = null, cuenta_pago = null, hold_token = null,
         held_until = null, hold_origin = null, reservado_at = null, vendido_at = null;
  update admin_cfg set sales_open = true, aviso = null;`);

/** Marca como vendidos los boletos 1..count con compradores ficticios. */
export const sell = (db, count) => db.query(`
  update tickets set status = 'vendido', nombre = 'Persona ' || n, telefono = (90000000 + n)::text,
         cuenta_pago = 'Efectivo', reservado_at = now(), vendido_at = now() where n <= $1`, [count]);

/** Llama a una función como lo hace PostgREST: rol anon y cabeceras de la petición. */
export async function rpc(db, fn, args = {}, { ip = '203.0.113.10', headers = { 'cf-connecting-ip': ip } } = {}) {
  const keys = Object.keys(args);
  if (![fn, ...keys].every((k) => /^\w+$/.test(k))) return { error: 'nombre inválido', code: '42883' };
  try {
    return await db.transaction(async (tx) => {
      await tx.query(`select set_config('request.headers', $1, true)`, [JSON.stringify(headers)]);
      await tx.exec('set local role anon');
      const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
      return (await tx.query(sql, keys.map((k) => args[k]))).rows[0].r;
    });
  } catch (e) {
    return { error: e.message, code: e.code };
  }
}

export const one = async (db, sql, params) => (await db.query(sql, params)).rows[0];
