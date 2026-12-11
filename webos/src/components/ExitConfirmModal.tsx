import { useEffect } from "react";
import { translate } from "../lib/i18n";
import { platformExit } from "../lib/lunaClient";
import { setTvFocus } from "../lib/spatialNav";
import { useTvStore } from "../store/tvStore";

export function ExitConfirmModal() {
  const open = useTvStore((s) => s.exitConfirmOpen);
  const setOpen = useTvStore((s) => s.setExitConfirmOpen);
  const lang = useTvStore((s) => s.preferences.language);
  const t = (k: Parameters<typeof translate>[1]) => translate(lang, k);

  useEffect(() => {
    if (!open) return;
    const btn = document.querySelector<HTMLElement>("[data-tv-exit-cancel='true']");
    if (btn) setTvFocus(btn);
  }, [open]);

  if (!open) return null;

  return (
    <div className="tv-modal-mask" role="dialog" aria-modal="true">
      <div className="tv-modal">
        <h2 style={{ fontSize: 24, fontWeight: 700, marginBottom: 8 }}>
          {t("exitTitle")}
        </h2>
        <p style={{ fontSize: 15, color: "var(--tv-text-muted)", marginBottom: 24 }}>
          {t("exitDesc")}
        </p>
        <div style={{ display: "flex", gap: 14, justifyContent: "flex-end" }}>
          <button
            type="button"
            data-tv-focusable="true"
            data-tv-exit-cancel="true"
            className="tv-btn"
            onClick={() => setOpen(false)}
          >
            {t("cancel")}
          </button>
          <button
            type="button"
            data-tv-focusable="true"
            className="tv-btn tv-btn-primary"
            onClick={() => platformExit()}
          >
            {t("exitConfirm")}
          </button>
        </div>
      </div>
    </div>
  );
}
