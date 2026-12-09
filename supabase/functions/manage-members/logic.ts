export type ManageMembersErrorCode =
  | 'UNAUTHENTICATED'
  | 'BAD_REQUEST'
  | 'WEAK_PASSWORD'
  | 'NOT_ADMIN'
  | 'NOT_IN_HOUSEHOLD'
  | 'EMAIL_TAKEN'
  | 'CANNOT_REMOVE_SELF'
  | 'LAST_ADMIN'
  | 'INTERNAL';

export type ManageMembersResponse =
  | { ok: true; userId: string }
  | { ok: true }
  | { ok: false; code: ManageMembersErrorCode };

export type ManageMembersResult = {
  status: number;
  body: ManageMembersResponse;
};

export type AuditEntry = {
  householdId: string;
  action: 'member_added' | 'password_reset' | 'member_removed';
  userId: string;
  displayName?: string;
};

export type ManageMembersDeps = {
  callerId: string;
  isAdmin(householdId: string): Promise<boolean>;
  isMember(householdId: string, userId: string): Promise<boolean>;
  createAuthUser(
    email: string,
    password: string,
  ): Promise<
    { userId: string } | { error: 'EMAIL_TAKEN' | 'WEAK_PASSWORD' | 'INTERNAL' }
  >;
  deleteAuthUser(userId: string): Promise<void>;
  addMember(
    householdId: string,
    email: string,
    displayName: string,
  ): Promise<{ ok: true } | { ok: false }>;
  updatePassword(
    userId: string,
    password: string,
  ): Promise<{ ok: true } | { error: 'WEAK_PASSWORD' | 'INTERNAL' }>;
  removeMember(
    householdId: string,
    userId: string,
  ): Promise<
    { ok: true } | { error: 'NOT_IN_HOUSEHOLD' | 'LAST_ADMIN' | 'INTERNAL' }
  >;
  banAuthUser(userId: string): Promise<void>;
  writeAudit(entry: AuditEntry): Promise<void>;
};

type ValidatedCreateInput = {
  action: 'create_member';
  householdId: string;
  email: string;
  displayName: string;
  password: string;
};

type ValidatedResetInput = {
  action: 'reset_password';
  householdId: string;
  userId: string;
  password: string;
};

type ValidatedRemoveInput = {
  action: 'remove_member';
  householdId: string;
  userId: string;
};

type ValidatedInput =
  | ValidatedCreateInput
  | ValidatedResetInput
  | ValidatedRemoveInput;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_DISPLAY_NAME_LENGTH = 100;

function fail(
  status: number,
  code: ManageMembersErrorCode,
): ManageMembersResult {
  return { status, body: { ok: false, code } };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  return EMAIL_RE.test(normalized) ? normalized : null;
}

function normalizeDisplayName(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_DISPLAY_NAME_LENGTH) {
    return null;
  }
  return trimmed;
}

function validateInput(
  input: unknown,
): { ok: true; data: ValidatedInput } | { ok: false; error: ManageMembersResult } {
  if (!isPlainObject(input)) {
    return { ok: false, error: fail(400, 'BAD_REQUEST') };
  }

  const action = input.action;
  const householdId = input.householdId;
  if (!isUuid(householdId)) {
    return { ok: false, error: fail(400, 'BAD_REQUEST') };
  }

  if (action === 'create_member') {
    const email = normalizeEmail(input.email);
    const displayName = normalizeDisplayName(input.displayName);
    if (!email || !displayName || typeof input.password !== 'string') {
      return { ok: false, error: fail(400, 'BAD_REQUEST') };
    }
    if (input.password.length < MIN_PASSWORD_LENGTH) {
      return { ok: false, error: fail(400, 'WEAK_PASSWORD') };
    }
    return {
      ok: true,
      data: {
        action: 'create_member',
        householdId,
        email,
        displayName,
        password: input.password,
      },
    };
  }

  if (action === 'reset_password') {
    const userId = input.userId;
    if (!isUuid(userId) || typeof input.password !== 'string') {
      return { ok: false, error: fail(400, 'BAD_REQUEST') };
    }
    if (input.password.length < MIN_PASSWORD_LENGTH) {
      return { ok: false, error: fail(400, 'WEAK_PASSWORD') };
    }
    return {
      ok: true,
      data: {
        action: 'reset_password',
        householdId,
        userId,
        password: input.password,
      },
    };
  }

  if (action === 'remove_member') {
    const userId = input.userId;
    if (!isUuid(userId)) {
      return { ok: false, error: fail(400, 'BAD_REQUEST') };
    }
    return {
      ok: true,
      data: {
        action: 'remove_member',
        householdId,
        userId,
      },
    };
  }

  return { ok: false, error: fail(400, 'BAD_REQUEST') };
}

