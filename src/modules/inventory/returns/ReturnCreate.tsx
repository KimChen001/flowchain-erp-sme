import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { A, Field, inputStyle } from "../../../components/ui";
import { SearchSelect } from "../../../components/ui/SearchSelect";
import type { SearchOption } from "../../../components/ui/searchOptions";
import { FieldError, FormActionBar, FormHeader, FormPart, FormSection, focusFirstInvalid, formGridClass, invalidProps } from "../../../components/ui/formLayout";
import { listHeadRowStyle, listRowClass, listRowStyle, listTableCardsRef } from "../../../components/ui/listLayout";
import { tableBodyTextClass, tableScrollClass, tdClass, tdIdClass, tdNumericRightClass, thClass, thRightClass } from "../../../components/ui/workbenchTable";
import { apiJson } from "../../../lib/api-client";
import { createSecureClientMutationId } from "../../../lib/client-id";
import { useReturnsCopy } from "../returnsCopy";
import {
  LoadError, Loading, RETURN_REASONS, ReadOnly, enabled, failureLines, isPositive, returnRequestPath, returnCommand, useReturnFormat,
  type Capability, type Failure, type ReturnKind,
} from "./returnsKit";

// A new return. It starts from a posted receipt (goods back to the supplier)
// or a posted shipment (goods back from the customer): the document's own
// button opens this page with it already chosen, and each line asks only how
// many go back.

type SourceLine = { id: string; sku: string; itemName: string; quantity: string; returnableQuantity: string; unit?: string };
type SourceDocument = { id: string; documentNumber: string; contextDocumentType: string; contextDocumentId: string; partnerName?: string; postedAt?: string | null; lines: SourceLine[] };
type EntryData = {
  capabilities: Record<string, Capability>;
  availableActions: { createCustomerReturn: boolean; createSupplierReturn: boolean };
};

// A shipment or receipt the search finds; its lines come once it is chosen.
type FoundSource = { id: string; documentNumber: string; orderNumber?: string | null; partnerName?: string | null; postedAt?: string | null };

const readSource = (type: ReturnKind, id: string) =>
  apiJson<EntryData & { sources: Record<ReturnKind, SourceDocument[]> }>(`/api/returns/entry-data?${new URLSearchParams({ [type === "supplier_return" ? "receipt" : "shipment"]: id })}`);

const errorId = (lineId: string) => `return-line-${lineId}-error`;

