-- "Buscar dados do contador" em lote: um TEST_ACCESS por cliente ativo com credenciais (o teste de acesso também lê o e-mail do contador).
create or replace function panel_request_test_all() returns int language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin(); n int;
begin
  with ins as (
    insert into jobs (client_id, type, max_attempts)
    select c.id, 'TEST_ACCESS', 1 from clients c
     where c.active and exists (select 1 from client_credentials k where k.client_id = c.id)
       and not exists (select 1 from jobs j where j.client_id = c.id and j.type = 'TEST_ACCESS' and j.status in ('PENDING','RUNNING','RETRY'))
    returning 1)
  select count(*) into n from ins;
  perform panel_audit(u, 'client.test_access_all', 'system', 'all', jsonb_build_object('count', n));
  return n;
end $$;
revoke all on function panel_request_test_all() from public, anon;
grant execute on function panel_request_test_all() to authenticated;
