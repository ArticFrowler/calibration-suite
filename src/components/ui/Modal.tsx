import { ReactNode, useEffect, useId, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";

/**
 * The one modal shell (C5). Every popup uses it, so these rules live in one place:
 * - It starts below the custom title bar (top-11), so the window can always be moved,
 *   minimized and closed while it's open (Part A item 25).
 * - Clicking the backdrop does nothing (no lost work, item 17).
 * - Escape asks to close: it calls onRequestClose, and the popup decides whether to confirm.
 *   Only the topmost open modal reacts.
 * - Focus moves into the popup when it opens and goes back where it was when it closes.
 */

export type ModalSize = "sm" | "md" | "lg" | "full";

const PANEL: Record<ModalSize, string> = {
  sm: "inset-x-6 top-[4.25rem] bottom-6 max-w-md mx-auto my-auto h-fit max-h-[calc(100vh-5.75rem)] bg-zinc-900",
  md: "inset-x-6 top-[4.25rem] bottom-6 max-w-5xl mx-auto my-auto h-fit max-h-[calc(100vh-5.75rem)] bg-zinc-900",
  lg: "inset-x-5 top-16 bottom-5 max-w-[min(100rem,100%)] mx-auto my-auto h-fit max-h-[calc(100vh-5.25rem)] bg-zinc-900",
  full: "inset-x-4 top-15 bottom-4 bg-zinc-950",
};

/** Open modals, newest last, so Escape only closes the top one. */
const openStack: string[] = [];

interface Props {
  open: boolean;
  onRequestClose: () => void;
  size?: ModalSize;
  /** id of the element that names the dialog (its title), for screen readers. */
  labelledBy?: string;
  children: ReactNode;
}

export function Modal({ open, onRequestClose, size = "md", labelledBy, children }: Props) {
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onRequestClose);
  closeRef.current = onRequestClose;

  useEffect(() => {
    if (!open) return;
    openStack.push(id);
    const previouslyFocused = document.activeElement as HTMLElement | null;

    // Focus the first field (or the panel) once the panel is in the page.
    const focusTimer = window.setTimeout(() => {
      const panel = panelRef.current;
      if (!panel || panel.contains(document.activeElement)) return;
      const first = panel.querySelector<HTMLElement>(
        "input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled])"
      );
      (first ?? panel).focus();
    }, 30);

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || openStack[openStack.length - 1] !== id) return;
      e.preventDefault();
      e.stopPropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, true);

    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKey, true);
      const at = openStack.lastIndexOf(id);
      if (at >= 0) openStack.splice(at, 1);
      previouslyFocused?.focus?.();
    };
  }, [open, id]);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-x-0 top-11 bottom-0 bg-black/70 backdrop-blur-xs z-40"
          />
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={labelledBy}
            tabIndex={-1}
            initial={{ opacity: 0, scale: 0.97, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 10 }}
            transition={{ type: "spring", stiffness: 380, damping: 30 }}
            className={`fixed ${PANEL[size]} border border-zinc-800 rounded-2xl shadow-2xl z-50 flex flex-col overflow-hidden focus:outline-none`}
          >
            {children}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

/**
 * For panels inside a modal (side panels, inline editors): joins the same stack, so Escape closes
 * the panel first and leaves the modal open.
 */
export function useEscapeLayer(onClose: () => void, active = true) {
  const id = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!active) return;
    openStack.push(id);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || openStack[openStack.length - 1] !== id) return;
      e.preventDefault();
      e.stopPropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      const at = openStack.lastIndexOf(id);
      if (at >= 0) openStack.splice(at, 1);
    };
  }, [active, id]);
}
