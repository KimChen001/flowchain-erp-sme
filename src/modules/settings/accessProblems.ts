// Why the server refused a change to members, invitations or roles, in both
// interface languages, by its code. Codes every page meets (no permission,
// changed by someone else, not found) have their words in lib/apiErrorText.
// No imports, so tests read it under Node.

type Words = Record<string, readonly [english: string, chinese: string]>;

const LAST_ROLES_MANAGER = ["At least one active member must be able to manage roles.", "至少要有一名在用成员能够管理角色。"] as const;

export const MEMBER_PROBLEMS: Words = {
  INVITATION_EMAIL_INVALID: ["Enter a valid email address.", "请输入有效的邮箱地址。"],
  INVITATION_VALIDATION_FAILED: ["Choose a role for the invitation.", "请为邀请选择角色。"],
  INVITATION_ALREADY_MEMBER: ["This person is already a member. If they are disabled, enable them instead.", "此人已是成员；如果已被停用，请直接重新启用。"],
  INVITATION_ALREADY_PENDING: ["This email already has an open invitation. Revoke it to send a new one.", "该邮箱已有未接受的邀请，撤销后才能重新邀请。"],
  INVITATION_NOT_PENDING: ["This invitation is no longer open.", "该邀请已不再有效。"],
  CANNOT_DISABLE_SELF: ["You cannot disable your own account.", "不能停用你自己的账号。"],
  AUTHORIZATION_LAST_ROLES_MANAGER: LAST_ROLES_MANAGER,
};

export const ROLE_PROBLEMS: Words = {
  AUTHORIZATION_ROLE_NAME_REQUIRED: ["Enter a role name.", "请填写角色名称。"],
  AUTHORIZATION_ROLE_HAS_MEMBERS: ["Take this role away from its members before setting it inactive.", "请先取消成员的这个角色，再将其停用。"],
  AUTHORIZATION_ROLE_INACTIVE: ["An inactive role cannot be given to a member.", "已停用的角色不能分配给成员。"],
  AUTHORIZATION_LAST_ROLES_MANAGER: LAST_ROLES_MANAGER,
};

// Opening an invitation link, before the person has an account.
export const INVITATION_LINK_PROBLEMS: Words = {
  INVITATION_INVALID: ["This invitation is no longer valid. Ask for a new one.", "该邀请已失效，请让管理员重新邀请。"],
  INVITATION_EXPIRED: ["This invitation has expired. Ask for a new one.", "该邀请已过期，请让管理员重新邀请。"],
  USER_DISABLED: ["This account is disabled. Ask an administrator to enable it.", "该账号已停用，请让管理员重新启用。"],
};
