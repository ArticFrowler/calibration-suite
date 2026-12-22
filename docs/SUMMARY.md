# Calibration Suite: project summary

Calibration Suite is a free, open-source desktop app for running an in-house calibration program.
It tracks gauges and instruments, runs calibrations against datasheets, works out measurement
uncertainty, plans the work, and keeps a complete, tamper-evident history of everything that
happens to every gauge.

It's built with **Tauri 2** (Rust) and **React 19 + TypeScript**, runs on Windows, Linux and
macOS, and keeps its data on your own PC or your own PostgreSQL server.

The screenshots use the built-in example data.

---

## Overview

What's overdue, coming due and out of tolerance, at a glance. Admins choose which boxes show,
for everyone or per role, and a box is hidden from roles that lack its permission. One click
emails each department its overdue and coming-due gauges.

![Overview](screenshots/overview.png)

## Assets

Every gauge with its status, owner, location and due date. You can filter, search, import from CSV
or Excel, and export. Gauges are grouped by discipline and sub-discipline.

![Assets](screenshots/assets.png)

## One gauge

A gauge's page has its details, calibration history, certificates, use log, files, notes and
costs. From here you can check it out, start a calibration, extend the due date (once per
calibration) or print its label.

![Asset detail](screenshots/asset.png)

## Calibrating

Calibrations run against datasheet templates: you pick the standards for each function, enter
readings at the instrument's resolution, record notes and conditions. The app works out MU,
TUR and the probability of conformance for every point. Finalizing asks for the technician's
password (or a confirmation). Afterwards the technician can print the gauge's label before the
window closes.

Records can be reopened and corrected with a required note, or voided. The original is always
kept.

![Datasheet](screenshots/datasheet.png)

## Measurement uncertainty

Uncertainty budgets give each standard's calibration process uncertainty (CPU), GUM-style. A
budget can also be modular, driven by inputs such as thread size. The unit under test's side
(resolution, analog or digital readout, other factors) is set per datasheet section and added to
the CPU to give MU.

![Uncertainty tables](screenshots/uncertainty.png)

## Calendar and planning

The calendar shows work orders and due dates, and can suggest a plan from due dates and bench
time. Plant shutdowns and holidays can be typed in or imported from the company calendar (.ics or
CSV), and closed days are kept clear of planned work.

![Calendar](screenshots/calendar.png)

## Due notices

Each department gets a list of its overdue and coming-due gauges, with gauge owners copied.
Notices go out through the company's mail server, or open as drafts in the user's mail app.

![Due notices](screenshots/notices.png)

## Gauge labels

The admin sets up one label design for everyone in Settings. The label carries gauge ID,
calibration date, due date and location, and leaves off the technician's name. It prints on
Brother tapes from 3/8" to 1-1/2"; the technician picks the tape size when printing.

![Label settings](screenshots/labels.png)

## Connections

Calibration Suite can sync both ways with your other databases: Microsoft SQL Server,
PostgreSQL, MySQL/MariaDB, SQLite and GAGEtrak. It can also sync with Excel and CSV files. A feed
can carry assets, calibration results, employees, departments, locations or calendar events. Every
run shows a preview of each change first and handles conflicts.

A local REST API with keys lets other programs read and write, and each key acts as one user with
that user's permissions. Several PCs can share one PostgreSQL server.

![Connections](screenshots/connections.png)

---

## Users, roles and records

- **Sign-in:** users sign in with a password, stored only as an Argon2 hash.
- **Roles:** you define each role from 16 permissions plus a data scope (all assets, the user's
  department, or only the gauges assigned to them).
- **Audit trail:** every change is recorded (who, when, and the value before). Entries can be
  added but never changed.
- **Nothing is deleted:** items and records are marked inactive or corrected instead. History is
  removed only after the number of years set in Settings, and a backup is taken first.
- **Documents:** files attached to a gauge are stored in the database, so anyone who needs them
  can open them in the app.

## Built with

| Part | Technology |
| --- | --- |
| Desktop shell | Tauri 2 (Rust) |
| Interface | React 19, TypeScript, Vite, Tailwind CSS 4 |
| Local database | SQLite |
| Shared database | PostgreSQL |
| Outside databases | SQL Server, PostgreSQL, MySQL/MariaDB, SQLite |
| Spreadsheets | calamine (read), rust_xlsxwriter (write) |
| Email | lettre (SMTP) |
| PDF | jsPDF (certificates, labels), pdf.js (viewer) |

## Running it

```bash
npm install
npm run tauri dev     # development
npm run tauri build   # installers for this OS
```

See the [README](../README.md) for installing, building, data locations, the shared-server setup
and the local API.

## License

MIT. See [LICENSE](../LICENSE).
