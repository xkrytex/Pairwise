-- Restrict SECURITY DEFINER helper and trigger functions from unintended RPC execution.
revoke execute on function public.is_member(uuid) from public, anon;
revoke execute on function public.is_admin(uuid) from public, anon;
revoke execute on function public.audit_after_write() from public, anon, authenticated;

-- Allow member management audit events while preserving all existing constraint values.
alter table public.audit_log
  drop constraint audit_log_action_check,
  add constraint audit_log_action_check
    check (action in ('insert', 'update', 'rejected', 'member_added', 'password_reset'));
