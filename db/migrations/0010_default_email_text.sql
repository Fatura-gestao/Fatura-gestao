-- 0010 — Mensagem padrão do e-mail (assunto e corpo). Variáveis: {{cliente}}, {{mes_ano}} ("Outubro de 2026"), {{mes}}, {{ano}},
-- {{competencia}} ("10/2026"), {{cnpj}}, {{quantidade}}, {{parte}}.

alter table client_settings alter column email_subject_template set default 'Documentos XML – {{cliente}} – {{mes_ano}}';
alter table client_settings alter column email_body_template set default E'Olá,\n\nSegue em anexo os arquivos XML referentes ao mês de {{mes_ano}}, conforme solicitado.\n\nFico à disposição para qualquer dúvida.\nCaso necessário chamar no WhatsApp 349944-0057\n\nAtenciosamente';

-- Clientes que ainda usam o texto antigo (nunca personalizado) passam para o novo.
update client_settings
   set email_subject_template = 'Documentos XML – {{cliente}} – {{mes_ano}}',
       email_body_template = E'Olá,\n\nSegue em anexo os arquivos XML referentes ao mês de {{mes_ano}}, conforme solicitado.\n\nFico à disposição para qualquer dúvida.\nCaso necessário chamar no WhatsApp 349944-0057\n\nAtenciosamente'
 where email_subject_template = 'XMLs - {{cliente}} - Competência {{competencia}}'
   and email_body_template = E'Segue em anexo os XMLs de {{cliente}} referentes à competência {{competencia}}.\n\nArquivos: {{quantidade}}.';
