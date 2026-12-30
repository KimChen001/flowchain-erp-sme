import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Plus } from "lucide-react";
import { Link } from "react-router";
import { apiJson } from "../../lib/api-client";
import { apiErrorText } from "../../lib/apiErrorText";
import { keepTyped } from "../../lib/keepTyped";
import { ROLE_PROBLEMS } from "./accessProblems";
import { usePermissionSet } from "../../lib/usePermissionSet";
import { Card, useConfirm } from "../../components/ui";
import { StatusChip, listButtonClass } from "../../components/ui/listLayout";
import { OpenRow } from "../../components/ui/OpenRow";
import WorkspaceMembers from "./WorkspaceMembers";
import { LoadingRows } from "../../components/ui/loading";
import { permissionLabel } from "./permissionLabels";
import { useI18n } from "../../i18n/I18n";
import { ROLE_TEMPLATE_NAMES, roleDisplayName } from "../../../shared/roles.mjs";

type Permission = { code: string; module: string; resource: string; action: string; riskLevel: string; fieldVisibility: string[] };
type Role = { id: string; roleKey: string; name: string; description?: string; status: string; isDefaultTemplate: boolean; version: number; updatedAt: string; updatedBy?: { id: string; name: string }; permissionCodes: string[]; permissionCount: number; userCount: number; members: Array<{ id: string; name: string; email: string }> };
type User = { id: string; name: string; email: string; status: string; legacyRole: string; roleIds: string[]; roles: Array<{ id: string; name: string }>; warehouseScopes: Array<{ warehouseId: string; accessLevel: string }> };
type Model = { permissionCatalog: Permission[]; roles: Role[]; users: User[]; defaultRoleTemplates: Array<{ roleKey: string; name: string }> };

const field = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
const moduleOrder = ["settings", "master_data", "contracts", "procurement", "receiving", "sales", "inventory", "returns", "finance", "audit"];
const moduleLabels: Record<string, [string, string]> = { settings: ["设置", "Settings"], master_data: ["基础资料", "Master data"], contracts: ["合同", "Contracts"], procurement: ["采购", "Procurement"], receiving: ["收货", "Receiving"], sales: ["销售与发货", "Sales & outbound"], inventory: ["库存", "Inventory"], returns: ["退货与隔离", "Returns & quarantine"], finance: ["财务", "Finance"], audit: ["审计", "Audit"] };
const highRisk = new Set(["approve", "post", "reverse", "mark_export_ready", "manage"]);
type Tr = (zh: string, english: string) => string;

