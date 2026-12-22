/**
 * The local API, the data layer's half (the Rust side runs the HTTP server and checks keys).
 *
 * Each request arrives here with the ID of the key it used. It runs as that key's user, through the
 * same data-layer functions the screens use, so the user's role decides what it can see (their
 * scope) and change (their permissions), and every change is in the audit trail under their name.
 *
 * Routes (JSON in and out; all under /api/v1):
 *   GET    /                          who the key acts as, and what it can do
 *   GET    /assets                    assets; ?status=Overdue&department=…&search=…&includeInactive=true&limit=&offset=
 *   GET    /assets/{id}               one asset, with its latest calibration
 *   POST   /assets                    add assets: one object or a list, with the import's fields (see GET /fields)
 *   PATCH  /assets/{id}               change an asset (names for department / owner / location are looked up)
 *   GET    /assets/{id}/records       an asset's calibrations
 *   POST   /assets/{id}/notes         add a note: { "text": "…" }
 *   POST   /assets/{id}/checkout      lend it: { "person": "name or ID", "dueBack": "YYYY-MM-DD", "note": "…" }
 *   POST   /assets/{id}/checkin       take it back: { "damaged": false, "note": "…" }
 *   GET    /checkouts                 what's lent out now
 *   GET    /records                   calibrations; ?assetId=…&since=YYYY-MM-DD&limit=
 *   GET    /alerts                    what needs attention now
 *   GET    /departments, /people, /locations, /types, /fields
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import * as api from "./api";
import { getState } from "./store";
import { can, filterState, roleOf, scopeSummary } from "./permissions";
import { buildAssetView, locationLabel } from "./views";
import { computeAlerts } from "./alerts";
import { todayLocal } from "../utils/dates";
import { checkImportRows, IMPORT_FIELDS } from "../utils/assetImport";
import type { AssetView, CalibrationAsset, CalibrationRecord, Permission } from "../types/metrology";
import type { DbState } from "./store";

export interface ApiRequest {
  id: number;
  keyId: string;
  method: string;
  path: string;
  query: Record<string, string>;
  body?: string | null;
}
export interface ApiAnswer {
  status: number;
  body: unknown;
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

const assetOut = (a: AssetView) => ({
  id: a.id,
  uuid: a.uuid,
  description: a.name,
  manufacturer: a.manufacturer,
  model: a.model,
  serial: a.serial,
  type: a.typeName,
  subtype: a.subtypeName,
  department: a.department || null,
  owner: a.toolOwner || null,
  location: a.location || null,
  status: a.status,
  lifecycle: a.lifecycle,
  lastCalibrated: a.lastCal || null,
  dueDate: a.dueDate || null,
  intervalMonths: a.intervalMonths,
  calibratedBy: a.calibrationProvider === "External" ? a.contractorName ?? "Outside lab" : "In house",
  isStandard: a.isStandard,
  checkedOut: a.custody === "Checked out",
  extended: api.isExtended(a),
  rfidTag: a.rfidTag ?? null,
  legacyId: a.legacyId ?? null,
  version: a.version,
  updatedAt: a.updatedAt,
});

const recordOut = (r: CalibrationRecord) => ({
  recordId: r.recordId,
  certNumber: r.certNumber,
  assetId: r.assetId,
  date: r.date,
  technician: r.technician,
  result: r.overallStatus,
  asFound: r.asFoundStatus ?? null,
  needsReview: !!r.needsReview,
  reviewedBy: r.reviewedBy ?? null,
  nextDueDate: r.nextDueDate ?? null,
  standardUsed: r.standardUsed,
  temperatureC: r.tempC,
  humidityPct: r.humidityPct,
  points: r.testPoints.length,
});

function parseBody(req: ApiRequest): unknown {
  if (!req.body?.trim()) throw new HttpError(400, "Send a JSON body.");
  try {
    return JSON.parse(req.body);
  } catch {
    throw new HttpError(400, "The body isn't valid JSON.");
  }
}

const num = (v: string | undefined, def: number, max: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? Math.min(n, max) : def;
};

function assetsIn(db: DbState, userId: string): AssetView[] {
  const today = todayLocal();
  return filterState(db, userId).assets.map((a) => buildAssetView(db, a, today));
}

function findAsset(db: DbState, userId: string, id: string): AssetView {
  const a = assetsIn(db, userId).find((x) => x.id.toLowerCase() === id.toLowerCase());
  if (!a) throw new HttpError(404, `No asset ${id} (or not one this key's user can see).`);
  return a;
}

/** The asset fields PATCH takes as they are; department, owner and location can also be given by name. */
const PATCHABLE: (keyof CalibrationAsset)[] = ["name", "manufacturer", "model", "serial", "departmentId", "ownerPersonId", "locationId", "intervalMonths", "rfidTag", "legacyId", "isStandard"];

