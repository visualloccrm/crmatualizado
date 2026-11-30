# VisualLoc CRM no Vercel + Supabase

Arquivos deste pacote:

- `index.html` – o CRM (agora com login por e-mail e senha e dados no Supabase)
- `config.js` – onde você cola o endereço e a chave do seu Supabase
- `supabase.sql` – cria o banco, as regras de segurança e as funções de convite

## 1. Criar o banco no Supabase

1. Entre em supabase.com, clique em **New project**. Região: **South America (São Paulo)**. Guarde a senha do banco.
2. No menu da esquerda, abra **SQL Editor › New query**, cole todo o conteúdo de `supabase.sql` e clique em **Run**. Deve aparecer "Success".
3. Abra **Project Settings › API Keys**. Copie a **Project URL** e a chave **anon public** (fica na aba *Legacy API keys* e começa com `eyJ`).
   Nunca use a chave *service_role* no site.

## 2. Colar a ligação no `config.js`

Troque os dois textos `COLE_AQUI…` pelos valores copiados e salve.

## 3. Publicar no Vercel

**Pelo GitHub (sem terminal):**

1. Em github.com, crie um repositório novo (pode ser privado), clique em **uploading an existing file** e envie `index.html` e `config.js`.
2. Em vercel.com, clique em **Add New › Project**, importe esse repositório, deixe *Framework Preset* em **Other** e clique em **Deploy**.
3. Ao terminar, o Vercel mostra o link do site, algo como `https://visualloc-crm.vercel.app`.

Sempre que você alterar um arquivo no GitHub, o Vercel publica de novo sozinho.

**Pelo terminal (alternativa):** na pasta dos arquivos, rode `npx vercel --prod`.

## 4. Avisar o Supabase qual é o link do site

Em **Authentication › URL Configuration**:

- **Site URL**: o link do Vercel (ex.: `https://visualloc-crm.vercel.app`)
- **Redirect URLs**: adicione `https://visualloc-crm.vercel.app/**`

Sem isso, os e-mails de confirmação e de "esqueci a senha" levam para o endereço errado.

## 5. Tornar-se o dono do CRM

1. Abra o link do site, clique em **Criar conta** e use o seu e-mail. Confirme pelo e-mail que chegar.
2. O site vai dizer que a conta ainda não tem acesso. É normal.
3. No **SQL Editor** do Supabase, rode (com o seu e-mail):

```sql
insert into public.donos (user_id)
select id from auth.users where email = 'seu-email@exemplo.com'
on conflict do nothing;
```

4. Recarregue o site. Pronto: você entra como administrador.

## 6. Trazer os dados do CRM antigo

1. No CRM antigo (o que abria pelo Claude): **Mais › Exportar backup (.json)**.
2. No CRM novo: **Mais › Importar do CRM antigo (arquivo .json)** e escolha o arquivo.
   Vêm clientes, pedidos, agenda (com fotos), tarefas, produtos e movimentações de estoque.
   A equipe, os perfis e as permissões não vêm no backup: refaça os convites (passo 7) e, se tinha mudado, as permissões e os dados da empresa.

## 7. Convidar a equipe

**Mais › Equipe e perfis › Convidar pessoa.** Escolha o perfil, gere o link e envie (tem botão de WhatsApp).
A pessoa abre o link, cria a conta dela com e-mail e senha, confirma o nome e já entra com o perfil certo.
Cada link vale para uma pessoa só.

## Bom saber

- **Segurança:** só entra quem é dono ou aceitou um convite. Configurações, convites e perfis só o dono altera. Quem criar conta sem convite não vê nada.
- **E-mails de confirmação:** o envio gratuito do Supabase manda poucos e-mails por hora. Se travar, você pode desligar em **Authentication › Sign In / Providers › Email › Confirm email** (o acesso continua protegido pelos convites) ou configurar um SMTP próprio.
- **Plano grátis do Supabase:** o projeto é pausado depois de 7 dias sem nenhum uso. Com a equipe usando todo dia, isso não acontece; se pausar, é só reativar no painel.
- **Recursos que dependiam do Claude:** o envio de pedido direto pelo Gmail e o aviso no Google Agenda não funcionam nesta versão. O PDF do pedido e o WhatsApp continuam funcionando.
- **Tirar o acesso de alguém** (SQL Editor, com o e-mail da pessoa):

```sql
update public.docs
   set data = jsonb_set(data, '{papeis}', (data -> 'papeis') - (select id::text from auth.users where email = 'pessoa@exemplo.com'))
 where col = 'config' and id = 'papeis';
```
