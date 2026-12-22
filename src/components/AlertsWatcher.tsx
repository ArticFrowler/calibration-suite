import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { Alert } from "../types/metrology";
import * as api from "../data/api";
import { alertFamily } from "../data/alerts";
import { useAlerts, useDb } from "../data/hooks";

/**
 * Runs in the background (renders nothing):
 * - Startup due summary (G7): once, when the app opens.
 * - Notes alerts that cleared because they were handled, for the bell's Recent list. An alert that
 *   only changed into a worse one (coming due → overdue) isn't counted as handled.
 */
export function AlertsWatcher({ onShowDue }: { onShowDue: () => void }) {
  const db = useDb();
  const { all } = useAlerts();
  const previous = useRef<Alert[] | null>(null);

  useEffect(() => {
    const before = previous.current;
    previous.current = all;

    if (!before) {
      if (!db.settings.startupSummary) return;
      const overdue = all.filter((a) => a.kind === "Overdue").length;
      const coming = all.filter((a) => a.kind === "Coming due").length;
      const failed = all.filter((a) => a.kind === "Out of tolerance").length;
      if (overdue + coming + failed === 0) return;
      const parts = [
        overdue ? `${overdue} overdue` : "",
        failed ? `${failed} out of tolerance` : "",
        coming ? `${coming} coming due` : "",
      ].filter(Boolean);
      toast(parts.join(", "), {
        description: "Calibrations that need attention.",
        duration: 10_000,
        action: { label: "Show", onClick: onShowDue },
      });
      return;
    }

    const keys = new Set(all.map((a) => a.key));
    const families = new Set(all.map(alertFamily));
    const dismissed = new Set(db.alertDismissals.map((d) => d.key));
    const handled = before.filter(
      (a) => !keys.has(a.key) && !families.has(alertFamily(a)) && !dismissed.has(a.key)
    );
    api.recordHandledAlerts(handled);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all]);

  return null;
}
