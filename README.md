# Calibration Suite

A free, open-source desktop app for tracking gauges and instruments and keeping their calibration
records: what's due, who has it, how it was calibrated, with what uncertainty, and what it cost.
It runs on Windows, Linux and macOS, keeps its data on your own PC (or your own server), and
sends nothing anywhere you haven't set up yourself.

![Overview](docs/screenshots/overview.png)

A tour of the main screens, with screenshots, is in [docs/SUMMARY.md](docs/SUMMARY.md).

## Features

**Assets**
- Gauges and instruments with disciplines and sub-disciplines, owners, departments, locations (nested), intervals, and due dates with configurable rounding styles
- Status worked out from the data: in tolerance, due soon, overdue, out of tolerance, needs review, sealed, calibrate before use
- Check out and check in: lend a gauge to a person with a return date, see who has what, get alerts when a loan is late, and log damage on return
- Use log: repairs, adjustments, damage and inspections between calibrations, with costs
- Import from CSV with column matching and a dry run; export the list
- Inactive, retired, lost and in-storage assets stay with their full history. Nothing is deleted unless you set how many years to keep history.
- Documents (PDF, text, images, office files) dropped onto an asset are stored in the database, so everyone can open them in the app

**Calibration**
- Sheet templates with sections, test points, tolerances, check rows and calculated rows
- Calibration runs with drafts, environmental conditions, standards per function, and readings at the instrument's resolution
- Calibration process uncertainty (CPU) from uncertainty budgets (GUM-style, including modular budgets driven by inputs such as thread size); MU adds the unit under test's resolution, readout and other factors per datasheet section; TUR and probability of conformance with guard bands
- Certificates printed or saved as PDF, with your logo
- Finalizing asks for the technician's password (or a confirmation); records can be reopened and corrected with a note, or voided, and the original is kept
- Review of flagged results; procedures; sealed gauges; one due-date extension per calibration, with a reason
- Gauge labels for Brother tape printers (3/8" to 1-1/2"), one design for the whole lab, printed right after a calibration

**Planning and outside work**
- Calendar, work orders (multi-day), and a suggested plan based on due dates and bench time
- Plant shutdowns, holidays and events, typed in or imported from your company calendar (.ics or CSV, or a sync feed); closed days are kept clear
- Due notices: one click emails each department its overdue and coming-due gauges, through your mail server or as drafts in your mail app
- Send-outs to contractors, receiving them back, contractor accreditations
- Purchasing: vendors, purchase orders, receiving, invoices, the cost history of each asset, and replacing worn-out gauges

**Reports and alerts**
- Overdue, coming due, out of tolerance, checked out, repairs and damage, in-house savings and vendor spend, each exportable to CSV
- A bell with alerts, and a summary at start-up
- An Overview whose boxes you choose, for everyone or per role

