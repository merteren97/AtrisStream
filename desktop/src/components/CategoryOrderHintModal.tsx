import { useEffect } from "react";
import { Layers, Settings } from "lucide-react";
import { usePreferences } from "../hooks/usePreferences";

interface CategoryOrderHintModalProps {
  open: boolean;
  onDismiss: () => void;
  onOpenSettings: () => void;
}

export function CategoryOrderHintModal({
  open,
  onDismiss,
  onOpenSettings,
}: CategoryOrderHintModalProps) {
  const { t } = usePreferences();

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onDismiss();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onDismiss]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
      onClick={onDismiss}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="category-order-hint-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-white/[0.10] bg-[#111318]/95 p-6 shadow-2xl backdrop-blur-2xl"
      >
        <div className="flex items-start gap-3.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--accent-ice)]/30 bg-[var(--accent-ice)]/10 text-[var(--accent-ice)]">
            <Layers className="h-5 w-5" />
          </span>
          <div className="space-y-1.5">
            <h2
              id="category-order-hint-title"
              className="text-base font-bold text-[#F8FAFC]"
            >
              {t.categoryOrderHint.title}
            </h2>
            <p className="text-sm leading-relaxed text-[#8B95A7]">
              {t.categoryOrderHint.body}
            </p>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onOpenSettings}
            className="btn-obsidian-glass flex min-h-[40px] items-center gap-2 px-4 py-2 text-xs font-semibold"
          >
            <Settings className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
            <span>{t.categoryOrderHint.openSettings}</span>
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="btn-obsidian-primary min-h-[40px] px-5 py-2 text-xs font-semibold"
          >
            {t.categoryOrderHint.gotIt}
          </button>
        </div>
      </div>
    </div>
  );
}
