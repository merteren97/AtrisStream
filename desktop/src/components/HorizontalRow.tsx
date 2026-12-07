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
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#141923] text-[#38BDF8]">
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
              className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-[#141923] px-3 py-1 text-xs font-semibold text-[#38BDF8] transition-colors hover:border-[#38BDF8]/50 hover:bg-[#38BDF8]/10"
            >
              <span>{actionLabel}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
          <div className="hidden items-center gap-1.5 sm:flex">
            <button
              onClick={() => scrollBy(-540)}
              className="rounded-lg border border-[#283347] bg-[#141923] p-1.5 text-[#94A3B8] transition-colors hover:border-[#38BDF8] hover:text-[#F8FAFC]"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              onClick={() => scrollBy(540)}
              className="rounded-lg border border-[#283347] bg-[#141923] p-1.5 text-[#94A3B8] transition-colors hover:border-[#38BDF8] hover:text-[#F8FAFC]"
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
