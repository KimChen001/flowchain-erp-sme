import { useEffect, useState } from "react";
import { toast } from "sonner";
import { A, Field, inputStyle, useConfirm } from "../../../components/ui";
import { FormSection, formGridClass } from "../../../components/ui/formLayout";
import { listButtonClass } from "../../../components/ui/listLayout";
import { apiJson } from "../../../lib/api-client";
import { useWarehouseNames } from "../../../lib/useWarehouseNames";
import { useReturnsCopy } from "../returnsCopy";
import { FailureNote, failureLines, isPositive, postReturnExecution, returnCommand, useRecord, useReturnFormat, type Failure } from "./returnsKit";

// Carrying out an approved return: goods sent back to the supplier, received
// into quarantine from the customer, or released from quarantine to stock.
// Quantities start at what is left, and a stock record is filled in when only
// one can be meant.

type Balance = { id: string; warehouseId: string; location: string; onHandQuantity: string; availableQuantity?: string | null; quarantineQuantity?: string | null };
type Bin = { code?: string | null; name?: string | null; status?: string | null };
type Choice = { quantity: string; source: string; location: string; destination: string; destinationLocation: string };

// Choices that ask the server for a stock record of its own instead of an
// existing one: a quarantine record in the warehouse (V-C-01), or another
// location of the same warehouse for a release (L8-14).
const NEW_QUARANTINE = "new-quarantine:";
const NEW_DESTINATION = "new-destination";

const RELEASE = "release_quarantine_to_available";
const RECEIVE = "receive_to_quarantine";
const FROM_AVAILABLE = "return_from_available";

