import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Reveal } from "../../components/motion/Motion";
import { useI18n } from "../../i18n/I18n";

// A line of a settings list that opens in place: what it is on the left, what
// stands out about it on the right, and the rest under it once opened.
export function OpenRow({ title, under, right, open, onToggle, name, children, testId, heading: Heading = "div", inset = "px-5" }: {
  title: ReactNode;
  under?: ReactNode;
  right?: ReactNode;
  open: boolean;
  onToggle: () => void;
  /** Names the row for its arrow button. */
  name: string;
  children: ReactNode;
  testId?: string;
  heading?: "div" | "h4";
  inset?: string;
}) {
  const { language } = useI18n();
  const say = (english: string, chinese: string) => (language === "en-US" ? english : chinese);
  return (
    <li className="border-t border-slate-100 first:border-t-0" data-testid={testId}>
      <div
        className={`flex min-h-12 cursor-pointer items-center gap-3 py-1.5 transition-colors hover:bg-slate-50 ${inset}`}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("a,button") || window.getSelection()?.toString()) return;
          onToggle();
        }}
      >
        <div className="min-w-0 flex-1">
          <Heading className="truncate text-sm font-medium text-slate-900">{title}</Heading>
          {under ? <div className="truncate text-xs text-slate-500">{under}</div> : null}
        </div>
        {right}
        <button type="button" className="-mr-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200/60 max-sm:h-9 max-sm:w-9" aria-expanded={open} aria-label={open ? say(`Close ${name}`, `收起 ${name}`) : say(`Open ${name}`, `展开 ${name}`)} onClick={onToggle}>
          <ChevronDown size={16} aria-hidden="true" className={`transition-[rotate] duration-200 ${open ? "rotate-180" : ""}`} />
        </button>
      </div>
      <Reveal open={open}><div className={`pb-4 pt-1 ${inset}`}>{children}</div></Reveal>
    </li>
  );
}
