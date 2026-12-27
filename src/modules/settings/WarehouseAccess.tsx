import { Card } from "../../components/ui";
import { listButtonClass } from "../../components/ui/listLayout";
import { useI18n } from "../../i18n/I18n";

// Who may work in which warehouse: one person at a time, chosen by whoever may
// read members, each warehouse on its line with the person's access to it. A
// person's access is exactly their warehouse scopes, administrators included:
// no role name grants every warehouse.

type Scope = { warehouseId: string; accessLevel: string };
type Warehouse = { id: string; code: string; name: string; status: string };
export type AccessPerson = { id: string; name: string; email: string; warehouseScopes?: Scope[]; defaultWarehouseId?: string };
export type AccessState = "saved" | "dirty" | "saving" | "success";

const field = "h-9 rounded-lg border border-slate-200 bg-white px-3 text-sm";

export default function WarehouseAccess({ people, person, onPerson, warehouses, state, notice, onChange, onSave, onCancel }: {
  /** Everyone whose access may be read; empty for someone who sees only their own. */
  people: AccessPerson[];
  person: AccessPerson;
  onPerson: (id: string) => void;
  warehouses: Warehouse[];
  state: AccessState;
  notice: string;
  /** Left out for someone who may not change access. */
  onChange?: (scopes: Scope[]) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const scopes = person.warehouseScopes || [];
  const words: Record<string, string> = { "": t("settings.noAccess"), read: t("settings.read"), operate: t("settings.operate") };
  const give = (warehouseId: string, accessLevel: string) => onChange?.([...scopes.filter(scope => scope.warehouseId !== warehouseId), ...(accessLevel ? [{ warehouseId, accessLevel }] : [])]);
  return <Card data-testid="warehouse-access">
    <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
      <h2 className="mr-auto text-lg font-semibold">{t("settings.accessSection")}</h2>
      {people.length > 0 && <select aria-label={t("settings.user")} data-testid="warehouse-access-user" className={`${field} min-w-0 max-w-xs max-sm:w-full max-sm:max-w-none`} value={person.id} onChange={event => onPerson(event.target.value)}>{people.map(user => <option key={user.id} value={user.id}>{user.name} · {user.email}</option>)}</select>}
      {/* Save and Cancel come with the first change, as on the other settings pages. */}
      {onChange && (state === "dirty" || state === "saving") && <div className="flex gap-2">
        <button type="button" className={`${listButtonClass.secondary} !h-9`} disabled={state === "saving"} onClick={onCancel}>{t("settings.cancel")}</button>
        <button type="button" data-testid="warehouse-access-save" className={`${listButtonClass.primary} !h-9`} disabled={state === "saving"} onClick={onSave}>{state === "saving" ? t("settings.saving") : t("settings.saveAccess")}</button>
      </div>}
    </div>
    {notice ? <p role="alert" className="px-5 pb-3 text-sm text-rose-700">{notice}</p>
      : state === "success" && <p role="status" className="px-5 pb-3 text-sm text-slate-600">{t("settings.accessSaved", { name: person.name })}</p>}
    <ul className="border-t border-slate-100 pb-1">{warehouses.map(warehouse => {
      const access = scopes.find(scope => scope.warehouseId === warehouse.id)?.accessLevel || "";
      const facts = [warehouse.code, person.defaultWarehouseId === warehouse.id ? t("settings.defaultWarehouse") : "", warehouse.status === "active" ? "" : t("settings.warehouseInactive")].filter(Boolean);
      return <li key={warehouse.id} className="flex min-h-12 items-center gap-3 border-t border-slate-100 px-5 py-1.5 first:border-t-0" data-testid={`warehouse-access-${warehouse.code}`}>
        <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium text-slate-900">{warehouse.name}</div><div className="truncate text-xs text-slate-500">{facts.join(" · ")}</div></div>
        {onChange
          ? <select aria-label={`${warehouse.code} ${t("settings.accessSection")}`} className={field} value={access} onChange={event => give(warehouse.id, event.target.value)}>{Object.entries(words).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          : <span className="text-sm text-slate-600">{words[access] || access}</span>}
      </li>;
    })}</ul>
  </Card>;
}
