-- Trigger-only SECURITY DEFINER helpers must not be callable through PostgREST RPC.
-- Trigger invocations continue to work; only direct API-role EXECUTE is revoked.-- Trigger-only SECURITY DEFINER helpers are not RPC endpoints. Trigger execution
-- continues to work after revoking direct EXECUTE from API roles.
revoke all on function public.enforce_immutable_user_id() from public, anon, authenticated;
revoke all on function public.protect_profile_privileged_fields() from public, anon, authenticated;
revoke all on function public.protect_shared_link_columns() from public, anon, authenticated;
revoke all on function public.sync_profile_email_from_auth_user() from public, anon, authenticated;
revoke all on function public.sync_profile_legacy_billing_fields() from public, anon, authenticated;