function patchFrom(db: DbState, body: Record<string, unknown>): api.AssetPatch {
  const patch: Record<string, unknown> = {};
  const unknownKeys: string[] = [];
  for (const [k, v] of Object.entries(body)) {
    if (k === "description") patch.name = v;
    else if (k === "department") {
      const d = db.departments.find((x) => x.name.toLowerCase() === String(v ?? "").trim().toLowerCase());
      if (v && !d) throw new HttpError(400, `No department called "${v}".`);
      patch.departmentId = d?.id;
    } else if (k === "owner") {
      const p = db.people.find((x) => x.name.toLowerCase() === String(v ?? "").trim().toLowerCase());
      if (v && !p) throw new HttpError(400, `No person called "${v}".`);
      patch.ownerPersonId = p?.id;
    } else if (k === "location") {
      const want = String(v ?? "").trim().toLowerCase();
      const l = db.locations.find((x) => x.name.toLowerCase() === want || locationLabel(db.locations, x.id).toLowerCase() === want);
      if (v && !l) throw new HttpError(400, `No location called "${v}".`);
      patch.locationId = l?.id;
    } else if ((PATCHABLE as string[]).includes(k)) patch[k] = v;
    else unknownKeys.push(k);
  }
  if (unknownKeys.length) throw new HttpError(400, `These can't be changed here: ${unknownKeys.join(", ")}. Changeable: description, manufacturer, model, serial, department, owner, location, intervalMonths, rfidTag, legacyId, isStandard.`);
  if (patch.intervalMonths !== undefined && !(Number.isInteger(patch.intervalMonths) && (patch.intervalMonths as number) > 0)) throw new HttpError(400, "intervalMonths must be a whole number above 0.");
  return patch as api.AssetPatch;
}

/** POST /assets: rows as the import screen reads them, checked the same way. */
async function addAssets(db: DbState, body: unknown) {
  const list = Array.isArray(body) ? body : [body];
  if (!list.length || list.some((x) => !x || typeof x !== "object")) throw new HttpError(400, "Send an asset object, or a list of them.");
  if (list.length > 5000) throw new HttpError(400, "5000 assets at most per request.");
  const header = IMPORT_FIELDS.map((f) => f.key);
  const keyOf = (k: string) => IMPORT_FIELDS.find((f) => f.key.toLowerCase() === k.toLowerCase() || f.label.toLowerCase() === k.toLowerCase() || (k.toLowerCase() === "description" && f.key === "name"))?.key;
  const unknownKeys = new Set<string>();
  const rows = (list as Record<string, unknown>[]).map((o) => {
    const cells = header.map(() => "");
    for (const [k, v] of Object.entries(o)) {
      const key = keyOf(k);
      if (!key) unknownKeys.add(k);
      else cells[header.indexOf(key)] = v === null || v === undefined ? "" : String(v);
    }
    return cells;
  });
  if (unknownKeys.size) throw new HttpError(400, `Unknown fields: ${[...unknownKeys].join(", ")}. See GET /api/v1/fields.`);
  const mapping = Object.fromEntries(header.map((k, i) => [k, i]));
  const firstType = db.taxonomy.find((t) => t.active !== false);
  const checked = checkImportRows(db, rows, mapping, { typeId: firstType?.id ?? "", subtypeId: firstType?.subtypes[0]?.id ?? "" });
  const bad = checked.filter((c) => c.problems.length || !c.row);
  if (bad.length) {
    throw new HttpError(
      422,
      `Nothing was added. ${bad.length} item${bad.length === 1 ? " has" : "s have"} problems: ` + bad.map((b) => `#${b.line - 1}: ${b.problems.join("; ")}`).join(" | ")
    );
  }
  const n = await api.importAssets(
    checked.map((c) => c.row!),
    { fileName: "the local API", skipped: 0 }
  );
  return { added: n, ids: checked.map((c) => c.row!.asset.id) };
}

