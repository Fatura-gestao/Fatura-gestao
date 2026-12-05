-- 0012 — Mensagem padrão com negrito (**texto**) e telefone no formato (DD) 9XXXX-XXXX.
alter table client_settings alter column email_body_template set default E'Olá,\n\nSegue em anexo os arquivos **XML** referentes ao mês de **{{mes_ano}}**, conforme solicitado.\n\nFico à disposição para qualquer dúvida.\nCaso necessário chamar no WhatsApp **(34) 99944-0057**\n\nAtenciosamente';

-- Clientes que ainda usam o texto padrão anterior (nunca personalizado) passam para o novo.
update client_settings
   set email_body_template = E'Olá,\n\nSegue em anexo os arquivos **XML** referentes ao mês de **{{mes_ano}}**, conforme solicitado.\n\nFico à disposição para qualquer dúvida.\nCaso necessário chamar no WhatsApp **(34) 99944-0057**\n\nAtenciosamente'
 where email_body_template = E'Olá,\n\nSegue em anexo os arquivos XML referentes ao mês de {{mes_ano}}, conforme solicitado.\n\nFico à disposição para qualquer dúvida.\nCaso necessário chamar no WhatsApp 349944-0057\n\nAtenciosamente';
