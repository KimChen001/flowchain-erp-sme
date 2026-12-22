import { X } from "lucide-react";
import { A } from "../../../components/ui";
import { useI18n } from "../../../i18n/I18n";
import { aboutReportScope, type AboutReport } from "./aboutReport";

// Above the question box: the report figure "this" means, which the user can
// take off, and questions to start from. Nothing is asked until one is chosen.
export function AboutReportBar({ about, starters, disabled, onAsk, onClear }: { about: AboutReport; starters: string[]; disabled: boolean; onAsk: (question: string) => void; onClear?: () => void }) {
  const { t } = useI18n();
  const scope = aboutReportScope(about);
  return (
    <div data-testid="ai-about-report" data-figure={about.figure} className="mb-2">
      <div className="flex items-center gap-1 rounded-xl py-1 pl-3 pr-1" style={{ background: "#EFF4FF" }}>
        <p className="line-clamp-2 min-w-0 flex-1 break-words text-[12px] leading-5" style={{ color: A.gray1 }} title={`${about.title} · ${scope}`}>
          {t("ai.v2.about.label")} <span className="font-semibold" style={{ color: A.label }}>{about.title}</span>{scope ? ` · ${scope}` : ""}
        </p>
        {onClear ? (
          <button type="button" data-testid="ai-about-clear" onClick={onClear} aria-label={t("ai.v2.about.clear")} title={t("ai.v2.about.clear")} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg hover:bg-blue-100 max-sm:h-9 max-sm:w-9" style={{ color: A.gray1 }}><X size={14} /></button>
        ) : null}
      </div>
      {starters.length ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {starters.map((question) => (
            <button key={question} type="button" data-testid="ai-about-starter" disabled={disabled} onClick={() => onAsk(question)} className="min-h-8 rounded-full border border-slate-200 bg-white px-3 py-1 text-left text-[12px] font-medium transition-colors hover:border-blue-300 hover:bg-blue-50/40 disabled:cursor-not-allowed disabled:opacity-60 max-sm:min-h-9" style={{ color: A.label }}>{question}</button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
