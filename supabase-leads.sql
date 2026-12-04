-- =====================================================================
-- VisualLoc CRM — complemento para o módulo de Leads
-- Rode UMA vez em: Supabase > SQL Editor > New query (não apaga dados).
-- Os leads ficam na mesma tabela "docs" (coleção 'leads'), com as mesmas
-- regras de segurança do supabase.sql: só e-mails autorizados leem e gravam.
-- =====================================================================

-- Acelera a busca de "mesmo celular nos últimos minutos" feita pela função captar-lead
create index if not exists docs_leads_telkey
  on public.docs ((data ->> 'telKey'))
  where col = 'leads';

-- Acelera a lista de leads por data
create index if not exists docs_leads_criado
  on public.docs ((data ->> 'criadoEm'))
  where col = 'leads';
