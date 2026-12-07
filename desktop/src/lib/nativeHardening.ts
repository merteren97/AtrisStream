import { isMobileOS } from "./platform";

const BLOCKED_CTRL_KEYS = new Set([
  "f",
  "g",
  "p",
  "r",
  "s",
  "o",
  "u",
  "h",
  "j",
  "l",
  "w",
  "t",
  "n",
  "+",
  "-",
  "=",
  "0",
]);

const BLOCKED_CTRL_CODES = new Set([
  "Equal",
  "Minus",
  "NumpadAdd",
  "NumpadSubtract",
  "Digit0",
  "Numpad0",
]);

const BLOCKED_CTRL_SHIFT_KEYS = new Set(["i", "j", "c", "r", "f", "p"]);

const BLOCKED_FUNCTION_KEYS = new Set([
  "f1",
  "f3",
  "f5",
  "f6",
  "f7",
  "f10",
  "f12",
]);

const EDITABLE_CLIPBOARD_KEYS = new Set(["c", "v", "x", "a", "z", "y"]);

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return (
    target.isContentEditable ||
    target.closest('[contenteditable="true"]') !== null
  );
}

/**
 * Installs global capture-phase listeners to disable web-browser shortcuts,
 * context menus, zoom, file drag-and-drop navigation, and middle-click opens.
 */
export function installNativeHardening(): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    const key = e.key.toLowerCase();
    const ctrlOrMeta = e.ctrlKey || e.metaKey;
    const editable = isEditableTarget(e.target);

    if (
      editable &&
      ctrlOrMeta &&
      !e.shiftKey &&
      !e.altKey &&
      EDITABLE_CLIPBOARD_KEYS.has(key)
    ) {
      return;
    }

    if (BLOCKED_FUNCTION_KEYS.has(key)) {
      e.preventDefault();
      return;
    }

    if (ctrlOrMeta && e.shiftKey && BLOCKED_CTRL_SHIFT_KEYS.has(key)) {
      e.preventDefault();
      return;
    }

    if (
      ctrlOrMeta &&
      (BLOCKED_CTRL_KEYS.has(key) || BLOCKED_CTRL_CODES.has(e.code))
    ) {
      e.preventDefault();
      return;
    }

    if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      return;
    }

    if (e.key === "Backspace" && !editable) {
      e.preventDefault();
    }
  };

  const onContextMenu = (e: MouseEvent) => {
    if (isMobileOS() || isEditableTarget(e.target)) {
      return;
    }
    e.preventDefault();
  };

  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
    }
  };

  const onDragOverOrDrop = (e: DragEvent) => {
    e.preventDefault();
  };

  const onBeforePrint = (e: Event) => {
    e.preventDefault();
  };

  const onAuxClick = (e: MouseEvent) => {
    if (e.button === 1 && e.target instanceof HTMLElement) {
      if (e.target.closest("a")) {
        e.preventDefault();
      }
    }
  };

  window.addEventListener("keydown", onKeyDown, { capture: true });
  window.addEventListener("contextmenu", onContextMenu, { capture: true });
  window.addEventListener("wheel", onWheel, { passive: false, capture: true });
  window.addEventListener("dragover", onDragOverOrDrop, { capture: true });
  window.addEventListener("drop", onDragOverOrDrop, { capture: true });
  window.addEventListener("beforeprint", onBeforePrint);
  window.addEventListener("auxclick", onAuxClick, { capture: true });

  return () => {
    window.removeEventListener("keydown", onKeyDown, { capture: true });
    window.removeEventListener("contextmenu", onContextMenu, { capture: true });
    window.removeEventListener("wheel", onWheel, { capture: true });
    window.removeEventListener("dragover", onDragOverOrDrop, { capture: true });
    window.removeEventListener("drop", onDragOverOrDrop, { capture: true });
    window.removeEventListener("beforeprint", onBeforePrint);
    window.removeEventListener("auxclick", onAuxClick, { capture: true });
  };
}
