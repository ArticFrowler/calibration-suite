import { checkPassword, hasPassword } from "../data/auth";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Clock,
  Info,
  Lock,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Save,
  ShieldCheck,
  Tag,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { Modal } from "./ui/Modal";
import { LabelPrintModal } from "./LabelPrintModal";
import { ReasonModal } from "./AssignAssetsModals";
import { AttachmentLink } from "./ui/FilePicker";
import { AssetView, CalibrationRecord, CalibrationSheetTemplate, RunSession, TestPoint } from "../types/metrology";
import * as api from "../data/api";
import { useCurrentUser, useDb, useFormatDate } from "../data/hooks";
import { latestRecordFor, standardHas17025, templateMatchScore, userName } from "../data/views";
import { evaluateToleranceFormula, formatAtResolution, formatMetrologyNumber, parseReading } from "../utils/metrologyMath";
import { threadFromText } from "../utils/budget";
import { formatLocalDate, formatLocalDateTime } from "../utils/dates";
import { standardBlockReason } from "../utils/status";
import { fitsNeed, needLabel, needsOf, stdsOfPoint } from "../utils/standards";
import { likelyStandards } from "../utils/planning";
import { applyCalcs, evaluatePoint, EvalContext, isMeasured, PointEval, ReadingEval, rowKey, rowText, toFlag, toPointResult } from "../utils/runEval";
import { withToast } from "../utils/notify";

/**
 * The calibration run (D10, D9, G2, D6 steps 6-9, B8).
 *
 * Page 1, Datasheet & procedure: pick the unit, sheet and standards, Start, then enter readings
 * with the procedure beside them. Enter moves down a column.
 * Page 2, Calibration information: who and when, conditions, standards and the NIST line,
 * results, notes, the data-entry sessions, and Finalize.
 *
 * Once started, the run is a draft: it autosaves when left idle (Settings), each stretch of typing is
 * logged as a session with the rows really changed in it, and closing offers to keep the draft.
 */

interface Props {
  isOpen: boolean;
  assets: AssetView[];
  templates: CalibrationSheetTemplate[];
  preselectedAssetId?: string;
  onClose: () => void;
  /** Called with the saved record after Finalize. */
  onFinalized: (record: CalibrationRecord) => void;
  /** Opens the Sheet Designer prefilled for this unit's make and model. */
  onMakeSheet?: (asset: AssetView) => void;
}

