import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { A, FoldCard, inputStyle } from "../ui";
import { listButtonClass } from "../ui/listLayout";
import { Reveal } from "../motion/Motion";
import { useI18n } from "../../i18n/I18n";
import { ApiError, apiJson } from "../../lib/api-client";
import { createSecureClientMutationId } from "../../lib/client-id";

// Notes people write on a record for their colleagues
// (server/domain/record-note-service.mjs): why it was ordered, what the
// supplier said on the phone. One line among the record's other lines, with
// the newest note on it; opened, a place to write and the notes, newest first.

export type NotedRecord = "purchase_request" | "rfq" | "purchase_order" | "sales_order" | "supplier" | "customer";
type Note = { id: string; body: string; author: string; createdAt: string; mine: boolean };
type Say = (en: string, zh: string) => string;
const MAX_LENGTH = 2000;

const REFUSALS: Record<string, [string, string]> = {
  RECORD_NOTE_EMPTY: ["Write a note first.", "请先填写备注。"],
  RECORD_NOTE_TOO_LONG: ["A note has at most 2,000 characters.", "备注最多 2000 个字符。"],
  RECORD_NOTE_NOT_YOURS: ["Only its author can delete a note.", "只有备注的作者可以删除。"],
  RECORD_NOTE_NOT_FOUND: ["This note was already deleted.", "这条备注已被删除。"],
  PERMISSION_DENIED: ["Your role can read notes but not write them.", "你的角色可以查看备注，但不能填写。"],
};