/** Answers one request as the key's user. */
export async function handleApiRequest(req: ApiRequest): Promise<ApiAnswer> {
  try {
    const db = getState();
    const key = db.apiKeys.find((k) => k.id === req.keyId);
    if (!key || !key.active) throw new HttpError(401, "That API key was revoked.");
    const user = db.users.find((u) => u.id === key.userId);
    const role = roleOf(db, key.userId);
    if (!user?.active || !role.active) throw new HttpError(403, "The key's user is inactive or has no active role.");
    api.touchApiKey(key.id);
    const uid = user.id;
    const path = req.path.replace(/\/+$/, "") || "/";
    const m = /^\/api\/v1(\/.*)?$/.exec(path);
    if (!m) throw new HttpError(404, "The API is under /api/v1.");
    const parts = (m[1] ?? "").split("/").filter(Boolean).map(decodeURIComponent);
    const route = `${req.method} /${parts.map((p, i) => (i % 2 === 1 && parts[0] === "assets" ? ":id" : p)).join("/")}`;
    const as = <T>(f: () => Promise<T>) => api.runAs(uid, f);

    switch (route) {
      case "GET /":
        return ok({
          app: "Calibration Suite",
          user: user.name,
          role: role.name,
          sees: scopeSummary(db, uid),
          canChange: role.permissions,
        });
      case "GET /fields":
        return ok(IMPORT_FIELDS.map((f) => ({ field: f.key, label: f.label, required: !!f.required })));
      case "GET /assets": {
        let list = assetsIn(db, uid);
        if (req.query.includeInactive !== "true") list = list.filter((a) => a.lifecycle === "Active");
        if (req.query.status) {
          const want = req.query.status.split(",").map((s) => s.trim().toLowerCase());
          list = list.filter((a) => want.includes(a.status.toLowerCase()));
        }
        if (req.query.department) list = list.filter((a) => a.department.toLowerCase() === req.query.department.toLowerCase());
        if (req.query.search) {
          const q = req.query.search.toLowerCase();
          list = list.filter((a) => [a.id, a.name, a.model, a.serial, a.manufacturer, a.rfidTag ?? "", a.legacyId ?? ""].some((x) => x.toLowerCase().includes(q)));
        }
        const offset = num(req.query.offset, 0, 1e9);
        const limit = num(req.query.limit, 500, 5000);
        return ok({ total: list.length, offset, items: list.slice(offset, offset + limit).map(assetOut) });
      }
      case "GET /assets/:id": {
        const a = findAsset(db, uid, parts[1]);
        const last = db.records.filter((r) => r.assetId === a.id).sort((x, y) => y.date.localeCompare(x.date))[0];
        return ok({ ...assetOut(a), latestCalibration: last ? recordOut(last) : null });
      }
      case "GET /assets/:id/records": {
        const a = findAsset(db, uid, parts[1]);
        return ok(db.records.filter((r) => r.assetId === a.id).sort((x, y) => y.date.localeCompare(x.date)).map(recordOut));
      }
      case "POST /assets":
        need(db, uid, "assets.edit");
        return { status: 201, body: await as(() => addAssets(db, parseBody(req))) };
      case "PATCH /assets/:id": {
        need(db, uid, "assets.edit");
        const a = findAsset(db, uid, parts[1]);
        const body = parseBody(req);
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Send an object with the fields to change.");
        const patch = patchFrom(db, body as Record<string, unknown>);
        const { version, ...rest } = patch as api.AssetPatch & { version?: number };
        const saved = await as(() => api.updateAsset(a.id, rest, typeof version === "number" ? version : undefined));
        return ok(assetOut(buildAssetView(getState(), saved, todayLocal())));
      }
      case "POST /assets/:id/notes": {
        const a = findAsset(db, uid, parts[1]);
        const body = parseBody(req) as { text?: unknown };
        if (typeof body?.text !== "string" || !body.text.trim()) throw new HttpError(400, 'Send { "text": "…" }.');
        const note = await as(() => api.addNote({ type: "Asset", id: a.id }, String(body.text)));
        return { status: 201, body: { id: note.id, text: note.text, createdAt: note.createdAt } };
      }
      case "POST /assets/:id/checkout": {
        need(db, uid, "loans");
        const a = findAsset(db, uid, parts[1]);
        const body = parseBody(req) as { person?: unknown; dueBack?: unknown; note?: unknown };
        const want = String(body?.person ?? "").trim().toLowerCase();
        const person = db.people.find((p) => p.active && (p.id.toLowerCase() === want || p.name.toLowerCase() === want));
        if (!person) throw new HttpError(400, `No person "${body?.person ?? ""}". See GET /api/v1/people.`);
        const loan = await as(() => api.checkOutAsset(a.id, { personId: person.id, expectedReturn: body.dueBack ? String(body.dueBack) : undefined, note: body.note ? String(body.note) : undefined }));
        return { status: 201, body: { id: loan.id, assetId: a.id, person: person.name, outAt: loan.outAt, dueBack: loan.expectedReturn ?? null } };
      }
      case "POST /assets/:id/checkin": {
        need(db, uid, "loans");
        const a = findAsset(db, uid, parts[1]);
        const body = (req.body?.trim() ? parseBody(req) : {}) as { damaged?: unknown; note?: unknown };
        await as(() => api.checkInAsset(a.id, { damaged: body.damaged === true, note: body.note ? String(body.note) : undefined }));
        return ok({ assetId: a.id, checkedIn: true });
      }
      case "GET /checkouts": {
        const seen = filterState(db, uid);
        return ok(
          seen.checkOuts
            .filter((c) => !c.returnedAt)
            .map((c) => ({ id: c.id, assetId: c.assetId, person: db.people.find((p) => p.id === c.personId)?.name ?? null, outAt: c.outAt, dueBack: c.expectedReturn ?? null, late: !!c.expectedReturn && c.expectedReturn < todayLocal() }))
        );
      }
      case "GET /records": {
        let recs = filterState(db, uid).records;
        if (req.query.assetId) recs = recs.filter((r) => r.assetId.toLowerCase() === req.query.assetId.toLowerCase());
        if (req.query.since) recs = recs.filter((r) => r.date >= req.query.since);
        recs = [...recs].sort((x, y) => y.date.localeCompare(x.date));
        return ok({ total: recs.length, items: recs.slice(0, num(req.query.limit, 500, 5000)).map(recordOut) });
      }
      case "GET /alerts":
        return ok(computeAlerts(filterState(db, uid), todayLocal()).map((a) => ({ kind: a.kind, title: a.title, detail: a.detail, about: a.target })));
      case "GET /departments":
        return ok(db.departments.filter((d) => d.active).map((d) => ({ id: d.id, name: d.name })));
      case "GET /people":
        return ok(db.people.filter((p) => p.active).map((p) => ({ id: p.id, name: p.name, department: db.departments.find((d) => d.id === p.departmentId)?.name ?? null })));
      case "GET /locations":
        return ok(db.locations.filter((l) => l.active).map((l) => ({ id: l.id, name: locationLabel(db.locations, l.id) })));
      case "GET /types":
        return ok(db.taxonomy.filter((t) => t.active !== false).map((t) => ({ id: t.id, name: t.name, subtypes: t.subtypes.filter((s) => s.active !== false).map((s) => ({ id: s.id, name: s.name })) })));
      default:
        throw new HttpError(404, `There's no ${req.method} ${path}.`);
    }
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { error: e.message } };
    const msg = e instanceof Error ? e.message : String(e);
    if (/doesn't allow|isn't one your role can see/.test(msg)) return { status: 403, body: { error: msg } };
    if (/no longer exists|not found/i.test(msg)) return { status: 404, body: { error: msg } };
    if (/changed since|newer|version/i.test(msg)) return { status: 409, body: { error: msg } };
    return { status: 400, body: { error: msg } };
  }
}

