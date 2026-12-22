/**
 * React hooks for reading the data layer. Components re-render when the data changes.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Alert, AssetView, User } from "../types/metrology";
import { scopedState } from "./permissions";
import { computeAlerts, recentAlerts, RecentAlert } from "./alerts";
import { formatDisplayDate, todayLocal } from "../utils/dates";
import { DbState, getState, subscribe } from "./store";
import { buildAssetView } from "./views";

const getScoped = () => scopedState(getState());

/**
 * The data, as the current user may see it (their role's scope: all assets, their department's,
 * or their own). Each change gives a new object, so it works with useMemo deps.
 */
export function useDb(): DbState {
  return useSyncExternalStore(subscribe, getScoped, getScoped);
}

/**
 * All the data, whatever the current user's scope: for managing users, keys and other lab-wide
 * things that aren't tied to assets. Screens showing assets use useDb.
 */
export function useAllData(): DbState {
  return useSyncExternalStore(subscribe, getState, getState);
}


/** Today's date, refreshed every minute so statuses roll over at midnight while the app is open. */
export function useToday(): string {
  const [today, setToday] = useState(todayLocal());
  useEffect(() => {
    const timer = setInterval(() => setToday(todayLocal()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return today;
}

/** Every asset with names resolved and its status worked out. */
export function useAssetViews(): AssetView[] {
  const db = useDb();
  const today = useToday();
  return useMemo(() => db.assets.map((a) => buildAssetView(db, a, today)), [db, today]);
}

/** Every current alert, the ones still open (not dismissed), and the Recent list. */
export function useAlerts(): { all: Alert[]; open: Alert[]; recent: RecentAlert[] } {
  const db = useDb();
  const today = useToday();
  return useMemo(() => {
    const all = computeAlerts(db, today);
    const dismissed = new Set(db.alertDismissals.map((d) => d.key));
    return {
      all,
      open: all.filter((a) => !dismissed.has(a.key)),
      recent: recentAlerts(db.alertDismissals, db.alertHandled, today, db.settings.alertRecentDays),
    };
  }, [db, today]);
}

export function useCurrentUser(): User {
  const db = useDb();
  return db.users.find((u) => u.id === db.currentUserId) ?? db.users[0];
}

/** Formats dates the way Settings says: `fd(asset.dueDate)`. */
export function useFormatDate(): (iso: string | undefined | null) => string {
  const format = useDb().settings.dateFormat;
  return (iso) => formatDisplayDate(iso, format);
}
