import { createContext, ReactNode, useCallback, useContext, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Modal } from "./Modal";

/**
 * One shared confirm dialog (B12), in place of the browser's window.confirm.
 *   const confirm = useConfirm();
 *   if (await confirm({ title: "Discard run?", message: "...", confirmLabel: "Discard", danger: true })) …
 */

export interface ConfirmOptions {
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button, for discarding or deactivating. */
  danger?: boolean;
}

type ConfirmFn = (opts: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn>(async () => true);

export function useConfirm(): ConfirmFn {
  return useContext(ConfirmContext);
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const confirm = useCallback<ConfirmFn>(
    (o) =>
      new Promise<boolean>((resolve) => {
        resolver.current?.(false);
        resolver.current = resolve;
        setOpts(o);
      }),
    []
  );

  const finish = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setOpts(null);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Modal open={opts !== null} onRequestClose={() => finish(false)} size="sm" labelledBy="confirm-title">
        {opts && (
          <div className="p-5 space-y-4 text-xs">
            <div className="flex items-start gap-3">
              <span
                className={`mt-0.5 shrink-0 rounded-full p-1.5 ${
                  opts.danger ? "bg-rose-500/15 text-rose-400" : "bg-indigo-500/15 text-indigo-400"
                }`}
              >
                <AlertTriangle className="w-4 h-4" />
              </span>
              <div className="space-y-1">
                <h2 id="confirm-title" className="text-sm font-semibold text-zinc-100">
                  {opts.title}
                </h2>
                {opts.message && <div className="text-zinc-400">{opts.message}</div>}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => finish(false)}
                className="px-3.5 py-2 rounded-lg text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
              >
                {opts.cancelLabel ?? "Cancel"}
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => finish(true)}
                className={`px-3.5 py-2 rounded-lg font-medium text-white cursor-pointer ${
                  opts.danger ? "bg-rose-600 hover:bg-rose-500" : "bg-indigo-600 hover:bg-indigo-500"
                }`}
              >
                {opts.confirmLabel ?? "OK"}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </ConfirmContext.Provider>
  );
}