const ok = (body: unknown): ApiAnswer => ({ status: 200, body });

function need(db: DbState, uid: string, perm: Permission) {
  if (!can(db, perm, uid)) throw new HttpError(403, `The key's user (${roleOf(db, uid).name}) can't do this: it needs "${perm}" permission.`);
}

// ---------------------------------------------------------------------------------------------
// Running it in the desktop app
// ---------------------------------------------------------------------------------------------

export interface ApiStatus {
  running: boolean;
  url?: string | null;
  error?: string | null;
}

let listening = false;

/** Starts answering requests (once) and starts or stops the server to match the settings. */
export async function applyApiSettings(): Promise<ApiStatus> {
  const s = getState().settings;
  if (!listening) {
    listening = true;
    await listen<ApiRequest>("api-request", async (ev) => {
      const a = await handleApiRequest(ev.payload);
      await invoke("api_reply", { id: ev.payload.id, status: a.status, body: JSON.stringify(a.body) });
    });
  }
  if (!s.apiEnabled) return invoke<ApiStatus>("api_stop");
  return invoke<ApiStatus>("api_start", { port: s.apiPort, lan: s.apiLan });
}

export const apiStatus = () => invoke<ApiStatus>("api_status");
export const makeKeySecret = (keyId: string) => invoke<string>("api_create_key", { keyId });
export const forgetKeySecret = (keyId: string) => invoke<void>("api_revoke_key", { keyId });
