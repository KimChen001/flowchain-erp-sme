import React, { useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import { AlertCircle, ArrowLeft, Trash2 } from "lucide-react";
import { A, Card, inputStyle } from "./index";
import { listButtonClass } from "./listLayout";
import { useI18n } from "../../i18n/I18n";
import { useFormGuard } from "../navigation/UnsavedChangesProvider";

// The entry form standard. The purchase request, sales order, goods receipt,
// supplier invoice, supplier, item and customer forms follow it, and so should any new form
// that records a document or a master record.
// It builds on Field (index.tsx), the list layout's cards and buttons
// (listLayout.tsx) and FocusFirstField.
//
// 1. Sections. The form is a column of cards:
//    - FormHeader, only when it has something to say: the form's title (left
//      out when the page's h1 already says it), a way back, read-only facts
//      about the document (its source order), a banner (a prefill note). It
//      does not explain what saving does (the button says "Save draft") or
//      that the server numbers the document.
//    - FormSection for each group of fields, with a title and an optional line
//      under it. The first group belongs to the page's own name ("New sales
//      order"), so its title is `quiet`: said to screen readers only. A group
//      that needs a choice first (an invoice's lines need the shipment) comes
//      in with FormPart once the choice is made; no card stands empty for it.
//    - FormActionBar last.
//    FocusFirstField goes inside the form so focus starts on its first field.
// 2. Fields. Every control sits in a Field with a visible label; the label
//    names the control. Header fields use formGridClass: one column on
//    phones, two from 640 px, four from 1024 px. A document line is a
//    FormLineCard holding its own grid, which is also one column on phones.
//    A form with one line does not number it (`only`).
//    A table of lines (a receipt against an order) keeps its table on wide
//    screens; below 768 px each line becomes a FormLineCard with its fields
//    stacked, so nothing a person must fill in sits off-screen.
// 3. Required fields. A field the save is refused without gets Field's
//    `required`: a "*" after the label (hidden from screen readers) and
//    aria-required on the control. FormActionBar says "* Required" once,
//    where a message about the whole form also goes.
//    Optional fields carry no "(optional)"; a field that is needed only in
//    some cases (a reason when some goods are rejected) is not starred and
//    says so in its message.
// 4. Validation. The form checks its rules when Save is clicked, not while
//    typing, and never disables Save to hide a missing field. Each message
//    goes under its field (Field's `error`, or FieldError in a table cell):
//    red text tied to the control with aria-describedby, and aria-invalid on
//    the control. Focus moves to the first field with a message
//    (focusFirstInvalid). The rules are the server's own: the client adds no
//    rule the server does not have, it only says it sooner. A refusal from
//    the server that names a field goes under that field too. A message
//    about the whole form (nothing to receive, a conflict, a lost
//    connection) goes in the action bar, beside the buttons, where the
//    person just clicked; after a refusal with field messages it says
//    "Check the highlighted fields."
// 5. Actions. One FormActionBar at the end of the form, stuck to the bottom
//    of the page's scroll area, above the main area's own bottom padding:
//    the bar has no offset of its own, and the form adds no bottom padding
//    either. The strip under a stuck bar takes the page colour, so the form
//    does not show through below it (src/styles/forms.css). Buttons sit on
//    the right in a fixed order: Cancel · Save draft · Submit, the primary
//    (blue) action last. A form with one save action shows Cancel · Save.
//    The clicked button says "Saving…" and the others wait.
//
// Copy is written in English with its Chinese translation; callers pass
// labels and messages already in the interface language.

const COPY = {
  required: ["Required", "必填"],
  cancel: ["Cancel", "取消"],
  saving: ["Saving…", "正在保存…"],
  checkFields: ["Check the highlighted fields.", "请检查标出的字段。"],
} as const;

export function useFormCopy() {
  const { language } = useI18n();
  return (key: keyof typeof COPY) => COPY[key][language === "en-US" ? 0 : 1];
}

// Header fields: one column on phones, two from 640 px (half a laptop screen), four from 1024 px.
export const formGridClass = "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4";

export const requiredMarkClass = "text-[13px] leading-5 font-semibold text-blue-600";

// A label or legend drawn by hand (a label wrapping its control, a fieldset's
// legend) takes Field's label look: 13 px semibold in the sub-label grey.
export const fieldLabelClass = "block text-[13px] leading-5 font-semibold";
export const fieldLabelStyle: React.CSSProperties = { color: A.sub };
// The control under such a label: the shared input, 6 px below it.
export const fieldControlStyle: React.CSSProperties = { ...inputStyle, marginTop: 6, fontWeight: 400 };

// The "*" after a label. Screen readers get aria-required on the control.
export function RequiredMark() {
  return <span aria-hidden="true" className={requiredMarkClass}>*</span>;
}

export function RequiredNote({ className = "" }: { className?: string }) {
  const say = useFormCopy();
  return (
    <p className={`text-xs ${className}`} style={{ color: A.sub }} data-testid="form-required-note">
      <span className={requiredMarkClass}>*</span> {say("required")}
    </p>
  );
}

// A field's message, under it; `id` is what the control's aria-describedby
// names. In a table cell, a max width keeps a long message from widening the
// column.
export function FieldError({ id, children, testId, className = "" }: { id: string; children: React.ReactNode; testId?: string; className?: string }) {
  return <p id={id} className={`mt-1 text-[12px] leading-[18px] text-red-600 ${className}`} data-testid={testId}>{children}</p>;
}

// The attributes a control gets when it has a message.
export const invalidProps = (errorId: string, error?: string | null) =>
  error ? { "aria-invalid": true as const, "aria-describedby": errorId } : {};

// After a refused save: focus the first field with a message, inside `root`
// (the form) when given, and bring it to the middle of the window so the
// action bar does not cover it. Runs after React has drawn the messages.
// The next frame can come before the messages are drawn (a slow machine), so it
// looks again for a few frames.
export function focusFirstInvalid(root?: HTMLElement | null, frames = 20) {
  requestAnimationFrame(() => {
    const scope: ParentNode = root || document;
    const field = scope.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (!field) {
      if (frames > 1) focusFirstInvalid(root, frames - 1);
      return;
    }
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center" });
  });
}

// After "Add line": bring the new last line into sight, above the action bar,
// with the cursor in its first field.
export function showNewFormLine(root?: HTMLElement | null) {
  // Two frames: React draws the line in the first.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const line = [...(root || document).querySelectorAll<HTMLElement>("[data-form-line]")].at(-1);
    if (!line) return;
    line.querySelector<HTMLElement>("input, select, textarea")?.focus({ preventScroll: true });
    line.scrollIntoView({ block: "center" });
  }));
}

