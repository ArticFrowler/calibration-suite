import { useEffect, useRef, useState } from "react";
import { Download, FileText, Loader2, X } from "lucide-react";
import { Modal } from "./Modal";

import { saveAs } from "../../utils/saveFile";
import { fetchFile, formatFileSize } from "../../data/files";
import type { Attachment } from "../../types/metrology";

type Kind = "pdf" | "image" | "text" | "other";

const TEXT_EXT = /\.(txt|csv|tsv|md|json|xml|manifest|log|ini|cfg|yaml|yml|html?|rtf)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|bmp|webp|svg|tiff?)$/i;

function kindOf(a: Pick<Attachment, "fileName" | "mimeType">): Kind {
  const m = a.mimeType ?? "";
  if (m === "application/pdf" || /\.pdf$/i.test(a.fileName)) return "pdf";
  if (m.startsWith("image/") || IMAGE_EXT.test(a.fileName)) return "image";
  if (m.startsWith("text/") || m.includes("json") || m.includes("xml") || TEXT_EXT.test(a.fileName)) return "text";
  return "other";
}

/** Draws a PDF's pages (pdf.js, loaded the first time a PDF is opened). */
function PdfPages({ blob }: { blob: Blob }) {
  const box = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState(0);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        const worker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
        pdfjs.GlobalWorkerOptions.workerSrc = worker;
        const doc = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
        if (cancelled) return;
        setPages(doc.numPages);
        const width = Math.min(900, (box.current?.clientWidth ?? 800) - 8);
        for (let i = 1; i <= doc.numPages && !cancelled; i++) {
          const page = await doc.getPage(i);
          const base = page.getViewport({ scale: 1 });
          const scale = (width / base.width) * (window.devicePixelRatio || 1);
          const vp = page.getViewport({ scale });
          const canvas = document.createElement("canvas");
          canvas.width = vp.width;
          canvas.height = vp.height;
          canvas.style.width = `${width}px`;
          canvas.className = "mx-auto bg-white shadow rounded";
          await page.render({ canvasContext: canvas.getContext("2d")!, viewport: vp }).promise;
          if (!cancelled) box.current?.appendChild(canvas);
        }
      } catch (e) {
        if (!cancelled) setError(`This PDF couldn't be shown: ${e instanceof Error ? e.message : e}. Save a copy to open it in another program.`);
      }
    })();
    return () => {
      cancelled = true;
      if (box.current) box.current.innerHTML = "";
    };
  }, [blob]);
  return (
    <div className="space-y-3">
      {error && <p className="text-rose-300">{error}</p>}
      {!error && pages === 0 && (
        <p className="flex items-center gap-2 text-zinc-400">
          <Loader2 className="w-4 h-4 animate-spin" /> Opening…
        </p>
      )}
      <div ref={box} className="space-y-3" />
    </div>
  );
}

/**
 * Shows a stored file inside the app: PDFs, images and text files. Any other kind can be saved as
 * a copy and opened in its own program. The file comes from the database, so anyone on any PC
 * (with a shared server) sees the same document.
 */
export function FileViewer({ attachment, onClose }: { attachment: Attachment; onClose: () => void }) {
  const [blob, setBlob] = useState<Blob | null | undefined>(undefined);
  const [text, setText] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const kind = kindOf(attachment);
  useEffect(() => {
    let u: string | null = null;
    void fetchFile(attachment.id).then(async (b) => {
      if (!b) return setBlob(null);
      const typed = attachment.mimeType && !b.type ? new Blob([b], { type: attachment.mimeType }) : b;
      setBlob(typed);
      if (kind === "image") {
        u = URL.createObjectURL(typed);
        setUrl(u);
      }
      if (kind === "text") setText(typed.size > 3_000_000 ? null : await typed.text());
    });
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [attachment.id, attachment.mimeType, kind]);

  return (
    <Modal open onRequestClose={onClose} size="full" labelledBy="fv-title">
      <div className="p-5 space-y-3 text-xs flex flex-col max-h-[90vh]">
        <div className="flex items-center gap-3">
          <FileText className="w-4 h-4 text-indigo-400" />
          <h2 id="fv-title" className="text-sm font-semibold text-zinc-100 truncate">
            {attachment.fileName}
          </h2>
          {attachment.size !== undefined && <span className="text-zinc-500">{formatFileSize(attachment.size)}</span>}
          <span className="flex-1" />
          <button
            type="button"
            disabled={!blob}
            onClick={() => blob && void saveAs(attachment.fileName, blob)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" /> Save a copy
          </button>
          <button type="button" aria-label="Close" onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-auto rounded-lg bg-zinc-950 border border-zinc-800 p-3">
          {blob === undefined && (
            <p className="flex items-center gap-2 text-zinc-400">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading…
            </p>
          )}
          {blob === null && <p className="text-rose-300">This file isn't in the database (it may have been added before files were stored).</p>}
          {blob && kind === "pdf" && <PdfPages blob={blob} />}
          {blob && kind === "image" && url && <img src={url} alt={attachment.fileName} className="max-w-full mx-auto" />}
          {blob && kind === "text" && (text === null ? <p className="text-zinc-400">Too big to show here: save a copy to open it.</p> : <pre className="whitespace-pre-wrap font-mono text-zinc-200">{text}</pre>)}
          {blob && kind === "other" && <p className="text-zinc-400">This kind of file can't be shown inside the app. Save a copy to open it in its own program.</p>}
        </div>
      </div>
    </Modal>
  );
}
