import { useEffect, useRef, useState } from "react";
import { LoadingLines } from "../../components/ui/loading";
import { Save } from "lucide-react";
import { apiJson } from "../../lib/api-client";
import { keepTyped } from "../../lib/keepTyped";
import { apiErrorText } from "../../lib/apiErrorText";
import { A, Card, Field } from "../../components/ui";
import { SwitchRow } from "../../components/ui/SwitchRow";
import { LinkList } from "../../components/ui/LinkList";
import { isTranslationKey, useI18n } from "../../i18n/I18n";
import AuthorizationWorkbench from "./AuthorizationWorkbench";
import DocumentTemplateSettings from "./DocumentTemplateSettings";
import WarehouseAccess from "./WarehouseAccess";
import WarehouseMaster from "./WarehouseMaster";
import { roleDisplayName } from "../../../shared/roles.mjs";

// The server states each check's finding in English; the Chinese page says
// the same with the same counts.
const DIAGNOSTIC_DETAILS: Array<[RegExp, (match: RegExpMatchArray) => string]> = [
  [/^(\d+) migrations? applied$/, (m) => `已应用 ${m[1]} 个数据库迁移`],
  [/^Workspace profile complete$/, () => "工作区资料已填写完整"],
  [/^Workspace profile incomplete$/, () => "工作区资料尚未填写完整"],
  [/^(\d+) active warehouses?$/, (m) => `${m[1]} 个启用仓库`],
  [/^(\d+) active users?; (\d+) can manage roles$/, (m) => `${m[1]} 个启用用户；${m[2]} 人可管理角色`],
  [/^(\d+) active users? without warehouse scope$/, (m) => `${m[1]} 个启用用户未设置仓库范围`],
  [/^(\d+) pending; (\d+) blocked or failed$/, (m) => `${m[1]} 个待处理；${m[2]} 个被阻止或失败`],
];
export function diagnosticDetail(detail: string, language: string) {
  if (language === "en-US") return detail;
  for (const [pattern, say] of DIAGNOSTIC_DETAILS) { const match = detail.match(pattern); if (match) return say(match); }
  return "";
}

type Profile = {
  id: string;
  email: string;
  name: string;
  role: string;
  roleLabel: string;
  jobTitle?: string;
  status: string;
  languagePreference?: "zh-CN" | "en-US" | null;
  approvalEmailsEnabled?: boolean;
  defaultWarehouseId?: string;
  profileCompletedAt?: string;
  version: number;
  warehouseScopes?: Array<{ warehouseId: string; accessLevel: string }>;
};
type Workspace = {
  id: string;
  name: string;
  workspaceName: string;
  legalName?: string;
  companyName: string;
  countryCode: string;
  baseCurrency: string;
  timezone: string;
  locale: "zh-CN" | "en-US" | "en-GB";
  defaultLanguage: "zh-CN" | "en-US";
  baseCurrencyLocked: boolean;
  timezoneLocked?: boolean;
  workspaceCompletedAt?: string;
  version: number;
  options: { languages: string[]; locales: string[]; timezones: string[]; currencies: string[] };
};
type Warehouse = { id: string; code: string; name: string; status: string };
type User = Profile & { warehouseScopes: Array<{ warehouseId: string; accessLevel: string }> };
type AssignedRole = { id: string; roleKey: string; name: string };
type AuthorizationContext = { effectivePermissions?: string[]; roles?: AssignedRole[] };
type Diagnostics = { overall: string; generatedAt: string; openingBalanceLocked: boolean; checks: Array<{ id: string; status: "pass" | "warn" | "fail"; detail: string }> };
type SaveState = "saved" | "dirty" | "saving" | "success" | "failure";

