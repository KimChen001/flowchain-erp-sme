import { Suspense, type ReactNode } from "react";
import { A } from "../../../../components/ui";
import type { TranslationKey } from "../../../../i18n/I18n";
import { RefChip, cardStyle, usePartCopy, type Navigate } from "./partKit";
import type { PartRef } from "./types";

// A card made of a page's own controls (a supplier invoice's, a sales order's)
// loads on its own and reads in the answer's language (LanguageScope around the
// answer). Until it has loaded, it names its record.
export function LazyCardFrame({ testId, title, record, onNavigate, children }: { testId: string; title: TranslationKey; record: PartRef; onNavigate?: Navigate; children: ReactNode }) {
  const copy = usePartCopy();
  return (
    <section data-testid={testId} data-business-id={record.id} lang={copy.language} className="space-y-2 rounded-xl p-3 text-[13px]" style={cardStyle}>
      <Suspense fallback={(
        <p className="flex flex-wrap items-center gap-1.5" style={{ color: A.sub }}>
          <span className="text-[12px]">{copy.t(title)}</span>
          <RefChip value={record} onNavigate={onNavigate} />
          <span role="status">{copy.t("common.loading")}</span>
        </p>
      )}>
        {children}
      </Suspense>
    </section>
  );
}