export default function ReturnExecution({ authorizationId, onDone }: { authorizationId: string; onDone: (postingId: string) => void }) {
  const returnsCopy = useReturnsCopy();
  const { copy } = returnsCopy;
  const format = useReturnFormat();
  const warehouseName = useWarehouseNames();
  const dialog = useConfirm();
  const { data, error } = useRecord(`/api/returns/authorizations/${encodeURIComponent(authorizationId)}/workbench`);
  // The kept locations of each warehouse the goods can come back to.
  const [bins, setBins] = useState<Record<string, Bin[]>>({});
  const [balances, setBalances] = useState<Record<string, { available: Balance[]; quarantine: Balance[] }> | null>(null);
  const [choices, setChoices] = useState<Record<string, Partial<Choice>>>({});
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!data) return;
    let alive = true;
    const skus: string[] = [...new Set<string>(data.requestLines.map((line: any) => line.sku))];
    const options = (kind: string, sku: string) => apiJson<any>(`/api/inventory/${kind}/select?includeZero=true&sku=${encodeURIComponent(sku)}`).then((value) => value.options || []);
    Promise.all(skus.map(async (sku) => [sku, { available: await options("balances", sku), quarantine: await options("quarantine-balances", sku) }] as const))
      .then((entries) => { if (alive) setBalances(Object.fromEntries(entries)); })
      .catch((reason) => { if (alive) setFailure({ reason, fallback: "Could not load the stock locations" }); });
    // Without them a new location is typed, as before.
    if (data.authorization.lines.some((line: any) => line.dispositionRoute === RECEIVE))
      for (const id of new Set<string>(data.requestLines.flatMap((line: any) => line.sourceWarehouseIds || [])))
        apiJson<{ bins?: Bin[] }>(`/api/master-data/warehouses/${encodeURIComponent(id)}/bins`)
          .then((value) => { if (alive) setBins((current) => ({ ...current, [id]: (value.bins || []).filter((bin) => bin.code && bin.status !== "inactive") })); })
          .catch(() => undefined);
    return () => { alive = false; };
  }, [data]);

  if (error) return <FailureNote failure={error} />;
  if (!data) return null;

  const requestLines = Object.fromEntries(data.requestLines.map((line: any) => [line.id, line]));
  const lines = data.authorization.lines.filter((line: any) => isPositive(line.remainingQuantity));
  const route = lines[0]?.dispositionRoute || "";
  const title = route === RELEASE ? copy("Release from quarantine") : route === RECEIVE ? copy("Receive the goods") : copy("Send the goods back");
  const place = (balance: Balance) => `${warehouseName(balance.warehouseId)} / ${balance.location || copy("No location")}`;

  // Every choice of one line: what the server may use, and the one filled in
  // when there is only one.
  const lineChoice = (line: any) => {
    const requestLine = requestLines[line.returnRequestLineId];
    const stock = balances?.[requestLine.sku] || { available: [], quarantine: [] };
    const warehouses: string[] = requestLine.sourceWarehouseIds || [];
    const here = (balance: Balance) => !warehouses.length || warehouses.includes(balance.warehouseId);
    const chosen = choices[line.id] || {};
    const available = stock.available.filter(here).map((balance) => ({ value: balance.id, balance, label: `${place(balance)} · ${copy("Available {quantity}", { quantity: format.quantity(balance.availableQuantity) })}` }));
    const quarantine = stock.quarantine.filter(here).map((balance) => ({ value: balance.id, balance, label: `${place(balance)} · ${copy("Quarantine {quantity}", { quantity: format.quantity(balance.quarantineQuantity) })}` }));
    const withStock = quarantine.filter((option) => isPositive(option.balance.quarantineQuantity));
    const sources: Array<{ value: string; label: string; balance?: Balance }> =
      line.dispositionRoute === FROM_AVAILABLE ? available.filter((option) => isPositive(option.balance.availableQuantity))
        : line.dispositionRoute === RECEIVE ? [...quarantine, ...warehouses.map((id) => ({ value: `${NEW_QUARANTINE}${id}`, label: copy("{warehouse} · new quarantine location", { warehouse: warehouseName(id) }) }))]
          : withStock;
    const only = line.dispositionRoute === RECEIVE ? (quarantine.length === 1 ? quarantine[0].value : quarantine.length ? "" : sources.length === 1 ? sources[0].value : "") : sources.length === 1 ? sources[0].value : "";
    const source = chosen.source ?? only;
    const sourceWarehouse = sources.find((option) => option.value === source)?.balance?.warehouseId;
    const destinations: Array<{ value: string; label: string; balance?: Balance }> = line.dispositionRoute === RELEASE
      ? [...available.filter((option) => !sourceWarehouse || option.balance.warehouseId === sourceWarehouse), { value: NEW_DESTINATION, label: copy("Another location in the same warehouse") }]
      : [];
    const destination = chosen.destination ?? (destinations.length === 2 ? destinations[0].value : "");
    return {
      requestLine, sources, source, destinations, destination,
      quantity: chosen.quantity ?? String(Number(line.remainingQuantity)),
      location: chosen.location ?? "",
      destinationLocation: chosen.destinationLocation ?? "",
    };
  };
  const set = (id: string, patch: Partial<Choice>) => {
    setChoices((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
    setFailure(null);
  };

  const run = async () => {
    const moving = lines.map((line: any) => ({ line, choice: lineChoice(line) })).filter(({ choice }: any) => choice.quantity.trim() && Number(choice.quantity) !== 0);
    if (!moving.length || moving.some(({ choice }: any) => !choice.source || (choice.destinations.length && !choice.destination))) {
      setFailure({ reason: null, fallback: moving.length ? "Choose where the goods come from or go to." : "Enter a quantity." });
      return;
    }
    const agreed = await dialog.confirm({
      title,
      testId: "return-execution",
      description: (
        <ul className="space-y-1">
          {moving.map(({ line, choice }: any) => {
            const from = choice.sources.find((option: any) => option.value === choice.source);
            const to = choice.destinations.find((option: any) => option.value === choice.destination);
            const at = from?.balance ? place(from.balance) : `${warehouseName(choice.source.slice(NEW_QUARANTINE.length))} / ${choice.location || copy("No location")}`;
            const values = { amount: format.amount(choice.quantity, choice.requestLine.unit), sku: choice.requestLine.sku, from: at, to: to?.balance ? place(to.balance) : choice.destinationLocation || copy("No location") };
            return (
              <li key={line.id}>
                {route === RELEASE ? copy("{amount} of {sku}: {from} to {to}", values) : route === RECEIVE ? copy("{amount} of {sku} into quarantine at {from}", values) : copy("{amount} of {sku} out of {from}", values)}
              </li>
            );
          })}
        </ul>
      ),
      confirmLabel: title,
    });
    if (!agreed) return;
    setBusy(true);
    setFailure(null);
    let postingId = "";
    try {
      const created = await apiJson<any>(`/api/returns/authorizations/${encodeURIComponent(authorizationId)}/postings`, returnCommand("POST", {
        expectedAuthorizationVersion: data.authorization.version,
        lines: moving.map(({ line, choice }: any) => ({
          returnAuthorizationLineId: line.id,
          quantity: choice.quantity.trim(),
          ...(choice.source.startsWith(NEW_QUARANTINE)
            ? { warehouseId: choice.source.slice(NEW_QUARANTINE.length), location: choice.location }
            : line.dispositionRoute === FROM_AVAILABLE ? { inventoryBalanceId: choice.source } : { quarantineBalanceId: choice.source }),
          ...(choice.destination === NEW_DESTINATION ? { destinationLocation: choice.destinationLocation } : choice.destination ? { destinationInventoryBalanceId: choice.destination } : {}),
        })),
      }));
      postingId = created.entityId;
      const result = await postReturnExecution(postingId);
      const number = result.posting.postingNumber;
      if (result.posting.postingStatus === "posted") toast.success(copy("{number} posted", { number }));
      else toast.info(copy("{number} is saved. Someone who can post returns has to post it.", { number }));
      onDone(postingId);
    } catch (reason) {
      // Saved but not posted: it stays listed below, and its page can post it.
      if (postingId) {
        toast.error(copy("Saved but not posted. {reason}", { reason: failureLines(returnsCopy, { reason, fallback: "It could not be posted." })[0].text }));
        onDone(postingId);
      } else setFailure({ reason, fallback: "The return could not be carried out." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormSection title={title} testId="return-execution-form">
      <div className="space-y-3">
        {lines.map((line: any) => {
          const choice = lineChoice(line);
          const { sku, itemName, unit } = choice.requestLine;
          return (
            <div key={line.id} className="border-t border-slate-100 pt-3 first:border-0 first:pt-0">
              <div className="mb-3 text-sm"><span className="font-medium" style={{ color: A.label }}>{itemName || sku}</span><span className="block text-xs tabular-nums" style={{ color: A.sub }}>{itemName ? `${sku} · ` : ""}{copy("{quantity} left to do", { quantity: format.amount(line.remainingQuantity, unit) })}</span></div>
              <div className={formGridClass}>
                <Field label={copy("Quantity")} required>
                  <input aria-label={copy("Execution quantity {sku}", { sku })} inputMode="decimal" style={inputStyle} value={choice.quantity} onChange={(event) => set(line.id, { quantity: event.target.value })} />
                </Field>
                <Field label={line.dispositionRoute === RECEIVE ? copy("Quarantine location") : copy("From")} required>
                  <select aria-label={copy("Stock record {sku}", { sku })} style={inputStyle} value={choice.source} onChange={(event) => set(line.id, { source: event.target.value, destination: undefined })}>
                    <option value="">{balances ? (choice.sources.length ? copy("Choose a location") : copy("No stock in this warehouse")) : copy("Loading…")}</option>
                    {choice.sources.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </Field>
                {choice.source.startsWith(NEW_QUARANTINE) && (
                  <Field label={copy("Location in {warehouse}", { warehouse: warehouseName(choice.source.slice(NEW_QUARANTINE.length)) })}>
                    <input aria-label={copy("Quarantine location {sku}", { sku })} list={`quarantine-locations-${line.id}`} style={inputStyle} value={choice.location} onChange={(event) => set(line.id, { location: event.target.value })} />
                    <datalist id={`quarantine-locations-${line.id}`}>
                      {(bins[choice.source.slice(NEW_QUARANTINE.length)] || []).map((bin) => <option key={bin.code} value={bin.code!}>{bin.name || bin.code}</option>)}
                    </datalist>
                  </Field>
                )}
                {choice.destinations.length > 0 && (
                  <Field label={copy("To")} required>
                    <select aria-label={copy("Destination {sku}", { sku })} style={inputStyle} value={choice.destination} onChange={(event) => set(line.id, { destination: event.target.value })}>
                      <option value="">{copy("Choose a location")}</option>
                      {choice.destinations.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                  </Field>
                )}
                {choice.destination === NEW_DESTINATION && (
                  <Field label={copy("Location")}>
                    <input aria-label={copy("Destination location {sku}", { sku })} style={inputStyle} value={choice.destinationLocation} onChange={(event) => set(line.id, { destinationLocation: event.target.value })} />
                  </Field>
                )}
              </div>
            </div>
          );
        })}
        <FailureNote failure={failure} />
        <div className="flex justify-end">
          <button type="button" className={listButtonClass.primary} disabled={busy || !balances} onClick={() => void run()} data-testid="carry-out-return">{busy ? copy("Working…") : title}</button>
        </div>
      </div>
      {dialog.element}
    </FormSection>
  );
}