**People and access**
- Users sign in with a password (stored only as an Argon2 hash)
- Roles you define: 16 permissions (edit assets, calibrate, review, check out, purchasing, settings, users and more) and a data scope (all assets, the user's department, or only the gauges assigned to them)
- A full audit trail of every change: who, when, and what it was before. It can be added to, never changed.

**Connections**
- Two-way sync with other databases (Microsoft SQL Server, PostgreSQL, MySQL/MariaDB, SQLite), including GAGEtrak, with column mapping, a preview of every change, and conflict handling: assets, calibration results, employees, departments, locations and calendar events
- Spreadsheets (Excel or CSV) used the same way, in and out
- A local REST API with keys, each key acting as one user with that user's role
- A shared PostgreSQL server so several PCs work on the same data

## Installing

Download the installer for your system from the project's Releases page:
- **Windows:** `.msi` or `-setup.exe`
- **Linux:** `.deb` (Debian, Ubuntu), `.rpm` (Fedora, RHEL) or `.AppImage` (any distribution)
- **macOS:** `.dmg`

On first start, choose **Start empty** for real work, or **Start with the example data** to look around.

## Building from source

You need [Node.js](https://nodejs.org) 20 or newer and [Rust](https://rustup.rs) 1.89 or newer, plus the
[Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system. On Linux, that means
the WebKitGTK development packages.

```sh
npm install
npm run tauri dev      # run it
npm run tauri build    # make the installers (in src-tauri/target/release/bundle)
```

Pushing a tag like `v1.0.0` makes GitHub Actions build the installers for all three systems and
attach them to a draft release (`.github/workflows/release.yml`).

## Your data

Everything (records, audit trail and attached files) is in one SQLite file in the app's data
folder. **Settings → Data and backups** shows where it is, takes backups (on a schedule, or by hand
to any folder such as a network drive), and restores them. Before a restore, a safety copy of the
current data is taken.

### Several PCs on one set of data

Under **Settings → Data and backups → Share with other PCs…**, point the app at a PostgreSQL server.
An empty database made for the app is simplest:

```sql
CREATE USER calsuite WITH PASSWORD 'choose-one';
CREATE DATABASE calibration_suite OWNER calsuite;
```

On the first PC, tick **Copy this PC's data up to the server**. Then connect the other PCs without
copying. Each PC picks up the others' changes within a few seconds. If two people change the same
record at the same moment, the second person is told, and their screen gets the newer copy.
Backups taken on any PC are full copies as ordinary files that restore anywhere. Each PC's own data
file stays as it was, so a PC can go back to working alone. The server password is kept in the
system keyring.

## Users and roles

Until someone has a password, the app opens without signing in. Under **Settings → Users and roles**,
give each user a role and set passwords; from then on the app opens at the sign-in screen.
Start with the roles provided (Administrator, Calibration Technician, Viewer, Department Gauge User,
Gauge Owner) or make your own. At least one active user always keeps the "Users and roles"
permission, so access can't be locked out.

## Local API

Under **Connections → Local API**, turn the API on and make a key. A key acts as one user, so it sees
only that user's assets and can only make the changes that user's role allows. Every change goes in
the audit trail. The API answers while the app is open, on `127.0.0.1` by default.

```sh
curl -H "Authorization: Bearer cs_..." "http://127.0.0.1:8787/api/v1/assets?status=Overdue"
```

| Method | Path | |
|---|---|---|
| GET | `/api/v1` | Who the key acts as and what it may change |
| GET | `/api/v1/assets` | `?status=…&department=…&search=…&limit=&offset=` |
| GET | `/api/v1/assets/{id}` | One asset with its latest calibration |
| POST | `/api/v1/assets` | Add one or a list (fields: `GET /api/v1/fields`) |
| PATCH | `/api/v1/assets/{id}` | Change description, model, serial, department, owner, location, interval… |
| GET | `/api/v1/assets/{id}/records` | Its calibrations |
| POST | `/api/v1/assets/{id}/notes` | `{ "text": "…" }` |
| POST | `/api/v1/assets/{id}/checkout` | `{ "person": "…", "dueBack": "YYYY-MM-DD" }` |
| POST | `/api/v1/assets/{id}/checkin` | `{ "damaged": false, "note": "…" }` |
| GET | `/api/v1/checkouts` | What's lent out now |
| GET | `/api/v1/records` | `?assetId=…&since=YYYY-MM-DD` |
| GET | `/api/v1/alerts` | What needs attention |
| GET | `/api/v1/departments`, `/people`, `/locations`, `/types` | The lists |

## Project layout

- `src/`: the screens (React + TypeScript). `src/data/api.ts` holds every rule: validation, permissions and the audit trail.
- `src-tauri/src/`: the Rust side
  - `db.rs`, `pgstore.rs`: the database (SQLite, or a shared PostgreSQL server)
  - `backup.rs`: backups
  - `ext.rs`, `sheet.rs`: connections to other databases and spreadsheets
  - `api_server.rs`: the local API
  - `auth.rs`: passwords
  - `mail.rs`: due-notice emails

## License

MIT. See [LICENSE](LICENSE).