async function safeWriteAudit(
  deps: ManageMembersDeps,
  entry: AuditEntry,
): Promise<void> {
  try {
    await deps.writeAudit(entry);
  } catch {
    // Audit persistence must not roll back or fail a completed Auth mutation; avoid logging PII.
    console.error('Failed to write member management audit log');
  }
}

async function rollbackAuthUser(
  deps: ManageMembersDeps,
  userId: string,
): Promise<void> {
  try {
    await deps.deleteAuthUser(userId);
  } catch {
    // Preserve the primary INTERNAL failure rather than masking it with a rollback error.
    console.error('Failed to roll back Auth user after add_member failure');
  }
}

async function checkIsAdmin(
  deps: ManageMembersDeps,
  householdId: string,
): Promise<{ ok: true; value: boolean } | { ok: false }> {
  try {
    return { ok: true, value: await deps.isAdmin(householdId) };
  } catch {
    console.error('Failed to verify household admin');
    return { ok: false };
  }
}

async function checkIsMember(
  deps: ManageMembersDeps,
  householdId: string,
  userId: string,
): Promise<{ ok: true; value: boolean } | { ok: false }> {
  try {
    return { ok: true, value: await deps.isMember(householdId, userId) };
  } catch {
    console.error('Failed to verify household membership');
    return { ok: false };
  }
}

async function tryAddMember(
  deps: ManageMembersDeps,
  householdId: string,
  email: string,
  displayName: string,
): Promise<boolean> {
  try {
    const added = await deps.addMember(householdId, email, displayName);
    return added.ok;
  } catch {
    return false;
  }
}

async function executeCreateMember(
  input: ValidatedCreateInput,
  deps: ManageMembersDeps,
): Promise<ManageMembersResult> {
  const adminCheck = await checkIsAdmin(deps, input.householdId);
  if (!adminCheck.ok) {
    return fail(500, 'INTERNAL');
  }
  if (!adminCheck.value) {
    return fail(403, 'NOT_ADMIN');
  }

  let created:
    | { userId: string }
    | { error: 'EMAIL_TAKEN' | 'WEAK_PASSWORD' | 'INTERNAL' };
  try {
    created = await deps.createAuthUser(input.email, input.password);
  } catch {
    console.error('Unexpected error during createAuthUser');
    return fail(500, 'INTERNAL');
  }

  if ('error' in created) {
    if (created.error === 'EMAIL_TAKEN') {
      return fail(409, 'EMAIL_TAKEN');
    }
    if (created.error === 'WEAK_PASSWORD') {
      return fail(400, 'WEAK_PASSWORD');
    }
    return fail(500, 'INTERNAL');
  }

  const addedOk = await tryAddMember(
    deps,
    input.householdId,
    input.email,
    input.displayName,
  );
  if (!addedOk) {
    // Delete the newly created Auth user so failed household insertion leaves no orphaned login.
    await rollbackAuthUser(deps, created.userId);
    return fail(500, 'INTERNAL');
  }

  await safeWriteAudit(deps, {
    householdId: input.householdId,
    action: 'member_added',
    userId: created.userId,
    displayName: input.displayName,
  });

  return { status: 200, body: { ok: true, userId: created.userId } };
}

