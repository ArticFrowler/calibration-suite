import React from "react";
import { CheckCircle2, Clock, AlertTriangle } from "lucide-react";
import { ToleranceStatus } from "../types/metrology";

export function StatusBadge({ status }: { status: ToleranceStatus }) {
  const styles: Record<ToleranceStatus, string> = {
    "In Tolerance": "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
    "Due Soon": "bg-amber-500/10 text-amber-400 border-amber-500/20",
    "Out of Tolerance": "bg-rose-500/10 text-rose-400 border-rose-500/20",
  };

  const icons: Record<ToleranceStatus, React.ReactNode> = {
    "In Tolerance": <CheckCircle2 className="w-3 h-3" />,
    "Due Soon": <Clock className="w-3 h-3" />,
    "Out of Tolerance": <AlertTriangle className="w-3 h-3" />,
  };

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${styles[status]}`}
    >
      {icons[status]} {status}
    </span>
  );
}