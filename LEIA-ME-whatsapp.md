# VisualLoc CRM: Central de WhatsApp Business

Só o número WhatsApp Business **da empresa**, pela API Cloud da Meta, com atendimento **só pelo CRM** (o número sai do app do WhatsApp). Nada aqui lê a conta pessoal de ninguém. Avise por escrito quem atende que as conversas do número da empresa ficam registradas e são vistas pelo master.

## O que foi feito

- **`supabase-whatsapp.sql`**: tabelas `wa_linhas`, `wa_permissoes`, `wa_contatos`, `wa_conversas`, `wa_mensagens`, `wa_edicoes`, `wa_eventos` (tudo cru que a Meta manda), `wa_log` (quem abriu e quem enviou) e o bucket privado `whatsapp-midia`.
  - Um gatilho impede apagar mensagens ou mudar o texto, até pelo servidor. Quando o cliente apaga, a mensagem ganha `apagada_em` e `apagada_por`. Edição guarda o texto anterior.
  - O master (tabela `donos`) vê todos os números e as mensagens apagadas. O atendente vê só os números liberados para o e-mail dele e não vê as apagadas.
  - Pelo site ninguém grava mensagem: só as funções do servidor. O master libera e tira acessos pela tela.
- **`supabase/functions/whatsapp-webhook`**: substitui a função que já existe. Grava cada evento cru, depois a mensagem, o status de entrega e o "cliente apagou". Baixa fotos, áudios e PDFs para o bucket, porque o link da Meta expira. Continua criando o lead como antes.
- **`supabase/functions/whatsapp-enviar`**: o atendente responde pelo CRM. Confere o login, se ele pode responder por aquele número e a janela de 24 h, envia pela Meta e grava a cópia.
- **`whatsapp.js`** + 5 linhas no `index.html`: item **WhatsApp** no menu, com lista de conversas, conversa em balões, resposta, marca vermelha de apagada e versões de edição (só master), e a aba **Números e acessos** (só master).

## Instalação

1. **Banco:** Supabase › SQL Editor › New query, cole `supabase-whatsapp.sql` e rode. Não mexe em dados existentes.
2. **Funções:** publique `whatsapp-webhook` (Verify JWT desligado) e `whatsapp-enviar` (Verify JWT ligado).
3. **Secrets** (Edge Functions › Secrets): `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_TOKEN` e `APP_ORIGINS` (o endereço do CRM no Vercel).
4. **Site:** envie `whatsapp.js` e o `index.html` novo para o GitHub. O Vercel publica sozinho.
5. **Meta:** em WhatsApp › Configuration, coloque o webhook `https://rtwpzypfdatidwfktobh.supabase.co/functions/v1/whatsapp-webhook`, o mesmo verify token e assine o campo `messages`.
6. **Acessos:** no CRM, WhatsApp › Números e acessos, libere cada atendente no número ("vê e responde" ou "só vê").

## O que precisa da Meta (fica nos secrets, nunca no `config.js`)

- WABA ID (WhatsApp Business Account ID) e Phone number ID do número
- Token permanente de um usuário do sistema com `whatsapp_business_messaging` e `whatsapp_business_management`
- App secret do app na Meta
- Um verify token inventado por você (o mesmo texto vai na Meta e no Supabase)

## Ainda não incluído

- Mandar modelo aprovado depois das 24 h, e mandar foto ou arquivo pelo CRM.
- Ligar a conversa ao lead ou cliente na ficha.
- LGPD: definir por quanto tempo guardar e incluir o WhatsApp no aviso de privacidade aos clientes.

## Número que continua no celular (só leitura, via Telnyx)

A função `supabase/functions/whatsapp-telnyx` recebe as conversas de um número que continua no app WhatsApp Business (coexistência). O CRM mostra e não envia.

1. Avise por escrito quem usa o número.
2. Salve a chave pública da Telnyx (Keys & Credentials › Public Key) no secret `TELNYX_PUBLIC_KEY`. Sem ela, a função recusa tudo.
3. Na Telnyx, crie um Messaging Profile com o webhook `https://rtwpzypfdatidwfktobh.supabase.co/functions/v1/whatsapp-telnyx`.
4. Em WhatsApp Messaging › Add Account, marque **Enable WhatsApp Business App coexistence**, conclua pelo celular e associe o número ao profile.

Limites: grupos e conversas antigas não chegam. A Telnyx não documenta o aviso de quando o atendente apaga ou edita pelo app: o texto original fica guardado, mas pode não vir marcado. O mesmo vale para fotos e áudios, que podem aparecer como "não baixado".

## Opção em uso: Cosend (grátis, só leitura)

Substitui a Telnyx, que exige conta paga para o WhatsApp. A função `supabase/functions/whatsapp-cosend` recebe os eventos que a Cosend repassa no formato da Meta, no modo **Stored**.

- Webhook do número: `https://rtwpzypfdatidwfktobh.supabase.co/functions/v1/whatsapp-cosend`
- Secret no Supabase: `COSEND_WEBHOOK_SECRET` (signing secret do número, na aba Developer da Cosend). Sem ele, a função recusa tudo.
- Avise por escrito quem usa o número antes de conectar.
