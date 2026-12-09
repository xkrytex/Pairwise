import {
  FunctionsFetchError,
  FunctionsHttpError,
  FunctionsRelayError,
  type SupabaseClient,
} from '@supabase/supabase-js';
import { getSupabase } from '../lib/supabase';
import { extractErrorMessage, isNetworkError } from '../sync/transport';
import {
  mapHouseholdMemberRow,
  type HouseholdMember,
  type HouseholdMemberRow,
} from './household';

export type MemberResult<T = object> =
  | ({ ok: true } & T)
  | { ok: false; message: string };

export type MemberSupabaseClient = Pick<SupabaseClient, 'functions' | 'from'>;

type ManageMembersRequestBody =
  | {
      action: 'create_member';
      householdId: string;
      email: string;
      displayName: string;
      password: string;
    }
  | {
      action: 'reset_password';
      householdId: string;
      userId: string;
      password: string;
    }
  | {
      action: 'remove_member';
      householdId: string;
      userId: string;
    };

const MIN_PASSWORD_LENGTH = 8;
const GENERIC_ERROR_MESSAGE = 'Gagal menyimpan. Coba lagi beberapa saat lagi.';
const OFFLINE_ERROR_MESSAGE = 'Belum tersambung ke internet.';
const REMOVE_OFFLINE_ERROR_MESSAGE = 'Menghapus anggota butuh internet.';
const FUNCTION_NOT_FOUND_MESSAGE =
  'Fitur kelola anggota belum dipasang di Supabase. Lihat panduan penyiapan.';
const WEAK_PASSWORD_MESSAGE = 'Kata sandi minimal 8 karakter.';

const MEMBER_ERROR_MESSAGES: Record<string, string> = {
  NOT_ADMIN: 'Hanya admin rumah tangga yang bisa mengelola anggota.',
  EMAIL_TAKEN: 'Email ini sudah dipakai akun lain. Pakai email lain.',
  WEAK_PASSWORD: WEAK_PASSWORD_MESSAGE,
  NOT_IN_HOUSEHOLD: 'Orang ini bukan anggota rumah tangga Anda.',
  CANNOT_REMOVE_SELF: 'Kamu tidak bisa menghapus akunmu sendiri.',
  LAST_ADMIN: 'Rumah tangga harus punya setidaknya satu admin.',
  UNAUTHENTICATED: 'Sesi Anda berakhir. Silakan masuk lagi.',
  BAD_REQUEST: 'Data belum lengkap. Periksa nama, email, dan kata sandi.',
  INTERNAL: GENERIC_ERROR_MESSAGE,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mapMemberErrorCode(code: string): string {
  return MEMBER_ERROR_MESSAGES[code] ?? GENERIC_ERROR_MESSAGE;
}

async function mapInvokeError(
  error: unknown,
  offlineMessage = OFFLINE_ERROR_MESSAGE,
): Promise<string> {
  if (error instanceof FunctionsHttpError) {
    const context = error.context as
      | { status?: unknown; json?: () => Promise<unknown> }
      | undefined;

    // Check 404 before reading the body because an undeployed function returns a gateway response, not our JSON contract.
    if (context?.status === 404) {
      return FUNCTION_NOT_FOUND_MESSAGE;
    }

    if (typeof context?.json === 'function') {
      try {
        const payload = await context.json();
        if (isPlainObject(payload) && typeof payload.code === 'string') {
          return mapMemberErrorCode(payload.code);
        }
      } catch {
        // Non-JSON responses (e.g. proxy HTML errors) fall back to the generic message.
      }
    }

    return GENERIC_ERROR_MESSAGE;
  }

  if (error instanceof FunctionsFetchError) {
    return offlineMessage;
  }

  if (error instanceof FunctionsRelayError) {
    return GENERIC_ERROR_MESSAGE;
  }

  if (isNetworkError(error, extractErrorMessage(error))) {
    return offlineMessage;
  }

  return GENERIC_ERROR_MESSAGE;
}

async function invokeManageMembers(
  client: MemberSupabaseClient,
  body: ManageMembersRequestBody,
  offlineMessage = OFFLINE_ERROR_MESSAGE,
): Promise<
  { ok: true; data: Record<string, unknown> } | { ok: false; message: string }
> {
  try {
    const { data, error } = await client.functions.invoke('manage-members', {
      body,
    });

    if (error) {
      return {
        ok: false,
        message: await mapInvokeError(error, offlineMessage),
      };
    }

    if (!isPlainObject(data)) {
      return { ok: false, message: GENERIC_ERROR_MESSAGE };
    }

    if (data.ok === false) {
      const message =
        typeof data.code === 'string'
          ? mapMemberErrorCode(data.code)
          : GENERIC_ERROR_MESSAGE;
      return { ok: false, message };
    }

    if (data.ok !== true) {
      return { ok: false, message: GENERIC_ERROR_MESSAGE };
    }

    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      message: await mapInvokeError(err, offlineMessage),
    };
  }
}

export async function createMember(
  householdId: string,
  email: string,
  displayName: string,
  password: string,
  client: MemberSupabaseClient = getSupabase(),
): Promise<MemberResult<{ userId: string }>> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, message: WEAK_PASSWORD_MESSAGE };
  }

  const res = await invokeManageMembers(client, {
    action: 'create_member',
    householdId,
    email: email.trim(),
    displayName: displayName.trim(),
    password,
  });

  if (!res.ok) {
    return res;
  }

  if (typeof res.data.userId !== 'string' || res.data.userId.length === 0) {
    return { ok: false, message: GENERIC_ERROR_MESSAGE };
  }

  return { ok: true, userId: res.data.userId };
}

export async function resetMemberPassword(
  householdId: string,
  userId: string,
  password: string,
  client: MemberSupabaseClient = getSupabase(),
): Promise<MemberResult> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, message: WEAK_PASSWORD_MESSAGE };
  }

  const res = await invokeManageMembers(client, {
    action: 'reset_password',
    householdId,
    userId,
    password,
  });

  if (!res.ok) {
    return res;
  }

  return { ok: true };
}

export async function removeMember(
  householdId: string,
  userId: string,
  client: MemberSupabaseClient = getSupabase(),
): Promise<MemberResult> {
  const res = await invokeManageMembers(
    client,
    {
      action: 'remove_member',
      householdId,
      userId,
    },
    REMOVE_OFFLINE_ERROR_MESSAGE,
  );

  if (!res.ok) {
    return res;
  }

  return { ok: true };
}

export async function listMembers(
  householdId: string,
  client: MemberSupabaseClient = getSupabase(),
): Promise<HouseholdMember[]> {
  const { data, error } = await client
    .from('household_members')
    .select(
      'user_id, display_name, role, income_kind, monthly_allowance, expected_income, removed_at',
    )
    .eq('household_id', householdId);

  if (error) {
    throw new Error(error.message);
  }

  const rows = Array.isArray(data) ? (data as HouseholdMemberRow[]) : [];
  return rows.map(mapHouseholdMemberRow);
}
