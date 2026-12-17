-- =====================================================================
-- VisualLoc CRM — Central de WhatsApp Business
-- Rode UMA vez em: Supabase > SQL Editor > New query (não apaga dados).
-- Depende de supabase.sql (funções e_dono() e meu_email()).
--
-- Regras:
--  • Só o número WhatsApp Business DA EMPRESA, pela API Cloud da Meta.
--    Nada aqui lê conta pessoal de ninguém.
--  • Quem grava são só as funções "whatsapp-webhook" e "whatsapp-enviar",
--    com a chave de serviço. Pelo site ninguém grava, altera ou apaga mensagem.
--  • Mensagem apagada (pelo cliente ou pelo atendente) NÃO some: a cópia fica
--    e ganha apagada_em / apagada_por. Edição guarda o texto anterior.
--  • O master (tabela donos) vê todas as linhas. O atendente vê só as linhas
--    liberadas para o e-mail dele em wa_permissoes.
-- =====================================================================

-- 1) Números da empresa (um registro por número conectado na Meta)
create table if not exists public.wa_linhas (
  phone_number_id  text primary key,                 -- "Phone number ID" da Meta
  waba_id          text not null,                    -- "WhatsApp Business Account ID"
  numero_exibicao  text not null default '',         -- ex.: +55 11 99999-9999
  apelido          text not null default '',         -- ex.: "Comercial", "Ana (vendas)"
  modo             text not null default 'cloud'     -- 'cloud' (só CRM) ou 'coexistencia' (app + CRM)
                   check (modo in ('cloud', 'coexistencia')),
  ativa            boolean not null default true,
  criado_em        timestamptz not null default now()
);

-- 2) Quem vê qual número (o master vê tudo sem precisar estar aqui)
create table if not exists public.wa_permissoes (
  email     text not null,                            -- e-mail autorizado do CRM (minúsculo)
  linha_id  text not null references public.wa_linhas (phone_number_id) on delete cascade,
  nivel     text not null default 've' check (nivel in ('ve', 'responde')),
  primary key (email, linha_id)
);

-- 3) Contatos (clientes do lado de fora)
create table if not exists public.wa_contatos (
  wa_id          text primary key,                    -- número do cliente, só dígitos
  nome           text not null default '',
  lead_id        text,                                -- docs(col='leads').id, quando houver
  cliente_id     text,                                -- docs(col='clientes').id, quando houver
  atualizado_em  timestamptz not null default now()
);

-- 4) Conversas (um par número da empresa + cliente)
create table if not exists public.wa_conversas (
  id               uuid primary key default gen_random_uuid(),
  linha_id         text not null references public.wa_linhas (phone_number_id),
  wa_id            text not null references public.wa_contatos (wa_id),
  atendente_email  text,                              -- responsável atual (opcional)
  ultima_msg_em    timestamptz,
  ultima_previa    text not null default '',
  nao_lidas        integer not null default 0,
  janela_ate       timestamptz,                       -- fim da janela de 24 h para responder sem modelo
  criado_em        timestamptz not null default now(),
  unique (linha_id, wa_id)
);
create index if not exists wa_conversas_ultima on public.wa_conversas (ultima_msg_em desc);

-- 5) Mensagens (cópia permanente)
create table if not exists public.wa_mensagens (
  id             uuid primary key default gen_random_uuid(),
  wamid          text not null unique,                -- id da mensagem na Meta
  conversa_id    uuid not null references public.wa_conversas (id),
  linha_id       text not null references public.wa_linhas (phone_number_id),
  direcao        text not null check (direcao in ('entrada', 'saida')),
  origem         text not null check (origem in ('cliente', 'crm', 'app', 'historico')),
  autor_email    text,                                -- quem enviou pelo CRM
  tipo           text not null,                       -- text, image, audio, document, ...
  texto          text not null default '',
  midia          jsonb,                               -- {media_id, mime, arquivo (Storage), legenda}
  contexto_wamid text,                                -- resposta a outra mensagem
  enviada_em     timestamptz not null,                -- horário da Meta
  recebida_em    timestamptz not null default now(),  -- quando chegou no CRM
  status         text,                                -- sent, delivered, read, failed
  status_em      timestamptz,
  erro           jsonb,
  apagada_em     timestamptz,                         -- preenchido quando alguém apaga
  apagada_por    text check (apagada_por in ('cliente', 'atendente')),
  editada_em     timestamptz,
  payload        jsonb not null                       -- objeto original da Meta
);
create index if not exists wa_mensagens_conversa on public.wa_mensagens (conversa_id, enviada_em);
create index if not exists wa_mensagens_apagadas on public.wa_mensagens (apagada_em) where apagada_em is not null;

