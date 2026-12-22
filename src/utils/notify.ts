import { toast } from "sonner";

/** Short success / error messages after saves (B12). */
export const notify = {
  success: (message: string) => toast.success(message),
  info: (message: string) => toast.info(message),
  error: (err: unknown, fallback = "Something went wrong") =>
    toast.error(err instanceof Error ? err.message : typeof err === "string" ? err : fallback),
};

/** Runs a save, shows a toast either way, and re-throws so the caller can keep its form open. */
export async function withToast<T>(work: Promise<T>, successMessage: string): Promise<T> {
  try {
    const result = await work;
    notify.success(successMessage);
    return result;
  } catch (err) {
    notify.error(err);
    throw err;
  }
}
