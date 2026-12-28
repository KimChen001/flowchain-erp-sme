import React, { createContext, useContext, useLayoutEffect, useRef, useState, useId } from "react";
import { ChevronDown, FileSpreadsheet, MoreHorizontal, Plus, RefreshCw, Search, SlidersHorizontal } from "lucide-react";
import { A, Card, Field, FieldDrawing } from "./index";
import { useWorkspaceCopy } from "../../i18n/useWorkspaceCopy";
import { listTableCardsRef } from "./workbenchTable";
import { useI18n } from "../../i18n/I18n";

// The list page layout every procurement tab shares, taken from the purchase
// order list: a row of numbers, a row with the search, the filters and the
// page's buttons, then a list card holding the table. The tab above names the
// page, so none of the three carries a title of its own (owner 12/26).
// Callers pass copy already in the interface language.

const COPY = {
  reset: ["Reset", "重置"],
  refresh: ["Refresh", "刷新"],
  export: ["Export results", "导出当前结果"],
  loading: ["Loading…", "加载中…"],
  retry: ["Retry", "重试"],
  shown: ["{total} total, {shown} shown", "共 {total} 条，当前显示 {shown} 条"],
  matching: ["{total} of {all} match the filters, {shown} shown", "{all} 条中 {total} 条符合筛选，当前显示 {shown} 条"],
  filters: ["Filters ({count})", "筛选（{count}）"],
  filtersNone: ["Filters", "筛选"],
  hideFilters: ["Hide filters", "收起筛选"],
} as const;

// The numbers above a list: two per row on phones, else one row that they
// share evenly (.fc-metric in theme.css).
export const metricGridClass = "grid grid-cols-2 gap-3 lg:grid-cols-4";

export function useListCopy() {
  const { language, formatNumber } = useI18n();
  // Counts read with the workspace's digit grouping ("5,760 total").
  return (key: keyof typeof COPY, values: Record<string, string | number> = {}) =>
    COPY[key][language === "en-US" ? 0 : 1].replace(/\{(\w+)\}/g, (_, name) => typeof values[name] === "number" ? formatNumber(values[name] as number) : String(values[name] ?? ""));
}

// A back link at the top of a detail page ("← Back to purchase orders"):
// 12 px blue, 36 px tall on a phone.
export const backLinkClass = "inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline max-sm:min-h-9";

// The type a <button> renders at: theme.css sets every button to 13 px on a
// 20 px line outside the utility layers, so a 12 px class never reaches one.
// A link drawn as a button (Compare, Edit draft, New) takes the same type, so
// it sits level with the buttons beside it.
const buttonType = "text-[13px] leading-5 font-medium tracking-normal";

export const listButtonClass = {
  // 32 px on a desk, 36 px on a phone, for a finger.
  secondary: `inline-flex h-8 items-center gap-1.5 rounded-lg bg-slate-50 px-3 max-sm:h-9 ${buttonType} text-slate-900 hover:bg-slate-100`,
  export: `inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-50 px-3 max-sm:h-9 ${buttonType} text-blue-600 hover:bg-blue-100`,
  // The secondary look on a grey box or on the page background, where the
  // slate fill above has no visible edge: white with a light border.
  outline: `inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 max-sm:h-9 ${buttonType} text-slate-900 hover:bg-slate-50 disabled:opacity-60`,
  primary: `inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 max-sm:h-9 ${buttonType} text-white hover:bg-blue-700 disabled:opacity-60`,
  // Reject and cancel: one look on every detail page (design audit U-17).
  danger: `inline-flex h-8 items-center gap-1.5 rounded-lg bg-red-50 px-3 max-sm:h-9 ${buttonType} text-red-700 hover:bg-red-100 disabled:opacity-50`,
};

// Refresh and Export, on every list: an icon, with its name on hover.
const iconButtonClass = "inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 active:bg-slate-200 max-sm:h-9 max-sm:w-9";

