import React, { useEffect, useState } from "react";
import { Card } from "./index";
import { useI18n } from "../../i18n/I18n";

// What stands in for a page or a list while it is read: grey bars where the
// words will be, so nothing jumps when they arrive. They fade in after a
// moment, so a quick read shows none (.fc-loading-rows in theme.css). When one
// takes over from another, the shell's from the page's own, it is there at
// once: a second fade would blink. A screen reader hears the words.
let onScreen = 0;
let lastGone = -1000;
function useLoadingFade() {
  const [steady] = useState(() => onScreen > 0 || performance.now() - lastGone < 200);
  useEffect(() => {
    onScreen += 1;
    return () => { onScreen -= 1; lastGone = performance.now(); };
  }, []);
  return steady ? "" : "fc-loading-rows";
}

function Status({ label, className = "", testId, children }: { label?: string; className?: string; testId: string; children: React.ReactNode }) {
  const { language } = useI18n();
  const fade = useLoadingFade();
  return (
    <div role="status" className={`${fade} ${className}`} data-testid={testId}>
      <span className="sr-only">{label || (language === "en-US" ? "Loading…" : "加载中…")}</span>
      {children}
    </div>
  );
}

const bar = (width: string, height = "h-2.5") => <span className={`fc-skeleton block max-w-full rounded-full bg-slate-200/80 ${height} ${width}`} />;
const BAR_WIDTHS = [["w-32", "w-48"], ["w-28", "w-36"], ["w-36", "w-44"], ["w-24", "w-40"]];

function Rows({ rows }: { rows: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, index) => {
        const [name, under] = BAR_WIDTHS[index % BAR_WIDTHS.length];
        return (
          <div key={index} aria-hidden="true" className="flex h-[61px] items-center gap-6 border-t border-slate-100 px-4 first-of-type:border-t-0">
            <div className="min-w-0 flex-1 space-y-2.5">{bar(name)}{bar(under)}</div>
            {bar("w-16 shrink-0")}
            {bar("w-20 shrink-0 max-sm:hidden")}
          </div>
        );
      })}
    </>
  );
}

// Rows on their way in a list's own card.
export function LoadingRows({ rows = 6, label, className = "" }: { rows?: number; label?: string; className?: string }) {
  return <Status label={label} className={className} testId="loading-rows"><Rows rows={rows} /></Status>;
}

// Words on their way in a dialog, a panel or under a field.
export function LoadingLines({ lines = 3, label, className = "", testId = "loading-lines" }: { lines?: number; label?: string; className?: string; testId?: string }) {
  return (
    <Status label={label} className={className} testId={testId}>
      <div aria-hidden="true" className="space-y-3 py-1">
        {Array.from({ length: lines }, (_, index) => <div key={index}>{bar(["w-3/4", "w-1/2", "w-2/3", "w-2/5"][index % 4])}</div>)}
      </div>
    </Status>
  );
}

// A record on its way: its number with a status and the facts under them, then
// its lines. The way back stands above it from the start.
export function LoadingRecord({ back, facts = 4, lines = 4, label, testId = "loading-record" }: { back?: React.ReactNode; facts?: number; lines?: number; label?: string; testId?: string }) {
  return (
    <div className="space-y-3">
      {back}
      <Status label={label} className="space-y-4" testId={testId}>
        <Card className="p-5" aria-hidden="true">
          <div className="flex items-center gap-3">{bar("w-44", "h-4")}{bar("w-14", "h-4")}</div>
          <div className="mt-3">{bar("w-60")}</div>
          {facts > 0 && (
            <div className="mt-6 grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-4">
              {Array.from({ length: facts }, (_, index) => <div key={index} className="space-y-2.5">{bar("w-14", "h-2")}{bar(index % 2 ? "w-20" : "w-28")}</div>)}
            </div>
          )}
        </Card>
        {lines > 0 && <Card className="overflow-hidden" aria-hidden="true"><Rows rows={lines} /></Card>}
      </Status>
    </div>
  );
}

// A list page on its way: its row of figures, then its rows.
export function LoadingList({ figures = 4, rows = 6, label, testId = "loading-list" }: { figures?: number; rows?: number; label?: string; testId?: string }) {
  return (
    <Status label={label} className="space-y-4" testId={testId}>
      {figures > 0 && (
        <div aria-hidden="true" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: figures }, (_, index) => <Card key={index} className="space-y-3 p-4">{bar("w-16", "h-4")}{bar("w-20")}</Card>)}
        </div>
      )}
      <Card className="overflow-hidden" aria-hidden="true"><Rows rows={rows} /></Card>
    </Status>
  );
}
