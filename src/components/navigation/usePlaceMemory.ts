import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { useLocation, useNavigationType } from "react-router";
import { createPlaces, type Place, type PlaceRecord, type PlaceRow } from "./places";

// Back to a list shows it where it was left: scrolled to the same rows, with
// the row that was opened lit for a moment. One place does it for every list.

const places = createPlaces();

/** A list's address as the reader left it when this page was opened from it. */
export const listAddress = (path: string) => places.addressOf(path);
/** The records above and below this page's record in the list it was opened from. */
export const recordSteps = (path: string) => places.stepsFrom(path);
export const stepTo = (record: PlaceRecord) => places.stepTo(record);

/** A list's state (its search, a filter, its page number) that is still there
 * when the reader comes back to the list, and starts anew from the menu.
 * `name` is the state's own on its page. */
export function usePlaceState<T>(name: string, initial: T) {
  const { key, pathname, search } = useLocation();
  const type = useNavigationType();
  const pair = useState<T>(() => {
    const kept = places.keptFor({ key, path: pathname, search, type, fresh });
    return kept?.has(name) ? kept.get(name) as T : initial;
  });
  const value = pair[0];
  useEffect(() => {
    const place = places.here();
    if (place?.path === pathname) place.kept.set(name, value);
  }, [name, value, pathname]);
  return pair;
}

const nameOfRow = (row: HTMLTableRowElement) => (row.querySelector("a, button")?.textContent || row.cells[0]?.textContent || "").trim().slice(0, 120);
const rowsOf = (main: HTMLElement) => Array.from(main.querySelectorAll<HTMLTableRowElement>("tbody > tr"));

/** The record each row leads to: its first link. */
const recordsOf = (main: HTMLElement) => rowsOf(main).flatMap((row, index): PlaceRecord[] => {
  const link = row.querySelector<HTMLAnchorElement>("a[href^='/app/']");
  return link ? [{ path: link.pathname, to: `${link.pathname}${link.search}`, name: nameOfRow(row), index }] : [];
});

function findRow(main: HTMLElement, wanted: PlaceRow) {
  let best: HTMLTableRowElement | null = null;
  let distance = Infinity;
  rowsOf(main).forEach((row, index) => {
    if (nameOfRow(row) !== wanted.name || Math.abs(index - wanted.index) >= distance) return;
    best = row;
    distance = Math.abs(index - wanted.index);
  });
  return best as HTMLTableRowElement | null;
}

/** The box a long table scrolls in (theme.css), when the page has one. */
const tableBox = (main: HTMLElement, row?: HTMLElement | null) => (row ?? main.querySelector("table[data-list-cards]"))?.closest<HTMLElement>(".overflow-x-auto") ?? null;

/** Lights the row, brought into view when the list has changed around it.
 * Says whether it had to be. */
function light(main: HTMLElement, row: HTMLTableRowElement) {
  const seen = row.getBoundingClientRect();
  const view = main.getBoundingClientRect();
  const moved = seen.top < view.top || seen.bottom > view.bottom;
  if (moved) row.scrollIntoView({ block: "center" });
  row.classList.add("fc-row-return");
  window.setTimeout(() => row.classList.remove("fc-row-return"), 1800);
  // The keyboard goes on from the row too, unless it is already somewhere.
  if (!document.activeElement || document.activeElement === document.body) row.querySelector<HTMLElement>("a, button")?.focus({ preventScroll: true });
  return moved;
}

const STEP_MS = 60;
const WAIT_MS = 8000;
const MOVES = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/** Waits for the list to be drawn again, then puts it back. Any move by the
 * reader ends it. */
function putBack(main: HTMLElement, { top, tableTop, row }: Pick<Place, "top" | "tableTop" | "row">) {
  stopPuttingBack?.();
  const started = Date.now();
  const fits = (box: HTMLElement, wanted: number) => box.scrollHeight - box.clientHeight >= wanted - 1;
  let steady = 0;
  const step = () => {
    const target = row ? findRow(main, row) : null;
    const box = tableTop ? tableBox(main, target) : null;
    const ready = (row ? Boolean(target) : fits(main, top)) && (!tableTop || Boolean(box && fits(box, tableTop)));
    if (fits(main, top)) main.scrollTop = top;
    if (box && fits(box, tableTop)) box.scrollTop = tableTop;
    steady = ready ? steady + 1 : 0;
    const moved = target && steady === 1 ? light(main, target) : false;
    // What loads above the list may still move it: hold it for half a second.
    if (moved || steady >= 8 || Date.now() - started > WAIT_MS) stop();
  };
  const timer = window.setInterval(step, STEP_MS);
  function stop() {
    window.clearInterval(timer);
    MOVES.forEach((move) => window.removeEventListener(move, stop, true));
    stopPuttingBack = null;
  }
  MOVES.forEach((move) => window.addEventListener(move, stop, true));
  stopPuttingBack = stop;
  step();
}

let stopPuttingBack: (() => void) | null = null;
let fresh = false;

/** Keeps the places of this tab for the page area `main` while someone is signed in. */
export function usePlaceMemory(main: RefObject<HTMLElement | null>, signedIn: boolean) {
  const { key, pathname, search, hash } = useLocation();
  const type = useNavigationType();

  useEffect(() => {
    if (!signedIn) return;
    const scrolled = (event: Event) => {
      const place = places.here();
      const area = main.current;
      if (!place || !area || stopPuttingBack) return;
      if (event.target === area) place.top = area.scrollTop;
      else if (event.target instanceof HTMLElement && event.target === tableBox(area)) place.tableTop = event.target.scrollTop;
    };
    const clicked = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      fresh = Boolean(target?.closest("nav, header, aside"));
      const area = main.current;
      const row = target && area?.contains(target) ? target.closest<HTMLTableRowElement>("tbody > tr") : null;
      const place = places.here();
      if (!area || !row || !place) return;
      place.row = { name: nameOfRow(row), index: rowsOf(area).indexOf(row) };
      place.records = recordsOf(area);
    };
    // Scrolling does not bubble: captured here for the page and its table box.
    document.addEventListener("scroll", scrolled, { capture: true, passive: true });
    document.addEventListener("click", clicked, true);
    return () => {
      document.removeEventListener("scroll", scrolled, true);
      document.removeEventListener("click", clicked, true);
      stopPuttingBack?.();
      places.clear();
    };
  }, [main, signedIn]);

  useLayoutEffect(() => {
    const before = places.here()?.path;
    const { place, back } = places.arrive({ key, path: pathname, search, type, fresh });
    fresh = false;
    const area = main.current;
    // A changed filter or page number leaves the page where it is.
    if (!area || before === pathname) return;
    stopPuttingBack?.();
    if (!back) {
      if (before && !hash) area.scrollTop = 0;
    } else if (place.top || place.tableTop || place.row) {
      putBack(area, { ...place });
      place.row = null;
    }
  }, [key, pathname, search, hash, type, main]);
}
