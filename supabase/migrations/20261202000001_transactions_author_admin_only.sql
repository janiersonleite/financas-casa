-- Autor do lançamento (inserted_by_email): só ADMIN/dono da carteira pode alterar. NÃO APLICADA: revisar antes.
--
-- O QUE FAZ
--   Trigger BEFORE UPDATE em public.transactions: se inserted_by_email mudar, exige is_financa_admin(financa_id) e que o
--   novo autor seja membro (financa_members.email) ou o dono da carteira. Lançamento de carteira individual (sem financa_id)
--   não pode ter o autor trocado. Chamadas sem auth.uid() (SQL Editor / service_role) passam, como as demais travas.
--   A tela já escondia o seletor de autor de quem não é admin; agora o banco também barra (membro comum não troca o
--   autor nem do próprio lançamento).
-- O QUE PODE QUEBRAR: nada de uso normal: INSERT não é afetado; UPDATE sem mudar inserted_by_email não é afetado.
-- COMO REVERTER: docs/qa/rollback-author-admin-only.sql
create or replace function public.transactions_guard_author() returns trigger
language plpgsql security definer set search_path = public as $$
begin
    if new.inserted_by_email is distinct from old.inserted_by_email and auth.uid() is not null then
        if new.financa_id is null or not public.is_financa_admin(new.financa_id) then
            raise exception 'Só o administrador da carteira pode alterar o autor do lançamento' using errcode = '42501';
        end if;
        if new.inserted_by_email is not null and not (
               exists (select 1 from public.financa_members m
                       where m.financa_id = new.financa_id and lower(m.email) = lower(new.inserted_by_email))
            or exists (select 1 from public.financas f join auth.users u on u.id = f.owner_id
                       where f.id = new.financa_id and lower(u.email) = lower(new.inserted_by_email))
        ) then
            raise exception 'O novo autor precisa ser membro da carteira' using errcode = '23514';
        end if;
    end if;
    return new;
end $$;
revoke all on function public.transactions_guard_author() from public, anon, authenticated;

drop trigger if exists transactions_guard_author_trigger on public.transactions;
create trigger transactions_guard_author_trigger
    before update of inserted_by_email on public.transactions
    for each row execute function public.transactions_guard_author();
