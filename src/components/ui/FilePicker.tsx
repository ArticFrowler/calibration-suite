import { useRef, useState } from "react";
import { Eye, FileText, Upload, X } from "lucide-react";
import { Attachment } from "../../types/metrology";
import { formatFileSize } from "../../data/files";
import { FileViewer } from "./FileViewer";
import { notify } from "../../utils/notify";

/** Documents and images a gauge's paperwork can be: PDFs, text, office files, data files, pictures. */
export const DOCUMENT_ACCEPT =
  ".pdf,.txt,.csv,.tsv,.md,.rtf,.log,.json,.xml,.manifest,.html,.htm,.doc,.docx,.xls,.xlsx,.xlsm,.odt,.ods,.odp,.ppt,.pptx,.png,.jpg,.jpeg,.gif,.bmp,.webp,.tif,.tiff,.svg,.heic,image/*,application/pdf,text/*";

/** Whether a file fits an accept list like ".pdf,image/*" (by extension or type). */
export function fileAccepted(file: File, accept: string): boolean {
  const name = file.name.toLowerCase();
  const type = (file.type || "").toLowerCase();
  return accept
    .split(",")
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean)
    .some((a) => (a.startsWith(".") ? name.endsWith(a) : a.endsWith("/*") ? type.startsWith(a.slice(0, -1)) : type === a));
}

/**
 * Choose a file from the PC, or drop it here. Calls `onFiles` with what was picked; nothing is
 * saved until the form it's in is saved.
 */
export function FilePicker({
  onFiles,
  multiple,
  accept = DOCUMENT_ACCEPT,
  label = "Choose a file",
  hint = "or drop it here",
  compact,
}: {
  onFiles: (files: File[]) => void;
  multiple?: boolean;
  accept?: string;
  label?: string;
  hint?: string;
  compact?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  // Only files of the kinds asked for; anything else is turned away with a note.
  const take = (all: File[]) => {
    const ok = all.filter((f) => fileAccepted(f, accept));
    const bad = all.filter((f) => !fileAccepted(f, accept));
    if (bad.length) notify.error(`${bad.map((f) => f.name).join(", ")} ${bad.length === 1 ? "isn't" : "aren't"} a document or image this takes.`);
    if (ok.length) onFiles(multiple ? ok : ok.slice(0, 1));
  };
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        take(Array.from(e.dataTransfer.files));
      }}
      className={`flex items-center gap-2 rounded-lg border border-dashed ${compact ? "px-2 py-1.5" : "px-3 py-2.5"} ${
        over ? "border-indigo-500 bg-indigo-500/10" : "border-zinc-700 bg-zinc-950/50"
      }`}
    >
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs cursor-pointer"
      >
        <Upload className="w-3.5 h-3.5 text-indigo-400" /> {label}
      </button>
      <span className="text-[0.75rem] text-zinc-500 truncate">{hint}</span>
      <input
        ref={input}
        type="file"
        hidden
        multiple={multiple}
        accept={accept}
        onChange={(e) => {
          take(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
    </div>
  );
}

/** A picked file waiting for its form to be saved. */
export function PendingFileRow({ file, extra, onRemove }: { file: File; extra?: React.ReactNode; onRemove: () => void }) {
  return (
    <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs">
      <FileText className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
      <span className="text-zinc-200 truncate">{file.name}</span>
      <span className="text-zinc-500 shrink-0">{formatFileSize(file.size)}</span>
      <span className="ml-auto flex items-center gap-2 shrink-0">
        {extra}
        <button type="button" onClick={onRemove} className="text-zinc-500 hover:text-rose-400 cursor-pointer" aria-label={`Remove ${file.name}`}>
          <X className="w-3.5 h-3.5" />
        </button>
      </span>
    </div>
  );
}

/** A saved attachment: its name and size; click it to see the file inside the app. */
export function AttachmentLink({ attachment, className }: { attachment: Attachment | undefined; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!attachment) return null;
  return (
    <span className={`inline-flex items-center gap-1 min-w-0 ${className ?? ""}`}>
      <FileText className="w-3 h-3 text-indigo-400 shrink-0" />
      <button type="button" onClick={() => setOpen(true)} title={`View ${attachment.fileName}`} className="text-indigo-300 hover:underline truncate cursor-pointer text-left">
        {attachment.fileName}
      </button>
      {attachment.size !== undefined && <span className="text-zinc-500 shrink-0">{formatFileSize(attachment.size)}</span>}
      <Eye className="w-3 h-3 text-zinc-500 shrink-0" />
      {open && <FileViewer attachment={attachment} onClose={() => setOpen(false)} />}
    </span>
  );
}
