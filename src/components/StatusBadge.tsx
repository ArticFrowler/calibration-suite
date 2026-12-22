import React from "react";
import {
  CheckCircle2,
  Clock,
  AlertTriangle,
  CalendarX,
  Flag,
  MinusCircle,
  Ban,
  Wrench,
  Lock,
} from "lucide-react";
import { CalStatus } from "../types/metrology";

const STYLES: Record<CalStatus, string> = {
  "In Tolerance": "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
  "Due Soon": "bg-amber-500/10 text-amber-400 border-amber-500/20",
  Overdue: "bg-orange-500/10 text-orange-400 border-orange-500/20",
  "Out of Tolerance": "bg-rose-500/10 text-rose-400 border-rose-500/20",
  "Needs Review": "bg-fuchsia-500/10 text-fuchsia-300 border-fuchsia-500/20",
  "No Cal Required": "bg-zinc-500/10 text-zinc-300 border-zinc-500/20",
  "Calibrate Before Use": "bg-sky-500/10 text-sky-300 border-sky-500/20",
  Sealed: "bg-indigo-500/10 text-indigo-300 border-indigo-500/20",
  Inactive: "bg-zinc-800/60 text-zinc-500 border-zinc-700/60",
};

const ICONS: Record<CalStatus, React.ReactNode> = {
  "In Tolerance": <CheckCircle2 className="w-3 h-3" />,
  "Due Soon": <Clock className="w-3 h-3" />,
  Overdue: <CalendarX className="w-3 h-3" />,
  "Out of Tolerance": <AlertTriangle className="w-3 h-3" />,
  "Needs Review": <Flag className="w-3 h-3" />,
  "No Cal Required": <MinusCircle className="w-3 h-3" />,
  "Calibrate Before Use": <Wrench className="w-3 h-3" />,
  Sealed: <Lock className="w-3 h-3" />,
  Inactive: <Ban className="w-3 h-3" />,
};

export function StatusBadge({ status }: { status: CalStatus }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border whitespace-nowrap ${STYLES[status]}`}
    >
      {ICONS[status]} {status}
    </span>
  );
}
