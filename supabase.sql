-- =====================================================================
-- VisualLoc CRM — banco de dados no Supabase
-- Rode este arquivo inteiro UMA vez em: Supabase > SQL Editor > New query
-- (pode rodar de novo sem problema: ele não apaga dados)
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

-- 2) Donos do CRM (administradores principais). Preenchido no passo final do LEIA-ME.
create table if not exists public.donos (
  user_id uuid primary key references auth.users (id) on delete cascade
);

alter table public.docs  enable row level security;
alter table public.donos enable row level security;   -- sem políticas: ninguém lê/escreve direto

-- 3) Quem é quem
create or replace function public.e_dono() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.donos where user_id = auth.uid());
$$;

create or replace function public.e_membro() returns boolean
language sql stable security definer set search_path = public as $$
  select public.e_dono() or coalesce((
    select (d.data -> 'papeis') ? auth.uid()::text
    from public.docs d where d.col = 'config' and d.id = 'papeis'
  ), false);
$$;

-- Regra de escrita: membros gravam os dados do dia a dia;
-- configurações, convites e perfis só o dono; cada pessoa edita o próprio cadastro.
create or replace function public.pode_gravar(c text, i text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.e_membro() and (
    c not in ('config', 'convites', 'membros')
    or public.e_dono()
    or (c = 'membros' and i = auth.uid()::text)
  );
$$;

-- 4) Políticas de segurança (RLS)
drop policy if exists "membros leem"     on public.docs;
drop policy if exists "membros inserem"  on public.docs;
drop policy if exists "membros alteram"  on public.docs;
drop policy if exists "membros apagam"   on public.docs;

create policy "membros leem"    on public.docs for select to authenticated using (public.e_membro());
create policy "membros inserem" on public.docs for insert to authenticated with check (public.pode_gravar(col, id));
create policy "membros alteram" on public.docs for update to authenticated using (public.pode_gravar(col, id)) with check (public.pode_gravar(col, id));
create policy "membros apagam"  on public.docs for delete to authenticated using (public.pode_gravar(col, id));

-- 5) Funções chamadas pelo app
create or replace function public.meu_acesso() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('dono', public.e_dono(), 'membro', public.e_membro());
$$;

-- Mostra o convite (nome e perfil) para quem abriu o link, antes de virar membro
create or replace function public.ver_convite(token text) returns json
language plpgsql stable security definer set search_path = public as $$
declare c jsonb;
begin
  select d.data into c from public.docs d where d.col = 'convites' and d.id = token;
  if c is null then return null; end if;
  return json_build_object(
    'nome',  c ->> 'nome',
    'papel', c ->> 'papel',
    'usado', coalesce(c ->> 'usadoPor', '') not in ('', coalesce(auth.uid()::text, ''))
  );
end $$;

-- Aceita o convite: libera o acesso com o perfil definido pelo dono
create or replace function public.aceitar_convite(token text, nome text) returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  c     jsonb;
  uid   text := auth.uid()::text;
  papel text;
  agora text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI');
begin
  if uid is null then raise exception 'Faça login antes de aceitar o convite.'; end if;
  nome := left(btrim(coalesce(nome, '')), 80);
  if nome = '' then raise exception 'Informe seu nome.'; end if;

  select d.data into c from public.docs d where d.col = 'convites' and d.id = token for update;
  if c is null then raise exception 'Convite não encontrado ou cancelado.'; end if;
  if coalesce(c ->> 'usadoPor', '') not in ('', uid) then raise exception 'Este convite já foi usado por outra pessoa.'; end if;

  papel := c ->> 'papel';
  if papel is null or papel not in ('admin', 'vendedor', 'tecnico') then papel := 'tecnico'; end if;

  update public.docs
     set data = c || jsonb_build_object('usadoPor', uid, 'usadoEm', agora), updated_at = now()
   where col = 'convites' and id = token;

  insert into public.docs (col, id, data)
  values ('config', 'papeis', jsonb_build_object('papeis', jsonb_build_object(uid, papel)))
  on conflict (col, id) do update
    set data = jsonb_set(public.docs.data, '{papeis}',
                 coalesce(public.docs.data -> 'papeis', '{}'::jsonb) || jsonb_build_object(uid, papel)),
        updated_at = now();

  insert into public.docs (col, id, data)
  values ('membros', uid, jsonb_build_object(
            'desde',   left(agora, 10),
            'nome',    nome,
            'convite', token,
            'email',   coalesce(auth.jwt() ->> 'email', '')))
  on conflict (col, id) do update
    set data = public.docs.data || jsonb_build_object('nome', nome, 'convite', token),
        updated_at = now();

  return papel;
end $$;

revoke all on function public.aceitar_convite(text, text) from public, anon;
revoke all on function public.ver_convite(text)            from public, anon;
revoke all on function public.meu_acesso()                 from public, anon;
grant execute on function public.aceitar_convite(text, text) to authenticated;
grant execute on function public.ver_convite(text)            to authenticated;
grant execute on function public.meu_acesso()                 to authenticated;

-- 6) Atualização em tempo real (mudanças aparecem na hora para toda a equipe)
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'docs') then
    alter publication supabase_realtime add table public.docs;
  end if;
end $$;

-- =====================================================================
-- PASSO FINAL (depois de criar SUA conta no site):
-- troque o e-mail abaixo pelo seu, selecione só estas linhas e rode.
--
-- insert into public.donos (user_id)
-- select id from auth.users where email = 'seu-email@exemplo.com'
-- on conflict do nothing;
-- =====================================================================
