import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Field, inputStyle } from "./index";
import { useI18n } from "../../i18n/I18n";
import { formatQuantity } from "../../lib/format";
import { MENU_MAX, chosenText, matchingOptions, optionText, type SearchAnswer, type SearchOption } from "./searchOptions";

// A choice from records, typed and searched rather than scrolled: a menu of
// 200 items takes a minute to read. A short list stays the plain menu it is.
// The list comes with the form (`options`) or is searched on the server as
// it is typed (`search`). The arrow keys and Enter choose, Escape closes.
//
// The input is Field's own control, so the label, the required mark and the
// error message are tied to it as on every other field (formLayout.tsx).

// The first matches drawn; typing narrows the rest.
const SHOWN = 50;
// The pause after typing before the server is asked.
const DEBOUNCE_MS = 200;

export function SearchSelect<T extends SearchOption>({
  label,
  ariaLabel,
  placeholder,
  value,
  options,
  search,
  current = null,
  onChange,
  required = false,
  error,
  hint,
  empty,
  listLabel = label,
  testId,
  moreTestId,
}: {
  label: string;
  ariaLabel?: string;
  // What to type; in a short menu, the empty choice reads `empty` instead.
  placeholder: string;
  value: string;
  options?: T[];
  // The same function on every render: a new one asks again.
  search?: (text: string) => Promise<SearchAnswer<T>>;
  // The chosen option, when the list is on the server.
  current?: T | null;
  onChange: (option: T | null) => void;
  required?: boolean;
  error?: string;
  hint?: string;
  empty?: string;
  // The list's name for a screen reader; the field's own when left out.
  listLabel?: string;
  testId?: string;
  moreTestId?: string;
}) {
  const { language } = useI18n();
  const say = (english: string, chinese: string) => (language === "en-US" ? english : chinese);
  const chosen = options?.find((option) => option.value === value) || (current?.value === value ? current : null);
  // What is typed; null while the field shows what is chosen.
  const [query, setQuery] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [found, setFound] = useState<SearchAnswer<T> | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const asked = useRef(0);

  // Ask the server while the list is open. A later answer replaces an
  // earlier one only if it is for the latest question.
  useEffect(() => {
    if (!search || !open) return;
    const text = (query ?? "").trim();
    const ask = ++asked.current;
    setState("loading");
    const timer = window.setTimeout(() => {
      search(text)
        .then((answer) => { if (ask === asked.current) { setFound(answer); setActive(0); setState("idle"); } })
        .catch(() => { if (ask === asked.current) setState("error"); });
    }, text ? DEBOUNCE_MS : 0);
    return () => window.clearTimeout(timer);
  }, [open, query, search]);

  const matches = useMemo(() => (options ? matchingOptions(options, query ?? "") : found?.options ?? []), [options, found, query]);

  if (options && options.length <= MENU_MAX) {
    return (
      <Field label={label} required={required} error={error} hint={hint}>
        <select
          aria-label={ariaLabel}
          data-testid={testId}
          style={inputStyle}
          value={value}
          onChange={(event) => onChange(options.find((option) => option.value === event.target.value) || null)}
        >
          <option value="">{empty ?? say("Select", "请选择")}</option>
          {options.map((option) => <option key={option.value} value={option.value}>{optionText(option)}</option>)}
        </select>
      </Field>
    );
  }

  const shown = search ? matches : matches.slice(0, SHOWN);
  const close = () => {
    setOpen(false);
    setQuery(null);
  };
  const choose = (option: T) => {
    onChange(option);
    close();
  };
  const move = (step: number) => {
    if (!open) setOpen(true);
    const next = Math.max(0, Math.min(shown.length - 1, active + step));
    setActive(next);
    listRef.current?.querySelector<HTMLElement>(`[data-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const optionId = (index: number) => `${listId}-option-${index}`;
  return (
    <div className="relative">
      <Field label={label} required={required} error={error} hint={hint}>
        <input
          role="combobox"
          aria-label={ariaLabel}
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && shown[active] ? optionId(active) : undefined}
          autoComplete="off"
          data-testid={testId}
          placeholder={placeholder}
          style={inputStyle}
          value={query ?? (chosen ? chosenText(chosen) : "")}
          // Focus alone (a refused save moves it here) leaves the list closed;
          // a click, a key or typing opens it.
          onFocus={(event) => event.currentTarget.select()}
          onClick={() => setOpen(true)}
          onBlur={() => {
            // An emptied field that may stay empty takes the choice back, as a
            // menu's first line does; a required one shows its choice again.
            if (!required && query !== null && !query.trim() && value) onChange(null);
            close();
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              move(1);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              move(-1);
            } else if (event.key === "Enter" && open && shown[active]) {
              event.preventDefault();
              choose(shown[active]);
            } else if (event.key === "Escape" && open) {
              // Closes the list, not the dialog the field may sit in.
              event.preventDefault();
              event.stopPropagation();
              close();
            }
          }}
        />
        {open && (
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={listLabel}
            className="absolute left-0 right-0 z-[35] mt-1 max-h-72 overflow-auto rounded-lg border border-slate-200 bg-white py-1 text-[13px] shadow-lg"
          >
            {shown.map((option, index) => (
              <li
                key={option.value}
                id={optionId(index)}
                data-index={index}
                role="option"
                aria-selected={option.value === value}
                // Chosen on mouse down, before the field loses focus and closes the list.
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(option);
                }}
                onMouseEnter={() => setActive(index)}
                className={`flex min-h-9 cursor-pointer flex-wrap items-center gap-x-2 px-3 py-1.5 ${index === active ? "bg-blue-50" : ""}`}
              >
                <span className="font-medium text-slate-800">{option.label}</span>{" "}
                {option.detail && <span className="text-xs text-slate-500">{option.detail}</span>}
              </li>
            ))}
            {search && state === "loading" && !shown.length && (
              <li className="px-3 py-2 text-slate-500" role="presentation">{say("Searching…", "正在搜索…")}</li>
            )}
            {search && state === "error" && (
              <li className="px-3 py-2 text-red-700" role="presentation">{say("The search did not work. Try again.", "搜索失败，请重试。")}</li>
            )}
            {!shown.length && (!search || (state === "idle" && found)) && (
              <li className="px-3 py-2 text-slate-500" role="presentation">{say("Nothing matches", "没有匹配的结果")}</li>
            )}
            {search
              ? found?.more && shown.length > 0 && (
                <li className="border-t border-slate-100 px-3 py-1.5 text-xs text-slate-500" role="presentation" data-testid={moreTestId}>
                  {say(`Showing the first ${shown.length}. Type to narrow the list.`, `显示前 ${shown.length} 个，输入可缩小范围。`)}
                </li>
              )
              : matches.length > shown.length && (
                <li className="border-t border-slate-100 px-3 py-1.5 text-xs text-slate-500" role="presentation" data-testid={moreTestId}>
                  {say(`Showing ${shown.length} of ${formatQuantity(String(matches.length))}. Type to narrow the list.`, `显示 ${matches.length} 个中的 ${shown.length} 个，输入可缩小范围。`)}
                </li>
              )}
          </ul>
        )}
      </Field>
    </div>
  );
}
