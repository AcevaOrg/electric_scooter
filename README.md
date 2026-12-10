# E-Scooter Showroom POS

Point of sale for an electric scooter showroom. Every scooter is tracked by its **motor and chassis
number** from the supplier invoice that brings it in to the sale that takes it out, including sales
the customer pays in parts.

Built with React, TypeScript, Vite, Tailwind/shadcn and Supabase. It runs as a **Windows desktop app
that keeps everything on the computer** (no internet or cloud needed), or, connected to Supabase, in
the browser and on several devices that share one database.

## What it does

| Module | Highlights |
| --- | --- |
| Products | Scooter **models** (brand, motor W, battery chemistry, V/Ah, battery count, range, speed, warranty per part in months + km, colours, photos) and **units** (motor no., chassis no., battery serials, controller/charger serial, key no., colour, year, cost). Spare parts and accessories as quantity stock with low-stock alerts. |
| Purchases (stock-in) | Supplier invoice with one row per scooter (or Excel import). Blocks a motor or chassis number that already exists. Extra costs (freight, loading) spread over the scooters. Pay now, partly or later. Purchase returns by chassis number. QR sticker per scooter. |
| Sales | One sale screen for **full payment, partial payment, installment plan and booking (advance)**. Scan the QR/chassis number, add parts, free items (helmet, extra charger), registration and number-plate charges, discount, **trade-in** of an old scooter, customer credit. Payment by cash, bank transfer, JazzCash, Easypaisa, cheque, or a mix. |
| Installments | Down payment, weekly/monthly schedule, optional markup and late fee, guarantor and post-dated cheques. Each receipt pays the oldest unpaid installment first. Recovery list, WhatsApp reminders (SMS sending is switched on later). Paid-in-full certificate. |
| Money rules | Receipts are never edited or deleted: a mistake is fixed with a reversal entry. Overpayment becomes customer credit. A sale return puts the scooter back in stock and refunds or credits what was paid, minus a deduction. |
| Registration | Fee and plate charge on the sale; status Applied, Received, Handed to customer; pending list. |
| Expenses | Category, account it was paid from, optional link to one scooter (added to that scooter's cost), receipt photo, monthly reminders. |
| Reports | Stock, unit history, sales register, profit per scooter, customer dues, supplier dues, ledgers, purchase register, expenses, cash book, profit and loss, installment collection, warranty expiry. Print/PDF and Excel. |
| Printing | Sale invoice, booking receipt, payment receipt, delivery note, warranty card, installment schedule card, paid-in-full certificate, purchase invoice, QR stickers. A4, English or Urdu labels. |
| Users | Admin, Manager, Salesperson. Manager and Salesperson see cost prices but never profit. Each user belongs to a branch; all branches sell from one shared stock. Activity log of every change. |

## Run it

```bash
npm install
npm run dev          # http://localhost:8080
```

Without a `.env` file the app runs in **local mode**: data stays in this browser/PC. `npm run dev:local`
does the same even when a `.env` exists. The first start asks you to **set up this computer**: the
owner's name, email and password (the Admin account), then shows a recovery key to write down. More
users are added in **Settings > Users**. There are no built-in demo logins.

To try every screen with sample data: sign in as the Admin, open **Settings > Backup > Load sample
data** (adds "DemoRide" models, scooters, a supplier, customers, sales and an installment plan).

## Connect the cloud database (Supabase)

1. Create a **new** Supabase project (do not reuse the old Super Mart database: the setup script
   refuses to run on it so the two systems never mix).
2. Supabase > SQL Editor > New query: paste all of `supabase/SHOWROOM_SETUP.sql` and run it. It is safe to
   run again after updates.
3. Authentication > Users > Add user for the owner, then run once (with that email):

   ```sql
   insert into public.user_roles (user_id, email, role, full_name)
   select id, email, 'admin', 'Owner' from auth.users where email = 'owner@example.com'
   on conflict (user_id) do update set role = 'admin';
   ```

4. Deploy the Edge Function `supabase/functions/manage-users` (Dashboard > Edge Functions, or
   `supabase functions deploy manage-users`) so the admin can add Managers and Salespersons from
   Settings > Users.
5. Make a file named `.env` in the project folder with the Project URL and anon key (Project
   Settings > API):

   ```text
   VITE_SUPABASE_URL=https://your-project.supabase.co
   VITE_SUPABASE_ANON_KEY=your-anon-key
   ```

6. Restart `npm run dev`. The sidebar shows the sync state; every PC, tablet and phone signed in to
   the same project sees the same data live.

Supabase keeps daily backups of the database on paid plans. Settings > Data & sync can also
download a full backup file at any time.

## Desktop app (Windows), runs on one computer

```bash
npm install
npm run dist           # installer + portable .exe in release/
```

`release/` then has `E-Scooter Showroom POS-Setup-<version>.exe` (installer with desktop and Start
menu shortcuts) and `E-Scooter Showroom POS-Portable-<version>.exe` (runs without installing).

- **Always local.** `npm run dist` builds with `--mode desktop`: no Supabase address or key goes
  into the app, whatever `.env` says. All data stays on that computer and no internet is needed.
  (`npm run dist:cloud` builds the cloud-sync version from `.env` instead.)
- **Windows 10 and 11, 64-bit.** Electron 44 does not run on Windows 7, 8 or 32-bit Windows.
- **First start:** the "Set up this computer" screen makes the owner's Admin account and shows a
  **recovery key**. Write it down: on the sign-in screen, *Forgot password?* sets a new password
  with it. Staff passwords are reset by the Admin in Settings > Users. Passwords are stored only as
  salted hashes.
- **Where the data is:** `%APPDATA%\E-Scooter Showroom POS` of the Windows user. It stays when the
  app is uninstalled; installing a newer Setup over the old one keeps everything. Each computer
  (and each Windows user) has its own data.
- **Backups:** a backup file is saved every day in `Documents\E-Scooter Showroom POS Backups` (the
  last 10 days are kept) and again every half hour while work is saved. Settings > Backup shows the
  last one and has *Back up now*, *Open folder* and *Change folder* (e.g. a second drive or a
  OneDrive folder). Copy the folder to a USB drive now and then.
- **Moving to a new computer:** install the app there, set it up, then Settings > Backup > Restore
  backup and pick the latest backup file.
- **Windows SmartScreen:** the .exe is not code-signed, so Windows may say "Windows protected your
  PC". Click *More info > Run anyway* (only the first time).
- **Building:** the first `npm run dist` needs internet (electron-builder downloads its NSIS and
  signing tools). If it stops with "Cannot create symbolic link", run the terminal as
  Administrator or turn on Windows Developer Mode, then try again.

`npm run electron:start` builds the desktop version and opens it without making an installer.
`npm run electron:dev` opens the app from a running `npm run dev`.

## For developers

### Project structure

```text
build/            app icons used by the Windows installer
docs/             user guide, test checklist, brand artwork (the client feature spec stays local)
electron/         desktop shell: main.cjs (window), preload.cjs (safe bridge), backup.cjs (daily backups)
public/           files copied as they are (favicon)
scripts/          SQL generator, icon maker, speed and correctness checks (bench)
supabase/         cloud only: SHOWROOM_SETUP.sql and the manage-users Edge Function
src/
  main.tsx, App.tsx   start-up and routes
  pages/              one file per screen
  components/
    ui/               basic building blocks (buttons, inputs, dialogs, tables)
    layout/           menu, top bar, page frame, automatic backup
    auth/             first-time setup and password recovery (local mode)
    showroom/         showroom parts, grouped by area: sales, stock, reports, settings ...
  contexts/           sign-in (Auth), showroom data (Showroom), theme
  data/               local database, sync, schema, actions (every change and its rules)
  lib/showroom/       money, installments, reports, printing, formats
  types/              data model and desktop bridge types
```

Every package is a devDependency on purpose: Vite bundles the screens into `dist/` and the
Electron side uses only built-in modules, so the Windows installer carries no `node_modules`.


- `src/types/showroom.ts`: the data model (19 tables of the spec plus settings, attachments,
  messages).
- `src/data/schema.ts`: the one list of tables and columns. `npm run db:sql` regenerates
  `supabase/SHOWROOM_SETUP.sql` from it, so the app and the database never disagree.
- `src/data/actions.ts`: every change (stock-in, sale, booking, payment, reversal, return,
  expense ...) with its rules. Each action saves all the rows it touches in one commit.
- `src/lib/showroom/derive.ts`: balances, ledgers, part quantities, sale and installment balances
  are worked out from the documents instead of being stored, so two PCs working at the same time
  can never get them wrong.
- `src/data/cloudSync.ts` + `src/contexts/ShowroomContext.tsx`: offline-first storage (IndexedDB)
  with an upload queue, background download and Supabase Realtime.
- `src/lib/showroom/print.ts`: printouts (A4, English / Urdu).