export default function ReturnCreate() {
  const returnsCopy = useReturnsCopy();
  const { copy, codeLabel } = returnsCopy;
  const format = useReturnFormat();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const receipt = params.get("receipt") || "";
  const shipment = params.get("shipment") || "";
  const [entry, setEntry] = useState<EntryData | null>(null);
  const [loadError, setLoadError] = useState<Failure | null>(null);
  const [returnType, setReturnType] = useState<ReturnKind>(receipt || params.get("type") === "supplier_return" ? "supplier_return" : "customer_return");
  const [picked, setPicked] = useState<SearchOption | null>(null);
  const [source, setSource] = useState<SourceDocument | null>(null);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [reasonCode, setReasonCode] = useState("");
  const [note, setNote] = useState("");
  // What the supplier owes for the goods (L3-23); a customer return is credited.
  const [resolution, setResolution] = useState<"credit" | "replacement">("credit");
  const [checked, setChecked] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saving, setSaving] = useState<"" | "draft" | "submit">("");
  const form = useRef<HTMLDivElement>(null);
  // One key per content, so sending the same form again after a lost answer
  // finds the return already made instead of making a second one.
  const sent = useRef({ body: "", key: "" });

  const load = () => {
    setLoadError(null);
    const kind: ReturnKind = receipt ? "supplier_return" : "customer_return";
    const asked = receipt || shipment
      ? readSource(kind, receipt || shipment).then((answer) => { setSource(answer.sources[kind][0] || null); setEntry(answer); })
      : apiJson<EntryData>(`/api/returns/entry-data?type=${kind}`).then(setEntry);
    asked.catch((reason) => setLoadError({ reason, fallback: "Could not load the receipts and shipments" }));
  };
  useEffect(load, [receipt, shipment]);

  // Every posted shipment or receipt with something left to send back, the
  // newest first, searched as it is typed.
  const day = useRef(format.day);
  day.current = format.day;
  const find = useCallback(async (text: string) => {
    const answer = await apiJson<{ sources: FoundSource[]; more: boolean }>(`/api/returns/entry-data?${new URLSearchParams({ type: returnType, ...(text ? { q: text } : {}) })}`);
    return {
      options: answer.sources.map((row): SearchOption => ({
        value: row.id,
        label: row.documentNumber,
        detail: [row.orderNumber, row.partnerName, day.current(row.postedAt)].filter(Boolean).join(" · "),
        chosen: [row.documentNumber, row.partnerName].filter(Boolean).join(" · "),
      })),
      more: answer.more,
    };
  }, [returnType]);
  const pickedId = useRef("");
  const pick = (option: SearchOption | null) => {
    pickedId.current = option?.value || "";
    setPicked(option);
    setSource(null);
    setQuantities({});
    setFailure(null);
    if (!option) return;
    readSource(returnType, option.value)
      .then((answer) => {
        if (pickedId.current !== option.value) return;
        const read = answer.sources[returnType][0] || null;
        setSource(read);
        if (!read) setPicked(null);
      })
      .catch((reason) => { if (pickedId.current === option.value) { setPicked(null); setFailure({ reason, fallback: "Could not load the receipts and shipments" }); } });
  };

  if (loadError) return <LoadError failure={loadError} retry={load} />;
  if (!entry) return <Loading />;

  const fixedSource = Boolean(receipt || shipment);
  const supplier = returnType === "supplier_return";
  const canCreate = enabled(entry.capabilities) && (supplier ? entry.availableActions.createSupplierReturn : entry.availableActions.createCustomerReturn);
  const entered = (source?.lines || []).filter((line) => (quantities[line.id] || "").trim());

  const lineError = (line: SourceLine) => {
    const value = (quantities[line.id] || "").trim();
    if (!value) return "";
    if (!/^\d+(\.\d{1,4})?$/.test(value) || !isPositive(value)) return copy("Enter a number greater than zero.");
    if (Number(value) > Number(line.returnableQuantity)) return copy("At most {quantity} can go back.", { quantity: format.quantity(line.returnableQuantity) });
    return "";
  };
  const reasonError = checked && !reasonCode ? copy("Choose a reason.") : "";
  const sourceError = checked && !source && !picked ? (supplier ? copy("Choose a receipt.") : copy("Choose a shipment.")) : "";
  const nothingEntered = checked && source && !entered.length;

  const changeType = (value: ReturnKind) => {
    setReturnType(value);
    pick(null);
    setResolution("credit");
  };

  const save = async (submit: boolean) => {
    setChecked(true);
    setFailure(null);
    if (!source || !reasonCode || !entered.length || entered.some(lineError)) {
      focusFirstInvalid(form.current);
      return;
    }
    const body = {
      returnType,
      contextDocumentType: source.contextDocumentType,
      contextDocumentId: source.contextDocumentId || source.id,
      reasonCode,
      reasonDetail: note.trim(),
      resolution: supplier ? resolution : "credit",
      lines: entered.map((line) => ({ sourceDocumentLineId: line.id, requestedQuantity: quantities[line.id].trim(), reasonCode })),
    };
    const text = JSON.stringify(body);
    if (sent.current.body !== text) sent.current = { body: text, key: createSecureClientMutationId("create-return") };
    setSaving(submit ? "submit" : "draft");
    try {
      const created = await apiJson<any>("/api/returns/requests", returnCommand("POST", body, sent.current.key));
      const number = created.request?.requestNumber || "";
      if (submit) {
        try {
          await apiJson(`/api/returns/requests/${encodeURIComponent(created.entityId)}/submit`, returnCommand("POST", { expectedVersion: created.request?.version ?? 0 }));
          toast.success(copy("Return {number} submitted", { number }));
        } catch (reason) {
          // The return is saved; its own page says what is left to do.
          toast.error(copy("Return {number} is saved as a draft. {reason}", { number, reason: failureLines(returnsCopy, { reason, fallback: "It could not be submitted." })[0].text }));
        }
      } else toast.success(copy("Return {number} saved", { number }));
      navigate(returnRequestPath(created.entityId), { replace: true });
    } catch (reason) {
      setFailure({ reason, fallback: "The return could not be saved." });
      setSaving("");
    }
  };

  const message = failure
    ? failureLines(returnsCopy, failure).map((line) => <div key={`${line.code}-${line.text}`} title={line.code || undefined}>{line.text}</div>)
    : nothingEntered
      ? copy("Enter how many go back on at least one line.")
      : null;

  return (
    <div className="space-y-4" ref={form} data-testid="return-request-create">
      <ReadOnly capabilities={entry.capabilities} />
      <FormHeader title={fixedSource ? (supplier ? copy("Return to supplier") : copy("Customer return")) : undefined}>
        <div className={`${fixedSource ? "mt-4 " : ""}${formGridClass}`}>
          {!fixedSource && (
            <Field label={copy("Return type")} required>
              <select style={inputStyle} value={returnType} onChange={(event) => changeType(event.target.value as ReturnKind)}>
                <option value="customer_return">{codeLabel("customer_return")}</option>
                <option value="supplier_return">{codeLabel("supplier_return")}</option>
              </select>
            </Field>
          )}
          {fixedSource ? (
            <Field label={supplier ? copy("Receipt") : copy("Shipment")} required error={sourceError}>
              <input style={{ ...inputStyle, background: A.gray6 }} readOnly value={source ? `${source.documentNumber} · ${source.partnerName || "—"}` : ""} />
            </Field>
          ) : (
            <SearchSelect
              key={returnType}
              testId="return-source"
              label={supplier ? copy("Receipt") : copy("Shipment")}
              placeholder={supplier ? copy("Search by receipt, order, supplier or item") : copy("Search by shipment, order, customer or item")}
              value={picked?.value || ""}
              current={picked}
              search={find}
              onChange={pick}
              required
              error={sourceError}
            />
          )}
          <Field label={copy("Reason")} required error={reasonError}>
            <select style={inputStyle} value={reasonCode} onChange={(event) => setReasonCode(event.target.value)}>
              <option value="">{copy("Choose a reason")}</option>
              {RETURN_REASONS.map((code) => <option key={code} value={code}>{codeLabel(code)}</option>)}
            </select>
          </Field>
          {supplier && (
            <Field label={copy("Supplier gives")} required>
              <select style={inputStyle} value={resolution} onChange={(event) => setResolution(event.target.value === "replacement" ? "replacement" : "credit")} data-testid="return-resolution">
                <option value="credit">{codeLabel("credit")}</option>
                <option value="replacement">{codeLabel("replacement")}</option>
              </select>
            </Field>
          )}
          <Field label={copy("Note")}>
            <input style={inputStyle} value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
          </Field>
        </div>
      </FormHeader>

      <FormPart open={Boolean(source || fixedSource)}><FormSection title={copy("What goes back")} testId="return-lines">
        {!source ? (
          <p className="text-sm" style={{ color: A.sub }} data-testid="return-source-missing">{supplier ? copy("This receipt cannot be returned: it is not posted, was reversed, or is in a warehouse you cannot see.") : copy("This shipment cannot be returned: it is not posted, was reversed, or is in a warehouse you cannot see.")}</p>
        ) : (
          <div className={`isolate ${tableScrollClass}`} ref={listTableCardsRef}>
            <table className={`w-full min-w-[640px] text-left ${tableBodyTextClass}`}>
              <thead><tr style={listHeadRowStyle}>
                <th className={thClass} style={{ color: A.gray1 }}>SKU</th>
                <th className={thClass} style={{ color: A.gray1 }}>{copy("Item")}</th>
                <th className={thRightClass} style={{ color: A.gray1 }}>{supplier ? copy("Accepted") : copy("Shipped")}</th>
                <th className={thRightClass} style={{ color: A.gray1 }}>{copy("Can go back")}</th>
                <th className={thRightClass} style={{ color: A.gray1 }}>{copy("Return quantity")}</th>
              </tr></thead>
              <tbody>{source.lines.map((line, index) => {
                const open = isPositive(line.returnableQuantity);
                const error = checked ? lineError(line) : "";
                return (
                  <tr key={line.id} className={listRowClass} style={listRowStyle(index, source.lines.length)}>
                    <td className={tdIdClass}>{line.sku}</td>
                    <td className={tdClass}>{line.itemName}</td>
                    <td className={tdNumericRightClass}>{format.amount(line.quantity, line.unit)}</td>
                    <td className={tdNumericRightClass}>{format.quantity(line.returnableQuantity)}</td>
                    <td className={`${tdClass} text-right`}>
                      <input
                        aria-label={copy("Return quantity {sku}", { sku: line.sku })}
                        inputMode="decimal"
                        disabled={!open}
                        className="tabular-nums disabled:opacity-50"
                        style={{ ...inputStyle, width: 120, textAlign: "right" }}
                        value={quantities[line.id] || ""}
                        onChange={(event) => { setQuantities((current) => ({ ...current, [line.id]: event.target.value })); setFailure(null); }}
                        {...invalidProps(errorId(line.id), error)}
                      />
                      {error && <FieldError id={errorId(line.id)}>{error}</FieldError>}
                    </td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
      </FormSection></FormPart>

      <FormActionBar
        // Opened from a receipt or a shipment, back to it; opened by its address, to the returns.
        onCancel={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate("/app/inventory/returns/requests"))}
        draft={{ label: copy("Save as draft"), onClick: () => void save(false), busy: saving === "draft", disabled: !canCreate, testId: "save-return-draft" }}
        submit={{ label: copy("Submit return"), onClick: () => void save(true), busy: saving === "submit", disabled: !canCreate, testId: "submit-return" }}
        message={message}
        messageTestId="return-form-message"
      />
    </div>
  );
}
