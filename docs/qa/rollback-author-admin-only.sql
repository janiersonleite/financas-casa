-- Reverte supabase/migrations/20261202000001_transactions_author_admin_only.sql (autor só pelo admin).
drop trigger if exists transactions_guard_author_trigger on public.transactions;
drop function if exists public.transactions_guard_author();
