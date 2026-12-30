import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { Clock, LayoutGrid, Loader2, Search, Sparkles, X, type LucideIcon } from "lucide-react";
import { apiJson } from "../../lib/api-client";
import { apiErrorText } from "../../lib/apiErrorText";
import { DocumentNumber, isDocumentNumberType } from "../../lib/documentNumbers";
import { useI18n, type TranslationKey } from "../../i18n/I18n";
import { documentStatusLabel, statusCodeLabel } from "../../i18n/statusLabels";
import { workspaceCopy } from "../../i18n/workspaceCopy";
import { A } from "../ui";
import { typography } from "../ui/typography";
import { useDialogFocus } from "../ui/useDialogFocus";
import { recentRecords } from "./recentRecords";
import { longEnough, pageMatches, type RecentRecord, type SearchPage } from "./searchEntries";
import { searchGroups, type GlobalSearchResult } from "./searchKinds";

// The search over the whole workspace, one panel for every page: it opens
// with the field at the top or Ctrl K (or /), lists the records opened last,
// and answers as the person types: pages first, then records by kind, then
// the assistant. Arrows and Enter are enough to use it.

type Row = { key: string; icon: LucideIcon; title: React.ReactNode; under?: string; named?: boolean; aside?: string; open: () => void; record?: boolean };
type Group = { key: string; label: string; rows: Row[] };
type Found = { query: string; results: GlobalSearchResult[]; more: boolean; restricted: boolean; error: string };
const NOTHING: Found = { query: "", results: [], more: false, restricted: false, error: "" };
const PER_KIND = 5;
// Long enough that a word being typed is one search, not one per letter.
const PAUSE_MS = 220;

export function SearchPanel({ open, ...props }: {
  open: boolean;
  onClose: () => void;
  userId: string;
  pages: SearchPage[];
  // The name of the list a record belongs to, null when it cannot be opened any more.
  sectionOf: (record: RecentRecord) => string | null;
  onOpenResult: (result: GlobalSearchResult) => void;
  onOpenPath: (path: string) => void;
  onAsk: (question: string) => void;
}) {
  return open ? <OpenSearchPanel {...props} /> : null;
}

