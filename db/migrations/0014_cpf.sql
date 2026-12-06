-- Clientes pessoa física: o campo "cnpj" passa a aceitar também CPF (11 dígitos, só números).
do $$
declare c text;
begin
  for c in select conname from pg_constraint where conrelid = 'clients'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%cnpj%' loop
    execute format('alter table clients drop constraint %I', c);
  end loop;
  alter table clients add constraint clients_cnpj_check check (cnpj ~ '^([0-9]{11}|[0-9]{14})$');
end $$;

create or replace function is_valid_cnpj(p text) returns boolean language plpgsql immutable as $$
declare c text := regexp_replace(coalesce(p,''), '\D', '', 'g'); w1 int[] := '{5,4,3,2,9,8,7,6,5,4,3,2}'; w2 int[] := '{6,5,4,3,2,9,8,7,6,5,4,3,2}';
        s int; r int; d1 int; d2 int; i int;
begin
  if length(c) = 11 then  -- CPF
    if c ~ '^(\d)\1{10}$' then return false; end if;
    s := 0; for i in 1..9 loop s := s + substr(c,i,1)::int * (11 - i); end loop;
    d1 := case when (s * 10) % 11 >= 10 then 0 else (s * 10) % 11 end;
    s := 0; for i in 1..10 loop s := s + substr(c,i,1)::int * (12 - i); end loop;
    d2 := case when (s * 10) % 11 >= 10 then 0 else (s * 10) % 11 end;
    return d1 = substr(c,10,1)::int and d2 = substr(c,11,1)::int;
  end if;
  if length(c) <> 14 or c ~ '^(\d)\1{13}$' then return false; end if;
  s := 0; for i in 1..12 loop s := s + substr(c,i,1)::int * w1[i]; end loop;
  r := s % 11; d1 := case when r < 2 then 0 else 11 - r end;
  s := 0; for i in 1..13 loop s := s + substr(c,i,1)::int * w2[i]; end loop;
  r := s % 11; d2 := case when r < 2 then 0 else 11 - r end;
  return d1 = substr(c,13,1)::int and d2 = substr(c,14,1)::int;
end $$;
