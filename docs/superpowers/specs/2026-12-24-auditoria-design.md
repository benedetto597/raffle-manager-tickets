# Auditoría 24/12/2026 — diseño de los cambios

Contexto: la rifa ya se sorteó (22/12/2026). Hay dos sorteos registrados, 489 boletos vendidos y la venta sigue abierta.
Regla general: toda regla se valida en la base; el panel solo la refleja. Las funciones de panel devuelven `{"error": codigo}`; las públicas lanzan `raise exception 'CODIGO' using errcode = 'P0001'`.

## Base de datos

### `006_venta_y_sorteo.sql`

**Columnas nuevas**
- `admin_cfg.sales_open boolean not null default true`. La migración la deja en `false` si ya existe algún sorteo.
- `admin_cfg.prize text not null default 'Televisor Hisense Smart TV 32" HD'` (3–80 caracteres), `admin_cfg.draw_date date not null default '2026-12-22'`, `admin_cfg.aviso text` (nulo o hasta 500 caracteres).
- `draws.pool smallint[]` (participantes; nulo en sorteos anteriores), `draws.anulado_at timestamptz`, `draws.anulado_motivo text`. Las dos últimas van juntas: ambas nulas o ambas con valor (check).
- `draws.nombre` y `draws.telefono` pasan a aceptar nulo (para poder borrar datos personales).
- Tabla `ticket_log(id bigint identity, n smallint not null, de text not null, a text not null, motivo text, at timestamptz not null default now())`. Sin FK a `tickets` (la meta puede eliminar boletos). RLS activo, sin políticas y sin permisos para `anon`/`authenticated`.

**Ayudantes internos** (sin permiso de ejecución para `public`, `anon` ni `authenticated`)
- `_venta_abierta() returns boolean`: `sales_open` y no existe ningún sorteo.
- `_motivo(p text) returns text`: colapsa espacios; devuelve nulo si no queda entre 10 y 300 caracteres.
- `_azar(p_n int) returns int`: entero uniforme en `[0, p_n)` con `gen_random_bytes(4)` y muestreo por rechazo (sin sesgo de módulo). Nunca `random()`.

**Funciones**

| Función | Cambio |
|---|---|
| `public_config()` | Añade `sales_open` (= `_venta_abierta()`), `prize`, `draw_date`, `aviso` a las claves actuales |
| `hold_ticket()`, `confirm_ticket(...)` | Lanzan `CERRADA` si `_venta_abierta()` es falso, antes de cualquier otra validación |
| `admin_add_sale(...)` | Misma firma. `sorteo_hecho` si existe algún sorteo. Con la venta cerrada pero sin sorteo **sí** permite registrar (pagos recibidos antes del cierre) |
| `admin_set_status(p_pin, p_n, p_status, p_cuenta default null, p_motivo default null)` | `por_verificar→vendido` y `vendido→por_verificar`: `sorteo_hecho` si existe algún sorteo. `vendido→por_verificar`: `MOTIVO` si `_motivo(p_motivo)` es nulo, e inserta en `ticket_log`. `por_verificar→disponible`: igual que hoy. `vendido→disponible` directo: `transicion` |
| `admin_draw(p_pin, p_motivo default null)` | Si no hay vendidos: `sin_vendidos`. Si ya existe algún sorteo y el motivo no es válido: `MOTIVO`. Elige con `_azar` sobre los vendidos ordenados, anula los sorteos no anulados con ese motivo, inserta el nuevo con `pool` y pone `sales_open = false`. Devuelve `id, n, nombre, telefono, drawn_at, pool` |
| `admin_void_draw(p_pin, p_id bigint, p_motivo text)` | Anula un sorteo solo si queda otro sin anular. Errores: `MOTIVO`; `sorteo` si no existe o ya está anulado; `sorteo_unico` si es el único sin anular |
| `admin_set_sales(p_pin, p_open boolean)` | Abre o cierra. Abrir con algún sorteo registrado: `sorteo_hecho`. `p_open` nulo: `transicion`. Devuelve `{"ok": true, "sales_open": …}` |
| `admin_set_info(p_pin, p_prize text, p_draw_date date, p_aviso text)` | Recorta espacios de los extremos. Errores `PREMIO` (3–80), `FECHA` (nula), `AVISO` (más de 500). Aviso vacío se guarda como nulo |
| `admin_list(p_pin)` | `tickets` igual que hoy. Sustituye `draw` por `draws`: todos los sorteos por `id` ascendente con `id, n, nombre, telefono, drawn_at, participantes` (tamaño de `pool` o nulo), `anulado_at, anulado_motivo`; `[]` si no hay |