const field = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
const button = "inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50";
const timezoneLabels: Record<string, { zh: string; en: string }> = {
  "Asia/Shanghai": { zh: "中国标准时间", en: "China Standard Time" },
  "America/New_York": { zh: "美国东部时间", en: "US Eastern Time" },
  "America/Chicago": { zh: "美国中部时间", en: "US Central Time" },
  "America/Los_Angeles": { zh: "美国太平洋时间", en: "US Pacific Time" },
  "Europe/London": { zh: "英国时间", en: "United Kingdom Time" },
};
const currencyLabels: Record<string, { zh: string; en: string }> = {
  CNY: { zh: "人民币", en: "Chinese Yuan" }, USD: { zh: "美元", en: "US Dollar" },
  EUR: { zh: "欧元", en: "Euro" }, GBP: { zh: "英镑", en: "Pound Sterling" },
  JPY: { zh: "日元", en: "Japanese Yen" }, AUD: { zh: "澳大利亚元", en: "Australian Dollar" },
  CAD: { zh: "加拿大元", en: "Canadian Dollar" },
};

// A setting chosen from a list. A locked one reads as a value with its
// reason, not as a control that looks editable.
function SettingSelect({ label, value, options, onChange, disabled = false, locked = "" }: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
  disabled?: boolean;
  locked?: string;
}) {
  const { t } = useI18n();
  if (locked) {
    const current = options.find(option => option.value === value)?.label || value;
    return <div data-testid="setting-locked">
      <Field label={label} hint={locked}>
        <div aria-label={label} aria-readonly="true" role="textbox" className="w-full rounded-lg bg-slate-50 px-3 py-2 text-[13px] leading-5 text-slate-700">{current}</div>
      </Field>
    </div>;
  }
  return <Field label={label}>
    <select aria-label={label} className={`${field} ${disabled ? "bg-slate-50 text-slate-500" : ""}`} value={value} onChange={event => onChange(event.target.value)} disabled={disabled}>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </Field>;
}

// Cancel and Save come with the first change and go once it is saved, which a
// short line then says.
// `confirm` names the one button shown while nothing has changed: details that
// came filled in can then be confirmed as they are.
function SaveActions({ state, onCancel, onSave, confirm }: { state: SaveState; onCancel: () => void; onSave: () => void; confirm?: string }) {
  const { t, locale } = useI18n();
  const savedAt = state === "success" ? new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(new Date()) : "";
  if (state === "saved") return confirm ? <button type="button" data-testid="settings-confirm" className={`${button} text-white`} style={{ background: A.blue }} onClick={onSave}>{confirm}</button> : null;
  if (state === "success") return <span role="status" className="text-xs leading-9" style={{ color: A.sub }}>{t("settings.savedAt", { time: savedAt })}</span>;
  return <div className="flex flex-wrap items-center justify-end gap-2">
    {state === "failure" && <span role="alert" className="text-xs text-red-600">{t("settings.saveFailed")}</span>}
    <button type="button" className={`${button} border border-slate-200 bg-white`} disabled={state === "saving"} onClick={onCancel}>{t("settings.cancel")}</button>
    <button type="button" data-testid="settings-save" className={`${button} text-white`} style={{ background: A.blue }} disabled={state === "saving"} onClick={onSave}>
      <Save size={15} />{state === "saving" ? t("settings.saving") : t("settings.save")}
    </button>
  </div>;
}