// Buttons inside a table row: the main one tinted, the others neutral. On a
// phone the row is a card and these are thumb targets: at least 36 px tall,
// with room between them (theme.css spaces the card's action row).
// The type is the 13 px a <button> renders at (theme.css sets every button
// so, outside the utility layers), so a row's links (View, Compare) read the
// same size as its buttons beside them.
const rowActionSize = "inline-flex items-center justify-center rounded-md px-2 py-1 text-[13px] leading-5 font-medium max-sm:min-h-9 max-sm:px-3";
export const rowActionClass = {
  primary: `${rowActionSize} bg-blue-50 text-blue-600 hover:bg-blue-100`,
  neutral: `${rowActionSize} bg-slate-100 text-slate-700 hover:bg-slate-200`,
  danger: `${rowActionSize} bg-red-50 text-red-700 hover:bg-red-100`,
};

// A row's More: three dots, its name for a screen reader.
const rowMenuClass = `${rowActionSize} h-8 w-8 !px-0 text-slate-500 hover:bg-slate-100 hover:text-slate-900 max-sm:w-9`;

// The narrow last column that holds it.
export const rowMenuCellClass = "fc-menu-cell w-12 whitespace-nowrap py-1 pr-2 text-right";

// Whether anything in the search row narrows the list. Outside a search row
// it is taken as so.
const ListNarrowed = createContext(true);

// Reset shows only while there is something to reset. Its place is kept, so
// the row does not move as one types.
export function ResetButton({ onClick }: { onClick: () => void }) {
  const say = useListCopy();
  const narrowed = useContext(ListNarrowed);
  return (
    <button
      type="button"
      data-idle={narrowed ? undefined : ""}
      className={`fc-reset ${listButtonClass.secondary}`}
      onClick={(event) => {
        onClick();
        // The button goes with the filters: a keyboard user lands in the search.
        if (event.detail === 0) event.currentTarget.closest(".fc-list-search")?.querySelector("input")?.focus();
      }}
    >{say("reset")}</button>
  );
}

// A control holds something other than what it starts with: text, a date, a
// tick, or any choice but the first.
function narrows(control: HTMLInputElement | HTMLSelectElement) {
  if (control instanceof HTMLSelectElement) return control.selectedIndex > 0;
  if (control.type === "checkbox" || control.type === "radio") return control.checked;
  return control.type !== "hidden" && control.type !== "file" && control.value !== "";
}

// A record in a list's first column: its name, with its code and what else
// says which one it is on a second line.
// `tail` closes the line under it and is never cut: what tells two rows of
// the same record apart, such as the bin.
export function RecordCell({ children, under, tail, title }: { children: React.ReactNode; under?: Array<React.ReactNode>; tail?: string; title?: string }) {
  const parts = (under || []).filter((part) => part !== null && part !== undefined && part !== "");
  const line = parts.map((part, index) => <React.Fragment key={index}>{index ? " · " : ""}{part}</React.Fragment>);
  return (
    <div className="min-w-0" title={title}>
      <div className="truncate font-medium" style={{ color: A.label }}>{children}</div>
      {tail
        ? <div className="flex min-w-0 text-xs font-normal" style={{ color: A.sub }}>{parts.length > 0 && <span className="truncate">{line}</span>}<span className="shrink-0 whitespace-pre">{parts.length ? " · " : ""}{tail}</span></div>
        : parts.length > 0 && <div className="truncate text-xs font-normal" style={{ color: A.sub }}>{line}</div>}
    </div>
  );
}

export function RefreshButton({ onClick }: { onClick: () => void }) {
  const say = useListCopy();
  return <button type="button" onClick={onClick} className={iconButtonClass} aria-label={say("refresh")} title={say("refresh")}><RefreshCw size={14} /></button>;
}

export function ExportButton({ onClick }: { onClick: () => void }) {
  const say = useListCopy();
  return <button type="button" onClick={onClick} className={iconButtonClass} aria-label={say("export")} title={say("export")}><FileSpreadsheet size={14} /></button>;
}

// Retry under a page that could not read its record: the secondary button
// with the refresh icon, the same on every detail page. `label` keeps a
// page's own wording of it.
export function RetryButton({ onClick, label, className = "mt-4" }: { onClick: () => void; label?: string; className?: string }) {
  const say = useListCopy();
  return <button type="button" onClick={onClick} className={`${className} ${listButtonClass.secondary}`}><RefreshCw size={13} />{label ?? say("retry")}</button>;
}