// Leave out `title` when the page's h1 already names the form ("New sales
// order"), so the title is not said twice.
// It is a line on the page, not a card, unless it holds fields or facts of
// its own (`children`).
export function FormHeader({ title, back, aside, children, testId }: {
  title?: string;
  back?: { label: string; onClick: () => void };
  aside?: React.ReactNode;
  children?: React.ReactNode;
  testId?: string;
}) {
  const head = (
    <>
      {back && (
        <button type="button" onClick={back.onClick} className="mb-3 inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline max-sm:min-h-9">
          <ArrowLeft size={13} />{back.label}
        </button>
      )}
      {(title || aside) && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          {title && <h2 className="min-w-0 text-lg font-semibold" style={{ color: A.label }}>{title}</h2>}
          {aside && <div className="ml-auto flex flex-wrap items-center gap-2">{aside}</div>}
        </div>
      )}
    </>
  );
  if (!children) return <div className="px-1" data-testid={testId}>{head}</div>;
  return (
    <Card className="p-4 sm:p-5" data-testid={testId}>
      {head}
      {children}
    </Card>
  );
}

export function FormSection({ title, quiet = false, description, right, children, testId }: {
  title: string;
  /** The page's name already says it: the title is for screen readers. */
  quiet?: boolean;
  description?: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <Card className="p-4 sm:p-5" data-testid={testId}>
      <div className={quiet && !description && !right ? "sr-only" : "mb-4 flex flex-wrap items-start justify-between gap-3"}>
        <div className="min-w-0">
          <h2 className={quiet ? "sr-only" : "fc-section-title"} style={{ color: A.label }}>{title}</h2>
          {description && <div className="mt-1 text-xs" style={{ color: A.sub }}>{description}</div>}
        </div>
        {right && <div className="ml-auto flex flex-wrap items-center gap-2">{right}</div>}
      </div>
      {children}
    </Card>
  );
}

