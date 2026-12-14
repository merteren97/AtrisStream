import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { setTvFocus, TV_KEYS } from "../lib/spatialNav";

interface Props {
  label: string;
  value: string;
  change: (value: string) => void;
  numeric?: boolean;
  last?: boolean;
}

// D-pad navigation focuses a button. Only an explicit OK opens the system IME.
export function TvField({ label, value, change, numeric, last }: Props) {
  const [editing, setEditing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const restore = useRef<"self" | "next" | null>(null);

  useLayoutEffect(() => {
    if (editing) {
      input.current?.focus();
      input.current?.select();
    } else if (restore.current && button.current) {
      const next = button.current.nextElementSibling;
      setTvFocus(restore.current === "next" && next instanceof HTMLElement ? next : button.current);
      restore.current = null;
    }
  }, [editing]);

  function close(next = false) {
    restore.current = next ? "next" : "self";
    setEditing(false);
  }

  useEffect(() => {
    if (!editing) return;
    const keyboard = (event: Event) => {
      if ((event as CustomEvent).detail?.visibility === false && input.current === document.activeElement) close();
    };
    document.addEventListener("keyboardStateChange", keyboard);
    return () => document.removeEventListener("keyboardStateChange", keyboard);
  }, [editing]);

  if (!editing) return (
    <button type="button" data-tv-focusable="true" className="tv-input" aria-label={label}
      style={{ textAlign: "left", minWidth: 0, overflow: "hidden", whiteSpace: "nowrap" }}
      ref={button} onClick={() => setEditing(true)}>
      {value ? label + " · " + value : label}
    </button>
  );

  return (
    <input ref={input} className="tv-input" style={{ minWidth: 0 }} aria-label={label}
      inputMode={numeric ? "numeric" : "text"} enterKeyHint={last ? "done" : "next"}
      placeholder={label} value={value} onChange={e => change(e.target.value)}
      onBlur={e => {
        if (!e.relatedTarget && !restore.current) restore.current = "self";
        setEditing(false);
      }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        const enter = e.key === "Enter" || e.keyCode === 13;
        if (enter || e.key === "Escape" || e.keyCode === TV_KEYS.BACK) {
          e.preventDefault();
          close(enter);
        }
      }} />
  );
}