export function PrimaryButton({ onClick, children, testId }: { onClick: () => void; children: React.ReactNode; testId?: string }) {
  return <button type="button" onClick={onClick} className={listButtonClass.primary} data-testid={testId}><Plus size={13} />{children}</button>;
}

type ControlProps = { id?: string; type?: string; placeholder?: string; className?: string; style?: React.CSSProperties; ref?: React.Ref<HTMLSelectElement> };
const filterBoxClass = "h-8 rounded-lg border border-slate-200 bg-white text-[13px] leading-5 max-md:h-9";

// A choice in the filter row: it shows its own name until something is
// chosen, then the choice, in blue. The real select lies over it, unseen, so
// the keyboard, a screen reader and a phone's own picker work as before.
function FilterSelect({ name, select }: { name: string; select: React.ReactElement<ControlProps> }) {
  const fallbackId = useId();
  const id = select.props.id || fallbackId;
  const ref = useRef<HTMLSelectElement>(null);
  const [chosen, setChosen] = useState("");
  useLayoutEffect(() => {
    const element = ref.current;
    setChosen(element && element.selectedIndex > 0 ? element.selectedOptions[0]?.text || "" : "");
  });
  return (
    <div className={`relative inline-flex max-w-56 items-center gap-1 px-2.5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-blue-500 ${filterBoxClass} ${chosen ? "!border-blue-200 !bg-blue-50 font-medium text-blue-700" : "text-slate-700 hover:bg-slate-50"}`} data-testid="list-filter">
      <label htmlFor={id} className="sr-only">{name}</label>
      <span aria-hidden="true" className="truncate">{chosen || name}</span>
      <ChevronDown size={13} aria-hidden="true" className="opacity-60" />
      {React.cloneElement(select, { id, ref, className: "absolute inset-0 h-full w-full cursor-pointer opacity-0", style: undefined })}
    </div>
  );
}

// One field of the filter row, without a label above it: a text field says
// what it takes, a date keeps its name beside it.
function FilterField({ field, first }: { field: React.ReactNode; first: boolean }) {
  const copy = useWorkspaceCopy();
  const fallbackId = useId();
  if (!React.isValidElement<{ label: string; children: React.ReactNode }>(field) || field.type !== Field) {
    return <FieldDrawing.Provider value={(props) => <FilterField field={<Field {...props} />} first={first} />}>{field}</FieldDrawing.Provider>;
  }
  const name = copy(field.props.label);
  const control = React.isValidElement<ControlProps>(field.props.children) ? field.props.children : null;
  if (control?.type === "select") return <FilterSelect name={name} select={control} />;
  const size = first ? "w-full min-w-48 flex-1 md:max-w-80 lg:min-w-40" : "w-36";
  if (control?.type !== "input") return <div className={`${size} [&>div>label:first-child]:sr-only`}><FieldDrawing.Provider value={null}>{field}</FieldDrawing.Provider></div>;
  const id = control.props.id || fallbackId;
  const date = control.props.type === "date";
  // A sample number (PO-202611-0001) does not say what the field is.
  const hint = control.props.placeholder;
  return (
    <div className={date ? "inline-flex items-center gap-1.5" : `relative ${size}`}>
      <label htmlFor={id} className={date ? "text-xs text-slate-600" : "sr-only"}>{name}</label>
      {first && !date && <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />}
      {React.cloneElement(control, { id, style: undefined, placeholder: !hint || /\d/.test(hint) ? name : hint, className: `${filterBoxClass} ${date ? "px-2" : `w-full ${first ? "pl-8 pr-2.5" : "px-2.5"}`}` })}
    </div>
  );
}

