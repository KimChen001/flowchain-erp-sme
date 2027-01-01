import { useI18n } from "../../../i18n/I18n";
import { A, Field, inputStyle } from "../../../components/ui";
import { rowActionClass } from "../../../components/ui/listLayout";

// What a person can change in an email to a supplier before it goes: the
// address, the language, the subject and the message. What the email lists
// under the message is built on the server from what is recorded.

export type LetterLanguage = "en-US" | "zh-CN";
export type LetterDraft = { subject: string; message: string };

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
export const isEmailAddress = (value: string) => EMAIL.test(value.trim());
export const isOnRecord = (to: string, onRecord: string | null) => to.trim().toLowerCase() === (onRecord || "").trim().toLowerCase();
export const letterLanguage = (value: string): LetterLanguage => (value === "zh-CN" ? "zh-CN" : "en-US");

const COPY: Record<string, [string, string]> = {
  to: ["To", "收件人"], subject: ["Subject", "主题"], message: ["Message", "正文"], language: ["Language", "语言"],
  noAddress: ["No email is recorded for this supplier.", "该供应商没有记录邮箱。"],
  notOnRecord: ["This is not the supplier's email on record. It is used for this email only.", "这不是供应商档案里的邮箱，只用于这一封邮件。"],
};

// recipient: left out where the letter is copied and not sent from here.
export function SupplierLetterFields({ testId, recipient, language: mailLanguage, onLanguage, draft, onDraft }: {
  testId: string;
  recipient?: { to: string; onRecord: string | null; onChange: (to: string) => void };
  language: LetterLanguage; onLanguage: (language: LetterLanguage) => void;
  draft: LetterDraft; onDraft: (patch: Partial<LetterDraft>) => void;
}) {
  const { language } = useI18n();
  const tr = (key: string) => COPY[key][language === "en-US" ? 0 : 1];
  const address = recipient?.to.trim() || "";
  return (
    <>
      {recipient && (
        <div>
          <Field label={tr("to")}>
            <input type="email" value={recipient.to} onChange={(event) => recipient.onChange(event.target.value)} style={inputStyle} data-testid={`${testId}-to`} />
          </Field>
          {!recipient.onRecord && !address ? <p className="mt-1 text-xs" style={{ color: A.sub }}>{tr("noAddress")}</p>
            : address && !isOnRecord(address, recipient.onRecord) ? <p className="mt-1 text-xs text-amber-700" data-testid={`${testId}-not-on-record`}>{tr("notOnRecord")}</p> : null}
        </div>
      )}
      <div className="flex items-center gap-2 text-xs" style={{ color: A.sub }}>
        <span>{tr("language")}</span>
        {(["en-US", "zh-CN"] as const).map((code) => (
          <button key={code} type="button" aria-pressed={mailLanguage === code} onClick={() => onLanguage(code)} className={mailLanguage === code ? rowActionClass.primary : rowActionClass.neutral}>{code === "en-US" ? "English" : "中文"}</button>
        ))}
      </div>
      <Field label={tr("subject")}>
        <input value={draft.subject} maxLength={200} onChange={(event) => onDraft({ subject: event.target.value })} style={inputStyle} data-testid={`${testId}-subject`} />
      </Field>
      <Field label={tr("message")}>
        <textarea value={draft.message} maxLength={5000} rows={8} onChange={(event) => onDraft({ message: event.target.value })} style={{ ...inputStyle, height: "auto", resize: "vertical" }} data-testid={`${testId}-message`} />
      </Field>
    </>
  );
}
