import { getCurrentWindow } from "@tauri-apps/api/window";

type Direction =
  | "North"
  | "South"
  | "East"
  | "West"
  | "NorthEast"
  | "NorthWest"
  | "SouthEast"
  | "SouthWest";

/**
 * Thin invisible strips along the window edges and corners. The window has no system frame
 * ("decorations": false), so these start a native resize when dragged.
 * They sit above every popup so the window can always be resized.
 */
const HANDLES: { dir: Direction; className: string }[] = [
  { dir: "North", className: "top-0 left-2 right-2 h-1 cursor-ns-resize" },
  { dir: "South", className: "bottom-0 left-2 right-2 h-1 cursor-ns-resize" },
  { dir: "West", className: "left-0 top-2 bottom-2 w-1 cursor-ew-resize" },
  { dir: "East", className: "right-0 top-2 bottom-2 w-1 cursor-ew-resize" },
  { dir: "NorthWest", className: "top-0 left-0 w-2 h-2 cursor-nwse-resize" },
  { dir: "NorthEast", className: "top-0 right-0 w-2 h-2 cursor-nesw-resize" },
  { dir: "SouthWest", className: "bottom-0 left-0 w-2 h-2 cursor-nesw-resize" },
  { dir: "SouthEast", className: "bottom-0 right-0 w-2 h-2 cursor-nwse-resize" },
];

export function WindowResizeHandles() {
  const start = (dir: Direction) => (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      getCurrentWindow()
        .startResizeDragging(dir)
        .catch((err) => console.warn("Window resize unavailable:", err));
    } catch (err) {
      // Not running inside Tauri (e.g. plain browser during `npm run dev`).
      console.warn("Window resize unavailable:", err);
    }
  };

  return (
    <>
      {HANDLES.map((h) => (
        <div
          key={h.dir}
          onMouseDown={start(h.dir)}
          className={`fixed z-[80] ${h.className}`}
          aria-hidden
        />
      ))}
    </>
  );
}