// The search, the filters and the page's buttons in one row that wraps.
// `title` and `subtitle` are read out, not drawn: the tab names the page.
// Below 768 px only the first field (the search) shows; the other filters
// open from a Filters button. The button counts the filters in use
// (`activeFilters`), never the fields it hides, so "Filters (2)" means two
// filters narrow the list.
export function ListSearchCard({ title, subtitle, actions, children, activeFilters = 0 }: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  activeFilters?: number;
}) {
  const say = useListCopy();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const moreFiltersId = useId();
  const [first, ...rest] = React.Children.toArray(children);
  const rowRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const [narrowed, setNarrowed] = useState(false);
  // Read from the controls themselves, so every list follows one rule. A
  // filter a link brought in the address, with no control here, counts too.
  const readRow = () => {
    const controls = [...(rowRef.current?.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select") || [])].filter((control) => !actionsRef.current?.contains(control));
    const inAddress = [...new URLSearchParams(window.location.search)].some(([key, value]) => value !== "" && !["page", "tab", "sort"].includes(key));
    setNarrowed(activeFilters > 0 || inAddress || controls.some(narrows));
  };
  useLayoutEffect(readRow);
  return (
    <Card className="fc-list-search p-2.5">
      <h2 className="sr-only">{title}</h2>
      {subtitle && <p className="sr-only">{subtitle}</p>}
      <div ref={rowRef} onInput={readRow} className="flex flex-wrap items-center gap-2" data-testid="list-search-fields">
        <FilterField field={first} first />
        {rest.length > 0 && <div id={moreFiltersId} className={filtersOpen ? "contents" : "hidden md:contents"} data-testid="list-search-more-filters">{rest.map((field, index) => <FilterField key={index} field={field} first={false} />)}</div>}
        {rest.length > 0 && (
          <button
            type="button"
            aria-expanded={filtersOpen}
            aria-controls={moreFiltersId}
            onClick={() => setFiltersOpen((open) => !open)}
            className={`md:hidden ${listButtonClass.secondary}`}
            data-testid="list-search-filters-toggle"
          >
            <SlidersHorizontal size={13} />
            {/* On a phone the icon alone, so the search and the page's icons share its row. */}
            <span className={filtersOpen || activeFilters > 0 ? "" : "max-sm:sr-only"}>{filtersOpen ? say("hideFilters") : activeFilters > 0 ? say("filters", { count: activeFilters }) : say("filtersNone")}</span>
          </button>
        )}
        {actions && <div ref={actionsRef} className="ml-auto flex flex-wrap items-center justify-end gap-1"><ListNarrowed.Provider value={narrowed}>{actions}</ListNarrowed.Provider></div>}
      </div>
    </Card>
  );
}

// A click anywhere on a row opens its record, as its number or name does, so
// no row needs a View button. Buttons, links and boxes in the row keep their
// own click, and dragging over text to copy it opens nothing.
function openRow(event: React.MouseEvent<HTMLElement>) {
  const target = event.target as HTMLElement;
  if (event.defaultPrevented || target.closest("a, button, input, select, textarea, label, summary, details")) return;
  if (window.getSelection()?.toString()) return;
  const row = target.closest<HTMLElement>('tr[data-card-row="record"]');
  const link = row && event.currentTarget.contains(row) ? row.querySelector<HTMLElement>(':scope > [data-card-role="title"] a[href]') : null;
  link?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey }));
}

// A list's count line: `total` is the rows the filters match, `shown` the
// rows this page draws, and `all` the rows before any filter. With a filter
// that narrows the list it reads "1 of 196 match the filters, 1 shown", not
// "196 total, 1 shown" (design audit U-14, W-04).
export function ListCard({ title, total, all, shown, right, children, testId }: {
  title: string;
  total?: number;
  all?: number;
  shown?: number;
  right?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}) {
  const say = useListCopy();
  return (
    <Card data-testid={testId}>
      {/* Under a search row the title only repeats the tab, so theme.css
          leaves it to screen readers (.fc-list-title). */}
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2" style={{ borderBottom: "0.5px solid rgba(0,0,0,0.08)" }}>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <div className="fc-list-title text-sm font-semibold" style={{ color: A.label }}>{title}</div>
          {total !== undefined && <div className="text-xs" style={{ color: A.sub }} data-testid="list-count">{all !== undefined && all !== total ? say("matching", { total, all, shown: shown ?? total }) : say("shown", { total, shown: shown ?? total })}</div>}
        </div>
        {right && <div className="ml-auto flex items-center gap-2">{right}</div>}
      </div>
      <div ref={listTableCardsRef} className="fc-open-rows" onClick={openRow}>{children}</div>
    </Card>
  );
}

// The phone card layout of list tables (workbenchTable.ts): ListCard applies
// it to its body; other list tables put listTableCardsRef on their scroll box.
export { listTableCardsRef };

