-- =====================================================================
-- VisualLoc CRM — banco de dados no Supabase
-- Rode este arquivo inteiro UMA vez em: Supabase > SQL Editor > New query
-- (pode rodar de novo sem problema: ele não apaga dados)
-- Versão 2: acesso por lista de e-mails autorizados, gerenciada pelo master
-- =====================================================================

-- 1) Tabela única onde ficam todos os registros do CRM
--    (clientes, pedidos, agenda, tarefas, estoque, fotos, equipe, configurações)
create table if not exists public.docs (
  col        text        not null,               -- coleção: clientes, pedidos, agenda…
  id         text        not null,               -- id do registro
  data       jsonb       not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (col, id)
);
alter table public.docs replica identity full;

-- 2) Master do CRM (quem gerencia os e-mails autorizados). Preenchido no passo final do LEIA-ME.
create table if not exists public.donos (
  user_id uuid primary key references auth.users (id) on delete cascade
);

-- acesso pela API (as regras de segurança abaixo decidem o que cada um vê)
grant select, insert, update, delete on public.docs to authenticated;
revoke all on public.docs  from anon;
revoke all on public.donos from anon, authenticated;

alter table public.docs  enable row level security;
alter table public.donos enable row level security;   -- sem políticas: ninguém lê/escreve direto

-- 3) Quem é quem
create or replace function public.e_dono() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.donos where user_id = auth.uid());
$$;

-- E-mail da conta logada, só se já foi confirmado (Google ou link de confirmação)
create or replace function public.meu_email() returns text
language sql stable security definer set search_path = public as $$
  select lower(u.email) from auth.users u
  where u.id = auth.uid() and u.email_confirmed_at is not null;
$$;

-- Membro = master ou e-mail confirmado que está na lista de acessos
create or replace function public.e_membro() returns boolean
language sql stable security definer set search_path = public as $$
  select public.e_dono() or exists (
    select 1 from public.docs d where d.col = 'acessos' and d.id = public.meu_email()
  );
$$;

-- Regra de escrita: membros gravam os dados do dia a dia;
-- configurações, lista de e-mails e perfis só o master; cada pessoa edita o próprio cadastro.
create or replace function public.pode_gravar(c text, i text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.e_membro() and (
    c not in ('config', 'convites', 'membros', 'acessos', 'desligados')
    or public.e_dono()
    or (c = 'membros' and i = auth.uid()::text)
  );
$$;

-- Técnico = autorizado sem um dos outros perfis (mesma regra do sincronizar_acesso)
create or replace function public.e_tecnico() returns boolean
language sql stable security definer set search_path = public as $$
  select not public.e_dono() and exists (
    select 1 from public.docs d where d.col = 'acessos' and d.id = public.meu_email()
       and coalesce(d.data ->> 'papel', '') not in ('admin', 'gerente', 'vendedor', 'financeiro'));
$$;
revoke all on function public.e_tecnico() from public, anon;
grant execute on function public.e_tecnico() to authenticated;

-- 4) Políticas de segurança (RLS)
drop policy if exists "membros leem"     on public.docs;
drop policy if exists "membros inserem"  on public.docs;
drop policy if exists "membros alteram"  on public.docs;
drop policy if exists "membros apagam"   on public.docs;

create policy "membros leem"    on public.docs for select to authenticated using (public.e_membro() and (col not in ('acessos', 'desligados') or public.e_dono())
  -- o lead que nasce do WhatsApp traz o texto da conversa: técnico não vê
  and not (col = 'leads' and data ->> 'origemDado' = 'whatsapp' and public.e_tecnico()));
create policy "membros inserem" on public.docs for insert to authenticated with check (public.pode_gravar(col, id));
create policy "membros alteram" on public.docs for update to authenticated using (public.pode_gravar(col, id)) with check (public.pode_gravar(col, id));
create policy "membros apagam"  on public.docs for delete to authenticated using (public.pode_gravar(col, id));

-- 5) Funções chamadas pelo app
create or replace function public.meu_acesso() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('dono', public.e_dono(), 'membro', public.e_membro());
$$;

-- Chamado a cada login: confere a lista e aplica o perfil definido pelo master
create or replace function public.sincronizar_acesso() returns json
language plpgsql volatile security definer set search_path = public as $$
declare
  uid   text := auth.uid()::text;
  em    text := public.meu_email();
  a     jsonb;
  papel text;
  hoje  text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD');
