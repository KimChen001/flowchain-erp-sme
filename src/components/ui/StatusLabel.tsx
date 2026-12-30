import type { HTMLAttributes, ReactNode } from "react";
import { STATUS_TONE_COLORS, type StatusTone } from "./statusTones";

// A status in words. Only what waits on someone or went wrong is a coloured
// label; the rest reads as text with a dot in its colour, so in a list of
// fifty orders the two that need a person are the two that stand out.
const STANDS_OUT: ReadonlyArray<StatusTone> = ["warning", "danger"];

export function StatusLabel({ tone, children, ...props }: Omit<HTMLAttributes<HTMLSpanElement>, "className" | "style"> & { tone: StatusTone; children: ReactNode }) {
  const { color, background } = STATUS_TONE_COLORS[tone];
  if (STANDS_OUT.includes(tone))
    return <span {...props} data-tone={tone} className="fc-status-chip inline-flex w-fit items-center whitespace-nowrap" style={{ color, background }}>{children}</span>;
  return (
    <span {...props} data-tone={tone} className="fc-status-text inline-flex min-h-6 w-fit items-center gap-1.5 whitespace-nowrap text-xs font-medium leading-[18px] text-slate-700">
      <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: tone === "neutral" ? "#94a3b8" : color }} />
      {children}
    </span>
  );
}
