import { useState } from "react";
import { rfqRequestNote } from "../../../../../shared/rfq-supplier-messages.mjs";
import { A } from "../../../../components/ui";
import { listButtonClass } from "../../../../components/ui/listLayout";
import { unitLabel } from "../../../../i18n/unitLabels";
import { instantDayInTimeZone } from "../../../../lib/format";
import { RefChip, cardStyle, toneStyle, usePartCopy, type Navigate, type PartCopy } from "./partKit";
import type { AnswerLanguage, RfqInvitationsProps } from "./types";

// The invitation card (offer_record_actions on an RFQ): the note the RFQ's own
// page copies, for each supplier asked who has not quoted: an invitation, or a
// reminder once the reply date is a day away or past. The user picks the
// supplier and the language, edits the text and copies it. FlowChain sends
// nothing and records nothing here. Inside another card (the RFQ's quotes) it
// has no frame or title of its own, and copying is not the card's main button.

export function requestNote(props: RfqInvitationsProps, supplier: RfqInvitationsProps["suppliers"][number], language: AnswerLanguage, copy: Pick<PartCopy, "number" | "day" | "timezone" | "workspaceToday">) {
  return rfqRequestNote({
    language,
    supplierName: supplier.name,
    rfqNumber: props.ref.label,
    title: props.title || "",
    dueDay: props.dueDate || "",
    askedDay: instantDayInTimeZone(supplier.askedAt, copy.timezone),
    today: copy.workspaceToday,
    formatDay: copy.day,
    lines: props.lines.map((line) => ({
      label: line.label,
      quantity: line.quantity === null ? "" : copy.number(line.quantity),
      unit: line.unit && line.quantity !== null ? unitLabel(line.unit, language, line.quantity) : "",
      needBy: line.needBy ? copy.day(line.needBy) : "",
    })),
  });
}

const LANGUAGES: Array<[AnswerLanguage, string]> = [["en-US", "English"], ["zh-CN", "中文"]];

export function RfqInvitationsPart({ props, language, onNavigate, bare = false, write = (text) => navigator.clipboard.writeText(text) }: {
  props: RfqInvitationsProps;
  language?: string;
  onNavigate?: Navigate;
  bare?: boolean;
  write?: (text: string) => Promise<void>;
}) {
  const copy = usePartCopy(language);
  const [supplierId, setSupplierId] = useState(props.suppliers[0].id);
  const [noteLanguage, setNoteLanguage] = useState<AnswerLanguage>(copy.language);
  // What the user changed, by supplier and language, so switching keeps it.
  const [edited, setEdited] = useState<Record<string, string>>({});
  const [result, setResult] = useState<"" | "copied" | "failed">("");
  const supplier = props.suppliers.find((row) => row.id === supplierId) || props.suppliers[0];
  const key = `${supplier.id}:${noteLanguage}`;
  const written = requestNote(props, supplier, noteLanguage, copy);
  const reminder = written.kind === "reminder";
  const text = edited[key] ?? written.text;
  const field = "min-h-9 max-w-full rounded-lg px-2 text-[13px]";
  const fieldStyle = { border: `1px solid ${A.gray4}`, background: A.white, color: A.label };
  const send = async () => {
    try {
      await write(text);
      setResult("copied");
    } catch {
      setResult("failed");
    }
  };

  const note = (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {props.suppliers.length > 1 ? (
          <select data-testid="ai-v2-invite-supplier" aria-label={copy.t("ai.v2.invite.supplier")} value={supplier.id} onChange={(event) => { setSupplierId(event.target.value); setResult(""); }} className={field} style={fieldStyle}>
            {props.suppliers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        ) : <span data-testid="ai-v2-invite-supplier" className="font-medium" style={{ color: A.label }}>{supplier.name}</span>}
        <select data-testid="ai-v2-invite-language" aria-label={copy.t("ai.v2.invite.language")} value={noteLanguage} onChange={(event) => { setNoteLanguage(event.target.value as AnswerLanguage); setResult(""); }} className={field} style={fieldStyle}>
          {LANGUAGES.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </div>
      <textarea data-testid="ai-v2-invite-text" aria-label={copy.t(reminder ? "ai.v2.invite.reminderText" : "ai.v2.invite.text", { supplier: supplier.name })} lang={noteLanguage} value={text} maxLength={5000} rows={Math.min(16, text.split("\n").length + 4)} onChange={(event) => { setEdited((now) => ({ ...now, [key]: event.target.value })); setResult(""); }} className="w-full rounded-lg px-2 py-1.5 text-[13px] leading-5" style={fieldStyle} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <button type="button" data-testid="ai-v2-invite-copy" data-primary={bare ? undefined : "true"} disabled={!text.trim()} onClick={() => void send()} className={bare ? listButtonClass.secondary : "inline-flex min-h-9 items-center rounded-lg px-3 py-2 text-[13px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"} style={bare ? undefined : { background: A.blue }}>{copy.t(reminder ? "ai.v2.invite.reminderCopy" : "ai.v2.invite.copy")}</button>
        <span role="status" data-testid="ai-v2-invite-status" data-result={result} className="text-[12px]" style={{ color: result === "failed" ? toneStyle("danger").color : result === "copied" ? toneStyle("success").color : A.sub }}>{copy.t(result === "copied" ? "ai.v2.invite.copied" : result === "failed" ? "ai.v2.invite.failed" : "ai.v2.invite.note")}</span>
      </div>
    </>
  );
  if (bare) return <div data-testid="ai-v2-rfq-invitations" className="space-y-2">{note}</div>;
  return (
    <section data-testid="ai-v2-rfq-invitations" lang={copy.language} className="space-y-2 rounded-xl p-3 text-[13px]" style={cardStyle}>
      <p className="flex flex-wrap items-center gap-1.5" style={{ color: A.label }}>
        <span className="text-[12px]" style={{ color: A.sub }}>{copy.t(reminder ? "ai.v2.invite.reminderTitle" : "ai.v2.invite.title")}</span>
        <RefChip value={props.ref} onNavigate={onNavigate} />
      </p>
      {note}
    </section>
  );
}
