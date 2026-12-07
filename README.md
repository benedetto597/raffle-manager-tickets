# Rifa Solidaria — Charity Raffle Manager

![JavaScript](https://img.shields.io/badge/JavaScript-Vanilla%20ES%20Modules-f7df1e)
![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20RPC-3ecf8e)
![Vercel](https://img.shields.io/badge/Vercel-Static%20Deploy-black)
[![Live Demo](https://img.shields.io/badge/live%20demo-vercel.app-b0186b)](https://raffle-manager-tickets.vercel.app)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

A live web application for selling charity raffle tickets to fund cancer medical treatment. Buyers receive a randomly assigned available number under a 10-minute atomic hold and confirm via WhatsApp, while the organizer verifies payments and runs the draw from a PIN-protected admin panel. Built with zero-build vanilla HTML/CSS/JS that talks to Supabase Postgres exclusively through 11 `SECURITY DEFINER` RPC functions over RLS-locked tables.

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

**Admin panel** (*Admin* button + 6-digit PIN)
- **Tickets:** full ticket table with status filter chips (*Available*, *Pending verification*, *Sold*) and live search by ticket number, name, phone number, or payment account. Actions include verify payment, release, revert to pending, and manual sale, plus a direct WhatsApp link for each buyer.
- **Payment verification:** opens a modal requiring the **originating payment account number** before marking a ticket as *Sold*; the recorded account remains visible in the ticket list.
- **Dashboard:** KPI cards (sold, pending verification, available, total reserved), fundraising goal progress bar, tickets-per-day bar chart (highlighting the top sales day), and latest reservations feed.
- **Draw:** HTML5 `<canvas>` raffle wheel populated only with verified sold tickets. The winner is selected server-side and recorded in `draws`; a 1080×1080 winner card (with masked phone number) can be downloaded as **PNG** or **JPEG**.
- **Manual sales:** records tickets paid outside the web flow (chosen number or random available number) directly as *Sold*, requiring an originating payment account (or `"Efectivo"` for cash); also accessible from the *Sell* button on any available ticket.
- **Configurable goal:** recalculates total tickets (`goal ÷ price`) and updates all UI text, adding new tickets or trimming trailing free tickets without affecting reserved, sold, or winning numbers.
- Change the 6-digit admin PIN, update the organizer's destination WhatsApp number, refresh data, and sign out.

## Architecture

```mermaid
flowchart LR
    Browser["Browser<br/>Vanilla HTML / CSS / ES Modules<br/>(no build step)"]
    API["Supabase REST RPC<br/>POST /rest/v1/rpc/...<br/>(publishable key)"]
    subgraph DB["Supabase Postgres"]
        PubRPC["Public RPCs (4)<br/>SECURITY DEFINER"]
        AdmRPC["Admin RPCs (7)<br/>SECURITY DEFINER + _auth(pin)"]
        Tables[("Tables: tickets, draws, admin_cfg<br/>RLS enabled, no policies<br/>(no direct access)")]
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
| `hold_ticket()` | Public | Reserves a random available number for 10 min (`FOR UPDATE SKIP LOCKED`) |
| `confirm_ticket(p_token, p_nombre, p_tel)` | Public | Transitions a held ticket to *pending verification* (`por_verificar`) |
| `public_config()` | Public | Returns destination WhatsApp, fundraising goal, ticket price, and total tickets |
| `admin_list(p_pin)` | PIN | Full ticket list (including payment account) plus the latest recorded winner |
| `admin_set_status(p_pin, p_n, p_status, p_cuenta)` | PIN | Valid state transitions; moving to *sold* (`vendido`) requires `p_cuenta` |
| `admin_draw(p_pin)` | PIN | Draws a random winner among verified sold tickets and persists it in `draws` |
| `admin_change_pin(p_pin, p_new)` | PIN | Updates the 6-digit admin PIN |
| `admin_add_sale(p_pin, p_n, p_nombre, p_tel, p_cuenta)` | PIN | Registers a manual sale directly as *sold* (`p_n` null = random; `p_cuenta` required) |
| `admin_set_goal(p_pin, p_goal)` | PIN | Updates the fundraising goal (multiple of price, max 5,000 tickets); appends or removes trailing free tickets |
| `admin_set_whatsapp(p_pin, p_whatsapp)` | PIN | Updates the organizer's destination WhatsApp number |

## Security

- **No direct table access:** RLS is enabled on `tickets`, `draws`, and `admin_cfg` with no policies, and table grants are revoked from `anon` and `authenticated`. The publishable/`anon` key can only invoke the 11 RPC functions listed above; internal helpers (`_auth`, `_cuenta`) are revoked.
- **PIN authentication:** stored as a **bcrypt** hash (`pgcrypto`, cost 10). After **5 consecutive failed attempts**, admin access is locked for **10 minutes**. The PIN is never committed to the repository.
- **Atomic assignment:** `hold_ticket()` and random manual sales use `FOR UPDATE SKIP LOCKED`, so concurrent buyers cannot receive duplicate numbers. `admin_set_goal()` locks `tickets` in `SHARE ROW EXCLUSIVE` mode while resizing.
- **Anti-hoarding limit:** at most **40 active simultaneous holds** are allowed; expired holds automatically return to the available pool.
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

## Configuration

Public frontend settings live in `js/config.js`:

| Key | Purpose |
|---|---|
| `SUPABASE_URL`, `SUPABASE_KEY` | Supabase project URL and publishable (`anon`) key |
| — *(stored in `admin_cfg`)* | The organizer's WhatsApp number is **not** stored in `js/config.js`; it is configured from the admin panel (*WhatsApp* button) and saved in `admin_cfg` |
| `PRICE`, `CURRENCY` | Initial fallback ticket price (`100`) and currency symbol (`L`) before `public_config()` loads; the live goal, price, and ticket total live in `admin_cfg` (changed from the admin panel via *Meta*) |
| `PRIZE`, `DRAW_DATE`, `TZ` | Display labels for prize and draw date, plus timezone (`America/Tegucigalpa`) |

## Deployment

1. **Database:** in a Supabase project, run the SQL migrations under `supabase/migrations/` in order (`001_init.sql` through `005_cuenta_pago.sql`) and set the initial 6-digit admin PIN (configure the WhatsApp number afterward from the admin panel):
   ```sql
   update public.admin_cfg
      set pin_hash = extensions.crypt('<6-digit-PIN>', extensions.gen_salt('bf', 10))
    where id = 1;
   ```
2. **Frontend:** import the repository in Vercel (framework **Other**, no build command). Every push to `main` deploys automatically.
3. Update `connect-src` in [`vercel.json`](vercel.json) if you switch to a different Supabase project URL.
4. Whenever you modify CSS or JS files, bump the `?v=N` cache-busting query string in `index.html` and in `js/*.js` imports so browsers do not serve stale cached assets:
   ```bash
   V=11; sed -i -E "s#(\.js|\.css)\?v=[0-9]+#\1?v=$V#g" index.html js/*.js
   ```
   *(On Windows, run this in Git Bash or update the `?v=` version in `index.html` and `js/*.js`.)*

## Operations

- **Reset a forgotten PIN:** run the `update public.admin_cfg` statement from [Deployment](#deployment) in the Supabase SQL Editor.
- **Unlock the admin panel** after 5 failed attempts:
  ```sql
  update public.admin_cfg set fails = 0, locked_until = null where id = 1;
  ```
- **Reset the raffle** *(clears all draws and ticket assignments)*:
  ```sql
  delete from draws;
  update tickets
     set status = 'disponible', nombre = null, telefono = null,
         hold_token = null, held_until = null, cuenta_pago = null,
         reservado_at = null, vendido_at = null;
  ```

## Project structure

```text
├── index.html                   # Public buyer view + PIN-protected admin panel
├── css/
│   └── styles.css               # Responsive layout and UI styles
├── js/
│   ├── main.js                  # Entry point initializing public and admin modules
│   ├── config.js                # Public raffle parameters and Supabase endpoint
│   ├── settings.js              # Live settings store synced via public_config()
│   ├── api.js                   # Supabase RPC client and Spanish error messages
│   ├── buy.js                   # Number-rolling animation, 10-min hold, WhatsApp flow
│   ├── admin.js                 # Admin panel: tickets, verification, dashboard, draw
│   ├── wheel.js                 # Canvas raffle wheel and PNG/JPEG winner card export
│   └── util.js                  # Safe DOM helpers, formatting, toasts, and dialogs
├── assets/                      # Raffle poster, favicon, and footer icon
├── supabase/
│   └── migrations/              # Ordered Postgres schema and RPC migrations (001–005)
├── docs/
│   ├── assets/                  # README screenshot
│   └── manual/                  # User manual in Spanish (HTML source + PDF)
└── vercel.json                  # CSP, HSTS, and static asset cache headers
```

## License

[MIT](LICENSE) © 2026 Edgar Benedetto