Invariante: desde esta migración nunca hay más de un sorteo sin anular, salvo los dos anteriores a ella, que Edgar resuelve con `admin_void_draw`.

### `007_limites_por_origen.sql`

- `admin_cfg.origen_sal bytea not null default extensions.gen_random_bytes(16)`. Se eliminan `admin_cfg.fails` y `admin_cfg.locked_until`.
- `_origen() returns text`: lee `current_setting('request.headers', true)` (puede ser nulo o `''`). IP = `cf-connecting-ip`; si falta, el primer valor de `x-forwarded-for`. IPv6 se agrupa por /64. Devuelve `hmac(ip, origen_sal, 'sha256')` en hexadecimal; nulo si no hay IP o no es válida. **La IP nunca se guarda.**
- `pin_fallos(id bigint identity, origen text not null, at timestamptz not null default now())` con índice por `(origen, at)`, y `pin_origenes(origen text primary key, ultimo_ok timestamptz not null)`. RLS activo, sin políticas ni permisos.
- `_auth(p_pin)` conserva firma, valores (`ok|pin|locked`) y el `for update` sobre `admin_cfg` (serializa todas las operaciones del panel). Origen nulo se trata como `'desconocido'`:
  1. `locked` si el origen tiene 5 o más fallos en los últimos 10 minutos.
  2. `locked` si hay 50 o más fallos de cualquier origen en la última hora **y** el origen no tuvo un acceso correcto en los últimos 30 días.
  3. PIN correcto: borra los fallos de ese origen, registra `ultimo_ok` y devuelve `ok`.
  4. PIN incorrecto: registra el fallo, borra los de más de un día y devuelve `pin`.
  Un intento bloqueado no registra fallo.
- `tickets.hold_origin text`. `hold_ticket()` la guarda; se conserva al confirmar y se pone en nulo al vender, liberar o registrar una venta manual.
- `hold_ticket()`: después de `CERRADA` y antes de `OCUPADO`, si el origen no es nulo toma `pg_advisory_xact_lock(hashtext(origen))` y lanza `LIMITE` si ese origen ya tiene 5 boletos en proceso (apartados vigentes + `por_verificar` reservados en las últimas 24 h). Sin origen no aplica este límite, solo el global de 40.

Por qué así: el tope global frena la fuerza bruta repartida entre muchas IP, y el origen conocido evita que ese tope deje fuera a la encargada.

### Permisos
Supabase concede `execute` a `anon` y `authenticated` en cada función nueva de `public`. Toda función nueva o recreada debe revocarse de `public, anon, authenticated` y concederse a `anon` solo si es parte de la API. Al cambiar una firma hay que eliminar la anterior (evita ambigüedad en PostgREST).

## Página y panel

- `js/config.js` pierde `PRIZE` y `DRAW_DATE`; vienen de `public_config`.
- **Pública:** con la venta cerrada no se ofrece obtener número: se muestra una tarjeta «Venta cerrada». Si hay `aviso`, se muestra siempre arriba. El botón de obtener número arranca deshabilitado hasta conocer el estado.
- **Panel:** abrir/cerrar venta; «Datos de la rifa» (premio, fecha, aviso); exportar boletos y sorteos a CSV; motivo obligatorio para revertir un vendido o repetir el sorteo; historial con todos los sorteos y su estado; si hay más de un sorteo sin anular, pide resolverlo y no muestra ganador.
- **CSV:** se genera en el navegador, con BOM UTF-8, CRLF, comillas dobles y protección contra fórmulas (`=`, `+`, `-`, `@`, tabulador o retorno al inicio llevan `'` delante).

## Descartado
- **Captcha:** necesita una función de servidor para validar. La rifa terminó y solo 4 de 489 ventas entraron por la web. Si se reutiliza: Cloudflare Turnstile + Edge Function.
- **Supabase Auth para el panel:** el bloqueo por origen resuelve la falla sin crear cuentas.
- **TypeScript:** solo si se decide reutilizar el proyecto.

## Límite conocido
`cf-connecting-ip` no está documentado por Supabase (sí `x-forwarded-for`). Tras aplicar la 007 hay que comprobar que `_origen()` distingue orígenes. Si ninguna llega, el PIN se comporta como hoy (un solo contador) y el límite por origen no se aplica.