/** Sheets that fit the unit, best first: same make and model, then all-models for the subtype, then the subtype. */
function rankTemplates(asset: AssetView, templates: CalibrationSheetTemplate[]) {
  return templates
    .filter((t) => t.active)
    .map((t) => ({ t, score: templateMatchScore(asset, t) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.t);
}

const NO_IDS: string[] = [];

function buildPoints(template: CalibrationSheetTemplate | undefined): TestPoint[] {
  if (!template) return [];
  return applyCalcs(buildRaw(template));
}

function buildRaw(template: CalibrationSheetTemplate): TestPoint[] {
  return template.sections.flatMap((sec) =>
    sec.rows.map((row) => ({
      id: row.id,
      sectionName: sec.functionName,
      uut: sec.uut,
      rowKind: row.rowKind,
      tag: row.tag,
      formula: row.formula,
      parameter: row.parameter,
      nominal: row.outputNominal,
      unit: row.outputUnit,
      tolerancePlusMinus: evaluateToleranceFormula(row.toleranceSpec, row.outputNominal, row.fullScale, row.outputUnit).value,
      toleranceSpec: row.toleranceSpec,
      toleranceDirection: row.toleranceDirection,
      fullScale: row.fullScale,
      referenceAssetId: "",
      // Readings start empty: nothing is recorded until the technician types it. Entered values
      // with a preset (a wire size, a pitch) start at it.
      asFound: row.rowKind === "input" && row.presetValue !== undefined ? String(row.presetValue) : "",
      asLeft: "",
      // The template row's resolution (or nothing); at Finalize it becomes the resolution used.
      resolution: row.resolution,
      instructions: row.instructions,
    }))
  );
}

interface OpenSession {
  startedAt: string;
  keys: Map<string, string>;
  texts: Map<string, string>;
}

const nowText = () => formatLocalDateTime(new Date());
const pointLabel = (p: TestPoint) => `${p.sectionName} › ${p.parameter}`;

export function NewCalibrationModal({ isOpen, assets, templates, preselectedAssetId, onClose, onFinalized, onMakeSheet }: Props) {
  const db = useDb();
  const currentUser = useCurrentUser();
  const { uncertaintyOn, pocOn, pocWarnLevel, pocReviewLevel, muK, idleAutosaveMinutes } = db.settings;
  const showPoc = uncertaintyOn && pocOn;

  const [page, setPage] = useState<0 | 1>(0);
  const [assetId, setAssetId] = useState(preselectedAssetId || "");
  const [templateId, setTemplateId] = useState("");
  /** Standards chosen for the run; the first is used by points that don't pick their own. */
  const [started, setStarted] = useState(false);
  const startedRef = useRef(false);
  startedRef.current = started;
  const [draftId, setDraftId] = useState<string | undefined>();
  const [startedAt, setStartedAt] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [points, setPoints] = useState<TestPoint[]>([]);
  const [tempC, setTempC] = useState("");
  const [humidityPct, setHumidityPct] = useState("");
  const [tempEndC, setTempEndC] = useState("");
  const [humidityEndPct, setHumidityEndPct] = useState("");
  const [notes, setNotes] = useState("");
  const [sealIt, setSealIt] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [lastSaved, setLastSaved] = useState<{ at: string; how: string } | null>(null);
  const [resumedFrom, setResumedFrom] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [showProcedure, setShowProcedure] = useState(true);
  const [askClose, setAskClose] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The record just finalized: shows the done panel (print a label, then close). */
  const [done, setDone] = useState<CalibrationRecord | null>(null);
  const [printing, setPrinting] = useState(false);
  const fd = useFormatDate();

  // Refs so timers and callbacks always see the latest values.
  const pointsRef = useRef(points);
  pointsRef.current = points;
  const session = useRef<OpenSession | null>(null);
  const idleTimer = useRef<number | undefined>(undefined);
  const tableRef = useRef<HTMLDivElement>(null);

  const asset = assets.find((a) => a.id === assetId);
  const candidates = useMemo(() => (asset ? rankTemplates(asset, templates) : []), [asset, templates]);
  const template = db.templates.find((t) => t.id === templateId) ?? db.templateHistory.find((t) => t.id === templateId);
  const procedure = db.procedures.find((p) => p.id === template?.procedureId);
  const sop = db.attachments.find((a) => a.id === procedure?.sopAttachmentId && a.active);
  // Standards are picked per function (section): kept on every measured point of that section.
  const sectionNames = useMemo(() => [...new Set(points.map((p) => p.sectionName))], [points]);
  const stdsBySection = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const p of points) if (isMeasured(p) && !m.has(p.sectionName)) m.set(p.sectionName, stdsOfPoint(p));
    return m;
  }, [points]);
  // A function needs a standard unless it's only checks (nothing is measured).
  const sectionNeedsStd = (name: string) => points.some((p) => p.sectionName === name && (p.rowKind === "datapoint" || p.rowKind === "input" || p.rowKind === "calc"));
  const standardIds = useMemo(() => [...new Set([...stdsBySection.values()].flat())], [stdsBySection]);
  const runStandardId = standardIds[0] ?? "";
  const missingStdSections = sectionNames.filter((n) => sectionNeedsStd(n) && !(stdsBySection.get(n) ?? []).length);
  const setSectionStds = (name: string, ids: string[]) => {
    const had = (stdsBySection.get(name) ?? []).length > 0;
    setPoints((prev) => prev.map((p) => (p.sectionName === name && isMeasured(p) ? { ...p, referenceAssetIds: ids, referenceAssetId: ids[0] ?? "" } : p)));
    if (startedRef.current) touchRef.current();
    // The function just unlocked: put the cursor on its first empty reading.
    if (!had && ids.length && startedRef.current) {
      const first = pointsRef.current.find((p) => p.sectionName === name && (p.rowKind === "datapoint" || p.rowKind === "input") && !p.asFound.trim());
      if (first) window.setTimeout(() => tableRef.current?.querySelector<HTMLInputElement>(`input[data-runrow="${first.id}"][data-runcol="found"]`)?.focus(), 60);
    }
  };

  // ----- standards (G2) -----
  const standardChoices = useMemo(
    () =>
      assets
        .filter((a) => a.isStandard && a.id !== assetId)
        .map((a) => ({ asset: a, blocked: standardBlockReason(a), has17025: standardHas17025(db, a.id) })),
    [assets, assetId, db]
  );
  const stdInfo = useCallback(
    (id: string) => {
      const c = standardChoices.find((x) => x.asset.id === id);
      const latest = latestRecordFor(db.records, id);
      return {
        label: c ? `${c.asset.id} (${c.asset.manufacturer} ${c.asset.model})` : id,
        cert: latest?.certNumber ?? "",
        due: c?.asset.dueDate ?? "",
        has17025: c?.has17025 ?? false,
        blocked: c ? c.blocked : "not marked as a standard",
      };
    },
    [standardChoices, db.records]
  );

  // ----- open / reset / resume -----
  const loadedFor = useRef<string>("");
  useEffect(() => {
    if (!isOpen) {
      loadedFor.current = "";
      return;
    }
    const want = preselectedAssetId || assetId || assets.find((a) => a.lifecycle === "Active")?.id || "";
    if (want !== assetId) setAssetId(want);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, preselectedAssetId]);

  useEffect(() => {
    if (!isOpen || !assetId || loadedFor.current === assetId) return;
    loadedFor.current = assetId;
    window.clearTimeout(idleTimer.current);
    session.current = null;
    setPage(0);
    setDirty(false);
    setFocusedId(null);
    const d = db.drafts.find((x) => x.active && x.assetId === assetId);
    if (d) {
      // Resume the saved run exactly as it was left.
      setTemplateId(d.templateId);
      // Older drafts kept one run standard: give it to every function that had none.
      setPoints(applyCalcs(d.points.map((p) => (isMeasured(p) && !stdsOfPoint(p).length && d.runStandardId ? { ...p, referenceAssetId: d.runStandardId, referenceAssetIds: [d.runStandardId] } : p))));
      setStarted(true);
      setDraftId(d.id);
      setStartedAt(d.startedAt);
      setElapsed(d.elapsedSeconds);
      setTempC(d.tempC);
      setHumidityPct(d.humidityPct);
      setTempEndC(d.tempEndC);
      setHumidityEndPct(d.humidityEndPct);
      setNotes(d.notes);
      setLastSaved({ at: d.updatedAt, how: "saved" });
      setResumedFrom(
        d.correctsRecordId
          ? `Correcting ${d.correctsRecordId} (calibrated ${d.originalDate}): ${d.correctionNote}. Finalizing makes a corrected record with the same date; the original is kept.`
          : `Resumed the calibration started ${d.startedAt.slice(0, 16)} by ${userName(db, d.technicianId)} (${d.sessions.length} session${d.sessions.length === 1 ? "" : "s"} so far).`
      );
    } else {
      setStarted(false);
      setDraftId(undefined);
      setStartedAt("");
      setElapsed(0);
      setTempC("");
      setHumidityPct("");
      setTempEndC("");
      setHumidityEndPct("");
      setNotes("");
      setLastSaved(null);
      setResumedFrom(null);
      const a = assets.find((x) => x.id === assetId);
      const best = a ? rankTemplates(a, templates)[0] : undefined;
      setTemplateId(best?.id ?? "");
      setPoints(buildPoints(best));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, assetId]);

  // A sheet made from here (Make one for this model) shows up without reopening.
  const candidateKey = candidates.map((t) => `${t.id}:${t.revision}`).join("|");
  useEffect(() => {
    if (!isOpen || started || !asset) return;
    const keep = candidates.find((t) => t.id === templateId);
    const t = keep ?? candidates[0];
    if (t?.id !== templateId) setTemplateId(t?.id ?? "");
    setPoints(buildPoints(t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidateKey]);

  // Timer: counts data-entry time while the run is open.
  useEffect(() => {
    if (!isOpen || !started) return;
    const t = window.setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [isOpen, started]);

  // ----- evaluation (cached per point so typing in one row doesn't redo the others) -----
  const evalCtx: EvalContext = useMemo(
    () => ({
      runStandardId,
      tables: db.uncertaintyTables,
      asset,
      userId: currentUser.id,
      uncertaintyOn,
      pocOn,
      warnLevel: pocWarnLevel,
      reviewLevel: pocReviewLevel,
      muK,
    }),
    [runStandardId, db.uncertaintyTables, asset, currentUser.id, uncertaintyOn, pocOn, pocWarnLevel, pocReviewLevel, muK]
  );
  // What a modular budget can take from the run: the thread size and pitch in the sheet's or the
  // item's name, and the values of each function's tagged rows (wire size W, pitch P…).
  const designation = useMemo(() => threadFromText([template?.name, asset?.name, asset?.model].filter(Boolean).join(" ")), [template?.name, asset?.name, asset?.model]);
  const tagsBySection = useMemo(() => {
    const m = new Map<string, Record<string, number>>();
    for (const p of points) {
      if (!p.tag || (p.rowKind !== "input" && p.rowKind !== "calc")) continue;
      const v = parseReading(p.asFound);
      if (v === null) continue;
      m.set(p.sectionName, { ...(m.get(p.sectionName) ?? {}), [p.tag]: v });
    }
    return m;
  }, [points]);
  const inputsFor = useCallback(
    (p: TestPoint): Record<string, number> => ({ ...(threadFromText(p.parameter) ?? designation ?? {}), ...(tagsBySection.get(p.sectionName) ?? {}) }),
    [designation, tagsBySection]
  );
  const cache = useMemo(() => new WeakMap<TestPoint, { key: string; ev: PointEval }>(), [evalCtx]);
  const evals = useMemo(() => {
    const m = new Map<string, PointEval>();
    for (const p of points) {
      const inputs = inputsFor(p);
      const key = JSON.stringify(inputs);
      let hit = cache.get(p);
      if (!hit || hit.key !== key) {
        hit = { key, ev: evaluatePoint(p, evalCtx, inputs) };
        cache.set(p, hit);
      }
      m.set(p.id, hit.ev);
    }
    return m;
  }, [points, cache, evalCtx, inputsFor]);

  // Rows judged against a tolerance with a standard (points, and calculated rows with a tolerance).
  const dataPoints = points.filter((p) => p.rowKind === "datapoint" || (p.rowKind === "calc" && p.toleranceSpec.trim() !== ""));
  const measured = points.filter(isMeasured);
  const summary = useMemo(() => {
    const s = { pass: 0, warning: 0, review: 0, fail: 0, foundOot: 0, foundFlagged: 0, missing: 0, problems: 0, noCpu: 0, waiting: 0 };
    for (const p of measured) {
      const ev = evals.get(p.id)!;
      const st = ev.final.state;
      if (st === "PASS") s.pass++;
      if (st === "WARNING") s.warning++;
      if (st === "REVIEW") s.review++;
      if (st === "FAIL") s.fail++;
      if (ev.found.state === "FAIL") s.foundOot++;
      if (ev.found.state === "WARNING" || ev.found.state === "REVIEW") s.foundFlagged++;
      if (ev.found.state === "PENDING") {
        if (p.rowKind === "calc") s.waiting++;
        else s.missing++;
      }
      if (["INVALID", "SPEC_ERROR"].includes(ev.found.state) || ["INVALID", "SPEC_ERROR"].includes(ev.left.state)) s.problems++;
      if (uncertaintyOn && ev.cpu === undefined && (p.rowKind === "datapoint" || (p.rowKind === "calc" && p.toleranceSpec.trim()))) s.noCpu++;
    }
    return s;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [evals, uncertaintyOn]);

  // Standards actually used by the points, and the NIST line (G2 step 9).
  const usedStandardIds = Array.from(new Set(measured.flatMap((p) => stdsOfPoint(p))));
  const nistPrints = usedStandardIds.some((id) => stdInfo(id).has17025);
  const asteriskPoints = nistPrints ? dataPoints.filter((p) => stdsOfPoint(p).some((id) => !stdInfo(id).has17025)) : [];
  const blockedUsed = usedStandardIds.filter((id) => stdInfo(id).blocked);

  // ----- sessions and drafts (D6 steps 6-9) -----
  const draftInput = (pts = pointsRef.current): api.RunDraftInput => ({
    assetId,
    templateId,
    templateRevision: template?.revision ?? 0,
    runStandardId,
    points: pts,
    tempC,
    humidityPct,
    tempEndC,
    humidityEndPct,
    notes,
    startedAt,
    elapsedSeconds: elapsed,
    technicianId: currentUser.id,
  });

  /** Closes the open session: counts only rows whose values really differ from its start. */
  const closeSession = (endedBy: RunSession["endedBy"]): RunSession | undefined => {
    const open = session.current;
    if (!open) return undefined;
    session.current = null;
    const snapshot = pointsRef.current
      .filter((p) => isMeasured(p) && p.rowKind !== "calc" && rowKey(p) !== open.keys.get(p.id))
      .map((p) => ({ point: pointLabel(p), before: open.texts.get(p.id) ?? "—", after: rowText(p) }));
    return { userId: currentUser.id, startedAt: open.startedAt, endedAt: nowText(), rowsEdited: snapshot.length, snapshot, endedBy };
  };

  const saveDraft = async (endedBy: RunSession["endedBy"], quiet = false) => {
    window.clearTimeout(idleTimer.current);
    const s = closeSession(endedBy);
    try {
      const p = api.saveRunDraft(draftInput(), s);
      const d = quiet ? await p : await withToast(p, "Draft saved");
      setDraftId(d.id);
      setDirty(false);
      setLastSaved({ at: nowText(), how: endedBy === "Idle" ? "autosaved" : "saved" });
      return true;
    } catch {
      return false;
    }
  };
  const saveDraftRef = useRef(saveDraft);
  saveDraftRef.current = saveDraft;

  const touch = () => {
    setDirty(true);
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => void saveDraftRef.current("Idle", true), Math.max(1, idleAutosaveMinutes) * 60_000);
  };
  useEffect(() => () => window.clearTimeout(idleTimer.current), []);

  const updatePoint = useCallback(
    (id: string, patch: Partial<TestPoint>) => {
      if (!session.current) {
        // The first edit after a save opens a new session, remembering every row as it was.
        const keys = new Map<string, string>();
        const texts = new Map<string, string>();
        for (const p of pointsRef.current) {
          keys.set(p.id, rowKey(p));
          texts.set(p.id, rowText(p));
        }
        session.current = { startedAt: nowText(), keys, texts };
      }
      setPoints((prev) => applyCalcs(prev.map((p) => (p.id === id ? { ...p, ...patch } : p))));
      touchRef.current();
    },
    []
  );
  // "Transfer": the unit wasn't adjusted, so As Left = As Found. Fills only empty As Left boxes.
  const transferable = (section?: string) =>
    pointsRef.current.filter(
      (p) =>
        (p.rowKind === "datapoint" || p.rowKind === "check") &&
        (section === undefined || p.sectionName === section) &&
        p.asFound.trim() !== "" &&
        p.asLeft.trim() === ""
    );
  const transfer = (section?: string) => {
    for (const p of transferable(section)) updatePoint(p.id, { asLeft: p.asFound.trim() });
  };
  const touchRef = useRef(touch);
  touchRef.current = touch;

  const start = async () => {
    if (!asset || !template) return;
    const at = nowText();
    setStarted(true);
    setStartedAt(at);
    setElapsed(0);
    setBusy(true);
    try {
      const d = await api.saveRunDraft({ ...draftInput(), startedAt: at, elapsedSeconds: 0 });
      setDraftId(d.id);
      setLastSaved({ at, how: "saved" });
    } catch {
      // Keeps going unsaved; the next save tries again.
    } finally {
      setBusy(false);
    }
    window.setTimeout(() => (tableRef.current?.querySelector('input[data-runcol="found"]') as HTMLInputElement | null)?.focus(), 50);
  };

  // ----- close / discard -----
  const requestClose = () => {
    if (!started) return onClose();
    if (dirty || session.current) return setAskClose(true);
    onClose();
  };

  // ----- environment (B8: numbers in range, never silently defaulted) -----
  const envCheck = (t: string, label: string, min: number, max: number, required: boolean) => {
    if (!t.trim()) return required ? `Enter the ${label}` : null;
    const n = parseReading(t);
    return n === null || n < min || n > max ? `${label[0].toUpperCase()}${label.slice(1)} must be between ${min} and ${max}` : null;
  };
  const envErrors = [
    envCheck(tempC, "temperature (°C) at the start", 0, 50, true),
    envCheck(humidityPct, "humidity (% RH) at the start", 0, 100, true),
    envCheck(tempEndC, "temperature (°C) at the end", 0, 50, false),
    envCheck(humidityEndPct, "humidity (% RH) at the end", 0, 100, false),
  ].filter(Boolean) as string[];

  const blockers = [
    !started && "Start the calibration first",
    summary.missing > 0 && `${summary.missing} row${summary.missing === 1 ? "" : "s"} still need an As Found reading or check`,
    summary.waiting > 0 && `${summary.waiting} calculated row${summary.waiting === 1 ? " is" : "s are"} waiting for the readings their formula uses`,
    summary.problems > 0 && `${summary.problems} point${summary.problems === 1 ? "" : "s"} have a reading or spec that can't be read`,
    missingStdSections.length > 0 && `Pick the standard used for ${missingStdSections.join(", ")}`,
    blockedUsed.length > 0 && `Standard ${blockedUsed.map((id) => `${id} (${stdInfo(id).blocked})`).join(", ")} can't be used right now`,
    ...envErrors,
  ].filter(Boolean) as string[];

  /** Finalize asks first: the user's password, or an explicit "yes" (Settings › Calibration). */
  const [checking, setChecking] = useState(false);
  const finalize = async () => {
    if (!asset || blockers.length || busy) return;
    setChecking(true);
  };
  const finalizeConfirmed = async () => {
    setChecking(false);
    if (!asset || blockers.length || busy) return;
    window.clearTimeout(idleTimer.current);
    const end = new Date();
    let anyAdjusted = false;
    const testPoints: TestPoint[] = measured.map((p) => {
      const ev = evals.get(p.id)!;
      if (ev.adjusted) anyAdjusted = true;
      const { cpuTyped: _typed, calcError: _ce, ...rest } = p;
      void _typed;
      void _ce;
      const judged = p.rowKind === "datapoint" || (p.rowKind === "calc" && p.toleranceSpec.trim() !== "");
      if (!judged) {
        // Checks, written-down values and untoleranced calculations: kept as they are, no standard or uncertainty.
        return {
          ...rest,
          referenceAssetId: undefined,
          asFound: p.asFound.trim(),
          asLeft: p.asLeft.trim() || p.asFound.trim(),
          asFoundSource: "Typed",
          asLeftSource: "Typed",
          resolution: undefined,
          asFoundResult: toPointResult(ev.found.state),
          asLeftResult: toPointResult(ev.final.state),
        };
      }
      const std = stdInfo(ev.standardId);
      const ids = stdsOfPoint(p);
      return {
        ...rest,
        referenceAssetId: ev.standardId,
        referenceAssetIds: ids.length > 1 ? ids : undefined,
        standardsSnapshot: ids.map((id) => {
          const si = stdInfo(id);
          return { id, cert: si.cert, due: si.due, has17025: si.has17025 };
        }),
        standardCertSnapshot: std.cert,
        standardDueSnapshot: std.due,
        standardHas17025: std.has17025,
        // A blank As Left means no adjustment: As Left = As Found.
        asFound: p.asFound.trim(),
        asLeft: p.asLeft.trim() || p.asFound.trim(),
        asFoundSource: "Typed",
        asLeftSource: "Typed",
        tolerancePlusMinus: ev.tolerance,
        lowLimit: ev.low,
        highLimit: ev.high,
        cpu: ev.cpu,
        cpuK: ev.cpuK,
        cpuSource: ev.cpuSource,
        resolution: ev.resolution,
        k: ev.mu !== undefined ? muK : undefined,
        mu: ev.mu,
        tur: ev.tur,
        pocFound: ev.found.poc,
        poc: ev.final.poc,
        flagFound: toFlag(ev.found.state),
        flagLeft: toFlag(ev.final.state),
        asFoundResult: toPointResult(ev.found.state),
        asLeftResult: toPointResult(ev.final.state),
      };
    });
    const warningCount = dataPoints.filter((p) => [evals.get(p.id)!.found.state, evals.get(p.id)!.final.state].includes("WARNING")).length;
    const reviewCount = dataPoints.filter((p) => [evals.get(p.id)!.found.state, evals.get(p.id)!.final.state].includes("REVIEW")).length;
    const tempNum = parseReading(tempC)!;
    const rhNum = parseReading(humidityPct)!;
    const record: api.RecordDraft = {
      assetId: asset.id,
      assetName: asset.name,
      assetModel: `${asset.manufacturer} ${asset.model}`,
      serial: asset.serial,
      date: formatLocalDate(end),
      technician: currentUser.name,
      technicianId: currentUser.id,
      draftId,
      standardUsed: usedStandardIds.map((id) => stdInfo(id).label).join("; "),
      standardCert: stdInfo(runStandardId).cert,
      tempC: tempNum,
      humidityPct: rhNum,
      conditionsEnd:
        tempEndC.trim() && humidityEndPct.trim() ? { tempC: parseReading(tempEndC)!, humidityPct: parseReading(humidityEndPct)! } : undefined,
      durationSeconds: Math.max(1, elapsed),
      overallStatus: summary.fail > 0 ? "Fail" : anyAdjusted ? "Adjusted & Pass" : "Pass",
      asFoundStatus: summary.foundOot > 0 ? "Out of Tolerance" : "In Tolerance",
      warningCount,
      reviewCount,
      needsReview: reviewCount > 0,
      templateId: template?.id,
      templateRevision: template?.revision,
      procedureSnapshot: procedure ? `${procedure.number} Rev ${procedure.revision || "—"}` : undefined,
      notes: notes.trim() || undefined,
      sealed: template?.canBeSealed && sealIt && summary.fail === 0 ? true : undefined,
      settingsSnapshot: { uncertaintyOn, pocOn, warnLevel: pocWarnLevel, reviewLevel: pocReviewLevel },
      testPoints,
    };
    setBusy(true);
    try {
      const saved = await withToast(api.finalizeCalibration(record, end, closeSession("Finalized")), "Calibration finalized");
      onFinalized(saved);
      // Stays open on a "done" panel so the technician can print the gauge's label first.
      setDone(saved);
    } catch {
      // The toast says why; the run stays open with everything in it.
    } finally {
      setBusy(false);
    }
  };

  // ----- keyboard: Enter / ↓ moves down a column, Shift+Enter / ↑ moves up -----
  const moveFrom = useCallback((el: HTMLInputElement, dir: 1 | -1) => {
    const root = tableRef.current;
    if (!root) return;
    const order = ["found", "left", "cpu"];
    const col = el.dataset.runcol ?? "found";
    const inCol = (c: string) => Array.from(root.querySelectorAll<HTMLInputElement>(`input[data-runcol="${c}"]:not(:disabled)`));
    const list = inCol(col);
    const i = list.indexOf(el);
    let target = list[i + dir];
    if (!target && dir === 1) {
      // Past the last row: on to the top of the next column (As Found → As Left).
      const next = order[order.indexOf(col) + 1];
      if (next) target = inCol(next)[0];
    }
    if (target) {
      target.focus();
      target.select();
      target.scrollIntoView({ block: "nearest" });
    }
  }, []);

  const focused = points.find((p) => p.id === focusedId);
  const focusPoint = (id: string) => {
    const el = tableRef.current?.querySelector<HTMLInputElement>(`input[data-runrow="${id}"][data-runcol="found"]`);
    if (el && !el.disabled) {
      el.focus();
      el.scrollIntoView({ block: "center" });
    }
    setFocusedId(id);
  };

  const canStart = Boolean(asset && template && measured.length);
  const startBlock = !asset ? "Choose the unit" : !template ? "No sheet fits this unit" : null;
  // The kinds of standard the sheet needs, and which chosen standard covers each.
  const needs = needsOf(db, template);
  const unmetNeeds = needs.filter((n) => !standardIds.some((id) => {
    const a = standardChoices.find((c) => c.asset.id === id)?.asset;
    return a && fitsNeed(a, n);
  }));
  // Standards that fit a function: needs whose "used for" names it (or say nothing), then the rest.
  const needsFor = (section: string) => {
    // A need belongs to a function when its "used for" names that function; a need that
    // names no function at all (e.g. "Setting the ULM") applies to every function.
    const hits = (n: (typeof needs)[number], name: string) => {
      const u = (n.usedFor ?? "").toLowerCase(), x = name.toLowerCase();
      return Boolean(u) && Boolean(x) && (x.includes(u) || u.includes(x));
    };
    const names = [...stdsBySection.keys()];
    const rel = needs.filter((n) => !n.usedFor || hits(n, section) || !names.some((nm) => hits(n, nm)));
    return rel.length ? rel : needs;
  };
  const suggestFor = (section: string) => {
    const chosen = stdsBySection.get(section) ?? [];
    const pool = needsFor(section);
    const last = asset ? likelyStandards(db, asset) : [];
    const ids = new Set<string>();
    for (const n of pool) {
      if (chosen.some((id) => {
        const a = standardChoices.find((c) => c.asset.id === id)?.asset;
        return a && fitsNeed(a, n);
      }))
        continue;
      const fits = standardChoices.filter((c) => !c.blocked && fitsNeed(c.asset, n)).sort((a, b) => Number(last.includes(b.asset.id)) - Number(last.includes(a.asset.id)));
      if (fits[0]) ids.add(fits[0].asset.id);
    }
    return [...ids];
  };
  const has17025 = useMemo(() => new Map(standardIds.map((id) => [id, stdInfo(id).has17025])), [standardIds, stdInfo]);

  const fmtTime = (s: number) => `${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:` : ""}${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  const sessions = db.drafts.find((d) => d.id === draftId)?.sessions ?? [];

  if (done) {
    const closeDone = () => {
      setDone(null);
      setPrinting(false);
      onClose();
    };
    const gauge = db.assets.find((a) => a.id === done.assetId);
    const tone = done.overallStatus === "Fail" ? "text-rose-400" : done.overallStatus === "Adjusted & Pass" ? "text-amber-300" : "text-emerald-400";
    return (
      <Modal open={isOpen} onRequestClose={closeDone} size="sm" labelledBy="done-title">
        <div className="p-6 space-y-4 text-xs">
          <div className="flex items-start gap-3">
            <CheckCircle2 className={`w-6 h-6 shrink-0 ${tone}`} />
            <div>
              <h2 id="done-title" className="text-sm font-semibold text-zinc-100">
                Calibration finalized
              </h2>
              <p className="text-zinc-400">
                {done.assetId} · {done.assetName}
              </p>
            </div>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            <dt className="text-zinc-500">Result</dt>
            <dd className={`font-medium ${tone}`}>{done.overallStatus}</dd>
            <dt className="text-zinc-500">Certificate</dt>
            <dd className="font-mono text-zinc-200">{done.certNumber}</dd>
            <dt className="text-zinc-500">Calibrated</dt>
            <dd className="text-zinc-200">{fd(done.date)}</dd>
            <dt className="text-zinc-500">Next due</dt>
            <dd className="text-zinc-200">{fd(gauge?.dueDate || done.nextDueDate) || "—"}</dd>
          </dl>
          {done.overallStatus === "Fail" && <p className="text-rose-300">It failed: label it as out of service rather than calibrated until it's dealt with.</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={closeDone} className="px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
              Close
            </button>
            {gauge && (
              <button type="button" onClick={() => setPrinting(true)} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-500 cursor-pointer">
                <Tag className="w-3.5 h-3.5" /> Print label
              </button>
            )}
          </div>
        </div>
        {printing && gauge && <LabelPrintModal asset={gauge} onClose={() => setPrinting(false)} />}
      </Modal>
    );
  }

  return (
    <Modal open={isOpen} onRequestClose={requestClose} size="full" labelledBy="run-title">
      {/* Header */}
      <div className="px-6 py-3 bg-zinc-900 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3 shrink-0 text-xs">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 font-mono text-[0.75rem]">CALIBRATION</span>
            <span className="inline-flex items-center gap-1 font-mono text-zinc-400">
              <Clock className="w-3.5 h-3.5 text-indigo-400" /> {fmtTime(elapsed)}
            </span>
            {started ? (
              <span className={dirty ? "text-amber-300" : "text-emerald-400"}>
                {draftId ?? "Draft"} · {dirty ? "unsaved changes" : lastSaved ? `${lastSaved.how} ${lastSaved.at.slice(11, 16)}` : "not saved yet"}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-amber-300">
                <Lock className="w-3.5 h-3.5" /> {startBlock ?? "Ready to start"}
              </span>
            )}
          </div>
          <h2 id="run-title" className="text-sm font-semibold text-zinc-100 mt-0.5 truncate">
            {asset ? `${asset.id} ${asset.name}` : "Calibration"}
            {template && (
              <span className="ml-2 text-xs font-normal text-zinc-500">
                {template.name} · Rev {template.revision}
              </span>
            )}
          </h2>
        </div>
        <div className="flex items-center gap-1">
          {(["Datasheet & procedure", "Calibration information"] as const).map((label, i) => (
            <button
              key={label}
              type="button"
              onClick={() => setPage(i as 0 | 1)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg cursor-pointer ${page === i ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800"}`}
            >
              <span className={`w-4 h-4 rounded-full text-[0.6875rem] flex items-center justify-center ${page === i ? "bg-white/20" : "bg-zinc-800"}`}>{i + 1}</span>
              {label}
              {i === 1 && started && blockers.length > 0 && <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />}
            </button>
          ))}
        </div>
        <button type="button" onClick={requestClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer" aria-label="Close">
          <X className="w-4 h-4" />
        </button>
      </div>

      {resumedFrom && (
        <div className="px-6 py-2 bg-indigo-500/10 border-b border-indigo-500/30 text-xs text-indigo-200 flex items-center justify-between gap-2">
          <span>{resumedFrom}</span>
          <button type="button" onClick={() => setResumedFrom(null)} className="text-indigo-300 hover:text-white cursor-pointer" aria-label="Dismiss">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ===================== Page 1: datasheet & procedure ===================== */}
      {page === 0 && (
        <div className="flex-1 min-h-0 flex flex-col text-xs">
          {/* Setup: unit, sheet, standards, Start */}
          <div className="px-6 py-3 border-b border-zinc-800/80 flex flex-wrap items-end gap-3">
            {preselectedAssetId && asset ? (
              // Opened from the unit's Calibrate button: the unit is fixed.
              <div className="space-y-1">
                <span className="block text-[0.75rem] text-zinc-400">Unit</span>
                <div className="h-8 px-2.5 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center gap-2 max-w-[26rem] min-w-0">
                  <span className="font-mono text-indigo-300 whitespace-nowrap shrink-0">{asset.id}</span>
                  <span className="text-zinc-200 truncate">{asset.name}</span>
                  <span className="text-zinc-500 truncate">
                    {asset.manufacturer} {asset.model}
                  </span>
                </div>
              </div>
            ) : (
            <label className="space-y-1">
                <span className="block text-[0.75rem] text-zinc-400">Unit</span>
                <select
                  value={assetId}
                  disabled={started}
                  onChange={(e) => setAssetId(e.target.value)}
                  className="w-72 h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 disabled:opacity-60"
                >
                  {assets
                    .filter((a) => a.lifecycle === "Active" || a.id === assetId)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.id} — {a.name}
                        {db.drafts.some((d) => d.active && d.assetId === a.id) ? " (in progress)" : ""}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <label className="space-y-1">
              <span className="block text-[0.75rem] text-zinc-400">Sheet</span>
              <select
                value={templateId}
                disabled={started || candidates.length < 2}
                onChange={(e) => {
                  setTemplateId(e.target.value);
                  setPoints(buildPoints(candidates.find((t) => t.id === e.target.value)));
                }}
                className="w-80 h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 disabled:opacity-60"
              >
                {!candidates.length && !started && <option value="">No sheet fits this unit</option>}
                {(started && template ? [template] : candidates).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.make} {t.model}) · Rev {t.revision}
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1 flex-1 min-w-[18rem]">
              <span className="block text-[0.75rem] text-zinc-400">Standards</span>
              <p className="text-zinc-400">Pick the standards on each function below; a function's readings unlock once it has one.</p>
              {needs.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[0.75rem]">
                  <span className="text-zinc-500">Sheet needs:</span>
                  {needs.map((n) => {
                    const have = standardIds.filter((id) => {
                      const a = standardChoices.find((c) => c.asset.id === id)?.asset;
                      return a && fitsNeed(a, n);
                    });
                    return (
                      <span
                        key={n.id}
                        title={[n.accuracy && `Accuracy: ${n.accuracy}`, n.usedFor && `Used for: ${n.usedFor}`].filter(Boolean).join(" · ") || undefined}
                        className={`px-1.5 py-0.5 rounded border ${have.length ? "border-emerald-500/40 text-emerald-300" : "border-amber-500/50 text-amber-300"}`}
                      >
                        {have.length ? "✓" : "○"} {needLabel(db, n)}
                        {n.accuracy && <span className="text-zinc-400"> ({n.accuracy})</span>}
                        {have.length ? <span className="font-mono text-zinc-300"> {have.join(", ")}</span> : null}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>

            {!started ? (
              <button
                type="button"
                disabled={!canStart || busy}
                title={startBlock ?? undefined}
                onClick={() => void start()}
                className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg font-medium bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" /> Start
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowProcedure((v) => !v)}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
              >
                {showProcedure ? <PanelRightClose className="w-3.5 h-3.5" /> : <PanelRightOpen className="w-3.5 h-3.5" />} Procedure
              </button>
            )}
          </div>

          {!candidates.length && !started && asset && (
            <div className="px-6 py-8 text-center text-zinc-400 space-y-2">
              <p className="text-zinc-200">No sheet fits {asset.manufacturer} {asset.model}.</p>
              {onMakeSheet && (
                <button type="button" onClick={() => onMakeSheet(asset)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer">
                  Make a sheet for {asset.manufacturer} {asset.model}
                </button>
              )}
            </div>
          )}
          {!started && onMakeSheet && asset && candidates[0] && templateMatchScore(asset, candidates[0]) < 2 && (
            <div className="px-6 pt-2 text-zinc-500">
              No sheet is made for the {asset.manufacturer} {asset.model}; using one for its subtype.{" "}
              <button type="button" onClick={() => onMakeSheet(asset)} className="text-indigo-400 hover:underline cursor-pointer">
                Make one for this model
              </button>
            </div>
          )}

          {measured.length > 0 && (
            <div className="flex-1 min-h-0 flex">
              {/* Datasheet */}
              <div ref={tableRef} className="flex-1 min-w-0 overflow-auto px-6 py-3">
                {!started && <p className="mb-2 text-amber-300/90">Readings unlock after you choose a standard and press Start.</p>}
                {started && (
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <span className="text-zinc-400">
                      {measured.filter((p) => evals.get(p.id)!.found.state !== "PENDING").length} of {measured.length} rows done
                    </span>
                    <span className="flex-1" />
                    <button
                      type="button"
                      onClick={() => transfer()}
                      disabled={!transferable().length}
                      title="Copies every As Found into its empty As Left: the unit wasn't adjusted"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600/90 hover:bg-indigo-500 disabled:opacity-40 text-white cursor-pointer"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5" /> As Found → As Left, all
                    </button>
                  </div>
                )}
                <div className="space-y-4">
                  {(() => {
                    // One box per function (section), each with its own transfer button.
                    const groups: { name: string; pts: TestPoint[] }[] = [];
                    for (const p of points) {
                      const g = groups[groups.length - 1];
                      if (g && g.name === p.sectionName) g.pts.push(p);
                      else groups.push({ name: p.sectionName, pts: [p] });
                    }
                    let n = 0;
                    return groups.map((g, gi) => {
                      const rows = g.pts.filter(isMeasured);
                      const done = rows.filter((p) => evals.get(p.id)!.found.state !== "PENDING").length;
                      const fails = rows.filter((p) => evals.get(p.id)!.final.state === "FAIL").length;
                      const canMove = transferable(g.name).length;
                      return (
                        <section key={`${g.name}-${gi}`} className="rounded-xl border border-zinc-800 bg-zinc-900/30 overflow-hidden" aria-label={g.name}>
                          <div className="flex flex-wrap items-center gap-2 px-3 py-2 bg-zinc-900/80 border-b border-zinc-800">
                            <h3 className="text-sm font-semibold text-zinc-100">{g.name || "Points"}</h3>
                            <span className="text-zinc-500">
                              {done}/{rows.length}
                            </span>
                            {fails > 0 && <span className="px-1.5 rounded bg-rose-500/15 text-rose-300">{fails} fail</span>}
                            {rows.length > 0 && (
                              <SectionStandards
                                section={g.name}
                                ids={stdsBySection.get(g.name) ?? []}
                                required={sectionNeedsStd(g.name)}
                                choices={standardChoices}
                                suggested={suggestFor(g.name)}
                                fits={(a) => needsFor(g.name).some((n) => fitsNeed(a, n))}
                                stdInfo={stdInfo}
                                canApplyToAll={sectionNames.filter((n) => n !== g.name && sectionNeedsStd(n)).length > 0}
                                onChange={(ids) => setSectionStds(g.name, ids)}
                                onApplyToAll={(ids) => sectionNames.forEach((n) => sectionNeedsStd(n) && setSectionStds(n, ids))}
                              />
                            )}
                            <span className="flex-1" />
                            {started && (
                              <button
                                type="button"
                                onClick={() => transfer(g.name)}
                                disabled={!canMove}
                                title={`Copies ${g.name}'s As Found readings into empty As Left boxes`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-indigo-200 cursor-pointer"
                              >
                                <ArrowRightLeft className="w-3.5 h-3.5" /> As Found → As Left
                              </button>
                            )}
                          </div>
                          <table className="w-full min-w-[60rem]">
                            <thead className="bg-zinc-950/60 text-[0.75rem] text-zinc-400">
                              <tr>
                                <th className="px-2 py-1.5 text-left font-medium w-8">#</th>
                                <th className="px-2 py-1.5 text-left font-medium">Point</th>
                                <th className="px-2 py-1.5 text-right font-medium">Nominal</th>
                                <th className="px-2 py-1.5 text-right font-medium" title="Low and high limits from the sheet's tolerance">
                                  Limits
                                </th>
                                <th className="px-2 py-1.5 text-right font-medium w-36">As Found</th>
                                <th className="px-2 py-1.5 text-right font-medium w-36" title="Leave blank if the unit wasn't adjusted">
                                  As Left
                                </th>
                                {uncertaintyOn && (
                                  <>
                                    <th className="px-2 py-1.5 text-right font-medium w-28" title="Calibration process uncertainty, from the standard's table (locked) or typed when there's no entry">
                                      CPU
                                    </th>
                                    <th className="px-2 py-1.5 text-right font-medium w-20" title="Measurement uncertainty: CPU with this point's resolution (k = 2)">
                                      MU
                                    </th>
                                    <th className="px-2 py-1.5 text-right font-medium w-14" title="Test uncertainty ratio: tolerance span ÷ (2 × CPU)">
                                      TUR
                                    </th>
                                  </>
                                )}
                                {showPoc && (
                                  <th className="px-2 py-1.5 text-right font-medium w-16" title="Probability of conformance of the As Left (or As Found) reading">
                                    PoC
                                  </th>
                                )}
                                <th className="px-2 py-1.5 text-right font-medium w-24">Result</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-zinc-800/60">
                              {g.pts.map((p) => {
                                if (p.rowKind === "label") {
                                  return (
                                    <tr key={p.id} className="bg-amber-500/10">
                                      <td colSpan={20} className="px-2 py-1.5 text-amber-300 font-mono text-[0.75rem]">
                                        <Info className="inline w-3.5 h-3.5 mr-1.5 -mt-0.5" />
                                        {p.parameter}
                                      </td>
                                    </tr>
                                  );
                                }
                                n += 1;
                                return (
                                  <RunRow
                                    key={p.id}
                                    n={n}
                                    pt={p}
                                    ev={evals.get(p.id)!}
                                    started={started && (!sectionNeedsStd(g.name) || (stdsBySection.get(g.name) ?? []).length > 0)}
                                    focused={focusedId === p.id}
                                    standardIds={NO_IDS}
                                    runStandardId={runStandardId}
                                    has17025={has17025}
                                    nistPrints={nistPrints}
                                    uncertaintyOn={uncertaintyOn}
                                    showPoc={showPoc}
                                    turMinimum={db.settings.turMinimum}
                                    unitResolution={asset?.resolution && asset.resolution.unit === p.unit ? asset.resolution.value : undefined}
                                    onUpdate={updatePoint}
                                    onFocusRow={setFocusedId}
                                    onMove={moveFrom}
                                  />
                                );
                              })}
                            </tbody>
                          </table>
                        </section>
                      );
                    });
                  })()}
                </div>
              </div>

              {/* Procedure panel */}
              {showProcedure && (
                <aside className="w-80 shrink-0 border-l border-zinc-800 bg-zinc-900/40 overflow-y-auto p-4 space-y-4">
                  <div className="space-y-1">
                    <span className="flex items-center gap-1.5 font-semibold text-zinc-200">
                      <BookOpen className="w-3.5 h-3.5 text-indigo-400" /> Procedure
                    </span>
                    {procedure ? (
                      <>
                        <p>
                          <span className="font-mono text-indigo-300">{procedure.number}</span>
                          <span className="text-zinc-500"> Rev {procedure.revision || "—"}</span>
                        </p>
                        <p className="text-zinc-200">{procedure.title}</p>
                        {sop ? <AttachmentLink attachment={sop} /> : <p className="text-zinc-500">No SOP file on this procedure.</p>}
                      </>
                    ) : (
                      <p className="text-zinc-500">This sheet has no procedure.</p>
                    )}
                  </div>

                  <div className="p-3 rounded-xl border border-indigo-500/30 bg-indigo-500/5 space-y-1">
                    <span className="block text-[0.75rem] text-indigo-300">This point</span>
                    {focused ? (
                      <>
                        <p className="text-zinc-100 font-medium">{pointLabel(focused)}</p>
                        <p className="text-zinc-400 font-mono">
                          {focused.rowKind === "check" ? "Pass / Fail check" : focused.rowKind === "input" ? `Written down${focused.unit ? ` in ${focused.unit}` : ""}` : `${focused.nominal} ${focused.unit}`}
                          {evals.get(focused.id)?.lowText && ` · ${evals.get(focused.id)!.lowText} to ${evals.get(focused.id)!.highText}`}
                        </p>
                        <p className={focused.instructions ? "text-zinc-100" : "text-zinc-500"}>{focused.instructions || "No instruction for this point."}</p>
                      </>
                    ) : (
                      <p className="text-zinc-500">Click a reading to see its instructions here.</p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <span className="block font-semibold text-zinc-300">Steps on this sheet</span>
                    {(() => {
                      let last = "";
                      const items = points.filter((p) => p.rowKind === "label" || p.instructions);
                      if (!items.length) return <p className="text-zinc-500">The sheet has no labels or instructions.</p>;
                      return items.map((p) => {
                        const head = p.sectionName !== last ? <p className="pt-1 text-zinc-400 font-medium">{p.sectionName}</p> : null;
                        last = p.sectionName;
                        return (
                          <div key={p.id}>
                            {head}
                            <button
                              type="button"
                              onClick={() => p.rowKind !== "label" && focusPoint(p.id)}
                              className={`w-full text-left px-2 py-1 rounded ${focusedId === p.id ? "bg-indigo-500/15 text-zinc-100" : "text-zinc-300 hover:bg-zinc-800/60"} ${p.rowKind === "label" ? "text-amber-300 cursor-default" : "cursor-pointer"}`}
                            >
                              {p.rowKind === "label" ? p.parameter : `${p.parameter}: ${p.instructions}`}
                            </button>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </aside>
              )}
            </div>
          )}
          {started && (
            <section className="mt-4 p-3 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-1.5 text-xs">
              <h3 className="font-semibold text-zinc-200">Notes on this calibration</h3>
              <textarea
                aria-label="Calibration notes"
                rows={2}
                value={notes}
                placeholder="Condition of the gauge, adjustments made, damage found, limited points… Printed on the certificate and kept with the record."
                onChange={(e) => {
                  setNotes(e.target.value);
                  touch();
                }}
                className="w-full px-2.5 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600"
              />
            </section>
          )}
        </div>
      )}

      {/* ===================== Page 2: calibration information ===================== */}
      {page === 1 && (
        <div className="flex-1 overflow-y-auto p-6 text-xs">
          <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-2 gap-5">
            <section className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-3">
              <h3 className="font-semibold text-zinc-200">Calibration</h3>
              <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-y-1.5">
                <dt className="text-zinc-500">Unit</dt>
                <dd className="text-zinc-100">{asset ? `${asset.id} ${asset.manufacturer} ${asset.model} (S/N ${asset.serial || "—"})` : "—"}</dd>
                <dt className="text-zinc-500">Technician</dt>
                <dd className="text-zinc-100" title="The current user; change it at the bottom of the sidebar">
                  {currentUser.name}
                </dd>
                <dt className="text-zinc-500">Sheet</dt>
                <dd className="text-zinc-100">{template ? `${template.name} · Rev ${template.revision}` : "—"}</dd>
                <dt className="text-zinc-500">Procedure</dt>
                <dd className="text-zinc-100">{procedure ? `${procedure.number} Rev ${procedure.revision || "—"}` : "—"}</dd>
                <dt className="text-zinc-500">Started</dt>
                <dd className="text-zinc-100">{startedAt ? startedAt.slice(0, 16) : "Not started"}</dd>
                <dt className="text-zinc-500">Time on sheet</dt>
                <dd className="text-zinc-100 font-mono">{fmtTime(elapsed)}</dd>
              </dl>
            </section>

            <section className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-3">
              <h3 className="font-semibold text-zinc-200">Conditions</h3>
              <div className="grid grid-cols-2 gap-3">
                {(
                  [
                    ["Temperature at start (°C) *", tempC, setTempC, "23.0"],
                    ["Humidity at start (% RH) *", humidityPct, setHumidityPct, "45"],
                    ["Temperature at end (°C)", tempEndC, setTempEndC, ""],
                    ["Humidity at end (% RH)", humidityEndPct, setHumidityEndPct, ""],
                  ] as const
                ).map(([label, value, set, ph]) => (
                  <label key={label} className="space-y-1">
                    <span className="block text-[0.75rem] text-zinc-400">{label}</span>
                    <input
                      inputMode="decimal"
                      value={value}
                      placeholder={ph}
                      disabled={!started}
                      onChange={(e) => {
                        set(e.target.value);
                        touch();
                      }}
                      className={`w-full h-8 px-2.5 rounded-lg bg-zinc-950 border font-mono text-zinc-100 disabled:opacity-50 ${value.trim() && parseReading(value) === null ? "border-rose-500/70" : "border-zinc-800"}`}
                    />
                  </label>
                ))}
              </div>
              {started && envErrors.length > 0 && <p className="text-amber-300">{envErrors[0]}.</p>}
            </section>

            <section className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-3 lg:col-span-2">
              <h3 className="font-semibold text-zinc-200 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-indigo-400" /> Standards and traceability
              </h3>
              <table className="w-full">
                <thead className="text-zinc-500 text-left">
                  <tr>
                    <th className="py-1 font-medium">Standard</th>
                    <th className="py-1 font-medium">Its cert</th>
                    <th className="py-1 font-medium">Due</th>
                    <th className="py-1 font-medium">ISO/IEC 17025</th>
                    <th className="py-1 font-medium text-right">Points</th>
                  </tr>
                </thead>
                <tbody>
                  {usedStandardIds.map((id) => {
                    const info = stdInfo(id);
                    return (
                      <tr key={id} className="border-t border-zinc-800/60">
                        <td className="py-1.5 text-zinc-100">
                          {info.label}
                          {info.blocked && <span className="ml-1 text-rose-400">({info.blocked})</span>}
                        </td>
                        <td className="py-1.5 font-mono text-zinc-300">{info.cert || "none on file"}</td>
                        <td className="py-1.5 font-mono text-zinc-300">{info.due || "—"}</td>
                        <td className={`py-1.5 ${info.has17025 ? "text-emerald-400" : "text-zinc-400"}`}>{info.has17025 ? "Yes (from its last cal)" : "No"}</td>
                        <td className="py-1.5 text-right font-mono text-zinc-300">{dataPoints.filter((p) => stdsOfPoint(p).includes(id)).length}</td>
                      </tr>
                    );
                  })}
                  {!usedStandardIds.length && (
                    <tr>
                      <td colSpan={5} className="py-2 text-zinc-500">
                        No standard chosen yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
              {usedStandardIds.length > 0 && (
                <p className={`px-3 py-2 rounded-lg border ${nistPrints ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-200" : "border-zinc-700 bg-zinc-900 text-zinc-300"}`}>
                  {nistPrints
                    ? asteriskPoints.length
                      ? `The certificate will print the "Traceable to NIST" line. ${asteriskPoints.length} point${asteriskPoints.length === 1 ? "" : "s"} measured with a standard without 17025 will carry an asterisk and footnote.`
                      : `The certificate will print the "Traceable to NIST" line. Every point used a 17025 standard.`
                    : `No standard on this run has ISO/IEC 17025, so the "Traceable to NIST" line and footnote are left off the certificate.`}
                </p>
              )}
            </section>

            <section className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-2">
              <h3 className="font-semibold text-zinc-200">Results so far</h3>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1">
                <span className="text-emerald-400">Pass</span>
                <span className="font-mono text-right">{summary.pass}</span>
                {showPoc && (
                  <>
                    <span className="text-amber-300" title={`PoC below ${Math.round(pocWarnLevel * 100)}%`}>
                      Warning
                    </span>
                    <span className="font-mono text-right">{summary.warning}</span>
                    <span className="text-orange-400" title={`PoC below ${Math.round(pocReviewLevel * 100)}%: the record is marked Needs review`}>
                      Needs review
                    </span>
                    <span className="font-mono text-right">{summary.review}</span>
                  </>
                )}
                <span className="text-rose-400">Fail</span>
                <span className="font-mono text-right">{summary.fail}</span>
                <span className="text-zinc-400">As Found out of tolerance</span>
                <span className="font-mono text-right">{summary.foundOot}</span>
                {showPoc && (
                  <>
                    <span className="text-zinc-400">As Found flagged</span>
                    <span className="font-mono text-right">{summary.foundFlagged}</span>
                  </>
                )}
                <span className="text-zinc-400">Still to read</span>
                <span className="font-mono text-right">{summary.missing}</span>
                {uncertaintyOn && (
                  <>
                    <span className="text-zinc-400" title="No CPU: plain pass/fail, no PoC">
                      Without CPU
                    </span>
                    <span className="font-mono text-right">{summary.noCpu}</span>
                  </>
                )}
              </div>
            </section>

            <section className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-2">
              <h3 className="font-semibold text-zinc-200">Notes</h3>
              <textarea
                rows={5}
                value={notes}
                disabled={!started}
                placeholder="Anything worth knowing about this calibration: adjustments made, damage found, limited points…"
                onChange={(e) => {
                  setNotes(e.target.value);
                  touch();
                }}
                className="w-full px-2.5 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600 disabled:opacity-50"
              />
              {template?.canBeSealed && (
                <label className={`flex items-start gap-2 p-2.5 rounded-lg border cursor-pointer ${sealIt ? "border-indigo-500/50 bg-indigo-500/10" : "border-zinc-800"}`}>
                  <input type="checkbox" aria-label="Seal it after calibration" checked={sealIt} disabled={!started || summary.fail > 0} onChange={(e) => setSealIt(e.target.checked)} className="mt-0.5 accent-indigo-500" />
                  <span>
                    <span className="block text-zinc-100">Seal it after calibration</span>
                    <span className="block text-zinc-500">
                      {summary.fail > 0 ? "Only a passing gauge can be sealed." : "Its calibration and due dates stay pending until it's opened; the period starts then."}
                    </span>
                  </span>
                </label>
              )}
            </section>

            <section className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-2 lg:col-span-2">
              <h3 className="font-semibold text-zinc-200">Data-entry sessions</h3>
              {sessions.length === 0 && !session.current && <p className="text-zinc-500">None yet. Each stretch of typing is saved as a session when you save, close, or leave it idle for {idleAutosaveMinutes} min.</p>}
              {sessions.map((s, i) => (
                <details key={i} className="rounded-lg border border-zinc-800 px-3 py-1.5">
                  <summary className="cursor-pointer text-zinc-300">
                    {s.startedAt.slice(0, 16)}–{s.endedAt.slice(11, 16)} · {userName(db, s.userId)} · {s.rowsEdited} row{s.rowsEdited === 1 ? "" : "s"} · {s.endedBy.toLowerCase()}
                  </summary>
                  <ul className="py-1 space-y-0.5 text-zinc-400">
                    {s.snapshot.map((r, j) => (
                      <li key={j}>
                        <span className="text-zinc-300">{r.point}:</span> {r.before} → <span className="text-zinc-100">{r.after}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
              {session.current && <p className="text-amber-300">A session is open with unsaved typing.</p>}
            </section>

            {started && unmetNeeds.length > 0 && (
              <section className="p-4 rounded-xl border border-sky-500/30 bg-sky-500/5 space-y-1 lg:col-span-2">
                <h3 className="font-semibold text-sky-200">Standards the sheet asks for</h3>
                {unmetNeeds.map((n) => (
                  <p key={n.id} className="text-sky-100">
                    No {needLabel(db, n)} is listed as used{n.usedFor ? ` (for ${n.usedFor})` : ""}. Add it on the datasheet page if you used one, so it shows on the certificate.
                  </p>
                ))}
              </section>
            )}
            {started && blockers.length > 0 && (
              <section className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/5 space-y-1 lg:col-span-2">
                <h3 className="font-semibold text-amber-200">Before you can finalize</h3>
                {blockers.map((b) => (
                  <p key={b} className="flex items-start gap-1.5 text-amber-100">
                    <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" /> {b}.
                  </p>
                ))}
              </section>
            )}
          </div>
        </div>
      )}

      {/* Footer */}
      <div className="px-6 py-3 border-t border-zinc-800 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
        <div className="flex flex-wrap items-center gap-3 font-mono">
          <span className="text-emerald-400">{summary.pass} pass</span>
          {showPoc && summary.warning > 0 && <span className="text-amber-300">{summary.warning} warning</span>}
          {showPoc && summary.review > 0 && <span className="text-orange-400">{summary.review} review</span>}
          <span className="text-rose-400">{summary.fail} fail</span>
          {summary.foundOot > 0 && <span className="text-rose-300">{summary.foundOot} found OOT</span>}
          <span className="text-zinc-500">
            {dataPoints.length - summary.missing}/{dataPoints.length} read
          </span>
        </div>
        <div className="flex items-center gap-2">
          {started && draftId && (
            <button type="button" onClick={() => setDiscarding(true)} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10 cursor-pointer">
              <Trash2 className="w-3.5 h-3.5" /> Discard
            </button>
          )}
          {started && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveDraft("Saved")}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" /> Save draft
            </button>
          )}
          {page === 0 ? (
            <button type="button" onClick={() => setPage(1)} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer">
              Next: Calibration information <ChevronRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <>
              <button type="button" onClick={() => setPage(0)} className="px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                Back to datasheet
              </button>
              <button
                type="button"
                disabled={blockers.length > 0 || busy}
                title={blockers[0]}
                onClick={() => void finalize()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed text-white cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> Finalize calibration
              </button>
            </>
          )}
        </div>
      </div>

      {checking && asset && (
        <FinalizeCheck
          assetLabel={`${asset.id} ${asset.name}`}
          result={summary.fail > 0 ? "Fail" : "Pass"}
          points={measured.length}
          outOfTolerance={summary.fail}
          onCancel={() => setChecking(false)}
          onConfirmed={() => void finalizeConfirmed()}
        />
      )}

      {/* Closing a started run with unsaved typing */}
      <Modal open={askClose} onRequestClose={() => setAskClose(false)} size="sm" labelledBy="close-run-title">
        <div className="p-5 space-y-4 text-xs">
          <div>
            <h2 id="close-run-title" className="text-sm font-semibold text-zinc-100">
              Close this calibration?
            </h2>
            <p className="text-zinc-400 mt-1">Save it as a draft to pick it up later, or discard it.</p>
          </div>
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={async () => {
                setAskClose(false);
                if (await saveDraft("Closed")) onClose();
              }}
              className="px-3.5 py-2 rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-500 cursor-pointer"
            >
              Save draft and close
            </button>
            <button
              type="button"
              onClick={() => {
                setAskClose(false);
                setDiscarding(true);
              }}
              className="px-3.5 py-2 rounded-lg text-rose-300 hover:bg-rose-500/10 cursor-pointer"
            >
              Discard calibration…
            </button>
            <button type="button" onClick={() => setAskClose(false)} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
              Keep working
            </button>
          </div>
        </div>
      </Modal>
      <ReasonModal
        open={discarding}
        title="Discard this calibration?"
        message="The readings are kept in the draft's history but no record is made, and the asset stays as it was."
        confirmLabel="Discard calibration"
        onClose={() => setDiscarding(false)}
        onSubmit={async (reason) => {
          window.clearTimeout(idleTimer.current);
          if (draftId) await withToast(api.discardRunDraft(draftId, reason, closeSession("Closed")), "Calibration discarded");
          onClose();
        }}
      />
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------
// One datasheet row. Memoized: typing in one row doesn't redraw the rest.
// ---------------------------------------------------------------------------------------------

interface RowProps {
  n: number;
  pt: TestPoint;
  ev: PointEval;
  started: boolean;
  focused: boolean;
  standardIds: string[];
  runStandardId: string;
  has17025: Map<string, boolean>;
  nistPrints: boolean;
  uncertaintyOn: boolean;
  showPoc: boolean;
  turMinimum: number;
  /** The unit's own resolution, when the sheet row has none and the units match. */
  unitResolution?: number;
  onUpdate: (id: string, patch: Partial<TestPoint>) => void;
  onFocusRow: (id: string) => void;
  onMove: (el: HTMLInputElement, dir: 1 | -1) => void;
}

const RunRow = memo(function RunRow({
  n,
  pt,
  ev,
  started,
  focused,
  standardIds,
  runStandardId,
  has17025,
  nistPrints,
  uncertaintyOn,
  showPoc,
  turMinimum,
  unitResolution,
  onUpdate,
  onFocusRow,
  onMove,
}: RowProps) {
  const keys = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      onMove(e.currentTarget, e.key === "ArrowUp" || (e.key === "Enter" && e.shiftKey) ? -1 : 1);
    }
  };
  const stdId = pt.referenceAssetId || runStandardId;
  const asterisk = nistPrints && stdId && !has17025.get(stdId);
  const box = "w-full h-7 text-right font-mono bg-zinc-900 border rounded px-2 disabled:opacity-40";
  const border = (r: ReadingEval) => (r.state === "INVALID" ? "border-rose-500/70" : "border-zinc-800");
  const pocShown = ev.final.poc ?? ev.found.poc;
  const extraCols = (standardIds.length > 1 ? 1 : 0) + (uncertaintyOn ? 3 : 0) + (showPoc ? 1 : 0);
  const nameCell = (
    <td className="px-2 py-1.5">
      <span className="flex items-center gap-1.5 min-w-0">
        <span className="text-zinc-100 truncate">{pt.parameter}</span>
        {pt.tag && <span className="font-mono text-[0.6875rem] text-violet-300">[{pt.tag}]</span>}
        {pt.instructions && (
          <span title={pt.instructions} className="text-indigo-400 shrink-0">
            <Info className="w-3.5 h-3.5" />
          </span>
        )}
      </span>
      {pt.rowKind === "calc" && <span className="block font-mono text-[0.6875rem] text-violet-300/80">= {pt.formula}</span>}
      {pt.calcError && <span className="block text-[0.6875rem] text-rose-300">{pt.calcError}</span>}
    </td>
  );
  // Pass/fail checks: three buttons per reading; clicking the chosen one again clears it.
  if (pt.rowKind === "check") {
    const choice = (field: "asFound" | "asLeft") => {
      const cur = pt[field].trim().toLowerCase();
      return (
        <div className="flex justify-end gap-1" role="group" aria-label={`${pt.parameter} ${field === "asFound" ? "As Found" : "As Left"}`}>
          {(["Pass", "Fail", "N/A"] as const).map((w) => {
            const on = cur === w.toLowerCase();
            const tone = w === "Pass" ? "bg-emerald-600 text-white border-emerald-500" : w === "Fail" ? "bg-rose-600 text-white border-rose-500" : "bg-zinc-600 text-white border-zinc-500";
            return (
              <button
                key={w}
                type="button"
                disabled={!started}
                aria-pressed={on}
                onClick={() => onUpdate(pt.id, { [field]: on ? "" : w })}
                className={`h-7 px-2 rounded border text-[0.75rem] font-medium disabled:opacity-40 cursor-pointer ${on ? tone : "border-zinc-700 text-zinc-400 hover:text-zinc-100 hover:border-zinc-500"}`}
              >
                {w}
              </button>
            );
          })}
        </div>
      );
    };
    return (
      <tr className={focused ? "bg-sky-500/5" : "hover:bg-zinc-900/40"} onFocusCapture={() => onFocusRow(pt.id)}>
        <td className="px-2 py-1.5 font-mono text-zinc-500">{n}</td>
        {nameCell}
        <td colSpan={2} className="px-2 py-1.5 text-right text-sky-300/80">
          Check
        </td>
        {standardIds.length > 1 && <td />}
        <td className="px-2 py-1">{choice("asFound")}</td>
        <td className="px-2 py-1" title="Only if it changed after repair or adjustment">
          {choice("asLeft")}
        </td>
        {uncertaintyOn && <td colSpan={3} />}
        {showPoc && <td />}
        <td className="px-2 py-1.5">
          <div className="flex justify-end">
            <ResultBadge r={ev.final} />
          </div>
        </td>
      </tr>
    );
  }
  // Written-down values: one box, not judged.
  if (pt.rowKind === "input") {
    return (
      <tr className={focused ? "bg-indigo-500/5" : "hover:bg-zinc-900/40"} onFocusCapture={() => onFocusRow(pt.id)}>
        <td className="px-2 py-1.5 font-mono text-zinc-500">{n}</td>
        {nameCell}
        <td colSpan={2} className="px-2 py-1.5 text-right text-zinc-500">
          Value{pt.unit ? ` (${pt.unit})` : ""}, not judged
        </td>
        {standardIds.length > 1 && <td />}
        <td className="px-2 py-1">
          <input
            data-runcol="found"
            data-runrow={pt.id}
            inputMode="decimal"
            disabled={!started}
            value={pt.asFound}
            aria-label={`${pt.parameter} value`}
            title={ev.found.message}
            onKeyDown={keys}
            onChange={(e) => onUpdate(pt.id, { asFound: e.target.value })}
            className={`${box} text-zinc-100 ${border(ev.found)}`}
          />
        </td>
        <td className="px-2 py-1.5 text-right text-zinc-600">—</td>
        {extraCols - (standardIds.length > 1 ? 1 : 0) > 0 && <td colSpan={extraCols - (standardIds.length > 1 ? 1 : 0)} />}
        <td className="px-2 py-1.5">
          <div className="flex justify-end">
            <ResultBadge r={ev.final} />
          </div>
        </td>
      </tr>
    );
  }
  // Calculated rows with no tolerance: shown, not judged.
  if (pt.rowKind === "calc" && !pt.toleranceSpec.trim()) {
    return (
      <tr className="bg-violet-500/[0.03]" onFocusCapture={() => onFocusRow(pt.id)}>
        <td className="px-2 py-1.5 font-mono text-zinc-500">{n}</td>
        {nameCell}
        <td colSpan={2} className="px-2 py-1.5 text-right text-zinc-500">
          Worked out, not judged
        </td>
        {standardIds.length > 1 && <td />}
        <td className="px-2 py-1.5 text-right font-mono text-violet-200">{pt.asFound || "—"} {pt.asFound && pt.unit}</td>
        <td className="px-2 py-1.5 text-right font-mono text-violet-200">{pt.asLeft ? `${pt.asLeft} ${pt.unit}` : "—"}</td>
        {extraCols - (standardIds.length > 1 ? 1 : 0) > 0 && <td colSpan={extraCols - (standardIds.length > 1 ? 1 : 0)} />}
        <td className="px-2 py-1.5">
          <div className="flex justify-end">
            <ResultBadge r={ev.final} />
          </div>
        </td>
      </tr>
    );
  }
  const isCalc = pt.rowKind === "calc";
  // Readings are shown at the point's resolution: "0.25" becomes "0.250000", and a standard that
  // reads finer than the unit's resolution is rounded to it ("0.123456" → "0.12346").
  const atRes = (field: "asFound" | "asLeft") => {
    const v = parseReading(pt[field]);
    const res = pt.resolution ?? unitResolution;
    if (v === null || !res) return;
    const text = formatAtResolution(v, res, "pad");
    if (text !== pt[field].trim()) onUpdate(pt.id, { [field]: text });
  };
  return (
    <tr className={focused ? "bg-indigo-500/5" : isCalc ? "bg-violet-500/[0.03]" : "hover:bg-zinc-900/40"} onFocusCapture={() => onFocusRow(pt.id)}>
      <td className="px-2 py-1.5 font-mono text-zinc-500">{n}</td>
      <td className="px-2 py-1.5">
        <span className="flex items-center gap-1.5 min-w-0">
          <span className="text-zinc-100 truncate">{pt.parameter}</span>
          {pt.tag && <span className="font-mono text-[0.6875rem] text-violet-300">[{pt.tag}]</span>}
          {pt.instructions && (
            <span title={pt.instructions} className="text-indigo-400 shrink-0">
              <Info className="w-3.5 h-3.5" />
            </span>
          )}
          {asterisk && (
            <span title="Measured with a standard without ISO/IEC 17025: carries an asterisk on the certificate" className="text-amber-300 font-bold">
              *
            </span>
          )}
        </span>
        {isCalc && <span className="block font-mono text-[0.6875rem] text-violet-300/80">= {pt.formula}</span>}
        {pt.calcError && <span className="block text-[0.6875rem] text-rose-300">{pt.calcError}</span>}
      </td>
      <td className="px-2 py-1.5 text-right font-mono text-zinc-300 whitespace-nowrap">
        {pt.nominal} {pt.unit}
      </td>
      <td
        className="px-2 py-1.5 text-right font-mono whitespace-nowrap"
        title={ev.specError ?? `${pt.toleranceDirection === "+" ? "+" : pt.toleranceDirection === "-" ? "−" : "±"}${formatMetrologyNumber(ev.tolerance, 3)} ${pt.unit} (${pt.toleranceSpec})`}
      >
        {ev.lowText ? (
          <span className="text-zinc-400">
            {ev.lowText} – {ev.highText}
          </span>
        ) : (
          <span className="text-rose-400 font-sans">Spec can't be read</span>
        )}
      </td>
      {standardIds.length > 1 && (
        <td className="px-2 py-1">
          <select
            disabled={!started}
            value={pt.referenceAssetId || ""}
            onChange={(e) => onUpdate(pt.id, { referenceAssetId: e.target.value })}
            className="w-full h-7 px-1 rounded bg-zinc-900 border border-zinc-800 text-[0.75rem] text-zinc-200 disabled:opacity-40"
          >
            <option value="">{runStandardId} (default)</option>
            {standardIds.slice(1).map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </td>
      )}
      <td className="px-2 py-1">
        {isCalc ? (
          <div className="h-7 px-2 rounded bg-violet-500/5 border border-violet-500/20 font-mono text-right text-violet-200 flex items-center justify-end" title="Worked out from the formula">
            {pt.asFound || "waiting"}
          </div>
        ) : (
        <input
          data-runcol="found"
          data-runrow={pt.id}
          inputMode="decimal"
          disabled={!started}
          value={pt.asFound}
          title={ev.found.message}
          onKeyDown={keys}
          onChange={(e) => onUpdate(pt.id, { asFound: e.target.value })}
          onBlur={() => atRes("asFound")}
          className={`${box} text-zinc-100 ${border(ev.found)}`}
        />
        )}
      </td>
      <td className="px-2 py-1">
        {isCalc ? (
          <div className="h-7 px-2 rounded bg-violet-500/5 border border-violet-500/20 font-mono text-right text-violet-300 flex items-center justify-end">{pt.asLeft || "—"}</div>
        ) : (
        <input
          data-runcol="left"
          data-runrow={pt.id}
          inputMode="decimal"
          disabled={!started}
          value={pt.asLeft}
          placeholder={started ? "as found" : ""}
          title={ev.left.message ?? "Leave blank if the unit wasn't adjusted"}
          onKeyDown={keys}
          onChange={(e) => onUpdate(pt.id, { asLeft: e.target.value })}
          onBlur={() => atRes("asLeft")}
          className={`${box} text-indigo-300 placeholder:text-zinc-600 ${border(ev.left)}`}
        />
        )}
      </td>
      {uncertaintyOn && (
        <>
          <td className="px-2 py-1">
            {ev.cpuLocked ? (
              <div
                title={`From the standard's uncertainty table (k = ${ev.cpuK}). Locked.`}
                className="h-7 px-1.5 rounded bg-zinc-900/40 border border-zinc-800/60 font-mono text-[0.75rem] text-indigo-300 flex items-center justify-end gap-1"
              >
                <Lock className="w-2.5 h-2.5 text-zinc-500 shrink-0" />
                {formatMetrologyNumber(ev.cpu ?? 0, 2)}
              </div>
            ) : (
              <input
                data-runcol="cpu"
                data-runrow={pt.id}
                disabled={!started}
                placeholder="type CPU"
                title={ev.uncertaintyMessage ?? "No table entry covers this point: type the expanded CPU (k = 2), e.g. 0.0002 or 2ppm + 1µV"}
                value={pt.cpuTyped ?? ""}
                onKeyDown={keys}
                onChange={(e) => onUpdate(pt.id, { cpuTyped: e.target.value })}
                className={`w-full h-7 px-1.5 text-right font-mono bg-zinc-900 border rounded text-amber-200 placeholder:text-zinc-600 disabled:opacity-40 ${ev.uncertaintyMessage ? "border-rose-500/70" : "border-zinc-800"}`}
              />
            )}
          </td>
          <td className="px-2 py-1.5 text-right font-mono text-[0.75rem] text-zinc-300" title={ev.resolution !== undefined ? `Resolution ${ev.resolution} ${pt.unit}` : "No resolution"}>
            {ev.mu !== undefined ? `±${formatMetrologyNumber(ev.mu, 2)}` : "—"}
          </td>
          <td className={`px-2 py-1.5 text-right font-mono text-[0.75rem] ${ev.tur !== undefined && turMinimum > 0 && ev.tur < turMinimum ? "text-amber-300" : "text-zinc-300"}`} title={turMinimum > 0 ? `Below ${turMinimum}:1 shows in amber (Settings)` : undefined}>
            {ev.tur !== undefined ? `${ev.tur >= 100 ? Math.round(ev.tur) : ev.tur.toFixed(1)}:1` : "—"}
          </td>
        </>
      )}
      {showPoc && (
        <td className="px-2 py-1.5 text-right font-mono text-[0.75rem] text-zinc-300">{pocShown !== undefined ? `${(pocShown * 100).toFixed(pocShown > 0.999 ? 2 : 1)}%` : "—"}</td>
      )}
      <td className="px-2 py-1.5">
        <div className="flex flex-col items-end gap-0.5">
          <ResultBadge r={ev.final} />
          {ev.found.state === "FAIL" && ev.final.state !== "FAIL" && <span className="text-[0.6875rem] font-mono text-rose-400">found OOT</span>}
          {(ev.found.state === "WARNING" || ev.found.state === "REVIEW") && pt.asLeft.trim() && (
            <span className="text-[0.6875rem] font-mono text-amber-300">found {ev.found.state === "REVIEW" ? "review" : "warning"}</span>
          )}
        </div>
      </td>
    </tr>
  );
});

function ResultBadge({ r }: { r: ReadingEval }) {
  const pill = "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.75rem] font-mono";
  switch (r.state) {
    case "PASS":
      return (
        <span className={`${pill} bg-emerald-500/15 text-emerald-400`}>
          <CheckCircle2 className="w-3 h-3" /> PASS
        </span>
      );
    case "WARNING":
      return (
        <span className={`${pill} bg-amber-500/15 text-amber-300`} title="Inside tolerance, but the chance it's really in tolerance is below the warning level">
          <AlertTriangle className="w-3 h-3" /> WARN
        </span>
      );
    case "REVIEW":
      return (
        <span className={`${pill} bg-orange-500/15 text-orange-400`} title="Inside tolerance, but the chance it's really in tolerance is below the review level: the record will need review">
          <AlertTriangle className="w-3 h-3" /> REVIEW
        </span>
      );
    case "FAIL":
      return (
        <span className={`${pill} bg-rose-500/15 text-rose-400`}>
          <XCircle className="w-3 h-3" /> FAIL
        </span>
      );
    case "INFO":
      return <span className={`${pill} bg-zinc-700/40 text-zinc-300`}>recorded</span>;
    case "NA":
      return <span className={`${pill} bg-zinc-700/40 text-zinc-400`}>N/A</span>;
    case "INVALID":
    case "SPEC_ERROR":
      return (
        <span className={`${pill} bg-rose-500/15 text-rose-300`} title={r.message}>
          <AlertTriangle className="w-3 h-3" /> ERROR
        </span>
      );
    default:
      return <span className="text-[0.75rem] font-mono text-zinc-600">—</span>;
  }
}

/** A function's standards: chips, an "add" list, suggestions from the sheet's needs. */
function SectionStandards({
  section,
  ids,
  required,
  choices,
  suggested,
  fits,
  stdInfo,
  canApplyToAll,
  onChange,
  onApplyToAll,
}: {
  section: string;
  ids: string[];
  required: boolean;
  choices: { asset: AssetView; blocked: string | null; has17025: boolean }[];
  suggested: string[];
  fits: (a: AssetView) => boolean;
  stdInfo: (id: string) => { blocked?: string | null; cert?: string; due?: string; has17025: boolean };
  canApplyToAll: boolean;
  onChange: (ids: string[]) => void;
  onApplyToAll: (ids: string[]) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label={`${section} standards`}>
      <span className={required && !ids.length ? "text-amber-300" : "text-zinc-500"}>{required && !ids.length ? "Standard needed:" : "Standards:"}</span>
      {ids.map((id) => {
        const info = stdInfo(id);
        return (
          <span
            key={id}
            title={`Cert ${info.cert || "none on file"}, due ${info.due || "—"}${info.blocked ? ` — ${info.blocked}` : ""}${info.has17025 ? " · 17025" : " · no 17025"}`}
            className={`inline-flex items-center gap-1 h-6 px-1.5 rounded-md border font-mono ${info.blocked ? "border-rose-500/60 bg-rose-500/10 text-rose-200" : "border-zinc-700 bg-zinc-900 text-zinc-100"}`}
          >
            {id}
            <button type="button" onClick={() => onChange(ids.filter((x) => x !== id))} aria-label={`Remove ${id} from ${section}`} className="text-zinc-500 hover:text-rose-300 cursor-pointer">
              <X className="w-3 h-3" />
            </button>
          </span>
        );
      })}
      {suggested
        .filter((id) => !ids.includes(id))
        .map((id) => (
          <button key={id} type="button" onClick={() => onChange([...ids, id])} title="Fits a standard the sheet needs" className="h-6 px-1.5 rounded-md border border-dashed border-indigo-500/50 text-indigo-200 hover:bg-indigo-500/10 font-mono cursor-pointer">
            + {id}
          </button>
        ))}
      <select
        value=""
        aria-label={`Add a standard to ${section}`}
        onChange={(e) => e.target.value && onChange([...ids, e.target.value])}
        className={`h-6 px-1 rounded-md bg-zinc-950 border text-zinc-200 ${required && !ids.length ? "border-amber-500/60" : "border-zinc-800"}`}
      >
        <option value="">{ids.length ? "+ another" : "Pick…"}</option>
        {([true, false] as const).map((good) => {
          const list = choices.filter((c) => !ids.includes(c.asset.id) && fits(c.asset) === good);
          if (!list.length) return null;
          return (
            <optgroup key={String(good)} label={good ? "Fits what the sheet needs" : "Other standards (don't match a need)"}>
              {list.map((c) => (
                <option key={c.asset.id} value={c.asset.id} disabled={Boolean(c.blocked)}>
                  {c.asset.id} ({c.asset.manufacturer} {c.asset.model}){c.blocked ? ` — ${c.blocked}` : ""}
                </option>
              ))}
            </optgroup>
          );
        })}
      </select>
      {ids.length > 0 && canApplyToAll && (
        <button type="button" onClick={() => onApplyToAll(ids)} className="text-zinc-500 hover:text-indigo-300 cursor-pointer" title="Use the same standards on every function">
          use on all
        </button>
      )}
    </div>
  );
}

/**
 * The last step before a record is made: the technician confirms the results are theirs and
 * final, with their password when they have one (Settings › Calibration decides).
 */
function FinalizeCheck({ assetLabel, result, points, outOfTolerance, onCancel, onConfirmed }: { assetLabel: string; result: string; points: number; outOfTolerance: number; onCancel: () => void; onConfirmed: () => void }) {
  const db = useDb();
  const me = db.users.find((u) => u.id === db.currentUserId);
  const usePw = db.settings.finalizeCheck === "password" && !!me && hasPassword(me.id);
  const [pw, setPw] = useState("");
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const go = async () => {
    if (usePw) {
      setChecking(true);
      const ok = await checkPassword(me!.id, pw).catch(() => false);
      setChecking(false);
      if (!ok) {
        setError("That password isn't right.");
        setPw("");
        return;
      }
    }
    onConfirmed();
  };
  return (
    <Modal open onRequestClose={onCancel} size="sm" labelledBy="fin-title">
      <form
        className="p-5 space-y-4 text-xs"
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <h2 id="fin-title" className="text-sm font-semibold text-zinc-100">
          Finalize this calibration?
        </h2>
        <p className="text-zinc-300">
          {assetLabel}: {points} reading{points === 1 ? "" : "s"}, {result === "Fail" ? <span className="text-rose-300">{outOfTolerance} out of tolerance</span> : <span className="text-emerald-300">all in tolerance</span>}.
        </p>
        <p className="text-zinc-400">The record and certificate are made under your name, {me?.name}. After this it can only be changed by reopening it with a note.</p>
        {usePw ? (
          <label className="block space-y-1.5">
            <span className="text-zinc-400">Your password</span>
            <input aria-label="Your password" type="password" autoFocus autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100" />
          </label>
        ) : (
          <label className="flex items-start gap-2 cursor-pointer">
            <input type="checkbox" aria-label="I've checked the results" checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-0.5 accent-indigo-500" />
            <span className="text-zinc-200">I've checked the results and want to finalize them.</span>
          </label>
        )}
        {error && <p className="text-rose-300">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="px-3 py-1.5 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
            Go back
          </button>
          <button type="submit" disabled={checking || (usePw ? !pw : !sure)} className="px-4 py-1.5 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white cursor-pointer">
            Finalize
          </button>
        </div>
      </form>
    </Modal>
  );
}
