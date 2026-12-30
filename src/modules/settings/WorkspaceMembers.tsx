import { useCallback, useEffect, useState, type ReactNode } from "react";
import { LoadingRows } from "../../components/ui/loading";
import { Copy, Send, UserCheck, UserX } from "lucide-react";
import { apiJson } from "../../lib/api-client";
import { apiErrorText } from "../../lib/apiErrorText";
import { MEMBER_PROBLEMS } from "./accessProblems";
import { Card, useConfirm } from "../../components/ui";
import { StatusChip, listButtonClass } from "../../components/ui/listLayout";
import { useI18n } from "../../i18n/I18n";
import { ROLE_NAMES } from "../../../shared/roles.mjs";
import { OpenRow } from "../../components/ui/OpenRow";

// Workspace members: invite a teammate with a role, revoke a pending
// invitation, and open a member to change their roles or to enable or disable
// them. The server checks
// settings.users.read and settings.users.manage on every call, and
// settings.roles.assign to invite.

type Member = { id: string; name: string; email: string; role: string; status: string; version: number };
// The members' roles, read with settings.roles.read (AuthorizationWorkbench):
// what each holds and what opens under their row. Someone who may read roles
// but not members gets the members from here, without the member commands.
export type MemberAccess = { users: Array<{ id: string; name: string; email: string; status: string }>; roles: (id: string) => string; detail: (id: string) => ReactNode; reload: () => Promise<void> };
type Invitation = { id: string; email: string; role: string; status: string; expiresAt: string; createdAt: string };

// The invitation roles, each a default role template, named from the shared
// role vocabulary.
export const INVITATION_ROLES: Array<[string, string, string]> = ["manager", "business-specialist", "buyer", "finance-specialist", "viewer", "admin"]
  .map((code) => [code, ROLE_NAMES[code].en, ROLE_NAMES[code].zh]);
const STATUS: Record<string, [string, string]> = {
  active: ["Active", "已启用"], disabled: ["Disabled", "已停用"], pending: ["Pending", "待接受"],
  accepted: ["Accepted", "已接受"], expired: ["Expired", "已过期"], revoked: ["Revoked", "已撤销"],
};

const field = "h-9 rounded-lg border border-slate-200 bg-white px-3 text-sm";