// A row's "More" menu. The menu stays inside the row, so the row's buttons
// are found there, but is placed against the window: the table's scroll box
// cannot clip it, and it opens upward when the row is near the bottom. It
// closes on a choice, a click elsewhere or Escape, and follows the row while
// the page scrolls.
export function RowMenu({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <RowPopover summary={<><MoreHorizontal size={16} aria-hidden="true" /><span className="sr-only">{label}</span></>} summaryClassName={rowMenuClass} panelClassName="flex w-max min-w-40 max-w-64 flex-col p-1" closeOnClick testId={testId}>
      <InRowMenu.Provider value={true}>{children}</InRowMenu.Provider>
    </RowPopover>
  );
}
const InRowMenu = createContext(false);
export const rowMenuItemClass = "flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left !text-[13px] font-normal !no-underline hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";
// An action that brings its own button (Return to supplier, Create credit
// note) is a line of the menu it stands in, and its button anywhere else.
export const useActionClass = (button: string = listButtonClass.secondary) => (useContext(InRowMenu) ? rowMenuItemClass : button);

// A small panel opened from a row (a menu, a preview), placed like RowMenu.
export function RowPopover({ summary, summaryClassName, panelClassName, closeOnClick = false, children, testId }: { summary: React.ReactNode; summaryClassName: string; panelClassName: string; closeOnClick?: boolean; children: React.ReactNode; testId?: string }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    if (detailsRef.current) detailsRef.current.open = false;
  };
  // Focus goes back to the dots, so a dialog the choice opens returns it there.
  const choose = () => {
    if (menuRef.current?.contains(document.activeElement)) detailsRef.current?.querySelector("summary")?.focus();
    close();
  };
  useLayoutEffect(() => {
    const details = detailsRef.current, menu = menuRef.current;
    const summary = details?.querySelector("summary");
    if (!open || !details || !menu || !summary) return;
    const place = () => {
      const anchor = summary.getBoundingClientRect();
      const gap = 4, edge = 8;
      const roomBelow = window.innerHeight - anchor.bottom;
      const up = roomBelow < menu.offsetHeight + gap + edge && anchor.top > roomBelow;
      const top = up ? anchor.top - gap - menu.offsetHeight : anchor.bottom + gap;
      // Under the dots, towards the wider side: a header's menu opens to the
      // right, a row's last cell to the left.
      const start = anchor.left < window.innerWidth / 2 ? anchor.left : anchor.right - menu.offsetWidth;
      const left = Math.max(edge, Math.min(start, window.innerWidth - menu.offsetWidth - edge));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      // A transformed ancestor would make "fixed" relative to itself.
      const placed = menu.getBoundingClientRect();
      if (Math.abs(placed.left - left) > 0.5 || Math.abs(placed.top - top) > 0.5) {
        menu.style.left = `${2 * left - placed.left}px`;
        menu.style.top = `${2 * top - placed.top}px`;
      }
    };
    place();
    // A sticky cell holds the menu in its own stacking context, so the cell
    // itself is raised: above the rows below it, and above the floating AI
    // assistant button (z-40, later in the page), which would otherwise cover
    // the menu's last items when the row is near the bottom of the window.
    const cell = details.closest("td, th") as HTMLElement | null;
    const zIndex = cell?.style.zIndex ?? "";
    if (cell) cell.style.zIndex = "50";
    const outside = (event: Event) => {
      if (!details.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      close();
      summary.focus();
    };
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
      if (cell) cell.style.zIndex = zIndex;
    };
  }, [open]);
  return (
    <details ref={detailsRef} className="relative" onToggle={(event) => setOpen(event.currentTarget.open)} data-testid={testId}>
      <summary className={`cursor-pointer list-none ${summaryClassName}`}>{summary}</summary>
      <div
        ref={menuRef}
        className={`fixed z-50 whitespace-normal rounded-lg border border-slate-200 bg-white shadow-lg ${panelClassName}`}
        style={{ visibility: open ? "visible" : "hidden" }}
        onClick={closeOnClick ? choose : undefined}
      >
        {children}
      </div>
    </details>
  );
}

// A table row standing in for the rows: loading, a load error with Retry, or
// nothing to show.
type ListState = {
  state: "loading" | "error" | "empty";
  title?: string;
  detail?: string;
  onRetry?: () => void;
  testId?: string;
  /** How many grey rows stand in while it loads: about as many as will come. */
  rows?: number;
};

