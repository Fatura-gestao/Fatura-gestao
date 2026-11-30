-- 0004 — regras confirmadas pelo usuário.
--  • Coleta no dia 02, trazendo o MÊS ANTERIOR inteiro (02/12/2026 → 01/11 a 30/11/2026)
--      ⇒ competência = mês anterior à execução ⇒ send_month_offset = +1, janela = dia 2..2
--  • O download traz um ZIP de XMLs e também o relatório em PDF.
alter table client_settings alter column send_month_offset set default 1;
alter table client_settings alter column send_day_end set default 2;
alter table client_settings add column attach_report_pdf boolean not null default true;  -- anexar o PDF ao e-mail da contabilidade

alter table xml_files add column file_kind text not null default 'XML' check (file_kind in ('XML','REPORT_PDF'));

-- https obrigatório, exceto localhost (desenvolvimento/testes com a réplica local do site)
alter table clients drop constraint clients_system_url_check;
alter table clients add constraint clients_system_url_check
  check (system_url ~ '^https://' or system_url ~ '^http://(localhost|127\.0\.0\.1)(:[0-9]+)?(/|$)');