async function executeResetPassword(
  input: ValidatedResetInput,
  deps: ManageMembersDeps,
): Promise<ManageMembersResult> {
  const adminCheck = await checkIsAdmin(deps, input.householdId);
  if (!adminCheck.ok) {
    return fail(500, 'INTERNAL');
  }
  if (!adminCheck.value) {
    return fail(403, 'NOT_ADMIN');
  }

  const memberCheck = await checkIsMember(
    deps,
    input.householdId,
    input.userId,
  );
  if (!memberCheck.ok) {
    return fail(500, 'INTERNAL');
  }
  if (!memberCheck.value) {
    return fail(403, 'NOT_IN_HOUSEHOLD');
  }

  let updated: { ok: true } | { error: 'WEAK_PASSWORD' | 'INTERNAL' };
  try {
    updated = await deps.updatePassword(input.userId, input.password);
  } catch {
    console.error('Unexpected error during updatePassword');
    return fail(500, 'INTERNAL');
  }

  if ('error' in updated) {
    if (updated.error === 'WEAK_PASSWORD') {
      return fail(400, 'WEAK_PASSWORD');
    }
    return fail(500, 'INTERNAL');
  }

  await safeWriteAudit(deps, {
    householdId: input.householdId,
    action: 'password_reset',
    userId: input.userId,
  });

  return { status: 200, body: { ok: true } };
}

async function executeRemoveMember(
  input: ValidatedRemoveInput,
  deps: ManageMembersDeps,
): Promise<ManageMembersResult> {
  const adminCheck = await checkIsAdmin(deps, input.householdId);
  if (!adminCheck.ok) {
    return fail(500, 'INTERNAL');
  }
  if (!adminCheck.value) {
    return fail(403, 'NOT_ADMIN');
  }

  if (input.userId.toLowerCase() === deps.callerId.toLowerCase()) {
    return fail(400, 'CANNOT_REMOVE_SELF');
  }

  let removed:
    | { ok: true }
    | { error: 'NOT_IN_HOUSEHOLD' | 'LAST_ADMIN' | 'INTERNAL' };
  try {
    removed = await deps.removeMember(input.householdId, input.userId);
  } catch {
    console.error('Unexpected error during removeMember');
    return fail(500, 'INTERNAL');
  }

  if ('error' in removed) {
    if (removed.error === 'NOT_IN_HOUSEHOLD') {
      return fail(403, 'NOT_IN_HOUSEHOLD');
    }
    if (removed.error === 'LAST_ADMIN') {
      return fail(409, 'LAST_ADMIN');
    }
    return fail(500, 'INTERNAL');
  }

  try {
    await deps.banAuthUser(input.userId);
  } catch {
    // RLS already closed access when removed_at was set; log without PII and finish.
    console.error('Failed to ban removed auth user');
  }

  await safeWriteAudit(deps, {
    householdId: input.householdId,
    action: 'member_removed',
    userId: input.userId,
  });

  return { status: 200, body: { ok: true } };
}

/**
 * Validates and executes member management actions (`create_member`, `reset_password`,
 * or `remove_member`) against injected Supabase client capabilities.
 */
export async function handleManageMembers(
  input: unknown,
  deps: ManageMembersDeps,
): Promise<ManageMembersResult> {
  if (typeof deps.callerId !== 'string' || deps.callerId.trim().length === 0) {
    return fail(401, 'UNAUTHENTICATED');
  }

  const validated = validateInput(input);
  if (!validated.ok) {
    return validated.error;
  }

  if (validated.data.action === 'create_member') {
    return executeCreateMember(validated.data, deps);
  }

  if (validated.data.action === 'remove_member') {
    return executeRemoveMember(validated.data, deps);
  }

  return executeResetPassword(validated.data, deps);
}
