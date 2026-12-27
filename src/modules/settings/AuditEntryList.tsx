import { useMemo, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { A } from '../../components/ui';
import { listButtonClass } from '../../components/ui/listLayout';
import { Reveal } from '../../components/motion/Motion';
import { useI18n } from '../../i18n/I18n';
import { formatCalendarDay, instantDayInTimeZone } from '../../lib/format';
import { auditDays, type AuditRun } from './auditRuns';
import { AuditChanges } from './AuditChanges';
import type { SettingsAuditEntry } from './settingsRuntime';

const STEP = 50;

type Words = { summary: (entry: SettingsAuditEntry) => string; action: (entry: SettingsAuditEntry) => string | undefined; under: (entry: SettingsAuditEntry) => string; link: (entry: SettingsAuditEntry) => ReactNode };

// The audit log by day: what happened on its own line, who and where under it,
// the time at the right. A row opens in place. Entries of one kind recorded
// one after another (an import writes hundreds) stand behind the first of them.
export function AuditEntryList({ entries, loaded, narrowed, older, onOlder, words }: {
  entries: SettingsAuditEntry[]; loaded: number; narrowed: boolean;
  older: 'none' | 'more' | 'loading' | 'failed'; onOlder: () => void; words: Words;
}) {
  const { t, language, locale, timezone, workspaceToday, formatNumber } = useI18n();
  const say = (en: string, zh: string) => (language === 'en-US' ? en : zh);
  const [visible, setVisible] = useState(STEP);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (id: string) => setOpen((current) => ({ ...current, [id]: !current[id] }));
  const { days, runs, shown } = useMemo(() => auditDays(entries, (entry) => instantDayInTimeZone(entry.timestamp, timezone), visible), [entries, timezone, visible]);
  const clock = useMemo(() => new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone: timezone }), [locale, timezone]);
  const time = (value: string) => (Number.isNaN(new Date(value).getTime()) ? value : clock.format(new Date(value)));
  const dayName = (day: string) => (day && day === workspaceToday ? say('Today', '今日') : formatCalendarDay(day, locale) || '—');
  const more = () => { if (runs <= visible) onOlder(); setVisible((count) => count + STEP); };

  const row = (entry: SettingsAuditEntry) => <div key={entry.id}>
    <button type="button" aria-expanded={Boolean(open[entry.id])} className="flex w-full items-start gap-3 px-4 py-2.5 text-left hover:bg-slate-50" onClick={() => toggle(entry.id)}>
      <span className="min-w-0 flex-1">
        <span className="block break-words text-sm font-medium" style={{ color: A.label }} title={words.action(entry)}>{words.summary(entry)}</span>
        <span className="mt-0.5 block text-xs" style={{ color: A.sub }}>{words.under(entry)}</span>
      </span>
      <time className="whitespace-nowrap pt-0.5 text-xs" style={{ color: A.sub }} dateTime={entry.timestamp}>{time(entry.timestamp)}</time>
      <ChevronDown size={14} aria-hidden="true" className={`mt-1 shrink-0 transition-[rotate] duration-200 ${open[entry.id] ? 'rotate-180' : ''}`} style={{ color: A.gray1 }} />
    </button>
    <Reveal open={Boolean(open[entry.id])}><div className="px-2"><AuditChanges entry={entry}>{words.link(entry)}</AuditChanges></div></Reveal>
  </div>;

  const block = ({ first, rest }: AuditRun<SettingsAuditEntry>) => {
    const key = `run-${first.id}`;
    return <div key={first.id}>
      {row(first)}
      {rest.length > 0 && <>
        <button type="button" aria-expanded={Boolean(open[key])} className="px-4 pb-2.5 text-xs font-medium text-blue-600 hover:underline" onClick={() => toggle(key)} data-testid="audit-more-like-this">
          {open[key] ? say('Show less', '收起') : say(`${formatNumber(rest.length)} more like this`, `另有 ${formatNumber(rest.length)} 条同类记录`)}
        </button>
        <Reveal open={Boolean(open[key])}><div className="divide-y divide-slate-100 border-t border-slate-100 bg-slate-50/60">{rest.map(row)}</div></Reveal>
      </>}
    </div>;
  };

  return <>
    <div data-testid="audit-entries">
      {days.map(({ day, runs: dayRuns }) => <section key={day} aria-label={dayName(day)}>
        <h3 className="border-b border-slate-100 bg-slate-50 px-4 py-1.5 text-xs font-medium" style={{ color: A.sub }}>{dayName(day)}</h3>
        <div className="divide-y divide-slate-100 border-b border-slate-100">{dayRuns.map(block)}</div>
      </section>)}
      {!entries.length && <div className="py-12 text-center text-sm" style={{ color: A.sub }}>{t('settings.noAudit')}</div>}
    </div>
    {(runs > visible || older !== 'none') && <div className="flex flex-wrap items-center justify-center gap-3 px-4 py-3 text-xs" style={{ color: A.sub }} data-testid="audit-older">
      <span>{t('settings.auditShown', { count: formatNumber(narrowed ? loaded : shown) })}</span>
      <button type="button" onClick={more} disabled={older === 'loading'} className={listButtonClass.outline}>{t('settings.auditOlder')}</button>
      {older === 'failed' && <span role="alert" className="text-red-700">{t('settings.auditOlderFailed')}</span>}
    </div>}
  </>;
}