// Rows on their way: grey bars where a record's name, the line under it and
// two figures will stand, so the card keeps its size when they arrive. They
// fade in after a moment, so a quick read shows none (.fc-loading-rows in
// theme.css). A screen reader hears the words.
const BAR_WIDTHS = [["w-32", "w-48"], ["w-28", "w-36"], ["w-36", "w-44"], ["w-24", "w-40"]];
export function LoadingRows({ rows = 6, label, className = "" }: { rows?: number; label?: string; className?: string }) {
  const say = useListCopy();
  const bar = (width: string) => <span className={`fc-skeleton block h-2.5 max-w-full rounded-full bg-slate-200/80 ${width}`} />;
  return (
    <div role="status" className={`fc-loading-rows ${className}`} data-testid="loading-rows">
      <span className="sr-only">{label || say("loading")}</span>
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
    </div>
  );
}

function ListStateContent({ state, title, detail, onRetry }: ListState) {
  const say = useListCopy();
  return (
    <>
      {title && <div className="font-semibold" style={{ color: A.label }}>{title}</div>}
      {detail && <div className="mt-1 text-xs">{detail}</div>}
      {state === "error" && onRetry && <button type="button" onClick={onRetry} className="mt-3 text-xs font-semibold text-blue-600">{say("retry")}</button>}
    </>
  );
}

export function ListStateRow({ colSpan, testId, rows, ...content }: ListState & { colSpan: number }) {
  if (content.state === "loading") return <tr data-testid={testId}><td colSpan={colSpan} className="!p-0"><LoadingRows rows={rows} /></td></tr>;
  return (
    <tr data-testid={testId}>
      <td colSpan={colSpan} className="px-4 py-12 text-center text-sm" style={{ color: A.sub }}>
        <ListStateContent {...content} />
      </td>
    </tr>
  );
}

// The same states in a list card that draws no table until its rows arrive.
export function ListStateBlock({ testId, rows, ...content }: ListState) {
  if (content.state === "loading") return <div data-testid={testId}><LoadingRows rows={rows} /></div>;
  return (
    <div className="px-4 py-12 text-center text-sm" style={{ color: A.sub }} role={content.state === "error" ? "alert" : undefined} data-testid={testId}>
      <ListStateContent {...content} />
    </div>
  );
}

// A list before its first record: one card that says so, with the way to
// start, in place of a search over an empty table.
export function NothingYet({ title, detail, children, testId = "nothing-yet" }: { title: string; detail?: string; children?: React.ReactNode; testId?: string }) {
  return (
    <Card className="px-6 py-12 text-center" data-testid={testId}>
      <p className="text-sm font-semibold" style={{ color: A.label }}>{title}</p>
      {detail && <p className="mx-auto mt-1 max-w-md text-xs" style={{ color: A.sub }}>{detail}</p>}
      {children && <div className="mt-4 flex flex-wrap justify-center gap-2">{children}</div>}
    </Card>
  );
}

export const listHeadRowStyle: React.CSSProperties = { borderBottom: "0.5px solid rgba(0,0,0,0.06)" };
export const listRowClass = "transition-colors hover:bg-blue-50/40";
export const listRowStyle = (index: number, count: number): React.CSSProperties => ({
  borderBottom: index < count - 1 ? "0.5px solid rgba(0,0,0,0.04)" : "none",
});

// Status tones come from the one table in statusTones.ts (design audit L6-08).
export { statusToneOf, type StatusTone } from "./statusTones";
import type { StatusTone } from "./statusTones";

const TONE_CLASS: Record<StatusTone, string> = {
  success: "bg-teal-50 text-teal-700",
  warning: "bg-amber-50 text-amber-700",
  danger: "bg-red-50 text-red-700",
  info: "bg-blue-50 text-blue-700",
  neutral: "bg-slate-100 text-slate-600",
};

export function StatusChip({ label, tone, testId }: { label: string; tone: StatusTone; testId?: string }) {
  return <span className={`fc-status-chip inline-flex w-fit items-center whitespace-nowrap ${TONE_CLASS[tone]}`} data-testid={testId}>{label}</span>;
}
