import { useRef, type ReactNode } from "react";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";

interface HorizontalRowProps {
  title: string;
  icon?: ReactNode;
  actionLabel?: string;
  onAction?: () => void;
  children: ReactNode;
}

export function HorizontalRow({
  title,
  icon,
  actionLabel,
  onAction,
  children,
}: HorizontalRowProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  const scrollBy = (offset: number) => {
    scrollRef.current?.scrollBy({ left: offset, behavior: "smooth" });
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {icon && (
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#111318] text-[var(--accent-ice)]">
              {icon}
            </span>
          )}
          <h2 className="truncate text-lg font-semibold tracking-tight text-[#F8FAFC]">
            {title}
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {actionLabel && onAction && (
            <button
              type="button"
              onClick={onAction}
              className="btn-obsidian-glass inline-flex items-center gap-1 px-3 py-1 text-xs font-semibold"
            >
              <span>{actionLabel}</span>
              <ArrowRight className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
            </button>
          )}
          <div className="hidden items-center gap-1.5 sm:flex">
            <button
              onClick={() => scrollBy(-540)}
              className="rounded-[9px] border border-white/[0.08] bg-[#111318] p-1.5 text-[#8B95A7] transition-colors hover:border-white/[0.16] hover:bg-[#171A21] hover:text-[#F8FAFC]"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              onClick={() => scrollBy(540)}
              className="rounded-[9px] border border-white/[0.08] bg-[#111318] p-1.5 text-[#8B95A7] transition-colors hover:border-white/[0.16] hover:bg-[#171A21] hover:text-[#F8FAFC]"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="no-scrollbar flex gap-3 overflow-x-auto pb-2 sm:gap-4"
      >
        {children}
      </div>
    </section>
  );
}
