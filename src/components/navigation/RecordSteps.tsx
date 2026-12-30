import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useI18n } from "../../i18n/I18n";
import { recordSteps, stepTo } from "./usePlaceMemory";
import type { PlaceRecord } from "./places";

// On a record opened from a list: up and down to the records above and below
// it there, without going back to the list first. K and J do the same.

const buttonClass = "inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200/70 active:bg-slate-200 disabled:opacity-35 disabled:hover:bg-transparent max-sm:h-9 max-sm:w-9";

/** Typing, or a dialog in front, keeps the letters for itself. */
const lettersAreFree = (event: KeyboardEvent) => !event.defaultPrevented && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey
  && !(event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable='true']"))
  && !document.querySelector("[role='dialog'], [role='menu']");

export function RecordSteps() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { language } = useI18n();
  const steps = recordSteps(pathname);
  const go = (record?: PlaceRecord) => {
    if (!record) return;
    stepTo(record);
    // In place of this record, so Back still leads to the list.
    navigate(record.to, { replace: true });
  };

  useEffect(() => {
    const pressed = (event: KeyboardEvent) => {
      if (!lettersAreFree(event)) return;
      // From the address, not the page on screen: a second key pressed while the
      // next record is still being drawn steps from that record.
      const now = recordSteps(window.location.pathname);
      const key = event.key.toLowerCase();
      if (key === "j") go(now?.next);
      if (key === "k") go(now?.previous);
    };
    document.addEventListener("keydown", pressed);
    return () => document.removeEventListener("keydown", pressed);
  });

  if (!steps) return null;
  const button = (record: PlaceRecord | undefined, words: readonly [string, string], key: string, Icon: typeof ChevronUp, testId: string) => {
    const label = `${words[language === "en-US" ? 0 : 1]}${record ? ` ${record.name}` : ""}`;
    return (
      <button type="button" className={buttonClass} disabled={!record} aria-label={label} title={record ? `${label} (${key})` : undefined} data-testid={testId} onClick={() => go(record)}>
        <Icon size={16} aria-hidden="true" />
      </button>
    );
  };
  return (
    // On the line of the page's back link, at its other end.
    <div className="relative z-10 h-0">
      <div className="absolute -top-1.5 right-0 flex gap-0.5 max-sm:top-0" data-testid="record-steps">
        {button(steps.previous, ["Previous:", "上一条："], "K", ChevronUp, "record-previous")}
        {button(steps.next, ["Next:", "下一条："], "J", ChevronDown, "record-next")}
      </div>
    </div>
  );
}
