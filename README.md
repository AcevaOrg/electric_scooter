# E-Scooter Showroom POS

Point of sale for an electric scooter showroom. Every scooter is tracked by its **motor and chassis
number** from the supplier invoice that brings it in to the sale that takes it out, including sales
the customer pays in parts.

Built with React, TypeScript, Vite, Tailwind/shadcn, Electron and Supabase. The customer gets a
**Windows app that works on the PC without internet** and, whenever the internet is connected,
**syncs everything with the showroom's own Supabase database**, so several PCs (and branches) share
the same data. A local-only build without any cloud is also available.

## What it does

| Module | Highlights |
| --- | --- |
| Products | Scooter **models** (brand, motor W, battery chemistry, V/Ah, battery count, range, speed, warranty per part in months + km, colours, photos) and **units** (motor no., chassis no., battery serials, controller/charger serial, key no., colour, year, cost). Spare parts and accessories as quantity stock with low-stock alerts. |
| Purchases (stock-in) | Supplier invoice with one row per scooter (or Excel import). Blocks a motor or chassis number that already exists, and warns when the same supplier bill number is entered twice. Extra costs (freight, loading) spread over the scooters. Pay now, partly or later. Purchase returns by chassis number. QR sticker per scooter. |
| Sales | One sale screen for **full payment, partial payment, installment plan and booking (advance)**. Scan the QR/chassis number, add parts, free items (helmet, extra charger), registration and number-plate charges, discount, **trade-in** of an old scooter, customer credit. Payment by cash, bank transfer, JazzCash, Easypaisa, cheque, or a mix. An unsaved sale comes back after a reload or crash. |
| Installments | Down payment, weekly/monthly schedule, optional markup and late fee, guarantor and post-dated cheques. Each receipt pays the oldest unpaid installment first. Recovery list, WhatsApp reminders (SMS sending is switched on later). Paid-in-full certificate. |
| Money rules | Receipts are never edited or deleted: a mistake is fixed with a reversal entry. Overpayment becomes customer credit. A sale return puts the scooter back in stock and refunds or credits what was paid, minus a deduction. A barcode scanned into a price box by mistake is undone, and a price more than 5 times the list price is refused. |
| Registration | Fee and plate charge on the sale; status Applied, Received, Handed to customer; pending list. |
| Expenses | Category, account it was paid from, optional link to one scooter (added to that scooter's cost), receipt photo, monthly reminders. |
| Reports | Stock, unit history, sales register, profit per scooter, customer dues, supplier dues, ledgers, purchase register, expenses, cash book, profit and loss, installment collection, warranty expiry. Print/PDF and Excel. |
| Printing | Sale invoice, booking receipt, payment receipt, delivery note, warranty card, installment schedule card, paid-in-full certificate, purchase invoice, QR stickers. A4, English or Urdu labels (the Urdu font is part of the app, so printing needs no internet). |
| Users | Admin, Manager, Salesperson. Manager and Salesperson see cost prices but never profit. Each user belongs to a branch; all branches sell from one shared stock. Activity log of every change, which nobody can edit. Screen lock after some minutes without use. |

## Builds at a glance

| Command | What you get | Use it for |
| --- | --- | --- |
| `npm run dist:cloud` | Windows installer that works offline **and syncs with the Supabase project in `.env`** | **Customers** (the normal delivery) |
| `npm run dist` | Windows installer that keeps everything on one PC, no cloud at all (`.env` is ignored) | A showroom that does not want the cloud |
| `npm run dev` | The app in the browser, synced with the project in `.env` | Development against a **test** project |
| `npm run dev:local` | The app in the browser, local only | Development and UI testing without any cloud |

> **Do not hand over a `npm run dist` build to a customer who should sync.** It has no Supabase in it
> and will never upload anything. The customer build is `npm run dist:cloud`.

## Deliver to a customer (Windows app with cloud sync)

Each customer has **their own Supabase project and their own build**: the database has no
customer column, and the project address is put into the app when it is built.

### 1. The customer's Supabase project

1. Create a **new** Supabase project for the customer, in a region close to them (e.g. Mumbai,
   `ap-south-1`). Do not reuse another customer's project or the old Super Mart database (the setup
   script refuses to run on it).
2. Choose the plan. **The Pro plan is recommended for a real showroom:**

   | | Free | Pro |
   | --- | --- | --- |
   | Daily database backups | none | yes |
   | Database size | 500 MB | 8 GB |
   | Project paused when not used for about a week | yes (syncing stops until it is restored in the dashboard) | no |

   Photos and CNIC scans are stored in the database at about 130-330 KB each, so a busy showroom
   fills 500 MB within a year or so.
3. **SQL Editor > New query:** paste all of `supabase/SHOWROOM_SETUP.sql` and run it. It is safe to
   run again. The current version is **3** (each sale, with its scooter, receipts and installments,
   is uploaded in one transaction).
4. **Authentication > Sign In / Providers:** turn **off** "Allow new users to sign up". Staff accounts
   are made by the Admin from the app. With sign-up on, anyone holding the app's public key can make
   an account (it sees no data, but it should not exist).