begin
  if uid is null then return json_build_object('dono', false, 'membro', false); end if;
  if public.e_dono() then
    insert into public.docs (col, id, data)
    values ('membros', uid, jsonb_build_object('desde', hoje, 'email', coalesce(em, '')))
    on conflict (col, id) do nothing;
    return json_build_object('dono', true, 'membro', true, 'email', em);
  end if;

  select d.data into a from public.docs d where d.col = 'acessos' and d.id = em;
  if a is null then return json_build_object('dono', false, 'membro', false, 'email', em); end if;

  papel := case when a ->> 'papel' in ('admin', 'gerente', 'vendedor', 'financeiro', 'tecnico') then a ->> 'papel' else 'tecnico' end;

  insert into public.docs (col, id, data)
  values ('config', 'papeis', jsonb_build_object('papeis', jsonb_build_object(uid, papel)))
  on conflict (col, id) do update
    set data = jsonb_set(public.docs.data, '{papeis}',
                 coalesce(public.docs.data -> 'papeis', '{}'::jsonb) || jsonb_build_object(uid, papel)),
        updated_at = now();

  insert into public.docs (col, id, data)
  values ('membros', uid, jsonb_build_object('desde', hoje, 'nome', coalesce(a ->> 'nome', ''), 'email', em))
  on conflict (col, id) do update
    set data = (public.docs.data - 'aguardando') || jsonb_build_object('email', em)  -- entrou: deixa de estar pendente
               || case when coalesce(public.docs.data ->> 'nome', '') = ''
                       then jsonb_build_object('nome', coalesce(a ->> 'nome', '')) else '{}'::jsonb end,
        updated_at = now();

  return json_build_object('dono', false, 'membro', true, 'email', em, 'papel', papel);
end $$;

-- Quando o master muda o perfil ou remove um e-mail, vale na hora
create or replace function public.acessos_aplicar() returns trigger
language plpgsql security definer set search_path = public as $$
declare em text; uid text; p text;
begin
  if tg_op = 'DELETE' then
    if old.col <> 'acessos' then return null; end if;
    em := old.id;
    -- quem sai vai para a lista de Desligados (uma linha por saída, mesmo com e-mail repetido)
    insert into public.docs (col, id, data) values ('desligados', gen_random_uuid()::text,
      (old.data - 'login') || jsonb_build_object('email', em,
        'desligadoEm', to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI'),
        'por', coalesce((select m.data ->> 'nome' from public.docs m where m.col = 'membros' and m.id = auth.uid()::text), '')));
  else
    if new.col <> 'acessos' then return null; end if;
    em := new.id;
  end if;
  select u.id::text into uid from auth.users u
   where lower(u.email) = em and u.email_confirmed_at is not null limit 1;
  if uid is null then return null; end if;
  if tg_op = 'DELETE' then
    update public.docs set data = jsonb_set(data, '{papeis}', coalesce(data -> 'papeis', '{}'::jsonb) - uid), updated_at = now()
     where col = 'config' and id = 'papeis';
  else
    p := case when new.data ->> 'papel' in ('admin', 'gerente', 'vendedor', 'financeiro', 'tecnico') then new.data ->> 'papel' else 'tecnico' end;
    insert into public.docs (col, id, data)
    values ('config', 'papeis', jsonb_build_object('papeis', jsonb_build_object(uid, p)))
    on conflict (col, id) do update
      set data = jsonb_set(public.docs.data, '{papeis}',
                   coalesce(public.docs.data -> 'papeis', '{}'::jsonb) || jsonb_build_object(uid, p)),
          updated_at = now();
  end if;
  return null;
end $$;

drop trigger if exists acessos_aplicar on public.docs;
create trigger acessos_aplicar after insert or update or delete on public.docs
  for each row execute function public.acessos_aplicar();

-- Sistema antigo de convites por link (substituído pela lista de e-mails)
drop function if exists public.aceitar_convite(text, text);
drop function if exists public.ver_convite(text);

revoke all on function public.sincronizar_acesso() from public, anon;
revoke all on function public.meu_acesso()         from public, anon;
revoke all on function public.acessos_aplicar()    from public, anon, authenticated;
grant execute on function public.sincronizar_acesso() to authenticated;
grant execute on function public.meu_acesso()         to authenticated;

-- Usada só pela função "criar-acesso" (chave de serviço): diz se um e-mail com conta
-- pode ser liberado para um novo login. casa_membros é do Gestão CASA (mesmo login).
create or replace function public.acesso_conta_por_email(p_email text) returns json
language plpgsql stable security definer set search_path = public as $$
declare u uuid; casa boolean := false;
begin
  select id into u from auth.users where lower(email) = lower(p_email) limit 1;
  if u is null then return null; end if;
  if to_regclass('public.casa_membros') is not null then
    execute 'select exists (select 1 from public.casa_membros where lower(email) = lower($1))' into casa using p_email;
  end if;
  return json_build_object('id', u, 'casa', casa,
    'dono', exists (select 1 from public.donos where user_id = u),
    'autorizado', exists (select 1 from public.docs where col = 'acessos' and id = lower(p_email)));
end $$;
revoke all on function public.acesso_conta_por_email(text) from public, anon, authenticated;
grant execute on function public.acesso_conta_por_email(text) to service_role;

-- 6) Atualização em tempo real (mudanças aparecem na hora para toda a equipe)
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'docs') then
    alter publication supabase_realtime add table public.docs;
  end if;
end $$;

-- =====================================================================
-- PASSO FINAL (depois de criar SUA conta no site e confirmar o e-mail):
-- isto torna você o MASTER, que gerencia os e-mails autorizados.
-- troque o e-mail abaixo pelo seu, selecione só estas linhas e rode.
--
-- insert into public.donos (user_id)
-- select id from auth.users where email = 'seu-email@exemplo.com'
-- on conflict do nothing;
-- =====================================================================
