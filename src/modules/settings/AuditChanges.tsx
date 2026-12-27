import React from 'react';
import { useI18n } from '../../i18n/I18n';
import { auditChanges, type AuditValueText } from '../../i18n/auditChanges';
import { A } from '../../components/ui';
import type { SettingsAuditEntry } from './settingsRuntime';

// What one audit entry changed: a row per field, from its old value to its new
// one. A new record lists what was recorded. The stored record is under
// "Full record".
export function AuditChanges({ entry, children }: { entry: SettingsAuditEntry; children?: React.ReactNode }) {
  const { t, language, formatDateTime, formatNumber } = useI18n();
  const text: AuditValueText = {
    count: (n) => t(n === 1 ? 'settings.auditOne' : 'settings.auditCount', { count: formatNumber(n) }),
    changed: (value) => t('settings.auditValueChanged', { value }),
    yes: t('settings.auditYes'), no: t('settings.auditNo'), dateTime: formatDateTime, number: formatNumber,
  };
  const created = !entry.before;
  const changes = auditChanges(entry.before, entry.after, language, text);
  const stored = entry.before || entry.after;
  return <div className="px-2 pb-3 pt-1 text-sm" data-testid="audit-changes">
    {changes.length ? <dl className="divide-y divide-slate-100 rounded-lg bg-slate-50 px-3">
      {changes.map((change) => <div key={change.field} className="grid gap-x-4 gap-y-0.5 py-2 sm:grid-cols-[180px_minmax(0,1fr)]">
        <dt style={{ color: A.sub }}>{change.label}</dt>
        <dd className="break-words" style={{ color: A.label }}>{created ? change.after : <><span style={{ color: A.sub }}>{change.before}</span> <span aria-hidden>→</span><span className="sr-only">{t('settings.auditTo')}</span> {change.after}</>}</dd>
      </div>)}
    </dl> : <p style={{ color: A.sub }}>{t(entry.redacted ? 'settings.auditRestricted' : 'settings.auditNoFields')}</p>}
    {(children || stored) && <div className="mt-2 flex flex-wrap items-start gap-x-4 gap-y-2 text-xs">
      {children}
      {stored && <details className="min-w-0 flex-1"><summary className="w-fit cursor-pointer text-blue-600">{t('settings.auditFullRecord')}</summary>
        <div className="mt-2 grid gap-3 md:grid-cols-2">
          {entry.before ? <pre className="overflow-auto rounded-lg bg-slate-50 p-3">{t('settings.before')}{'\n'}{JSON.stringify(entry.before, null, 2)}</pre> : null}
          {entry.after ? <pre className="overflow-auto rounded-lg bg-slate-50 p-3">{t('settings.after')}{'\n'}{JSON.stringify(entry.after, null, 2)}</pre> : null}
        </div></details>}
    </div>}
  </div>;
}