5. **Authentication > Users > Add user** for the owner (tick *Auto confirm*), then run once with that
   email:

   ```sql
   insert into public.user_roles (user_id, email, role, full_name)
   select id, email, 'admin', 'Owner' from auth.users where email = 'owner@example.com'
   on conflict (user_id) do update set role = 'admin';
   ```

6. Deploy the Edge Function `supabase/functions/manage-users` (Dashboard > Edge Functions, or
   `supabase functions deploy manage-users`), so the Admin can add Managers and Salespersons from
   Settings > Users and set their passwords.
7. **Vendor ON / OFF switch** (for you as the seller): run all of `supabase/APP_KILL_SWITCH.sql` in a
   new query, then set your switch password with the query written at the top of that file, in a
   separate new query. Never save the password in the file: the repository is public. The top of
   the file also says how to turn the system off and on. Customers set up before this switch
   existed also need the manage-users function deployed again (step 6).

### 2. Build the installer

1. Put the customer's **Project URL** and **anon (publishable) key** in `.env` (Project Settings >
   API):

   ```text
   VITE_SUPABASE_URL=https://customer-project.supabase.co
   VITE_SUPABASE_ANON_KEY=customer-anon-key
   ```

   Only the `VITE_` values go into the app. Never put the service-role (secret) key in a `VITE_`
   variable.
2. Build:

   ```bash
   npm install
   npm run dist:cloud
   ```

   `release/` then has `E-Scooter Showroom POS-Setup-<version>.exe` (installer with desktop and
   Start menu shortcuts) and `E-Scooter Showroom POS-Portable-<version>.exe` (runs without
   installing). The first build needs internet (electron-builder downloads its tools). If it stops
   with "Cannot create symbolic link", run the terminal as Administrator or turn on Windows Developer
   Mode. If it fails renaming `release\win-unpacked`, close VS Code or build into another folder
   with `-c.directories.output=<folder>`.
3. **Test before handing over**, on a spare PC, against the customer's project before the shop
   starts using it (or against a test project built the same way):
   - sign in as the Admin with internet; add one Salesperson in Settings > Users;
   - make a sale; it shows as uploaded in Settings > Data & sync;
   - pull the network cable, make another sale and close and reopen the app: it opens and works;
   - plug the cable back in: the waiting change uploads within a minute;
   - on a second PC, sign in: both sales are there, with numbers from different PC letters
     (S-A00001, S-B00001).

### 3. Install on the customer's PCs

- **Windows 10 and 11, 64-bit only** (Electron 44 does not run on Windows 7, 8 or 32-bit Windows).
- **The installer is not code-signed.** Windows SmartScreen shows "Windows protected your PC": click
  *More info > Run anyway*. On a PC with **Smart App Control** turned on (Windows Security > App &
  browser control), Windows blocks unsigned apps completely and there is no *Run anyway*. Check this
  setting before the visit. A code-signing certificate removes both problems.
- **The first sign-in on each PC needs internet.** After that the app opens and works without
  internet, as the last person who signed in.
- The Admin adds staff in **Settings > Users**. Each PC picks its own letter for bill numbers
  automatically (Settings > Data & sync shows it and lets the Admin change it).

### 4. Updating a customer

1. If the update changes the database, run the new `supabase/SHOWROOM_SETUP.sql` in their project
   **first** (Settings > Data & sync says "Database update available" when the database is older
   than the app). Older apps keep working with the newer database.
2. Build with their `.env` (`npm run dist:cloud`) and run the new Setup on every PC over the old
   one. Data stays: nothing is lost by installing over it, or even by uninstalling.

There is no automatic update yet.

## Daily use (cloud build)

- **Without internet:** every sale, receipt and change is saved on the PC first and waits in an
  upload queue. When the internet comes back the queue uploads by itself; other PCs get changes
  live. The top bar shows the state: "Online", "Offline", "Saving online", "N waiting to upload" or
  "N not saved online".
- **Do not sign out while there is no internet.** Signing in again needs internet, so after an offline
  sign-out nobody can use that PC until the connection is back. To leave the PC, let the **screen
  lock** take over instead (it opens with the password without internet). Lock time: Settings >
  Backup/Data & sync > Screen lock (default 15 minutes, 0 = never).
- **Refused changes:** if the cloud refuses a change (for example a chassis number another PC already
  saved), Settings > Data & sync lists it with the reason. Correct it and press *Retry all*, or
  *Discard* to go back to the cloud's copy. A refused sale is held back whole, never half uploaded.
- **Backups:** the app saves a backup file every day in `Documents\E-Scooter Showroom POS Backups`
  (the last 10 files are kept) and again every half hour while work is saved. Settings > Data & sync
  has *Back up now*, *Open folder* and *Change folder* (e.g. a second drive or a OneDrive folder).
  Copy the folder to a USB drive now and then, even with Supabase backups.
- **Restore:** Settings > Data & sync > *Restore backup* adds back what the file has and this PC does
  not, or has in an older version. Records changed after the backup keep their newer version, so a
  restore never undoes later work. A copy of the data as it was is saved first
  (`showroom-backup-<date>-before-restore.json`).