function OpenSearchPanel({ onClose, userId, pages, sectionOf, onOpenResult, onOpenPath, onAsk }: Omit<Parameters<typeof SearchPanel>[0], "open">) {
  const { t, language } = useI18n();
  const dialog = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found>(NOTHING);
  const [active, setActive] = useState(0);
  // Enter pressed before the answer came: the first record opens as it does.
  const openFirst = useRef("");
  const wanted = query.trim();
  const asks = longEnough(wanted);
  const waiting = asks && found.query !== wanted;
  useDialogFocus(true, dialog, onClose);

  useEffect(() => {
    if (!asks) return;
    const stop = new AbortController();
    const timer = window.setTimeout(() => {
      apiJson<{ results: GlobalSearchResult[]; more?: string[]; restrictedSubjects?: string[] }>(`/api/search?perKind=${PER_KIND}&q=${encodeURIComponent(wanted)}`, { signal: stop.signal })
        .then((payload) => setFound({ query: wanted, results: payload.results, more: Boolean(payload.more?.length), restricted: Boolean(payload.restrictedSubjects?.length), error: "" }))
        .catch((error) => { if (!stop.signal.aborted) setFound({ ...NOTHING, query: wanted, error: apiErrorText(error, language, [t("top.searchUnavailable"), t("top.searchUnavailable")]) }); });
    }, PAUSE_MS);
    return () => { window.clearTimeout(timer); stop.abort(); };
  }, [wanted, asks, language, t]);

  const groups = useMemo<Group[]>(() => {
    if (!wanted) {
      const rows = recentRecords(userId).flatMap((record) => {
        const section = sectionOf(record);
        return section ? [{ key: record.path, icon: Clock, title: record.label, aside: section, open: () => onOpenPath(record.path) }] : [];
      });
      return rows.length ? [{ key: "recent", label: t("top.searchRecent"), rows }] : [];
    }
    const listed: Group[] = [];
    const pageRows = pageMatches(pages, wanted).map((page) => ({ key: page.id, icon: LayoutGrid, title: page.label, aside: page.section === page.label ? "" : page.section, open: () => onOpenPath(page.path) }));
    if (pageRows.length) listed.push({ key: "pages", label: t("top.searchPages"), rows: pageRows });
    if (asks && !found.error) {
      for (const group of searchGroups(found.results)) {
        listed.push({
          key: group.type,
          label: group.label[language === "en-US" ? "en" : "zh"],
          rows: group.results.map((result) => ({
            key: result.id, icon: group.icon, record: true, ...recordWords(result, language, t), open: () => onOpenResult(result),
          })),
        });
      }
    }
    if (asks) listed.push({ key: "ask", label: "", rows: [{ key: "ask", icon: Sparkles, title: t("top.searchAsk", { question: wanted }), open: () => onAsk(wanted) }] });
    return listed;
  }, [wanted, asks, found, pages, language, t, userId, sectionOf, onOpenPath, onOpenResult, onAsk]);

  const rows = useMemo(() => groups.flatMap((group) => group.rows), [groups]);
  useEffect(() => { setActive(0); list.current?.scrollTo({ top: 0 }); }, [wanted, found.query]);
  useEffect(() => { list.current?.querySelector(`[data-row="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  const go = (row: Row | undefined) => { if (!row) return; onClose(); row.open(); };
  useEffect(() => {
    if (waiting || !openFirst.current) return;
    const asked = openFirst.current;
    openFirst.current = "";
    if (asked === wanted) go(rows.find((row) => row.record));
  }, [waiting, rows]);

  function onKeyDown(event: React.KeyboardEvent) {
    // Enter and the arrows that choose a Chinese word belong to the keyboard.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (rows.length) setActive((current) => (current + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const row = rows[active];
      // What is listed still answers the words typed before, or only the
      // assistant is left while the records are on their way.
      if (waiting && (!row || row.record || row.key === "ask" && active === 0)) openFirst.current = wanted;
      else go(row);
    }
  }

  let index = -1;
  const noRecords = asks && !waiting && !found.error && found.results.length === 0;
  const notes = [
    asks && found.error,
    noRecords && !groups.some((group) => group.key === "pages") && t("top.searchEmpty"),
    !wanted && !groups.length && t("top.searchStart"),
  ].filter(Boolean) as string[];
  const footer = asks && !waiting && !found.error ? [found.more && t("top.searchNarrow"), found.restricted && t("top.searchRestricted")].filter(Boolean) as string[] : [];

  return (
    <div className="fc-overlay-enter fixed inset-0 z-50 flex items-start justify-center sm:p-6 sm:pt-[12vh]" style={{ background: "rgba(0,0,0,0.32)", backdropFilter: "blur(10px)" }} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-label={t("top.search")} tabIndex={-1} data-testid="search-panel" className="fc-dialog-enter flex w-full flex-col overflow-hidden bg-white outline-none max-sm:h-full sm:max-h-[68vh] sm:max-w-[600px] sm:rounded-2xl" style={{ boxShadow: "0 24px 60px rgba(0,0,0,0.24), 0 0 0 0.5px rgba(0,0,0,0.08)" }}>
        <div className="flex h-14 shrink-0 items-center gap-3 px-4" style={{ borderBottom: groups.length || notes.length ? `1px solid ${A.border}` : undefined }}>
          {waiting ? <Loader2 size={18} className="shrink-0 animate-spin" style={{ color: A.gray1 }} aria-hidden="true" /> : <Search size={18} className="shrink-0" style={{ color: A.gray1 }} aria-hidden="true" />}
          <input
            data-autofocus
            value={query}
            onChange={(event) => { openFirst.current = ""; setQuery(event.target.value); }}
            onKeyDown={onKeyDown}
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls={listId}
            aria-activedescendant={rows.length ? `${listId}-${active}` : undefined}
            aria-label={t("top.search")}
            placeholder={t("top.search")}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            className="h-full min-w-0 flex-1 bg-transparent text-[17px] outline-none"
            style={{ color: A.label }}
          />
          <button type="button" onClick={onClose} aria-label={t("top.searchClose")} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100" style={{ color: A.gray1 }}><X size={17} /></button>
        </div>
        <div ref={list} id={listId} role="listbox" aria-label={t("top.searchResults")} className={`min-h-0 flex-1 overflow-y-auto ${groups.length || notes.length ? "p-2" : ""}`}>
          {notes.map((note) => <p key={note} role="status" className={`${typography.searchResultMeta} px-3 py-3`} style={{ color: A.sub }}>{note}</p>)}
          {groups.map((group) => (
            <div key={group.key} role="group" aria-label={group.label || undefined} data-testid={`search-group-${group.key}`} className={group.key === "ask" && groups.length > 1 ? "mt-1 border-t border-slate-100 pt-1" : ""}>
              {group.label && <div className={`${typography.searchResultMeta} px-3 pb-1 pt-2`} style={{ color: A.sub }}>{group.label}</div>}
              {group.rows.map((row) => {
                index += 1;
                const at = index;
                const chosen = at === active;
                return (
                  <button
                    key={row.key}
                    id={`${listId}-${at}`}
                    data-row={at}
                    type="button"
                    role="option"
                    aria-selected={chosen}
                    tabIndex={-1}
                    onMouseMove={() => { if (!chosen) setActive(at); }}
                    onClick={() => go(row)}
                    className={`flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left transition-colors max-sm:min-h-12 ${chosen ? "bg-slate-100" : ""} ${row.record && waiting ? "opacity-60" : ""}`}
                  >
                    <row.icon size={16} className="shrink-0" style={{ color: chosen ? A.blue : A.gray1 }} aria-hidden="true" />
                    <span className="flex min-w-0 flex-1 items-baseline gap-2">
                      <span className={`${typography.searchResultTitle} ${row.under && !row.named ? "shrink-0" : "min-w-0 truncate"}`} style={{ color: A.label }}>{row.title}</span>
                      {row.under && <span className={`${typography.searchResultMeta} ${row.named ? "shrink-0" : "min-w-0 truncate"}`} style={{ color: A.sub }}>{row.under}</span>}
                    </span>
                    {row.aside && <span className={`${typography.searchResultMeta} shrink-0`} style={{ color: A.sub }}>{row.aside}</span>}
                  </button>
                );
              })}
            </div>
          ))}
          {footer.map((note) => <p key={note} className={`${typography.searchResultMeta} px-3 py-2`} style={{ color: A.sub }}>{note}</p>)}
        </div>
      </div>
    </div>
  );
}

// A document shows its number, then its party; a master record its name, then
// its code. The status is a word at the end, left out while it is the usual one.
function recordWords(result: GlobalSearchResult, language: string, t: (key: TranslationKey, values?: Record<string, string | number>) => string) {
  const numbered = isDocumentNumberType(result.entityType) || Boolean(result.number);
  const title = isDocumentNumberType(result.entityType) ? <DocumentNumber type={result.entityType} id={result.entityId} number={result.number} /> : result.number || result.label;
  const under = numbered
    ? [result.label !== result.entityId && result.label !== result.number ? result.label : "", result.earlierNumber ? t("top.searchEarlierNumber", { number: result.earlierNumber }) : ""].filter(Boolean).join(" · ")
    : result.code || "";
  const status = result.status && result.status !== "active" ? documentStatusLabel(result.type, result.status, language) || statusCodeLabel(result.status, language) || workspaceCopy(result.status, language) : "";
  return { title, under, named: !numbered, aside: status };
}