export default function WorkspaceSettings({ view }: { view: string }) {
  const { t, language, formatDateTime } = useI18n();
  // A failure in the interface language, never the server's own sentence.
  const own = (key: Parameters<typeof t>[0]) => [t(key), t(key)] as const;
  const failText = (error: unknown, key: Parameters<typeof t>[0], codes?: Parameters<typeof apiErrorText>[3]) => apiErrorText(error, language, own(key), codes);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [savedProfile, setSavedProfile] = useState<Profile | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [savedWorkspace, setSavedWorkspace] = useState<Workspace | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  // Members as last read from the server, to tell unsaved access edits apart.
  const loadedUsers = useRef<User[]>([]);
  const [notice, setNotice] = useState("");
  const [profileState, setProfileState] = useState<SaveState>("saved");
  const [emailsMoving, setEmailsMoving] = useState<boolean | null>(null);
  const [emailsProblem, setEmailsProblem] = useState("");
  const [workspaceState, setWorkspaceState] = useState<SaveState>("saved");
  const [scopeUserId, setScopeUserId] = useState("");
  const [accessState, setAccessState] = useState<"idle" | "saving" | "success">("idle");
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  // What the signed-in user may do here comes from their effective
  // permissions, the same codes the server checks. The legacy profile role
  // grants nothing: a teammate made Workspace Administrator in Roles gets these
  // controls, and an admin reduced to a read-only role loses them.
  const [permissions, setPermissions] = useState<Set<string>>(new Set());
  const [assignedRoles, setAssignedRoles] = useState<AssignedRole[]>([]);
  const canEditWorkspace = permissions.has("settings.workspace.manage");
  const canReadUsers = permissions.has("settings.users.read");
  const canManageUsers = permissions.has("settings.users.manage");
  const canReadDiagnostics = permissions.has("settings.diagnostics.read");
  // Default role templates are shown in the interface language; a renamed or
  // custom role keeps the name the workspace gave it.
  const roleName = (role: AssignedRole) => roleDisplayName(role, language);
  const diagnosticWord = (kind: "status" | "check", code: string) => {
    const key = `settings.diagnostics.${kind}.${code}`;
    return isTranslationKey(key) ? t(key) : code.replace(/_/g, " ");
  };

  async function load() {
    setNotice("");
    try {
      const [p, w, wh, context] = await Promise.all([
        apiJson<Profile>("/api/me/profile"),
        apiJson<Workspace>("/api/workspace"),
        apiJson<{ warehouses: Warehouse[] }>("/api/workspace/warehouses"),
        apiJson<AuthorizationContext>("/api/authorization/context"),
      ]);
      const granted = new Set(context.effectivePermissions || []);
      setPermissions(granted); setAssignedRoles(context.roles || []);
      setProfile(p); setSavedProfile(p); setProfileState("saved");
      setWorkspace(w); setSavedWorkspace(w); setWorkspaceState("saved");
      setWarehouses(wh.warehouses);
      if (granted.has("settings.users.read")) {
        const u = await apiJson<{ users: User[] }>("/api/workspace/users");
        loadedUsers.current = u.users;
        setUsers(u.users);
        // Whoever grants access opens on a teammate to edit; someone who may
        // only read it opens on their own access.
        const firstUserId = granted.has("settings.users.manage") ? u.users.find(user => user.id !== p.id)?.id : p.id;
        setScopeUserId(current => current || firstUserId || u.users[0]?.id || "");
      }
    } catch (error) {
      setNotice(failText(error, "settings.loadFailed"));
    }
  }
  useEffect(() => { void load(); }, []);
  // After a warehouse is added, renamed or set inactive: the warehouse list,
  // the signed-in user's own access and default, and members' access, without
  // dropping access edits not yet saved. A member's unsaved edits are kept,
  // with any access granted on the server since (the creator's access to a
  // warehouse they just added) added to them.
  async function refreshWarehouses() {
    try {
      const [p, wh] = await Promise.all([
        apiJson<Profile>("/api/me/profile"),
        apiJson<{ warehouses: Warehouse[] }>("/api/workspace/warehouses"),
      ]);
      setWarehouses(wh.warehouses);
      const access = { warehouseScopes: p.warehouseScopes, defaultWarehouseId: p.defaultWarehouseId, version: p.version };
      setProfile(current => current && { ...current, ...access });
      setSavedProfile(current => current && { ...current, ...access });
      if (!permissions.has("settings.users.read")) return;
      const u = await apiJson<{ users: User[] }>("/api/workspace/users");
      const before = new Map(loadedUsers.current.map(user => [user.id, user]));
      loadedUsers.current = u.users;
      setUsers(current => u.users.map(fresh => {
        const local = current.find(user => user.id === fresh.id);
        const was = before.get(fresh.id);
        if (!local || !was || JSON.stringify(local.warehouseScopes) === JSON.stringify(was.warehouseScopes)) return fresh;
        const granted = fresh.warehouseScopes.filter(scope => !was.warehouseScopes.some(old => old.warehouseId === scope.warehouseId) && !local.warehouseScopes.some(own => own.warehouseId === scope.warehouseId));
        return { ...fresh, warehouseScopes: [...local.warehouseScopes, ...granted] };
      }));
    } catch (error) {
      setNotice(failText(error, "settings.loadFailed"));
    }
  }
  useEffect(() => {
    if (view === "readiness" && canReadDiagnostics) {
      apiJson<Diagnostics>("/api/admin/pilot-diagnostics").then(setDiagnostics).catch(error => setNotice(failText(error, "settings.loadFailed")));
    }
  }, [view, canReadDiagnostics]);
  useEffect(() => {
    if (profile && savedProfile) setProfileState(JSON.stringify(profile) === JSON.stringify(savedProfile) ? "saved" : "dirty");
  }, [profile, savedProfile]);
  useEffect(() => {
    if (workspace && savedWorkspace) setWorkspaceState(JSON.stringify(workspace) === JSON.stringify(savedWorkspace) ? "saved" : "dirty");
  }, [workspace, savedWorkspace]);

  async function saveProfile() {
    if (!profile) return;
    setProfileState("saving");
    try {
      const next = await apiJson<Profile>("/api/me/profile", { method: "PATCH", body: JSON.stringify(profile) });
      setProfile(now => now && keepTyped(next, now, profile)); setSavedProfile(next); setProfileState("success");
      window.dispatchEvent(new Event("flowchain:localization-changed"));
    } catch {
      setProfileState("failure");
    }
  }
  // The switch takes effect as it is moved. It sends the profile as it was last
  // saved with only this changed (the server clears what is left out), and what
  // is typed in the fields above stays there, still unsaved.
  async function switchApprovalEmails(on: boolean) {
    if (!savedProfile || profileState === "saving") return;
    setEmailsMoving(on); setEmailsProblem("");
    try {
      const next = await apiJson<Profile>("/api/me/profile", { method: "PATCH", body: JSON.stringify({ ...savedProfile, approvalEmailsEnabled: on }) });
      setProfile(now => now && keepTyped(next, now, savedProfile)); setSavedProfile(next);
    } catch (error) {
      setEmailsProblem(failText(error, "settings.saveFailed"));
    } finally { setEmailsMoving(null); }
  }
  async function saveWorkspace() {
    if (!workspace) return;
    setWorkspaceState("saving");
    try {
      const next = await apiJson<Workspace>("/api/workspace", { method: "PATCH", body: JSON.stringify(workspace) });
      setWorkspace(now => now && keepTyped(next, now, workspace)); setSavedWorkspace(next); setWorkspaceState("success");
      window.dispatchEvent(new Event("flowchain:localization-changed"));
    } catch (error) {
      setWorkspaceState("failure");
      // A refusal in the interface language: the locks say why (design audit L11-27).
      setNotice(failText(error, "settings.saveFailed", { BASE_CURRENCY_LOCKED: own("settings.currencyLocked"), TIMEZONE_LOCKED: own("settings.timezoneLocked") }));
    }
  }
  async function saveScopes() {
    const target = users.find(user => user.id === scopeUserId);
    if (!target) return;
    setAccessState("saving"); setNotice("");
    try {
      await apiJson(`/api/workspace/users/${encodeURIComponent(target.id)}/warehouse-scopes`, { method: "PUT", body: JSON.stringify({ scopes: target.warehouseScopes }) });
      // Another member's edits not yet saved stay as they are.
      await refreshWarehouses();
      setAccessState("success");
    } catch (error) { setAccessState("idle"); setNotice(failText(error, "settings.saveFailed")); }
  }

  if (!profile || !workspace) return <Card className="p-6">{notice || <LoadingLines lines={6} label={t("settings.loading")} />}</Card>;
  const languageOptions = [
    { value: "en-US", label: t("settings.english") },
    { value: "zh-CN", label: t("settings.chinese") },
  ];
  // A timezone by its name and city ("US Eastern Time — New York"); the value stays the stored id.
  const timezoneOptions = workspace.options.timezones.map(value => {
    const city = (value.split("/").pop() || value).replace(/_/g, " ");
    return { value, label: timezoneLabels[value] ? `${timezoneLabels[value][language === "en-US" ? "en" : "zh"]} — ${city}` : city };
  });
  const currencyOptions = workspace.options.currencies.map(value => ({ value, label: `${value} — ${currencyLabels[value]?.[language === "en-US" ? "en" : "zh"] || value}` }));
  const localeOptions = [
    { value: "zh-CN", label: "简体中文（中国）" },
    { value: "en-US", label: "English (United States)" },
    { value: "en-GB", label: "English (United Kingdom)" },
  ].filter(option => !workspace.options.locales.length || workspace.options.locales.includes(option.value));
  // Someone who reads or grants warehouse access is sent every warehouse, but
  // their own default warehouse must still be one they can read.
  const ownWarehouseIds = new Set((profile.warehouseScopes || []).map(scope => scope.warehouseId));
  // The base currency and timezone lock with the first posted record, so a
  // workspace nobody has saved is asked to confirm them while it still can.
  const companyToConfirm = !workspace.workspaceCompletedAt && !workspace.baseCurrencyLocked;
  // A warehouse is maintained by an administrator with operate access to it.
  const ownOperateIds = new Set((profile.warehouseScopes || []).filter(scope => scope.accessLevel === "operate").map(scope => scope.warehouseId));
  const scopeTarget = canReadUsers ? users.find(user => user.id === scopeUserId) : undefined;

  // Members, then roles, permissions and assignments. Both read the actor's
  // effective permissions, not the legacy profile role.
  if (view === "roles") return <AuthorizationWorkbench />;

  // One list: what the reader still has to set up and the server's own checks,
  // what needs attention first. A line opens the page that settles it.
  if (view === "readiness") {
    const pages: Record<string, string | undefined> = {
      profile: "/app/settings/profile",
      "own-warehouses": "/app/settings/warehouse-access",
      workspace: "/app/settings/company",
      warehouses: "/app/settings/warehouse-access",
      users: canReadUsers ? "/app/settings/roles" : undefined,
      warehouse_scopes: canReadUsers ? "/app/settings/warehouse-access" : undefined,
      imports: "/app/master-data/import",
    };
    const english = language === "en-US";
    // A line that needs attention says what is missing. The profile and the
    // company details are read from the page's own copy, which knows it.
    const empty = [!profile.name.trim() && t("settings.profileName"), !profile.jobTitle?.trim() && t("settings.jobTitle")].filter(Boolean).join(english ? ", " : "、");
    const mine = (key: string, title: string, missing: string) => ({ key, to: pages[key], title, detail: missing || undefined, status: missing ? "warn" : "pass" });
    const lines = [
      mine("profile", t("settings.profile"), empty && `${english ? "Still empty: " : "待填写："}${empty}`),
      mine("own-warehouses", english ? "My warehouse access" : "我的仓库权限", ownWarehouseIds.size > 0 ? "" : english ? "No warehouse yet" : "还没有可用的仓库"),
      mine("workspace", diagnosticWord("check", "workspace"), companyToConfirm ? english ? "Confirm the base currency and timezone" : "请确认本位币和时区" : ""),
      ...(diagnostics?.checks || []).filter(check => check.id !== "workspace").map(check => ({ key: check.id, to: pages[check.id], title: diagnosticWord("check", check.id), detail: check.detail ? diagnosticDetail(check.detail, language) : undefined, status: check.status })),
    ];
    const tone = (status: string) => status === "pass" ? A.green : status === "fail" ? A.red : A.orange;
    const rank = (status: string) => status === "fail" ? 0 : status === "pass" ? 2 : 1;
    return <div className="space-y-4" data-testid="workspace-settings-readiness">
      {notice && <div role="status" className="rounded-lg bg-slate-50 p-3 text-sm">{notice}</div>}
      <Card className="p-1.5" title={diagnostics ? formatDateTime(diagnostics.generatedAt) : undefined}><LinkList testId="readiness-checks" items={[...lines].sort((a, b) => rank(a.status) - rank(b.status)).map(({ status, ...line }) => ({ ...line, dot: tone(status), end: <span style={{ color: status === "pass" ? A.sub : tone(status) }}>{diagnosticWord("status", status)}</span> }))} /></Card>
    </div>;
  }

  // The warehouses and their bins, for whoever may manage the workspace, then
  // who may work in which.
  if (view === "warehouse-access") {
    const byWarehouse = (scopes: User["warehouseScopes"] = []) => JSON.stringify([...scopes].map(({ warehouseId, accessLevel }) => [warehouseId, accessLevel]).sort());
    const stored = loadedUsers.current.find(user => user.id === scopeTarget?.id)?.warehouseScopes;
    const changed = Boolean(scopeTarget) && byWarehouse(scopeTarget?.warehouseScopes) !== byWarehouse(stored);
    const give = (warehouseScopes: User["warehouseScopes"] = []) => { setAccessState("idle"); setNotice(""); setUsers(rows => rows.map(user => user.id === scopeUserId ? { ...user, warehouseScopes } : user)); };
    return <div className="space-y-5" data-testid="workspace-settings-warehouse-access">
      {canEditWorkspace && <WarehouseMaster operateIds={ownOperateIds} onChanged={() => void refreshWarehouses()} />}
      <WarehouseAccess people={canReadUsers ? users : []} person={scopeTarget || profile} warehouses={warehouses} notice={notice}
        state={accessState === "saving" ? "saving" : changed ? "dirty" : accessState === "success" ? "success" : "saved"}
        onPerson={id => { setScopeUserId(id); setAccessState("idle"); setNotice(""); }}
        onChange={canManageUsers && scopeTarget ? give : undefined} onSave={() => void saveScopes()} onCancel={() => give(stored)} />
    </div>;
  }

  const settingsCard = <Card className="p-5" data-testid={`workspace-settings-${view}`}>
    {notice && <div role="status" className="my-3 rounded-lg bg-slate-50 p-3 text-sm">{notice}</div>}

    {view === "profile" && <div className="grid gap-4 sm:grid-cols-2">
      <Field label={t("settings.profileName")}><input className={field} value={profile.name} onChange={event => setProfile({ ...profile, name: event.target.value })} /></Field>
      <Field label={t("settings.jobTitle")}><input className={field} value={profile.jobTitle || ""} onChange={event => setProfile({ ...profile, jobTitle: event.target.value })} /></Field>
      <Field label={t("settings.email")}><input className={`${field} !bg-slate-50`} value={profile.email} readOnly /></Field>
      <Field label={t("settings.role")}><input data-testid="profile-roles" className={`${field} !bg-slate-50`} value={assignedRoles.map(roleName).join(", ") || t("settings.none")} readOnly /></Field>
      <Field label={t("settings.interfaceLanguage")}><select aria-label={t("settings.interfaceLanguage")} className={field} value={profile.languagePreference || ""} onChange={event => setProfile({ ...profile, languagePreference: (event.target.value || null) as Profile["languagePreference"] })}><option value="">{t("settings.followWorkspace")}</option>{languageOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></Field>
      <Field label={t("settings.defaultWarehouse")}><select aria-label={t("settings.defaultWarehouse")} className={field} value={profile.defaultWarehouseId || ""} onChange={event => setProfile({ ...profile, defaultWarehouseId: event.target.value })}><option value="">{t("settings.none")}</option>{warehouses.filter(item => item.status === "active" && ownWarehouseIds.has(item.id)).map(item => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></Field>
    </div>}

    {view === "company" && <div className="grid gap-4 sm:grid-cols-2">
      <Field label={t("settings.companyName")}><input className={field} value={workspace.companyName} disabled={!canEditWorkspace} onChange={event => setWorkspace({ ...workspace, companyName: event.target.value, legalName: event.target.value })} /></Field>
      <Field label={t("settings.workspaceName")}><input className={field} value={workspace.workspaceName} disabled={!canEditWorkspace} onChange={event => setWorkspace({ ...workspace, workspaceName: event.target.value, name: event.target.value })} /></Field>
      <SettingSelect label={t("settings.timezone")} value={workspace.timezone} options={timezoneOptions} disabled={!canEditWorkspace} locked={workspace.timezoneLocked ? t("settings.timezoneLocked") : ""} onChange={value => setWorkspace({ ...workspace, timezone: value })} />
      <SettingSelect label={t("settings.currency")} value={workspace.baseCurrency} options={currencyOptions} disabled={!canEditWorkspace} locked={workspace.baseCurrencyLocked ? t("settings.currencyLocked") : ""} onChange={value => setWorkspace({ ...workspace, baseCurrency: value })} />
      <div>
        <SettingSelect label={t("settings.locale")} value={workspace.locale} options={localeOptions} disabled={!canEditWorkspace} onChange={value => setWorkspace({ ...workspace, locale: value as Workspace["locale"] })} />
        {/* A sample date and number, as everyone in the workspace will read them. */}
        <p data-testid="locale-format-preview" title={t("settings.localeHint")} className="mt-1.5 text-xs tabular-nums" style={{ color: A.sub }}>
          {new Intl.DateTimeFormat(workspace.locale, { dateStyle: "medium", timeStyle: "short", timeZone: workspace.timezone }).format(new Date("2026-07-17T08:30:00Z"))}
          {" · "}
          {new Intl.NumberFormat(workspace.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(1234567.89)}
        </p>
      </div>
      <SettingSelect label={t("settings.defaultLanguage")} value={workspace.defaultLanguage} options={languageOptions} disabled={!canEditWorkspace} onChange={value => setWorkspace({ ...workspace, defaultLanguage: value as Workspace["defaultLanguage"] })} />
      {!canEditWorkspace && <p data-testid="workspace-read-only" className="text-sm text-amber-700 sm:col-span-2">{t("settings.workspaceOnly")}</p>}
    </div>}

    {/* Under the fields, so they stay where they are when the buttons appear. */}
    <div className="mt-5 flex flex-wrap items-start justify-end gap-3 empty:hidden">
      {view === "profile" && <SaveActions state={emailsMoving !== null && profileState !== "saved" ? "saving" : profileState} onCancel={() => setProfile(savedProfile)} onSave={saveProfile} />}
      {view === "company" && canEditWorkspace && <SaveActions state={workspaceState} onCancel={() => setWorkspace(savedWorkspace)} onSave={saveWorkspace} confirm={companyToConfirm ? language === "en-US" ? "Confirm details" : "确认资料" : undefined} />}
    </div>
  </Card>;
  // The letterhead and document templates sit with the company they print.
  if (view === "company") return <div className="space-y-5">{settingsCard}<DocumentTemplateSettings canEdit={canEditWorkspace} /></div>;
  if (view === "profile") return <div className="space-y-5">
    {settingsCard}
    <Card><ul className="py-1">
      <SwitchRow testId="profile-approval-emails" title={t("settings.approvalEmails")} under={t("settings.approvalEmailsHint")}
        on={emailsMoving ?? savedProfile?.approvalEmailsEnabled !== false} busy={emailsMoving !== null || profileState === "saving"} problem={emailsProblem} onChange={on => void switchApprovalEmails(on)} />
    </ul></Card>
  </div>;
  return settingsCard;
}
