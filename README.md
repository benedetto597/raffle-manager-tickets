# Rifa Solidaria — Charity Raffle Manager

![JavaScript](https://img.shields.io/badge/JavaScript-Vanilla%20ES%20Modules-f7df1e)
![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20RPC-3ecf8e)
![Vercel](https://img.shields.io/badge/Vercel-Static%20Deploy-black)
[![Live Demo](https://img.shields.io/badge/live%20demo-vercel.app-b0186b)](https://raffle-manager-tickets.vercel.app)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

A live web application for selling charity raffle tickets to fund cancer medical treatment. Buyers receive a randomly assigned available number under a 10-minute atomic hold and confirm via WhatsApp, while the organizer verifies payments and runs the draw from a PIN-protected admin panel. Built with zero-build vanilla HTML/CSS/JS that talks to Supabase Postgres exclusively through 14 `SECURITY DEFINER` RPC functions over RLS-locked tables.

**🔗 Live demo:** https://raffle-manager-tickets.vercel.app

![Public raffle view](docs/assets/screenshot.png)

## Overview

Running a community charity raffle over WhatsApp typically breaks down under spreadsheets and manual coordination: two buyers claim the same number, unpaid reservations block available tickets, and tracking bank transfers becomes error-prone.

Rifa Solidaria automates ticket assignment, payment verification, and the final draw with a lightweight static frontend and a hardened Postgres backend:

- **Configurable fundraising goal:** starts at **L 20,000** ÷ L 100 = 200 tickets and can be adjusted live from the admin panel (up to 5,000 tickets).
- **Campaign details:** Prize — Hisense Smart TV 32" HD · Draw date — 22/12/2026.
- **User manual:** 📘 [Manual de usuario (PDF, in Spanish)](docs/manual/Manual-de-usuario.pdf).

## Features

**Public buyer view**
- Animated random number roll over currently available tickets (respecting `prefers-reduced-motion`) that settles on the server-assigned number.
- 10-minute atomic ticket hold with a live countdown timer while the buyer enters their full name and phone number.
- On confirmation, opens a pre-filled `wa.me` WhatsApp message to the organizer containing the ticket number, buyer name, phone number, amount, and a request for payment receipt instructions.
- Live remaining-tickets progress bar and a button to purchase another ticket.
- When sales are closed, the page shows a *Venta cerrada* card instead of the buy button. An optional public notice can be displayed at the top.

**Admin panel** (*Admin* button + 6-digit PIN)
- **Tickets:** full ticket table with status filter chips (*Available*, *Pending verification*, *Sold*) and live search by ticket number, name, phone number, or payment account. Actions include verify payment, release, revert to pending (requires a reason, logged in `ticket_log`), and manual sale, plus a direct WhatsApp link for each buyer. All tickets can be exported to **CSV**.
- **Payment verification:** opens a modal requiring the **originating payment account number** before marking a ticket as *Sold*; the recorded account remains visible in the ticket list.
- **Dashboard:** KPI cards (sold, pending verification, available, total reserved), fundraising goal progress bar, tickets-per-day bar chart (highlighting the top sales day), and latest reservations feed.
- **Draw:** HTML5 `<canvas>` raffle wheel populated only with verified sold tickets. The winner is selected server-side with a cryptographic random source and recorded in `draws` together with the list of participating numbers. Drawing closes sales and freezes sold tickets. Repeating the draw requires a written reason, which voids the previous result; the full history stays visible and exportable to CSV; a 1080×1080 winner card (with masked phone number) can be downloaded as **PNG** or **JPEG**.
- **Manual sales:** records tickets paid outside the web flow (chosen number or random available number) directly as *Sold*, requiring an originating payment account (or `"Efectivo"` for cash); also accessible from the *Sell* button on any available ticket.
- **Sales switch:** closes or reopens online sales. Enforced in the database, not just in the UI. Manual sales remain possible until the draw.
- **Raffle details:** prize, draw date, and public notice are edited from the panel.
- **Configurable goal:** recalculates total tickets (`goal ÷ price`) and updates all UI text, adding new tickets or trimming trailing free tickets without affecting reserved, sold, or winning numbers.
- Change the 6-digit admin PIN, update the organizer's destination WhatsApp number, refresh data, and sign out.

## Architecture

```mermaid
flowchart LR
    Browser["Browser<br/>Vanilla HTML / CSS / ES Modules<br/>(no build step)"]
    API["Supabase REST RPC<br/>POST /rest/v1/rpc/...<br/>(publishable key)"]
    subgraph DB["Supabase Postgres"]
        PubRPC["Public RPCs (4)<br/>SECURITY DEFINER"]
        AdmRPC["Admin RPCs (10)<br/>SECURITY DEFINER + _auth(pin)"]
        Tables[("Tables: tickets, draws, admin_cfg,<br/>ticket_log, pin_fallos, pin_origenes<br/>RLS enabled, no policies<br/>(no direct access)")]
        PubRPC --> Tables
        AdmRPC --> Tables
    end
    Browser -->|"fetch POST + apikey"| API
    API --> PubRPC
    API --> AdmRPC
```

| RPC | Access | Description |
|---|---|---|
| `available_numbers()` | Public | Returns available ticket numbers (no personal data) |
| `hold_ticket()` | Public | Reserves a random available number for 10 min (`FOR UPDATE SKIP LOCKED`); rejected when sales are closed or the origin already has 5 tickets in progress |
| `confirm_ticket(p_token, p_nombre, p_tel)` | Public | Transitions a held ticket to *pending verification* (`por_verificar`); rejected when sales are closed |
| `public_config()` | Public | Returns destination WhatsApp, goal, ticket price, total tickets, sales status, prize, draw date, and public notice |
| `admin_list(p_pin)` | PIN | Full ticket list (including payment account) plus the full draw history |
| `admin_set_status(p_pin, p_n, p_status, p_cuenta, p_motivo)` | PIN | Valid state transitions; moving to *sold* (`vendido`) requires `p_cuenta`, and reverting a sold ticket requires `p_motivo`. Both are blocked after the draw |
| `admin_draw(p_pin, p_motivo)` | PIN | Draws a random winner among verified sold tickets, stores the participants, and closes sales. Repeating it requires `p_motivo` and voids the previous draw |
| `admin_void_draw(p_pin, p_id, p_motivo)` | PIN | Voids a draw only if another valid one remains |
| `admin_set_sales(p_pin, p_open)` | PIN | Opens or closes online sales; cannot reopen after a draw |
| `admin_set_info(p_pin, p_prize, p_draw_date, p_aviso)` | PIN | Updates prize, draw date, and public notice |
| `admin_change_pin(p_pin, p_new)` | PIN | Updates the 6-digit admin PIN |
| `admin_add_sale(p_pin, p_n, p_nombre, p_tel, p_cuenta)` | PIN | Registers a manual sale directly as *sold* (`p_n` null = random; `p_cuenta` required); blocked after the draw |
| `admin_set_goal(p_pin, p_goal)` | PIN | Updates the fundraising goal (multiple of price, max 5,000 tickets); appends or removes trailing free tickets |
| `admin_set_whatsapp(p_pin, p_whatsapp)` | PIN | Updates the organizer's destination WhatsApp number |

## Security

- **No direct table access:** RLS is enabled on every table with no policies, and table grants are revoked from `anon` and `authenticated`. The publishable/`anon` key can only invoke the 14 RPC functions listed above; internal helpers (names starting with `_`) are revoked.
- **PIN authentication:** stored as a **bcrypt** hash (`pgcrypto`, cost 10). **5 failed attempts within 10 minutes** lock only the origin that made them. If there are 50 failures in an hour across all origins, unknown origins are locked too, while origins with a successful login in the last 30 days keep access. The PIN is never committed to the repository.
- **No stored IP addresses:** an origin is an HMAC-SHA256 of the client IP (IPv6 grouped by /64) with a secret per-database salt.
- **Verifiable draw:** the winner index comes from `pgcrypto` random bytes with rejection sampling (no modulo bias), and each draw keeps its participant list.
- **Atomic assignment:** `hold_ticket()` and random manual sales use `FOR UPDATE SKIP LOCKED`, so concurrent buyers cannot receive duplicate numbers. `admin_set_goal()` locks `tickets` in `SHARE ROW EXCLUSIVE` mode while resizing.
- **Anti-hoarding limits:** at most **5 tickets in progress per origin** (active holds plus tickets pending verification from the last 24 hours) and **40 active simultaneous holds** overall; expired holds automatically return to the available pool.
- **Server-side validation:** enforces buyer name (2–80 characters), phone number (8–15 digits), and originating payment account (4–40 characters: letters, digits, spaces, `-`, `.`, `#`, `/`).
- **Frontend hardening:** never writes user data with `innerHTML` (uses `textContent` only), strict CSP without `'unsafe-inline'`, HSTS (`max-age=63072000; includeSubDomains`), `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, and `frame-ancestors 'none'` (see [`vercel.json`](vercel.json)).

> The Supabase publishable key in `js/config.js` is public by design; real access control is enforced by Postgres RLS and the `SECURITY DEFINER` RPC functions.

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Vanilla HTML5, CSS3, JavaScript (ES modules, HTML5 Canvas, native `<dialog>`) |
| API layer | Supabase PostgREST RPC (`SECURITY DEFINER` PL/pgSQL and SQL functions) |
| Database & Auth | PostgreSQL (Supabase), Row Level Security (RLS), `pgcrypto` (bcrypt) |
| Hosting & Headers | Vercel static hosting (no build step), security headers in `vercel.json` |
| Buyer Messaging | WhatsApp deep links (`wa.me`) |

## Getting started

No dependencies or build tools are required — only a local static HTTP server (e.g., Python 3):

```bash
git clone https://github.com/benedetto597/raffle-manager-tickets.git
cd raffle-manager-tickets
python -m http.server 5173
# Open http://localhost:5173
```

*(On Windows, use `py -m http.server 5173` if `python` is not on your `PATH`.)*

### Local sandbox and tests

> `python -m http.server` serves the page against the **production** database configured in `js/config.js`. To try selling, verifying, or drawing, use the sandbox instead: it runs the real migrations on an in-memory Postgres 17 ([PGlite](https://pglite.dev)) with fictitious buyers.

```bash
npm ci --prefix tests
npm run dev --prefix tests   # http://localhost:5173, test PIN printed in the console
npm test --prefix tests      # sales, verification, draw, limits, permissions, CSV
```

The same tests run in GitHub Actions on every pull request and push to `main`. The site itself still has no dependencies or build step.

## Configuration

Public frontend settings live in `js/config.js`:

| Key | Purpose |
|---|---|
| `SUPABASE_URL`, `SUPABASE_KEY` | Supabase project URL and publishable (`anon`) key |
| — *(stored in `admin_cfg`)* | The organizer's WhatsApp number is **not** stored in `js/config.js`; it is configured from the admin panel (*WhatsApp* button) and saved in `admin_cfg` |
| `PRICE`, `CURRENCY` | Initial fallback ticket price (`100`) and currency symbol (`L`) before `public_config()` loads; the live goal, price, and ticket total live in `admin_cfg` (changed from the admin panel via *Meta*) |
| `TZ` | Timezone for displayed dates (`America/Tegucigalpa`) |
| — *(stored in `admin_cfg`)* | Prize, draw date, public notice, and sales status are edited from the admin panel (*Datos de la rifa* and *Cerrar venta*). The poster and the `<meta>` tags in `index.html` are static and must be changed by hand |

## Deployment

1. **Database:** in a Supabase project, run the SQL migrations under `supabase/migrations/` in order (`001_init.sql` through `007_limites_por_origen.sql`) and set the initial 6-digit admin PIN (configure the WhatsApp number afterward from the admin panel):
   ```sql
   update public.admin_cfg
      set pin_hash = extensions.crypt('<6-digit-PIN>', extensions.gen_salt('bf', 10))
    where id = 1;
   ```
2. **Frontend:** import the repository in Vercel (framework **Other**, no build command). Every push to `main` deploys automatically, so apply new migrations **before** pushing a frontend that needs them.
3. Update `connect-src` in [`vercel.json`](vercel.json) if you switch to a different Supabase project URL.
4. Whenever you modify CSS or JS files, bump the `?v=N` cache-busting query string in `index.html` and in `js/*.js` imports so browsers do not serve stale cached assets:
   ```bash
   V=12; sed -i -E "s#(\.js|\.css)\?v=[0-9]+#\1?v=$V#g" index.html js/*.js
   ```
   *(On Windows, run this in Git Bash or update the `?v=` version in `index.html` and `js/*.js`.)*

## Operations

- **Reset a forgotten PIN:** run the `update public.admin_cfg` statement from [Deployment](#deployment) in the Supabase SQL Editor.
- **Unlock the admin panel** after failed attempts:
  ```sql
  delete from public.pin_fallos;
  ```
- **Review reverted sales:** `select * from public.ticket_log order by id;`
- **Delete personal data** once the prize has been delivered: export both CSV files from the panel, then run [`supabase/ops/borrar_datos_personales.sql`](supabase/ops/borrar_datos_personales.sql) in the SQL Editor. It removes names, phone numbers, and payment accounts, keeps numbers and results, and cannot be undone.
- **Reset the raffle** *(clears all draws and ticket assignments)*:
  ```sql
  delete from draws;
  delete from ticket_log;
  update tickets
     set status = 'disponible', nombre = null, telefono = null,
         hold_token = null, held_until = null, hold_origin = null, cuenta_pago = null,
         reservado_at = null, vendido_at = null;
  update admin_cfg set sales_open = true, aviso = null;
  ```

## Project structure

```text
├── index.html                   # Public buyer view + PIN-protected admin panel
├── css/
│   └── styles.css               # Responsive layout and UI styles
├── js/
│   ├── main.js                  # Entry point initializing public and admin modules
│   ├── config.js                # Supabase endpoint, currency and timezone
│   ├── csv.js                   # CSV export (Excel-safe)
│   ├── settings.js              # Live settings store synced via public_config()
│   ├── api.js                   # Supabase RPC client and Spanish error messages
│   ├── buy.js                   # Number-rolling animation, 10-min hold, WhatsApp flow
│   ├── admin.js                 # Admin panel: tickets, verification, dashboard, draw
│   ├── wheel.js                 # Canvas raffle wheel and PNG/JPEG winner card export
│   └── util.js                  # Safe DOM helpers, formatting, toasts, and dialogs
├── assets/                      # Raffle poster, favicon, and footer icon
├── supabase/
│   ├── migrations/              # Ordered Postgres schema and RPC migrations (001–007)
│   └── ops/                     # Manual maintenance scripts
├── tests/                       # Embedded-Postgres tests and local sandbox server
├── docs/
│   ├── assets/                  # README screenshot
│   └── manual/                  # User manual in Spanish (HTML source + PDF)
└── vercel.json                  # CSP, HSTS, and static asset cache headers
```

## License

[MIT](LICENSE) © 2026 Edgar Benedetto