// A part of the form that needs a choice first: it opens under the fields once
// the choice is made. It is there at once when the form comes with one, and
// clips only while it moves, so the card keeps its shadow.
export function FormPart({ open, children }: { open: boolean; children: React.ReactNode }) {
  const closed = { height: 0, opacity: 0, overflow: "hidden" };
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div initial={closed} animate={{ height: "auto", opacity: 1, transitionEnd: { overflow: "visible" } }} exit={closed}>
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// One document line: its number, an aside (the line amount) and Remove. The
// only line of a form (`only`) has no number to tell it apart and cannot be
// removed; its aside stands under its fields.
export function FormLineCard({ label, only = false, aside, remove, children, testId }: {
  label: string;
  only?: boolean;
  aside?: React.ReactNode;
  remove?: { label: string; onClick: () => void; disabled?: boolean };
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    // Lines are parted by a hairline: a card inside the section's card is a box in a box.
    <div className="border-t border-slate-100 pt-4 first:border-t-0 first:pt-0" data-testid={testId} data-form-line="">
      {only ? <span className="sr-only">{label}</span> : <div className="mb-2 flex min-h-7 items-center gap-3">
        <span className="text-[13px] font-semibold" style={{ color: A.label }}>{label}</span>
        {aside && <span className="ml-auto text-xs tabular-nums" style={{ color: A.sub }}>{aside}</span>}
        {remove && (
          <button
            type="button"
            aria-label={remove.label}
            title={remove.label}
            onClick={remove.onClick}
            disabled={remove.disabled}
            className={`${aside ? "" : "ml-auto "}rounded-md p-1 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-400 max-sm:flex max-sm:h-9 max-sm:w-9 max-sm:items-center max-sm:justify-center`}
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>}
      {children}
      {only && aside && <div className="mt-3 text-right text-xs tabular-nums" style={{ color: A.sub }}>{aside}</div>}
    </div>
  );
}

export type FormAction = { label: string; onClick: () => void; busy?: boolean; disabled?: boolean; testId?: string };

// Cancel · Save draft · Submit, the primary action last. `message` is about
// the whole form (see 4 above): it sits left of the buttons, so the bar stays
// one row on wide screens, where "* Required" stands until there is one (on a
// phone three buttons take the whole row);
// `messageTestId` names it for tests.
export function FormActionBar({ onCancel, draft, submit, message, messageTestId, testId, inCard = false }: {
  onCancel: () => void;
  draft?: FormAction;
  submit: FormAction;
  message?: React.ReactNode;
  messageTestId?: string;
  testId?: string;
  /** A short form that opens inside a card: the buttons follow it, with no box of their own. */
  inCard?: boolean;
}) {
  const say = useFormCopy();
  const busy = Boolean(draft?.busy || submit.busy);
  // What was typed is asked about before Cancel, a link or Back drops it.
  const bar = useRef<HTMLDivElement>(null);
  const mayLeave = useFormGuard(() => {
    let form = bar.current?.parentElement || null;
    while (form && !form.querySelector("input, select, textarea")) form = form.parentElement;
    return form;
  }, { busy, failed: Boolean(message), off: inCard });
  const button = (action: FormAction, primary: boolean) => (
    <button
      type="button"
      data-testid={action.testId}
      disabled={busy || action.disabled}
      onClick={action.onClick}
      className={`${primary ? listButtonClass.primary : listButtonClass.secondary} disabled:cursor-not-allowed disabled:opacity-60`}
    >
      {action.busy ? say("saving") : action.label}
    </button>
  );
  const content = (
    <>
      {!message && !inCard && <RequiredNote className={draft ? "max-sm:hidden" : ""} />}
      {message && (
        <div role="alert" className="flex min-w-0 flex-1 basis-60 items-start gap-1.5 text-xs leading-5 text-red-700" data-testid={messageTestId}>
          <AlertCircle size={14} className="mt-[3px] shrink-0" aria-hidden="true" />
          <div className="min-w-0">{message}</div>
        </div>
      )}
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        <button type="button" disabled={busy} onClick={() => void mayLeave().then((leave) => { if (leave) onCancel(); })} className={`${listButtonClass.secondary} disabled:opacity-60`}>{say("cancel")}</button>
        {draft && button(draft, false)}
        {button(submit, true)}
      </div>
    </>
  );
  if (inCard) return <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-testid={testId}>{content}</div>;
  return (
    // Above a line table's header (z 31, theme.css), below an open picker (35).
    <div ref={bar} className="form-action-bar sticky bottom-0 z-[32] flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border bg-white p-3 shadow-sm sm:px-4" style={{ borderColor: A.border, "--form-action-bar-page": A.bg } as React.CSSProperties} data-testid={testId}>
      {content}
    </div>
  );
}