-- 6) Histórico de edições (texto anterior de cada edição)
create table if not exists public.wa_edicoes (
  id              bigserial primary key,
  mensagem_id     uuid not null references public.wa_mensagens (id),
  texto_anterior  text not null,
  texto_novo      text not null,
  editada_em      timestamptz not null,
  payload         jsonb not null
);

-- 7) Tudo o que a Meta mandou, cru (nunca é alterado nem apagado)
create table if not exists public.wa_eventos (
  id           bigserial primary key,
  recebido_em  timestamptz not null default now(),
  campo        text not null,                         -- messages, smb_message_echoes, history...
  payload      jsonb not null
);

-- 8) Registro de quem abriu o quê (auditoria do master, exigência de LGPD)
create table if not exists public.wa_log (
  id           bigserial primary key,
  quando       timestamptz not null default now(),
  quem         text,
  acao         text not null,                         -- abriu_conversa, enviou, exportou...
  conversa_id  uuid
);

-- 9) Nada se apaga e o conteúdo não muda
create or replace function public.wa_bloqueia_apagar() returns trigger
language plpgsql as $$
begin
  raise exception 'Registros do WhatsApp não podem ser apagados (retenção).';
end $$;

create or replace function public.wa_conteudo_fixo() returns trigger
language plpgsql as $$
begin
  if new.wamid is distinct from old.wamid
     or new.texto is distinct from old.texto
     or new.payload is distinct from old.payload
     or new.direcao is distinct from old.direcao
     or new.enviada_em is distinct from old.enviada_em
     or (old.apagada_em is not null and new.apagada_em is distinct from old.apagada_em) then
    raise exception 'O conteúdo de uma mensagem do WhatsApp não pode ser alterado.';
  end if;
  return new;
end $$;

drop trigger if exists wa_mensagens_sem_delete on public.wa_mensagens;
create trigger wa_mensagens_sem_delete before delete on public.wa_mensagens
  for each row execute function public.wa_bloqueia_apagar();
drop trigger if exists wa_mensagens_conteudo on public.wa_mensagens;
create trigger wa_mensagens_conteudo before update on public.wa_mensagens
  for each row execute function public.wa_conteudo_fixo();
drop trigger if exists wa_eventos_sem_delete on public.wa_eventos;
create trigger wa_eventos_sem_delete before delete or update on public.wa_eventos
  for each row execute function public.wa_bloqueia_apagar();
drop trigger if exists wa_edicoes_sem_delete on public.wa_edicoes;
create trigger wa_edicoes_sem_delete before delete or update on public.wa_edicoes
  for each row execute function public.wa_bloqueia_apagar();

