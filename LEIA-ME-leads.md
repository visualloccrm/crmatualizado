# VisualLoc CRM: módulo de Leads (etapas 1 e 2)

## O que mudou no CRM

- **Leads**, um item novo no menu, com três visões:
  - **Painel:** leads de hoje, dos últimos 7 dias e do período comparado com o anterior, leads sem resposta, valor fechado, tempo da 1ª resposta, leads por mês, mapa de calor de horários, o que pedem, por onde chamam, como chegaram, páginas que mais geram lead e motivos de perda.
  - **Funil:** quadro com Novo, Em atendimento, Proposta enviada, Fechado e Perdido. Você arrasta o cartão para mudar a etapa. O quadro avisa quem está sem resposta há 2 h ou parado há 3 dias.
  - **Lista:** filtros por período, tipo, origem e etapa, busca, exportação em CSV (abre direto no Excel) e importação de planilha.
- **Ficha do lead:** contato, de onde veio (página, campanha, Google, IA, rede social), anotações, responsável e histórico.
  - Ao tocar em **WhatsApp, Ligar ou E-mail** na ficha, o lead passa sozinho para "Em atendimento". Isso resolve os leads que ficavam parados em "Novo".
  - **Fechado** pede o valor. **Perdido** pede o motivo.
  - O botão **"Transformar em cliente e lançar pedido"** cria o cliente e abre o pedido, que já leva ao seu Financeiro.
- **Sino de avisos** no topo, com quatro grupos: Agora, Para saber, Adiados e Feitos. Cada aviso pode ser marcado como feito ou adiado para 1 h ou para amanhã às 8h. O CRM avisa na hora quando chega um lead novo, inclusive com notificação do navegador se você permitir.
- **Início** ganhou o alerta "leads esperando resposta" e a lista dos que estão esperando.
- **Permissões** (Mais › O que cada perfil pode usar): o Vendedor vê e atende leads por padrão. O Técnico não vê.
- O **backup** (.json) agora inclui os leads.

## Instalação (uns 20 minutos, tudo no plano gratuito)

### 1. Atualizar o CRM
Troque o `index.html` do seu CRM por este novo e publique como você já faz. O `config.js` continua o mesmo.

### 2. Banco de dados
No Supabase, abra **SQL Editor › New query**, cole o arquivo `supabase-leads.sql` e clique em **Run**. Ele só cria dois índices e não mexe em nenhum dado.

### 3. Função que recebe os leads do site
1. No Supabase, abra **Edge Functions › Deploy a new function › Via Editor**.
2. Dê o nome `captar-lead`, apague o código de exemplo, cole o conteúdo de `supabase/functions/captar-lead/index.ts` e clique em **Deploy**.
3. Nos detalhes da função, desligue **Verify JWT** (a opção pode aparecer como "Enforce JWT verification"). O site envia os leads sem login. Quem protege é a lista de sites autorizados do passo 4.
4. Em **Edge Functions › Secrets**, crie:
   `ALLOWED_ORIGINS` = `https://visualloc.com.br,https://www.visualloc.com.br`
5. O endereço da função fica assim:
   `https://rtwpzypfdatidwfktobh.supabase.co/functions/v1/captar-lead`

### 4. Site (WordPress)
1. Instale o plugin gratuito **WPCode**.
2. Abra **Code Snippets › Add Snippet › JavaScript Snippet**. Em **Location**, escolha **Site Wide Footer**.
3. Cole primeiro a configuração, trocando o número do WhatsApp pelo da empresa:

```js
window.VL_LEADS = {
  funcao: "https://rtwpzypfdatidwfktobh.supabase.co/functions/v1/captar-lead",
  whatsapp: "5511999999999",
  miniChat: true,
  usarBotoesDoSite: true,
  variacoes: ["Fale no WhatsApp", "Orçamento rápido no WhatsApp", "Tire sua dúvida agora"]
};
```

4. Logo abaixo, cole o conteúdo inteiro de `site/visualloc-captura.js`. Ative o snippet e salve.

O que o script faz:
- Guarda por 30 dias de onde a pessoa veio: anúncio do Google, busca, rede social, IA, e-mail ou direto.
- Captura os formulários de orçamento e contato, incluindo Contact Form 7 e Elementor. A busca e o login do site ficam de fora.
- Mostra o botão de WhatsApp, que pede nome e celular antes de abrir a conversa. Os links de WhatsApp que já existem no site passam pelo mesmo pedido.
- Faz o teste A/B/C do texto do botão. A variação aparece na ficha do lead.

**Atenção:** o site tem hoje o plugin `whatsapp-inteligente` da agência. Se ele continuar ativo, os leads vão para os dois painéis, e o site pode mostrar dois botões. Para manter só o da agência por enquanto, use `miniChat: false` e `usarBotoesDoSite: false`. Os formulários continuam sendo capturados. Como a agência mantém o site, avise-a antes de instalar.

### 5. Trazer os leads antigos
No painel atual, abra **Leads › Exportar CSV**. No CRM, abra **Leads › Lista › Importar planilha** e escolha o arquivo.
- Os leads repetidos são ignorados.
- Leads com mais de 30 dias que nunca foram atendidos entram como "Perdido (sem registro)", para não lotar o funil.

### 6. Testar
Abra o site no celular, mande um pedido com o seu número e veja o lead aparecer no CRM em poucos segundos.

## O que ainda não está incluído
- **Notificação com o CRM fechado** (Web Push): hoje o aviso aparece com o CRM aberto, mesmo em outra aba.
- **Próximas etapas:** blog e calendário de conteúdo, depois WhatsApp e e-mails dentro do CRM.