export default function WorkspaceMembers({ access }: { access?: MemberAccess }) {
  const { language, formatDateTime } = useI18n();
  const en = language === "en-US";
  const tr = (english: string, chinese: string) => (en ? english : chinese);
  const roleName = (role: string) => { const entry = INVITATION_ROLES.find(([code]) => code === role); return entry ? entry[en ? 1 : 2] : role; };
  const statusName = (status: string) => STATUS[status]?.[en ? 0 : 1] || status;
  const [permissions, setPermissions] = useState<Set<string> | null>(null);
  const [selfId, setSelfId] = useState("");
  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("business-specialist");
  const [link, setLink] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [openMembers, setOpenMembers] = useState<string[]>([]);
  const confirmDialog = useConfirm();

  // A failure in the interface language, never the server's own sentence.
  const failText = (error: unknown, english: string, chinese: string) => apiErrorText(error, language, [english, chinese], MEMBER_PROBLEMS);

  const load = useCallback(async () => {
    try {
      const context = await apiJson<{ effectivePermissions?: string[]; userId?: string; user?: { id: string } }>("/api/authorization/context");
      const granted = new Set(context.effectivePermissions || []);
      setPermissions(granted);
      setSelfId(context.userId || context.user?.id || "");
      if (!granted.has("settings.users.read")) return;
      const [users, invites] = await Promise.all([
        apiJson<{ users: Member[] }>("/api/workspace/users"),
        apiJson<{ invitations: Invitation[] }>("/api/workspace/invitations"),
      ]);
      setMembers(users.users);
      setInvitations(invites.invitations);
    } catch (error) {
      setPermissions((current) => current || new Set());
      setNotice(failText(error, "Members could not be loaded.", "成员加载失败。"));
    }
  }, [en]);
  useEffect(() => { void load(); }, [load]);

  if (!permissions) return <Card className="overflow-hidden" data-testid="workspace-members"><LoadingRows rows={4} label={tr("Loading members…", "正在加载成员…")} /></Card>;
  const canRead = permissions.has("settings.users.read");
  if (!canRead && !access) return null;
  const canManage = permissions.has("settings.users.manage");
  // An invitation assigns its role when accepted, so the server also checks
  // settings.roles.assign before creating one.
  const canInvite = canManage && permissions.has("settings.roles.assign");

  const invite = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("invite"); setNotice(""); setLink("");
    try {
      const result = await apiJson<{ invitationPath: string }>("/api/workspace/invitations", { method: "POST", body: JSON.stringify({ email: email.trim(), role }) });
      setLink(`${window.location.origin}${result.invitationPath}`);
      setEmail("");
      await load();
    } catch (error) {
      setNotice(failText(error, "The invitation could not be created.", "邀请创建失败。"));
    } finally { setBusy(""); }
  };
  const revoke = async (invitation: Invitation) => {
    const confirmed = await confirmDialog.confirm({
      title: tr(`Revoke the invitation for ${invitation.email}?`, `撤销发给 ${invitation.email} 的邀请？`),
      description: tr("The invitation link stops working. You can invite them again later.", "邀请链接将失效。之后可以重新邀请。"),
      confirmLabel: tr("Revoke", "撤销"),
      cancelLabel: tr("Cancel", "取消"),
      tone: "danger",
    });
    if (!confirmed) return;
    setBusy(invitation.id); setNotice("");
    try { await apiJson(`/api/workspace/invitations/${encodeURIComponent(invitation.id)}/revoke`, { method: "POST", body: JSON.stringify({}) }); await load(); }
    catch (error) { setNotice(failText(error, "The invitation could not be revoked.", "邀请撤销失败。")); }
    finally { setBusy(""); }
  };
  const setStatus = async (member: Member, status: "active" | "disabled") => {
    if (status === "disabled" && !(await confirmDialog.confirm({
      title: tr(`Disable ${member.email}?`, `停用 ${member.email}？`),
      description: tr("They are signed out now and cannot sign in until enabled again.", "该成员会立即被登出，重新启用前无法登录。"),
      confirmLabel: tr("Disable", "停用"),
      cancelLabel: tr("Cancel", "取消"),
      tone: "danger",
    }))) return;
    setBusy(member.id); setNotice("");
    try { await apiJson(`/api/workspace/users/${encodeURIComponent(member.id)}`, { method: "PATCH", body: JSON.stringify({ status, version: member.version }) }); await Promise.all([load(), access?.reload()]); }
    catch (error) { setNotice(failText(error, "The member could not be updated.", "成员更新失败。")); await load(); }
    finally { setBusy(""); }
  };
  const pending = invitations.filter((invitation) => invitation.status === "pending");

  const rows: Array<Pick<Member, "id" | "name" | "email" | "status"> & { member?: Member }> = canRead ? members.map((member) => ({ ...member, member })) : access?.users || [];
  const command = (member: Member) => !canManage || member.id === selfId ? null : member.status === "active"
    ? <button type="button" data-testid={`disable-${member.email}`} disabled={busy === member.id} className={listButtonClass.danger} onClick={() => void setStatus(member, "disabled")}><UserX size={14} />{tr("Disable", "停用")}</button>
    : <button type="button" data-testid={`enable-${member.email}`} disabled={busy === member.id} className={listButtonClass.secondary} onClick={() => void setStatus(member, "active")}><UserCheck size={14} />{tr("Enable", "启用")}</button>;

  return <Card data-testid="workspace-members">
    {confirmDialog.element}
    <div className="px-5 pb-4 pt-4">
      <h2 className="text-lg font-semibold">{tr("Members", "成员")}</h2>
      {canInvite && <>
        <p className="mt-1 text-sm text-slate-500">{tr("A new member sees no warehouse until you give them access on Warehouses & access.", "新成员在“仓库与权限”中获得授权之前看不到任何仓库。")}</p>
        <form onSubmit={(event) => void invite(event)} className="mt-3 flex flex-wrap items-center gap-2" data-testid="invite-member-form">
          <input data-testid="invite-email" type="email" required aria-label={tr("Email", "邮箱")} className={`${field} min-w-0 flex-1 basis-52 sm:max-w-sm`} placeholder="name@company.com" value={email} onChange={(event) => setEmail(event.target.value)} />
          <select data-testid="invite-role" aria-label={tr("Role", "角色")} className={`${field} max-sm:flex-1`} value={role} onChange={(event) => setRole(event.target.value)}>{INVITATION_ROLES.map(([code, english, chinese]) => <option key={code} value={code}>{en ? english : chinese}</option>)}</select>
          <button data-testid="invite-submit" type="submit" disabled={busy === "invite" || !email.trim()} className={`${listButtonClass.primary} !h-9`}><Send size={14} />{tr("Create invitation", "创建邀请")}</button>
        </form>
      </>}
      {notice && <p role="alert" className="mt-3 text-sm text-rose-700">{notice}</p>}
      {link && <div data-testid="invite-link" className="mt-3 text-sm text-slate-700">
        <div>{tr("Email delivery is not connected. Send this link to the person yourself; it works once and expires in 3 days.", "尚未接入邮件发送，请自行把此链接发给对方；链接只能使用一次，3 天后过期。")}</div>
        <div className="mt-2 flex flex-wrap items-center gap-2"><code className="break-all text-xs">{link}</code><button type="button" className={listButtonClass.secondary} onClick={() => void navigator.clipboard?.writeText(link)}><Copy size={14} />{tr("Copy link", "复制链接")}</button></div>
      </div>}
    </div>

    <ul className="border-t border-slate-100 pb-1" data-testid="member-list">{rows.map(({ id, name, email: address, status, member }) => <OpenRow
      key={id}
      testId={`member-${address}`}
      title={name}
      name={name}
      under={address}
      right={<>
        {status !== "active" && <StatusChip tone="neutral" label={statusName(status)} />}
        <span className="max-w-[45%] truncate text-right text-xs text-slate-600">{access?.roles(id)}</span>
      </>}
      open={openMembers.includes(id)}
      onToggle={() => setOpenMembers((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])}
    >
      {access?.detail(id)}
      {member && command(member) && <div className="mt-3">{command(member)}</div>}
    </OpenRow>)}</ul>

    {invitations.length > 0 && <div className="border-t border-slate-100 px-5 py-3"><h3 className="text-sm font-semibold">{tr("Invitations", "邀请")} {pending.length ? `· ${pending.length} ${tr("pending", "待接受")}` : ""}</h3>
      <ul className="mt-1 divide-y divide-slate-100 text-sm" data-testid="invitation-list">{invitations.map((invitation) => <li key={invitation.id} className="flex min-h-11 items-center gap-3 py-1.5" data-testid={`invitation-${invitation.email}`}>
        <div className="min-w-0 flex-1"><div className="truncate">{invitation.email}</div><div className="truncate text-xs text-slate-500">{roleName(invitation.role)} · {tr("expires", "过期时间")} {formatDateTime(invitation.expiresAt)}</div></div>
        <span className="text-xs text-slate-600">{statusName(invitation.status)}</span>
        {canManage && invitation.status === "pending" && <button data-testid={`revoke-${invitation.email}`} disabled={busy === invitation.id} className="text-[13px] font-medium text-red-600 hover:underline" onClick={() => void revoke(invitation)}>{tr("Revoke", "撤销")}</button>}
      </li>)}</ul></div>}
  </Card>;
}
