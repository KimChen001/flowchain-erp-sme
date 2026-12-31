import React, { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { useBeforeUnload, useBlocker } from "react-router";
import { A } from "../ui";
import { useI18n } from "../../i18n/I18n";
import { UnsavedContext, type DirtyRegistration } from "./unsavedContext";

// [English, Chinese]
const copy = {
  title: ["You have unsaved changes", "当前修改尚未保存"],
  body: ["{labels} has unsaved changes. Leave anyway?", "{labels}尚未保存，确定离开吗？"],
  keep: ["Keep editing", "继续编辑"],
  discard: ["Discard changes", "放弃修改"],
  saveAndLeave: ["Save and leave", "保存并离开"],
  saving: ["Saving…", "保存中…"],
  formTitle: ["Leave without saving?", "不保存就离开？"],
  formBody: ["What you entered here will be lost.", "这里填写的内容将会丢失。"],
} as const;

export function UnsavedChangesProvider({ children }: { children: React.ReactNode }) {
  const [entries, setEntries] = useState<Map<string, DirtyRegistration>>(() => new Map());
  const [saving, setSaving] = useState(false);
  const { language } = useI18n();
  const text = (key: keyof typeof copy) => copy[key][language === "en-US" ? 0 : 1];
  // The same entries, read when a navigation starts: what was just let go no
  // longer holds it.
  const live = useRef(new Map<string, DirtyRegistration>());
  const show = useCallback(() => setEntries(new Map(live.current)), []);
  const register = useCallback((entry: DirtyRegistration) => {
    live.current.set(entry.key, entry);
    show();
    return () => { live.current.delete(entry.key); show(); };
  }, [show]);
  const letGo = () => { live.current.clear(); show(); };
  const [asking, setAsking] = useState<((leave: boolean) => void) | null>(null);
  const ask = useCallback(() => (live.current.size ? new Promise<boolean>((resolve) => setAsking(() => resolve)) : Promise.resolve(true)), []);
  const dirty = entries.size > 0;
  const canSave = Array.from(entries.values()).every((entry) => entry.onSave);
  const formOnly = dirty && Array.from(entries.values()).every((entry) => entry.form);
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    live.current.size > 0 && (currentLocation.pathname !== nextLocation.pathname
      || (currentLocation.search !== nextLocation.search && Array.from(live.current.values()).some((entry) => entry.form))));
  // Each held page change is answered once: the router throws on a second
  // answer, and it can still read as held after the first.
  const answered = useRef<unknown>(null);
  const answer = useCallback((how: "proceed" | "reset") => {
    if (blocker.state !== "blocked" || answered.current === blocker) return;
    answered.current = blocker;
    blocker[how]();
  }, [blocker]);
  // A dialog over the page asks for itself, before anything under it.
  const dialog = Array.from(entries.values()).reverse().find((entry) => entry.askHere);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    // What held the page has let go since, as a dialog does that closes on the link it follows.
    if (!live.current.size) { answer("proceed"); return; }
    dialog?.askHere?.({
      stay: () => answer("reset"),
      leave: () => { live.current.delete(dialog.key); show(); if (!live.current.size) answer("proceed"); },
    });
  }, [blocker, dialog, show, answer]);
  const open = (blocker.state === "blocked" && dirty && !dialog) || Boolean(asking);
  const stay = () => { asking?.(false); setAsking(null); answer("reset"); };
  const leave = () => { letGo(); asking?.(true); setAsking(null); answer("proceed"); };
  // Escape keeps the form, as in every other dialog.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") stay(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  useBeforeUnload(useCallback((event) => {
    if (!dirty) return;
    event.preventDefault();
    event.returnValue = text("title");
  }, [dirty, language]));

  async function saveAndLeave() {
    setSaving(true);
    try {
      for (const entry of entries.values()) await entry.onSave?.();
      leave();
    } finally {
      setSaving(false);
    }
  }

  const value = useMemo(() => ({ register, ask }), [register, ask]);
  return (
    <UnsavedContext.Provider value={value}>
      {children}
      {open && (
        <div className="fc-overlay-enter fixed inset-0 z-[140] flex items-center justify-center p-6" data-testid="unsaved-changes-dialog" style={{ background: "rgba(15,23,42,.42)", backdropFilter: "blur(6px)" }}>
          <div role="alertdialog" aria-modal="true" aria-labelledby="unsaved-title" aria-describedby="unsaved-body" className="fc-dialog-enter w-full max-w-md rounded-2xl bg-white p-6" style={{ boxShadow: "0 24px 60px rgba(15,23,42,.24)" }}>
            <h2 id="unsaved-title" className="fc-modal-title">{text(formOnly ? "formTitle" : "title")}</h2>
            <p id="unsaved-body" className="fc-body mt-2" style={{ color: A.sub }}>{formOnly ? text("formBody") : text("body").replace("{labels}", Array.from(entries.values()).map((entry) => entry.label).join(language === "en-US" ? ", " : "、"))}</p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button autoFocus className="fc-action-button fc-action-secondary" onClick={stay}>{text("keep")}</button>
              <button className="fc-action-button fc-action-danger" onClick={leave}>{text("discard")}</button>
              {/* Only offered when every open form can actually save. */}
              {canSave ? <button className="fc-action-button fc-action-primary" disabled={saving} onClick={saveAndLeave}>{saving ? text("saving") : text("saveAndLeave")}</button> : null}
            </div>
          </div>
        </div>
      )}
    </UnsavedContext.Provider>
  );
}

// A form's own guard: whether something was typed into it since it opened or
// was last saved. `root` is the form's element; `failed` says that the last
// save was refused, so what was typed is still only here.
export function useFormGuard(root: () => HTMLElement | null, { busy, failed, off }: { busy: boolean; failed: boolean; off: boolean }) {
  const context = useContext(UnsavedContext);
  const key = useId();
  const [typed, setTyped] = useState(false);
  useEffect(() => {
    const element = off ? null : root();
    if (!element) return;
    const onInput = () => setTyped(true);
    element.addEventListener("input", onInput);
    element.addEventListener("change", onInput);
    return () => { element.removeEventListener("input", onInput); element.removeEventListener("change", onInput); };
  }, [off]);
  // Saving lets go of the form, so the page can open the saved record; a
  // refused save holds it again.
  const saving = useRef(false);
  useEffect(() => {
    if (busy) { saving.current = typed || saving.current; setTyped(false); }
    else if (saving.current) { saving.current = false; if (failed) setTyped(true); }
  }, [busy, failed]);
  useEffect(() => {
    if (!context || !typed || busy) return;
    return context.register({ key, label: "", form: true });
  }, [context, typed, busy, key]);
  return async () => {
    if (!typed || !context || (await context.ask())) { setTyped(false); return true; }
    return false;
  };
}

export function useUnsavedChanges({ key, label, dirty, onSave }: DirtyRegistration & { dirty: boolean }) {
  const context = useContext(UnsavedContext);
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const canSave = Boolean(onSave);
  useEffect(() => {
    if (!context || !dirty) return;
    return context.register({ key, label, ...(canSave ? { onSave: () => saveRef.current?.() } : {}) });
  }, [context, dirty, key, label, canSave]);
}