// One role: its name and how much it allows, opening in place to its details
// and its permissions, a line per module. What was changed stays while the
// row is closed and is marked on it until it is saved.
function RoleRow({ role, name, description, catalog, open, onToggle, canManage, onSave, onCopy, tr }: {
  role: Role;
  name: string;
  description: string;
  catalog: Array<{ module: string; permissions: Permission[] }>;
  open: boolean;
  onToggle: () => void;
  canManage: boolean;
  /** Saves the role and says what came of it. */
  onSave: (draft: Role) => Promise<string>;
  onCopy: () => void;
  tr: Tr;
}) {
  const { language, formatDateTime } = useI18n();
  const en = language === "en-US";
  const [draft, setDraft] = useState(role);
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [find, setFind] = useState("");
  const [modules, setModules] = useState<string[]>([]);
  // Read again after a save, the role keeps what was changed since Save was pressed.
  const sent = useRef<Role | null>(null);
  useEffect(() => {
    const before = sent.current;
    sent.current = null;
    setDraft((now) => now.id === role.id && before ? { ...keepTyped(role, now, before), version: role.version } : role);
  }, [role.id, role.version]);
  const ticked = new Set(draft.permissionCodes);
  const changed = JSON.stringify({ name: draft.name, description: draft.description, status: draft.status, permissionCodes: [...draft.permissionCodes].sort() }) !== JSON.stringify({ name: role.name, description: role.description, status: role.status, permissionCodes: [...role.permissionCodes].sort() });
  const edit = (change: Partial<Role>) => { setNotice(""); setDraft((current) => ({ ...current, ...change })); };
  const toggle = (code: string) => edit({ permissionCodes: ticked.has(code) ? draft.permissionCodes.filter((item) => item !== code) : [...draft.permissionCodes, code] });
  const save = async () => { sent.current = draft; setSaving(true); setNotice(await onSave(draft)); setSaving(false); };
  const words = find.trim().toLowerCase();
  const groups = catalog
    .map((group) => ({ ...group, label: moduleLabels[group.module]?.[en ? 1 : 0] || group.module }))
    .map((group) => ({ ...group, shown: words ? group.permissions.filter((permission) => `${permissionLabel(permission, en)} ${group.label} ${permission.code}`.toLowerCase().includes(words)) : group.permissions }))
    .filter((group) => group.shown.length);
  const permissions = role.permissionCount;
  const members = role.userCount;
  return (
    <OpenRow
      testId={`role-${role.roleKey}`}
      title={name}
      name={name}
      under={tr(`${permissions} 项权限 · ${members ? `${members} 名成员` : "没有成员"}`, `${permissions} ${permissions === 1 ? "permission" : "permissions"} · ${members ? `${members} ${members === 1 ? "member" : "members"}` : "no members"}`)}
      right={<>
        {changed && <StatusChip tone="info" label={tr("未保存", "Not saved")} />}
        {role.status !== "active" && <StatusChip tone="neutral" label={tr("停用", "Inactive")} />}
      </>}
      open={open}
      onToggle={onToggle}
    >
      <fieldset disabled={!canManage} className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">{tr("角色名称", "Role name")}<input className={`${field} mt-1`} value={draft.name === role.name ? name : draft.name} onChange={(event) => edit({ name: event.target.value })}/></label>
        <label className="text-sm">{tr("状态", "Status")}<select className={`${field} mt-1`} value={draft.status} onChange={(event) => edit({ status: event.target.value })}><option value="active">{tr("启用", "Active")}</option><option value="inactive">{tr("停用", "Inactive")}</option></select></label>
        <label className="text-sm sm:col-span-2">{tr("描述", "Description")}<input className={`${field} mt-1`} value={draft.description === role.description ? description : draft.description || ""} onChange={(event) => edit({ description: event.target.value })}/></label>
      </fieldset>
      <div className="mt-4 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">{tr("权限", "Permissions")}</h3>
        <input type="search" className="h-8 w-56 rounded-lg border border-slate-200 bg-white px-3 text-sm max-sm:h-9" aria-label={tr("查找权限", "Find a permission")} placeholder={tr("查找权限", "Find a permission")} value={find} onChange={(event) => setFind(event.target.value)} />
      </div>
      {groups.length ? (
        <ul className="mt-1">
          {groups.map(({ module, label, permissions: all, shown }) => {
            const on = all.filter((permission) => ticked.has(permission.code)).length;
            // Every signed-in user can read master data; its codes only allow
            // editing, so they never hide the module.
            const hidden = on > 0 && module !== "master_data" && !all.some((permission) => (permission.action === "read" || permission.action === "manage") && ticked.has(permission.code));
            return (
              <OpenRow
                key={module}
                testId={`permission-module-${module}`}
                heading="h4"
                inset="px-2"
                title={label}
                name={label}
                under={hidden ? tr("成员看不到该模块：没有勾选查看权限", "Members don't see this module: no View permission is ticked") : undefined}
                right={<span className="text-xs tabular-nums text-slate-500">{tr(`${on} / ${all.length}`, `${on} of ${all.length}`)}</span>}
                open={words ? true : modules.includes(module)}
                onToggle={() => setModules((current) => current.includes(module) ? current.filter((item) => item !== module) : [...current, module])}
              >
                <fieldset disabled={!canManage} className="grid gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
                  {shown.map((permission) => (
                    <label key={permission.code} className="flex items-start gap-2 text-sm max-sm:min-h-9">
                      <input type="checkbox" className="mt-0.5" data-testid={`permission-${permission.code}`} checked={ticked.has(permission.code)} onChange={() => toggle(permission.code)}/>
                      <span>
                        {permissionLabel(permission, en)}
                        {highRisk.has(permission.action) && <span className="ml-2 text-xs text-rose-700">{tr("高风险", "High risk")}</span>}
                        {permission.fieldVisibility.length > 0 && <span className="ml-2 text-xs text-slate-500">{tr("敏感字段", "Sensitive field")}</span>}
                      </span>
                    </label>
                  ))}
                </fieldset>
              </OpenRow>
            );
          })}
        </ul>
      ) : <p className="mt-3 text-sm text-slate-500">{tr("没有匹配的权限。", "No permission matches.")}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {canManage && <button type="button" data-testid="save-role" className={listButtonClass.primary} disabled={!changed || saving} onClick={() => void save()}>{tr("保存", "Save")}</button>}
        {canManage && <button type="button" className={listButtonClass.secondary} onClick={onCopy}><Copy size={14}/>{tr("复制角色", "Copy role")}</button>}
        {notice
          ? <span role="status" className="text-xs text-slate-600">{notice}</span>
          : <span className="text-xs text-slate-500">{tr(`${formatDateTime(role.updatedAt)} 更新`, `Updated ${formatDateTime(role.updatedAt)}`)}{role.updatedBy?.name ? ` · ${role.updatedBy.name}` : ""}</span>}
      </div>
    </OpenRow>
  );
}

export default function AuthorizationWorkbench() {
  const { language } = useI18n();
  const en = language === "en-US";
  const [model, setModel] = useState<Model | null>(null);
  const [openRoles, setOpenRoles] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [assignNotice, setAssignNotice] = useState<{ userId: string; text: string } | null>(null);
  const permissions = usePermissionSet();
  const canManage = Boolean(permissions?.has("settings.roles.manage"));
  const canAssign = Boolean(permissions?.has("settings.roles.assign"));
  const tr = (zh: string, english: string) => en ? english : zh;
  // A refusal in the reader's language (design audit L4-30), never the server's own sentence.
  const failText = (error: unknown, zh: string, english: string) => apiErrorText(error, language, [english, zh], ROLE_PROBLEMS);
  const confirmDialog = useConfirm();
  const roleName = (role: Role) => roleDisplayName(role, language);
  // A default template's description as the workspace was given it
  // ("FlowChain default role template: Finance Specialist") reads in the
  // interface language; one the workspace wrote stays as written. Like the
  // name, the stored text changes only when someone edits it.
  const roleDescription = (role: Role) => {
    const template = ROLE_TEMPLATE_NAMES[role.roleKey];
    if (!template || role.description !== `FlowChain default role template: ${template.stored}`) return role.description || "";
    return tr(`FlowChain 默认角色模板：${template.zh}`, `FlowChain default role template: ${template.en}`);
  };
  const accessName = (access: string) => access === "operate" ? tr("可操作", "Operate") : access === "read" ? tr("只读", "Read") : access;
  // A warehouse scope is shown by the warehouse's name, else its code; the
  // stored id only for a warehouse the list does not have.
  const [warehouseLabels, setWarehouseLabels] = useState<Record<string, string>>({});
  useEffect(() => {
    let active = true;
    apiJson<{ warehouses?: Array<{ id: string; code?: string; name?: string }> }>("/api/master-data/warehouses")
      .then((payload) => { if (active) setWarehouseLabels(Object.fromEntries((payload?.warehouses || []).filter((row) => row.id).map((row) => [row.id, String(row.name || "").trim() || String(row.code || "").trim() || row.id]))); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);
  const warehouseLabel = (id: string) => warehouseLabels[id] || id;
  const load = async () => { try { setModel(await apiJson<Model>("/api/authorization/roles")); setNotice(""); } catch (error) { setNotice(failText(error, "角色加载失败，请重试。", "Roles could not be loaded. Try again.")); } };
  useEffect(() => { void load(); }, []);
  const grouped = useMemo(() => moduleOrder.map((module) => ({ module, permissions: model?.permissionCatalog.filter((permission) => permission.module === module) || [] })).filter((group) => group.permissions.length), [model]);
  const save = async (draft: Role) => {
    try {
      await apiJson(`/api/authorization/roles/${encodeURIComponent(draft.id)}`, { method: "PATCH", body: JSON.stringify({ name: draft.name, description: draft.description, status: draft.status, permissionCodes: draft.permissionCodes, expectedVersion: draft.version }) });
      await load();
      return tr("角色权限已立即生效。", "Role permissions are effective immediately.");
    } catch (error) { return failText(error, "保存失败", "Save failed"); }
  };
  const create = async (copyFromRoleId?: string) => {
    const source = copyFromRoleId ? model?.roles.find((role) => role.id === copyFromRoleId) : undefined;
    const name = await confirmDialog.prompt({
      title: source ? tr("复制角色", "Copy role") : tr("创建角色", "Create role"),
      description: source ? tr(`新角色从“${roleName(source)}”的权限开始。`, `The new role starts with the permissions of ${roleName(source)}.`) : tr("新角色没有任何权限，创建后再勾选。", "The new role has no permissions until you tick them."),
      field: { label: tr("角色名称", "Role name"), placeholder: tr("例如：退货专员", "For example: Returns clerk"), multiline: false, maxLength: 120 },
      confirmLabel: tr("创建角色", "Create role"),
    });
    if (!name) return;
    try { const role = await apiJson<Role>("/api/authorization/roles", { method: "POST", body: JSON.stringify({ name, copyFromRoleId }) }); await load(); setOpenRoles((current) => [...current, role.id]); } catch (error) { setNotice(failText(error, "创建失败", "Create failed")); } };
  // Ticking a role changes the member's access at once and ends their
  // sessions, so it names the change and asks first.
  const assign = async (user: User, roleId: string, enabled: boolean) => {
    const role = model?.roles.find((item) => item.id === roleId);
    const who = user.name || user.email;
    const what = role ? roleName(role) : "";
    const confirmed = await confirmDialog.confirm({
      title: enabled ? tr(`为 ${who} 分配“${what}”角色？`, `Give ${who} the ${what} role?`) : tr(`移除 ${who} 的“${what}”角色？`, `Remove the ${what} role from ${who}?`),
      description: tr("权限立即生效；该成员需要重新登录。", "Their permissions change straight away, and they'll need to sign in again."),
      confirmLabel: enabled ? tr("分配角色", "Give role") : tr("移除角色", "Remove role"),
      tone: enabled ? "primary" : "danger",
      testId: "role-assignment-dialog",
    });
    if (!confirmed) return;
    const roleIds = enabled ? [...new Set([...user.roleIds, roleId])] : user.roleIds.filter((id) => id !== roleId); try { await apiJson(`/api/authorization/users/${encodeURIComponent(user.id)}/roles`, { method: "PUT", body: JSON.stringify({ roleIds }) }); setAssignNotice(null); await load(); } catch (error) { setAssignNotice({ userId: user.id, text: failText(error, "分配失败", "Assignment failed") }); } };
  // What a member may do, under their row: the roles they hold, ticked or
  // taken away here, and the warehouses they can work in.
  const memberDetail = (user: User) => <>
    <fieldset disabled={!canAssign} className="grid gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
      {(model?.roles || []).map((role) => <label key={role.id} className="flex items-center gap-2 text-sm max-sm:min-h-9"><input aria-label={`${user.email} ${roleName(role)}`} type="checkbox" checked={user.roleIds.includes(role.id)} disabled={role.status !== "active"} onChange={(event) => void assign(user, role.id, event.target.checked)}/>{roleName(role)}</label>)}
    </fieldset>
    {assignNotice?.userId === user.id && <p role="alert" className="mt-2 text-sm text-rose-700">{assignNotice.text}</p>}
    <p className="mt-3 text-sm text-slate-600">{tr("仓库：", "Warehouses: ")}{user.warehouseScopes.map((scope) => `${warehouseLabel(scope.warehouseId)} · ${accessName(scope.accessLevel)}`).join(", ") || tr("无", "None")}{canAssign && <Link to="/app/settings/warehouse-access" className="ml-2 font-medium text-blue-600 hover:underline">{tr("修改", "Change")}</Link>}</p>
  </>;
  const access = model ? {
    users: model.users,
    roles: (id: string) => { const user = model.users.find((item) => item.id === id); return user ? model.roles.filter((role) => user.roleIds.includes(role.id)).map(roleName).join(", ") || tr("没有角色", "No role") : ""; },
    detail: (id: string) => { const user = model.users.find((item) => item.id === id); return user ? memberDetail(user) : null; },
    reload: load,
  } : undefined;
  return <div className="space-y-5">
    {confirmDialog.element}
    <WorkspaceMembers access={access} />
    <Card data-testid="authorization-workbench">
      <div className="flex min-h-14 items-center justify-between gap-3 px-5 py-3">
        <h2 className="text-lg font-semibold">{tr("角色", "Roles")}</h2>
        {model && canManage && <button data-testid="create-role" className={listButtonClass.primary} onClick={() => void create()}><Plus size={14}/>{tr("创建角色", "Create role")}</button>}
      </div>
      {notice && <p role="alert" className="px-5 pb-3 text-sm text-rose-700">{notice}</p>}
      {!model && !notice && <LoadingRows rows={4} label={tr("正在加载角色…", "Loading roles…")} />}
      {model && <ul className="border-t border-slate-100 pb-1">
        {model.roles.map((role) => <RoleRow
          key={role.id}
          role={role}
          name={roleName(role)}
          description={roleDescription(role)}
          catalog={grouped}
          open={openRoles.includes(role.id)}
          onToggle={() => setOpenRoles((current) => current.includes(role.id) ? current.filter((id) => id !== role.id) : [...current, role.id])}
          canManage={canManage}
          onSave={save}
          onCopy={() => void create(role.id)}
          tr={tr}
        />)}
      </ul>}
    </Card>
  </div>;
}