- **Forgotten passwords:** the Admin sets a new one in Settings > Users. An Admin who forgot their
  own password sets a new one in the Supabase dashboard (Authentication > Users). The sign-in screen
  pauses for a minute after 5 wrong passwords (longer after more).
- **Where the data is:** `%APPDATA%\E-Scooter Showroom POS` of the Windows user, kept per Supabase
  project (a local-only build on the same PC keeps its data apart).

## Local-only build (one computer, no cloud)

```bash
npm install
npm run dist           # installer + portable .exe in release/
```

- `npm run dist` builds with `--mode desktop`: no Supabase address or key goes into the app,
  whatever `.env` says. All data stays on that computer and no internet is ever needed.
- **First start:** the "Set up this computer" screen makes the owner's Admin account and shows a
  **recovery key**. Write it down: on the sign-in screen, *Forgot password?* sets a new password with
  it. Staff passwords are reset by the Admin in Settings > Users. Passwords are stored only as salted
  hashes.
- Backups, restore, screen lock and the data folder work as described above.
- **Moving to a new computer:** install the app there, set it up, then Settings > Backup > Restore
  backup and pick the latest backup file.

`npm run electron:start` builds the local desktop version and opens it without making an installer.
`npm run electron:dev` opens the app from a running `npm run dev`.

## Development

```bash
npm install
npm run dev:local    # local mode, http://localhost:8080
```

Without a `.env` file, or with `npm run dev:local`, the app runs in **local mode**: data stays in
this browser. The first start asks you to **set up this computer** (owner's name, email and password,
then a recovery key). To try every screen with sample data: sign in as the Admin, open **Settings >
Backup > Load sample data** (shown only in development).

`npm run dev` with a `.env` syncs with that Supabase project. **Point `.env` at a test project while
developing,** never at a customer's: sample data and test sales would be uploaded.

### Checks

```bash
npx tsc --noEmit -p tsconfig.app.json --ignoreDeprecations 5.0   # types
npm run lint
npm run sync:check     # upload queue, cloud download, backup files, restore, numbers (fake IndexedDB
                       # and a stand-in for Supabase; nothing goes online)
npm run bench:check    # balances worked out quickly match the full calculation
npm run bench -- 10 15 # speed with 10 years of data at 15 sales a day
```

### Project structure

```text
build/            app icons used by the Windows installer
docs/             user guide, test checklist, brand artwork (the client feature spec stays local)
electron/         desktop shell: main.cjs (window), preload.cjs (safe bridge), backup.cjs (backup files)
public/           files copied as they are (favicon)
scripts/          SQL generator, icon maker, speed and correctness checks (bench)
supabase/         cloud only: SHOWROOM_SETUP.sql, APP_KILL_SWITCH.sql (vendor ON / OFF switch)
                  and the manage-users Edge Function
src/
  main.tsx, App.tsx   start-up and routes
  pages/              one file per screen
  components/
    ui/               basic building blocks (buttons, inputs, dialogs, tables)
    layout/           menu, top bar, page frame, automatic backup, screen lock
    auth/             first-time setup and password recovery (local mode)
    showroom/         showroom parts, grouped by area: sales, stock, reports, settings ...
    vendor/           hidden System ON / OFF panel (reads the switch through lib/appControl.ts)
  contexts/           sign-in (Auth), showroom data (Showroom), theme
  data/               local database, sync, upload queue, schema, actions (every change and its rules)
  lib/showroom/       money, installments, reports, printing, formats
  types/              data model and desktop bridge types
```

Every package is a devDependency on purpose: Vite bundles the screens into `dist/` and the
Electron side uses only built-in modules, so the Windows installer carries no `node_modules`.

- `src/types/showroom.ts`: the data model (19 tables of the spec plus settings, attachments,
  messages).
- `src/data/schema.ts`: the one list of tables and columns. `npm run db:sql` regenerates
  `supabase/SHOWROOM_SETUP.sql` from it, so the app and the database never disagree. Bump
  `SHOWROOM_SCHEMA_VERSION` when the SQL changes in a way the app uses.
- `src/data/actions.ts`: every change (stock-in, sale, booking, payment, reversal, return,
  expense ...) with its rules. Each action saves all the rows it touches in one commit.
- `src/lib/showroom/derive.ts`: balances, ledgers, part quantities, sale and installment balances
  are worked out from the documents instead of being stored, so two PCs working at the same time
  can never get them wrong.
- `src/contexts/ShowroomContext.tsx`: offline-first storage (IndexedDB) and the sync loop.
- `src/data/outbox.ts`: the upload queue (one waiting copy per row; refused changes kept with the
  reason). `src/data/cloudSync.ts`: upload (each commit in one `showroom_push` transaction on a
  version 3 database) and download (only rows changed since the last one, paged by time and id).
  `src/data/remote.ts`: which downloaded rows actually changed, refetch after *Discard*, restore
  rules.
- `src/data/pcCode.ts`: each PC's letter in document numbers (cloud mode).
- `src/data/backup.ts` + `electron/backup.cjs`: the backup file, made and written in pieces.
- `src/lib/showroom/print.ts`: printouts (A4, English / Urdu).
