import { withSupabase } from '@supabase/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  handleManageMembers,
  type AuditEntry,
  type ManageMembersDeps,
} from './logic.ts';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type SupabaseServerContext = {
  supabase: SupabaseClient;
  supabaseAdmin?: SupabaseClient;
  userClaims?: { id?: string } | null;
  jwtClaims?: { sub?: string } | null;
  user?: { id?: string } | null;
  claims?: { sub?: string } | null;
};

type AuthAdminError = {
  code?: string;
  status?: number;
  message?: string;
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
    },
  });
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function resolveAdminKeyFromEnv(): string | null {
  const rawSecretKeys = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (rawSecretKeys) {
    try {
      const parsed = JSON.parse(rawSecretKeys) as Record<string, unknown>;
      if (typeof parsed.default === 'string' && parsed.default.length > 0) {
        return parsed.default;
      }
    } catch {
      // Fall back to SUPABASE_SERVICE_ROLE_KEY if SUPABASE_SECRET_KEYS is not JSON.
    }
  }

  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  return serviceRoleKey && serviceRoleKey.length > 0 ? serviceRoleKey : null;
}

function getAdminClient(ctx: SupabaseServerContext): SupabaseClient {
  try {
    if (ctx.supabaseAdmin) {
      return ctx.supabaseAdmin;
    }
  } catch {
    // ctx.supabaseAdmin may be a lazy getter that throws when default env keys are absent.
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const adminKey = resolveAdminKeyFromEnv();
  if (!supabaseUrl || !adminKey) {
    throw new Error('Missing Supabase admin credentials');
  }

  return createClient(supabaseUrl, adminKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

async function resolveCallerId(
  ctx: SupabaseServerContext,
): Promise<string | null> {
  const claimId =
    ctx.userClaims?.id ??
    ctx.user?.id ??
    ctx.jwtClaims?.sub ??
    ctx.claims?.sub;
  if (typeof claimId === 'string' && claimId.trim().length > 0) {
    return claimId;
  }

  try {
    const { data, error } = await ctx.supabase.auth.getUser();
    if (error || !data.user?.id) {
      return null;
    }
    return data.user.id;
  } catch {
    return null;
  }
}

function mapCreateUserError(
  err: AuthAdminError,
): 'EMAIL_TAKEN' | 'WEAK_PASSWORD' | 'INTERNAL' {
  const code = err.code ?? '';
  const message = err.message ?? '';

  // Check weak password before HTTP 422 because GoTrue uses 422 for both weak passwords and duplicate emails.
  if (
    code === 'weak_password' ||
    /weak.?password|password.*(short|length|character)/i.test(message)
  ) {
    return 'WEAK_PASSWORD';
  }

  if (
    code === 'email_exists' ||
    code === 'user_already_exists' ||
    err.status === 422 ||
    /already.*registered|already.*exists|email.*exists/i.test(message)
  ) {
    return 'EMAIL_TAKEN';
  }

  return 'INTERNAL';
}

function mapUpdatePasswordError(
  err: AuthAdminError,
): 'WEAK_PASSWORD' | 'INTERNAL' {
  const code = err.code ?? '';
  const message = err.message ?? '';
  if (
    code === 'weak_password' ||
    /weak.?password|password.*(short|length|character)/i.test(message)
  ) {
    return 'WEAK_PASSWORD';
  }
  return 'INTERNAL';
}

function createDeps(
  callerId: string,
  userClient: SupabaseClient,
  adminClient: SupabaseClient,
): ManageMembersDeps {
  return {
    callerId,
    async isAdmin(householdId: string): Promise<boolean> {
      const { data, error } = await userClient.rpc('is_admin', {
        h: householdId,
      });
      if (error) {
        throw new Error(error.message);
      }
      return data === true;
    },
    async isMember(householdId: string, userId: string): Promise<boolean> {
      const { data, error } = await userClient
        .from('household_members')
        .select('user_id')
        .eq('household_id', householdId)
        .eq('user_id', userId)
        .is('removed_at', null)
        .maybeSingle();
      if (error) {
        throw new Error(error.message);
      }
      return data !== null;
    },
    async createAuthUser(email: string, password: string) {
      const { data, error } = await adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });
      if (error) {
        return { error: mapCreateUserError(error as AuthAdminError) };
      }
      if (!data.user?.id) {
        return { error: 'INTERNAL' as const };
      }
      return { userId: data.user.id };
    },
    async deleteAuthUser(userId: string): Promise<void> {
      const { error } = await adminClient.auth.admin.deleteUser(userId);
      if (error) {
        throw new Error(error.message);
      }
    },
    async addMember(
      householdId: string,
      email: string,
      displayName: string,
    ): Promise<{ ok: true } | { ok: false }> {
      const { error } = await userClient.rpc('add_member', {
        p_household_id: householdId,
        p_email: email,
        p_display_name: displayName,
      });
      if (error) {
        return { ok: false };
      }
      return { ok: true };
    },
    async updatePassword(userId: string, password: string) {
      const { error } = await adminClient.auth.admin.updateUserById(userId, {
        password,
      });
      if (error) {
        return { error: mapUpdatePasswordError(error as AuthAdminError) };
      }
      return { ok: true as const };
    },
    async removeMember(householdId: string, userId: string) {
      const { error } = await adminClient.rpc('remove_member', {
        p_household_id: householdId,
        p_user_id: userId,
      });
      if (error) {
        const msg = error.message ?? '';
        if (msg.includes('NOT_IN_HOUSEHOLD')) {
          return { error: 'NOT_IN_HOUSEHOLD' as const };
        }
        if (msg.includes('LAST_ADMIN')) {
          return { error: 'LAST_ADMIN' as const };
        }
        return { error: 'INTERNAL' as const };
      }
      return { ok: true as const };
    },
    async banAuthUser(userId: string): Promise<void> {
      const { error } = await adminClient.auth.admin.updateUserById(userId, {
        ban_duration: '876000h',
      });
      if (error) {
        throw new Error(error.message);
      }
    },
    async writeAudit(entry: AuditEntry): Promise<void> {
      const { error } = await adminClient.from('audit_log').insert({
        household_id: entry.householdId,
        table_name: 'household_members',
        row_id: entry.userId,
        action: entry.action,
        old_data: null,
        new_data:
          entry.action === 'member_added'
            ? { display_name: entry.displayName ?? '' }
            : null,
        changed_by: callerId,
      });
      if (error) {
        throw new Error(error.message);
      }
    },
  };
}

const authedFetch = withSupabase(
  { auth: 'user', cors: 'disabled' },
  async (req: Request, rawCtx: unknown) => {
    if (req.method !== 'POST') {
      return jsonResponse(405, { ok: false, code: 'BAD_REQUEST' });
    }

    const ctx = rawCtx as SupabaseServerContext;
    const callerId = await resolveCallerId(ctx);
    if (!callerId) {
      return jsonResponse(401, { ok: false, code: 'UNAUTHENTICATED' });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return jsonResponse(400, { ok: false, code: 'BAD_REQUEST' });
    }

    let adminClient: SupabaseClient;
    try {
      adminClient = getAdminClient(ctx);
    } catch {
      console.error('Failed to initialize Supabase admin client');
      return jsonResponse(500, { ok: false, code: 'INTERNAL' });
    }

    const deps = createDeps(callerId, ctx.supabase, adminClient);
    const result = await handleManageMembers(body, deps);
    return jsonResponse(result.status, result.body);
  },
);

async function handleRequest(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: CORS_HEADERS,
    });
  }

  try {
    const response = await authedFetch(req);
    if (response.status === 401) {
      return jsonResponse(401, { ok: false, code: 'UNAUTHENTICATED' });
    }
    return withCors(response);
  } catch {
    console.error('Unhandled error in manage-members edge function');
    return jsonResponse(500, { ok: false, code: 'INTERNAL' });
  }
}

Deno.serve(handleRequest);