-- 10) Quem vê
-- Técnico não vê o WhatsApp, nem que alguém libere por engano (e_tecnico está em supabase.sql)
create or replace function public.wa_pode_ver(linha text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.e_dono() or (not public.e_tecnico() and exists (
    select 1 from public.wa_permissoes p
     where p.linha_id = linha and p.email = public.meu_email()
  ));
$$;

create or replace function public.wa_pode_responder(linha text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.e_dono() or (not public.e_tecnico() and exists (
    select 1 from public.wa_permissoes p
     where p.linha_id = linha and p.email = public.meu_email() and p.nivel = 'responde'
  ));
$$;

revoke all on function public.wa_pode_ver(text)        from public, anon;
revoke all on function public.wa_pode_responder(text)  from public, anon;
grant execute on function public.wa_pode_ver(text)       to authenticated;
grant execute on function public.wa_pode_responder(text) to authenticated;

-- 11) RLS: o site só LÊ. Gravar é só pelas funções do servidor.
alter table public.wa_linhas     enable row level security;
alter table public.wa_permissoes enable row level security;
alter table public.wa_contatos   enable row level security;
alter table public.wa_conversas  enable row level security;
alter table public.wa_mensagens  enable row level security;
alter table public.wa_edicoes    enable row level security;
alter table public.wa_eventos    enable row level security;   -- sem política: só o servidor
alter table public.wa_log        enable row level security;

revoke all on public.wa_linhas, public.wa_permissoes, public.wa_contatos, public.wa_conversas,
              public.wa_mensagens, public.wa_edicoes, public.wa_eventos, public.wa_log from anon, authenticated;
grant select on public.wa_linhas, public.wa_permissoes, public.wa_contatos, public.wa_conversas,
                public.wa_mensagens, public.wa_edicoes, public.wa_log to authenticated;

drop policy if exists wa_linhas_ler     on public.wa_linhas;
drop policy if exists wa_perm_ler       on public.wa_permissoes;
drop policy if exists wa_contatos_ler   on public.wa_contatos;
drop policy if exists wa_conversas_ler  on public.wa_conversas;
drop policy if exists wa_mensagens_ler  on public.wa_mensagens;
drop policy if exists wa_edicoes_ler    on public.wa_edicoes;
drop policy if exists wa_log_ler        on public.wa_log;

create policy wa_linhas_ler    on public.wa_linhas    for select to authenticated using (public.wa_pode_ver(phone_number_id));
create policy wa_perm_ler      on public.wa_permissoes for select to authenticated using (public.e_dono() or email = public.meu_email());
create policy wa_contatos_ler  on public.wa_contatos  for select to authenticated using (
  public.e_dono() or exists (select 1 from public.wa_conversas c where c.wa_id = wa_contatos.wa_id and public.wa_pode_ver(c.linha_id)));
create policy wa_conversas_ler on public.wa_conversas for select to authenticated using (public.wa_pode_ver(linha_id));
-- Atendente não vê as apagadas; o master vê tudo, inclusive o que foi apagado.
create policy wa_mensagens_ler on public.wa_mensagens for select to authenticated using (
  public.e_dono() or (public.wa_pode_ver(linha_id) and apagada_em is null));
create policy wa_edicoes_ler   on public.wa_edicoes   for select to authenticated using (
  public.e_dono() or exists (select 1 from public.wa_mensagens m
                              where m.id = wa_edicoes.mensagem_id and m.apagada_em is null and public.wa_pode_ver(m.linha_id)));
create policy wa_log_ler       on public.wa_log       for select to authenticated using (public.e_dono());

-- 12) Tempo real para a tela de conversas
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'wa_mensagens') then
    alter publication supabase_realtime add table public.wa_mensagens;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'wa_conversas') then
    alter publication supabase_realtime add table public.wa_conversas;
  end if;
end $$;

-- 13) Usada só pelo webhook (chave de serviço): garante número, contato e conversa
--     e atualiza a prévia. Devolve o id da conversa.
create or replace function public.wa_conversa_tocar(
  p_linha text, p_waba text, p_numero text, p_wa_id text, p_nome text,
  p_em timestamptz, p_previa text, p_entrada boolean
) returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  insert into public.wa_linhas (phone_number_id, waba_id, numero_exibicao)
  values (p_linha, coalesce(p_waba, ''), coalesce(p_numero, ''))
  on conflict (phone_number_id) do nothing;

  insert into public.wa_contatos (wa_id, nome) values (p_wa_id, coalesce(p_nome, ''))
  on conflict (wa_id) do update
    set nome = case when coalesce(excluded.nome, '') <> '' then excluded.nome else public.wa_contatos.nome end,
        atualizado_em = now();

  insert into public.wa_conversas (linha_id, wa_id) values (p_linha, p_wa_id)
  on conflict (linha_id, wa_id) do nothing;
  select id into cid from public.wa_conversas where linha_id = p_linha and wa_id = p_wa_id;

  update public.wa_conversas
     set ultima_msg_em = greatest(coalesce(ultima_msg_em, p_em), p_em),
         ultima_previa = case when ultima_msg_em is null or p_em >= ultima_msg_em then left(coalesce(p_previa, ''), 140) else ultima_previa end,
         nao_lidas     = nao_lidas + case when p_entrada then 1 else 0 end,
         janela_ate    = case when p_entrada then greatest(coalesce(janela_ate, p_em), p_em + interval '24 hours') else janela_ate end
   where id = cid;
  return cid;
