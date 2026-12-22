import { useCallback, useState } from "react";

/**
 * For a button that saves: `busy` while the work runs (to disable the button and show a spinner),
 * and `whileBusy(work)` to do it. A failure has already been shown (withToast), so it isn't thrown on.
 *
 *   const [busy, whileBusy] = useBusy();
 *   const save = () => whileBusy(async () => { await withToast(api.saveX(…), "Saved"); onClose(); });
 */
export function useBusy(): [boolean, (work: () => Promise<unknown>) => Promise<void>] {
  const [busy, setBusy] = useState(false);
  const whileBusy = useCallback(async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
    } catch {
      // Shown already.
    } finally {
      setBusy(false);
    }
  }, []);
  return [busy, whileBusy];
}