export function useRecordNotes(type: NotedRecord, id: string) {
  const { language } = useI18n();
  const say: Say = (en, zh) => (language === "en-US" ? en : zh);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [notes, setNotes] = useState<Note[]>([]);
  const [canWrite, setCanWrite] = useState(false);
  const read = useCallback(async (signal?: { left: boolean }) => {
    try {
      const data = await apiJson<{ notes: Note[]; canWrite: boolean }>(`/api/record-notes?${new URLSearchParams({ type, id })}`);
      if (signal?.left) return;
      setNotes(data.notes);
      setCanWrite(data.canWrite);
      setState("ready");
    } catch {
      if (!signal?.left) setState("failed");
    }
  }, [type, id]);
  useEffect(() => {
    if (!id) return undefined;
    const signal = { left: false };
    setState("loading");
    setNotes([]);
    void read(signal);
    return () => { signal.left = true; };
  }, [read, id]);

  const refusal = (error: unknown, fallback: string) => {
    const words = error instanceof ApiError && error.code ? REFUSALS[error.code] : undefined;
    return words ? say(...words) : fallback;
  };
  const add = async (noteId: string, body: string) => {
    const note = await apiJson<Note>("/api/record-notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, recordId: id, id: noteId, body }) });
    setNotes((current) => [note, ...current.filter((row) => row.id !== note.id)]);
  };
  const remove = async (noteId: string) => {
    await apiJson(`/api/record-notes/${encodeURIComponent(noteId)}`, { method: "DELETE" });
    setNotes((current) => current.filter((row) => row.id !== noteId));
  };
  const latest = notes[0];
  const count = notes.length > 1 ? say(`${notes.length} notes`, `${notes.length} 条`) : "";
  // What the line says: closed, how many when there are several, then the
  // newest; open, only how many, as the notes themselves stand under it.
  const lineWhen = (open: boolean) => open && state === "ready" ? count : state === "failed" ? say("Notes could not be loaded.", "备注加载失败。")
    : state === "loading" ? ""
      : latest ? `${count ? `${count} · ` : ""}${latest.author ? `${latest.author}: ` : ""}${latest.body.replace(/\s+/g, " ")}`
        : say("Write one for your colleagues", "给同事留一句");
  return { state, notes, canWrite, lineWhen, say, refusal, add, remove, retry: () => read(),
    // A reader who may not write has nothing to open while there is none.
    hidden: state === "ready" && !canWrite && !notes.length };
}
type RecordNotesState = ReturnType<typeof useRecordNotes>;

export function RecordNotesBody({ record }: { record: RecordNotesState }) {
  const { say, notes, canWrite, state } = record;
  const { formatDateTime } = useI18n();
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState("");
  const noteId = useRef("");
  const errorId = useId();
  const failed = say("The note was not saved. Try again.", "备注未能保存，请重试。");

  const save = async () => {
    if (busy || !draft.trim()) return;
    // Kept until the words change: sending them again is the same note.
    noteId.current ||= createSecureClientMutationId("note");
    setBusy(true);
    setProblem("");
    try {
      await record.add(noteId.current, draft);
      noteId.current = "";
      setDraft("");
    } catch (error) {
      setProblem(record.refusal(error, failed));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      await record.remove(id);
      setAsked("");
    } catch (error) {
      setProblem(record.refusal(error, say("The note was not deleted. Try again.", "备注未能删除，请重试。")));
    } finally {
      setBusy(false);
    }
  };

  if (state === "failed") return <button type="button" className={listButtonClass.secondary} onClick={() => void record.retry()}>{say("Try again", "重试")}</button>;
  return (
    <div className="pt-1" data-testid="record-notes">
      {canWrite && (
        <div className="mb-3">
          <textarea
            value={draft}
            maxLength={MAX_LENGTH}
            rows={draft ? 3 : 1}
            aria-label={say("Note", "备注")}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? errorId : undefined}
            placeholder={say("Seen by your colleagues, never sent to suppliers or customers", "同事可见，不会发给供应商或客户")}
            onChange={(event) => { setDraft(event.target.value); setProblem(""); noteId.current = ""; }}
            onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void save(); } }}
            style={{ ...inputStyle, resize: "vertical" }}
            data-testid="record-note-text"
          />
          <Reveal open={Boolean(draft.trim())}>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className={listButtonClass.secondary} onClick={() => { setDraft(""); setProblem(""); noteId.current = ""; }}>{say("Cancel", "取消")}</button>
              <button type="button" className={listButtonClass.primary} disabled={busy} onClick={() => void save()} data-testid="record-note-save">{say("Add note", "添加备注")}</button>
            </div>
          </Reveal>
        </div>
      )}
      {problem && <p id={errorId} role="alert" className="mb-2 text-xs" style={{ color: A.red }}>{problem}</p>}
      <ul className="divide-y divide-slate-100">
        <AnimatePresence initial={false}>
          {notes.map((note) => (
            <motion.li key={note.id} data-testid="record-note" className="overflow-hidden" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.2 }}>
              <div className="py-2.5">
                <div className="flex min-h-6 items-center gap-2 text-xs" style={{ color: A.sub }}>
                  <span className="min-w-0 truncate font-medium" style={{ color: A.label }}>{note.author || "—"}</span>
                  <span className="shrink-0">{formatDateTime(note.createdAt)}</span>
                  {note.mine && (
                    <span className="ml-auto flex shrink-0 items-center gap-3">
                      {asked === note.id ? (
                        <>
                          <button type="button" disabled={busy} className="font-medium text-red-700 hover:underline" onClick={() => void remove(note.id)} data-testid="record-note-delete-confirm">{say("Delete this note", "删除这条备注")}</button>
                          <button type="button" className="hover:underline" onClick={() => setAsked("")}>{say("Keep", "保留")}</button>
                        </>
                      ) : <button type="button" className="hover:underline" onClick={() => setAsked(note.id)} data-testid="record-note-delete">{say("Delete", "删除")}</button>}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-sm leading-6" style={{ color: A.label }}>{note.body}</p>
              </div>
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
    </div>
  );
}

export function RecordNotes({ type, id }: { type: NotedRecord; id: string }) {
  const record = useRecordNotes(type, id);
  const [open, setOpen] = useState(false);
  if (record.hidden) return null;
  return (
    <FoldCard title={record.say("Notes", "备注")} open={open} onToggle={() => setOpen(!open)} line={<span className="block truncate">{record.lineWhen(open) || " "}</span>} data-testid="record-notes-card" toggleTestId="record-notes-toggle">
      <RecordNotesBody record={record} />
    </FoldCard>
  );
}