end $$;
revoke all on function public.wa_conversa_tocar(text, text, text, text, text, timestamptz, text, boolean) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.wa_conversa_tocar(text, text, text, text, text, timestamptz, text, boolean) to service_role;
  end if;
end $$;

-- 14) Mídia (fotos, áudios, PDFs) fica num bucket privado; só o servidor grava
insert into storage.buckets (id, name, public)
values ('whatsapp-midia', 'whatsapp-midia', false)
on conflict (id) do nothing;

-- 15) O master organiza números e acessos pelo próprio CRM
grant insert, update, delete on public.wa_permissoes to authenticated;
grant update (apelido, ativa) on public.wa_linhas to authenticated;
drop policy if exists wa_perm_master_ins on public.wa_permissoes;
drop policy if exists wa_perm_master_upd on public.wa_permissoes;
drop policy if exists wa_perm_master_del on public.wa_permissoes;
drop policy if exists wa_linhas_master_upd on public.wa_linhas;
create policy wa_perm_master_ins on public.wa_permissoes for insert to authenticated with check (public.e_dono());
create policy wa_perm_master_upd on public.wa_permissoes for update to authenticated using (public.e_dono()) with check (public.e_dono());
create policy wa_perm_master_del on public.wa_permissoes for delete to authenticated using (public.e_dono());
create policy wa_linhas_master_upd on public.wa_linhas for update to authenticated using (public.e_dono()) with check (public.e_dono());

-- 16) Abrir uma conversa: zera as não lidas e registra quem abriu
create or replace function public.wa_abrir_conversa(p_conversa uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l text;
begin
  select linha_id into l from public.wa_conversas where id = p_conversa;
  if l is null or not public.wa_pode_ver(l) then raise exception 'sem acesso'; end if;
  update public.wa_conversas set nao_lidas = 0 where id = p_conversa;
  insert into public.wa_log (quem, acao, conversa_id) values (public.meu_email(), 'abriu_conversa', p_conversa);
end $$;
revoke all on function public.wa_abrir_conversa(uuid) from public, anon;
grant execute on function public.wa_abrir_conversa(uuid) to authenticated;

-- 17) Arquivos de mídia: quem pode ver a mensagem pode abrir o arquivo
do $$
begin
  if to_regclass('storage.objects') is not null then
    execute 'drop policy if exists wa_midia_ler on storage.objects';
    execute $p$create policy wa_midia_ler on storage.objects for select to authenticated using (
      bucket_id = 'whatsapp-midia' and exists (
        select 1 from public.wa_mensagens m where m.midia ->> 'arquivo' = 'whatsapp-midia/' || storage.objects.name))$p$;
  end if;
end $$;

-- 18) As funções do servidor (chave de serviço) gravam nas tabelas do WhatsApp.
--     Sem isso o webhook responde erro e a tela fica vazia. Ninguém pode apagar.
grant select, insert, update on public.wa_linhas, public.wa_contatos, public.wa_conversas, public.wa_mensagens to service_role;
grant select, insert on public.wa_eventos, public.wa_edicoes, public.wa_log to service_role;
grant usage on sequence public.wa_eventos_id_seq, public.wa_edicoes_id_seq, public.wa_log_id_seq to service_role;
