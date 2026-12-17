/* =====================================================================
   VisualLoc CRM — Central de WhatsApp Business
   Tela "WhatsApp": conversas do número da empresa, resposta pelo CRM e,
   para o master, tudo o que foi apagado ou editado.
   Lê direto as tabelas wa_* (supabase-whatsapp.sql); quem pode ver o quê
   é decidido pelas regras do banco, não por esta tela.
   ===================================================================== */
"use strict";
const WA = {
  visivel: false, carregou: false, aba: "conversas", linhas: [], conversas: [], perms: [],
  aberta: null, msgs: [], edicoes: {}, filtroLinha: "", rascunho: "", foco: false, enviando: false, rolar: false
};
const waSB = () => window.VL_SB || null;
const waDono = () => !!S.owner && S.mode === "cloud";
const waLinha = id => WA.linhas.find(l => l.phone_number_id === id);
// número que continua no app do celular (coexistência): o CRM só mostra, não envia
const waSoLeitura = id => waLinha(id)?.modo === "coexistencia";
const WA_WEBHOOK = (window.VL_CONFIG?.supabaseUrl || "").replace(/\/+$/, "") + "/functions/v1/whatsapp-cosend";
const waNomeLinha = id => { const l = waLinha(id); return l ? (l.apelido || l.numero_exibicao || id) : id; };
const waPodeResponder = linha => !waSoLeitura(linha) && (waDono() || WA.perms.some(p => p.linha_id === linha && p.email === (window.claude?.email || "").toLowerCase() && p.nivel === "responde"));
const waHora = iso => { if (!iso) return ""; const d = new Date(iso); return d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }); };
const waFone = id => { const d = String(id || ""); return d.length >= 12 ? `+${d.slice(0, 2)} ${d.slice(2, 4)} ${d.slice(4, -4)}-${d.slice(-4)}` : "+" + d; };
const WA_STATUS = { sent: "enviada", delivered: "entregue", read: "lida", failed: "falhou" };

let waRecarga = 0;
function waRecarregarLista() { clearTimeout(waRecarga); waRecarga = setTimeout(() => waCarregar().catch(() => {}), 400); }

async function waCarregar() {
  const sb = waSB(); if (!sb) return;
  const desde = new Date(Date.now() - 30 * 864e5).toISOString();
  const [l, c, p, t] = await Promise.all([
    sb.from("wa_linhas").select("*").order("criado_em"),
    sb.from("wa_conversas").select("*, wa_contatos(nome, lead_id, cliente_id)").order("ultima_msg_em", { ascending: false, nullsFirst: false }).limit(500),
    sb.from("wa_permissoes").select("*"),
    sb.from("wa_mensagens").select("conversa_id,direcao,enviada_em,origem").gte("enviada_em", desde).neq("origem", "historico").order("enviada_em").limit(20000)
  ]);
  WA.linhas = l.data || []; WA.conversas = c.data || []; WA.perms = p.data || [];
  WA.tempos = waCalcTempos(t.data || []);
  WA.visivel = waDono() || WA.linhas.length > 0;
  WA.carregou = true;
  scheduleRender();
}

async function waAbrir(id) {
  const sb = waSB(); if (!sb) return;
  WA.aberta = id; WA.msgs = []; WA.edicoes = {}; WA.rascunho = ""; WA.rolar = true; render();
  const { data, error } = await sb.from("wa_mensagens").select("*").eq("conversa_id", id).order("enviada_em").limit(2000);
  if (error) { toast("Não foi possível abrir a conversa.", true); return; }
  WA.msgs = data || [];
  const editadas = WA.msgs.filter(m => m.editada_em).map(m => m.id);
  if (editadas.length) {
    const e = await sb.from("wa_edicoes").select("*").in("mensagem_id", editadas).order("editada_em");
    for (const x of e.data || []) (WA.edicoes[x.mensagem_id] ||= []).push(x);
  }
  sb.rpc("wa_abrir_conversa", { p_conversa: id }).then(() => { const cv = WA.conversas.find(x => x.id === id); if (cv) cv.nao_lidas = 0; scheduleRender(); });
  WA.rolar = true; render();
}

function waTempoReal() {
  const sb = waSB(); if (!sb || waTempoReal.ok) return; waTempoReal.ok = true;
  sb.channel("wa-central")
    .on("postgres_changes", { event: "*", schema: "public", table: "wa_mensagens" }, ev => {
      const m = ev.new; if (!m?.id) return;
      if (m.conversa_id === WA.aberta) {
        const i = WA.msgs.findIndex(x => x.id === m.id);
        if (i >= 0) WA.msgs[i] = m; else { WA.msgs.push(m); WA.rolar = true; }
        if (m.editada_em && !WA.edicoes[m.id]) sb.from("wa_edicoes").select("*").eq("mensagem_id", m.id).order("editada_em").then(r => { WA.edicoes[m.id] = r.data || []; scheduleRender(); });
      }
      waRecarregarLista(); scheduleRender();
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "wa_conversas" }, () => waRecarregarLista())
    .subscribe();
}

/* ---------- telas ---------- */
/* ---------- tempo de resposta ----------
   esperando: o cliente escreveu e ninguém respondeu ainda (conta desde a 1ª mensagem sem resposta)
   média: tempo entre a 1ª mensagem do cliente e a resposta da empresa, nos últimos 30 dias */
function waCalcTempos(ms) {
  const por = {};
  for (const m of ms) {
    const o = por[m.conversa_id] || (por[m.conversa_id] = { aberto: null, resp: [] }), t = Date.parse(m.enviada_em);
    if (m.direcao === "entrada") { if (o.aberto == null) o.aberto = t; }
    else if (o.aberto != null) { o.resp.push({ ms: Math.max(0, t - o.aberto), em: t }); o.aberto = null; }
  }
  for (const o of Object.values(por)) o.media = o.resp.length ? o.resp.reduce((a, r) => a + r.ms, 0) / o.resp.length : null;
  return por;
}
const waDur = ms => { const m = Math.round(ms / 60000); if (m < 1) return "menos de 1 min"; if (m < 60) return m + " min"; const h = Math.floor(m / 60), r = m % 60; if (h < 24) return h + " h" + (r ? " " + r + " min" : ""); const d = Math.floor(h / 24); return d + (d > 1 ? " dias" : " dia") + (h % 24 ? " " + (h % 24) + " h" : ""); };
const waCorEspera = ms => ms < 15 * 60000 ? "ok" : ms < 60 * 60000 ? "warn" : "late";
function waEspera(c) { const o = (WA.tempos || {})[c.id]; return o && o.aberto != null ? Date.now() - o.aberto : null; }
function waResumoTempos(lista) {
  const ids = new Set(lista.map(c => c.id)), hoje0 = new Date(); hoje0.setHours(0, 0, 0, 0);
  const todos = Object.entries(WA.tempos || {}).filter(([k]) => ids.has(k)).flatMap(([, o]) => o.resp);
  const hoje = todos.filter(r => r.em >= hoje0.getTime()), med = L => L.length ? L.reduce((a, r) => a + r.ms, 0) / L.length : null;
  const esperando = lista.map(waEspera).filter(x => x != null), maior = esperando.length ? Math.max(...esperando) : null;
  const k = (t, v, cor, sub) => `<div class="kpi"><span>${t}</span><strong${cor ? ` style="color:var(--${cor})"` : ""}>${v}</strong><small>${sub}</small></div>`;
  return `<div class="kpis" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr));margin-bottom:10px">
    ${k("Esperando resposta", esperando.length, esperando.length ? "late" : "", maior != null ? "o mais antigo há " + waDur(maior) : "ninguém esperando")}
    ${k("Tempo médio hoje", med(hoje) != null ? waDur(med(hoje)) : "—", med(hoje) != null ? waCorEspera(med(hoje)) : "", pl(hoje.length, "resposta", "respostas"))}
    ${k("Tempo médio 30 dias", med(todos) != null ? waDur(med(todos)) : "—", med(todos) != null ? waCorEspera(med(todos)) : "", pl(todos.length, "resposta", "respostas"))}</div>`;
}
setInterval(() => { if (S.route === "whatsapp" && document.visibilityState === "visible" && !document.querySelector("#wa-txt:focus")) scheduleRender(); }, 60000);

function viewWhatsapp() {
  if (!WA.carregou) return `<section class="card"><p class="muted">Carregando conversas…</p></section>`;
  const abas = waDono() ? `<div class="seg" role="group" aria-label="Visão">${[["conversas", "Conversas"], ["numeros", "Números e acessos"]].map(([k, t]) => `<button type="button" data-act="wa-aba" data-v="${k}" aria-pressed="${WA.aba === k}">${t}</button>`).join("")}</div>` : "";
  if (WA.aba === "numeros" && waDono()) return `<div class="toolbar">${abas}</div>${waNumeros()}`;
  const filtro = WA.linhas.length > 1 ? `<label class="wa-sel">Número <select id="wa-linha"><option value="">Todos</option>${WA.linhas.map(l => `<option value="${esc(l.phone_number_id)}"${WA.filtroLinha === l.phone_number_id ? " selected" : ""}>${esc(waNomeLinha(l.phone_number_id))}</option>`).join("")}</select></label>` : "";
  const search = `<label class="search" for="q">${ic("search")}<input id="q" type="search" placeholder="Buscar por nome ou telefone" value="${esc(S.search)}" autocomplete="off"></label>`;
  if (!WA.linhas.length) return `<div class="toolbar">${abas}</div>${waDono() ? waConectar() : '<section class="card"><p class="muted">Nenhum número conectado ainda.</p></section>'}`;
  const visiveis = WA.conversas.filter(c => !WA.filtroLinha || c.linha_id === WA.filtroLinha);
  return `<div class="toolbar">${abas}${search}${filtro}</div>${waResumoTempos(visiveis)}<div class="wa-grid${WA.aberta ? " wa-com-aberta" : ""}">${waLista()}${waConversa()}</div>`;
}

function waConectar() {
  return `<section class="card"><h2>Conectar o número da empresa</h2>
    <p class="tip">O WhatsApp Business continua no celular. O CRM só mostra as conversas, sem enviar nada.</p>
    <ol class="wa-passos">
      <li>Avise por escrito quem usa o número: as conversas ficam registradas, inclusive as apagadas.</li>
      <li>Na Cosend, clique em <strong>Conectar o WhatsApp</strong>, escolha o número que está no app WhatsApp Business e confirme pelo celular.</li>
      <li>No número conectado, abra a aba de desenvolvedor, mantenha a entrega em modo <strong>armazenado (Stored)</strong> e cole este endereço como webhook:<br><code class="wa-url">${esc(WA_WEBHOOK)}</code> <button type="button" class="btn" data-act="wa-copiar-url">Copiar</button></li>
      <li>Copie o segredo de assinatura que aparece ali e salve no Supabase como <code>COSEND_WEBHOOK_SECRET</code>.</li>
    </ol>
    <p class="tip">As conversas aparecem aqui a partir da primeira mensagem nova.</p></section>`;
}

function waLista() {
  const q = (S.search || "").toLowerCase().replace(/\s+/g, "");
  const lista = WA.conversas.filter(c => (!WA.filtroLinha || c.linha_id === WA.filtroLinha) && (!q || (c.wa_contatos?.nome || "").toLowerCase().replace(/\s+/g, "").includes(q) || c.wa_id.includes(q.replace(/\D/g, "") || "§")));
  if (WA.ordem === "espera") lista.sort((a, b) => (waEspera(b) ?? -1) - (waEspera(a) ?? -1));
  const rows = lista.map(c => {
    const nome = c.wa_contatos?.nome || waFone(c.wa_id), esp = waEspera(c), med = (WA.tempos || {})[c.id]?.media;
    const tempoChip = esp != null ? `<span class="chip ${waCorEspera(esp)}">Esperando há ${esc(waDur(esp))}</span>` : med != null ? `<span class="chip">Responde em ~${esc(waDur(med))}</span>` : "";
    return `<button type="button" class="row wa-row" data-act="wa-abrir" data-id="${esc(c.id)}"${WA.aberta === c.id ? ' aria-current="true"' : ""}><span class="avatar">${esc(initials(nome))}</span><span class="row-main"><strong>${esc(nome)}</strong><span class="sub">${esc(c.ultima_previa || "")}</span><span class="chips">${WA.linhas.length > 1 ? `<span class="chip s1">${esc(waNomeLinha(c.linha_id))}</span>` : ""}<span class="chip">${esc(waHora(c.ultima_msg_em))}</span>${c.nao_lidas ? `<span class="chip ok">${c.nao_lidas} nova${c.nao_lidas > 1 ? "s" : ""}</span>` : ""}${tempoChip}</span></span></button>`;
  }).join("");
  return `<section class="card wa-lista"><div class="sec-h"><h2>Conversas${lista.length ? " · " + lista.length : ""}</h2><button type="button" class="link" data-act="wa-ordem">${WA.ordem === "espera" ? "Ordenar por mais recente" : "Ordenar por quem espera mais"}</button></div>${rows || '<p class="muted">Nenhuma conversa.</p>'}</section>`;
}

function waBalao(m) {
  const saida = m.direcao === "saida";
  const quem = saida ? (m.origem === "crm" ? (m.autor_email || "CRM") : m.origem === "app" ? "App do WhatsApp" : "Empresa") : "Cliente";
  const midia = m.midia ? (m.midia.arquivo ? `<button type="button" class="link" data-act="wa-midia" data-v="${esc(m.midia.arquivo)}">Abrir ${esc(m.tipo === "image" ? "imagem" : m.tipo === "audio" ? "áudio" : m.tipo === "video" ? "vídeo" : "arquivo")}${m.midia.nome ? ": " + esc(m.midia.nome) : ""}</button>` : `<span class="muted">[${esc(m.tipo)} não baixado]</span>`) : "";
  const ed = WA.edicoes[m.id] || [];
  const atual = ed.length ? ed[ed.length - 1].texto_novo : m.texto;
  const historico = ed.length ? `<details class="wa-ed"><summary>Editada ${ed.length}×: ver versões</summary><ol><li>${esc(m.texto)} <small>(original)</small></li>${ed.map(x => `<li>${esc(x.texto_novo)} <small>${esc(waHora(x.editada_em))}</small></li>`).join("")}</ol></details>` : m.editada_em ? `<small class="muted">editada</small>` : "";
  const apagada = m.apagada_em ? `<span class="chip late">Apagada pelo ${m.apagada_por === "cliente" ? "cliente" : "atendente"} em ${esc(waHora(m.apagada_em))}</span>` : "";
  const st = saida && m.status ? ` · ${esc(WA_STATUS[m.status] || m.status)}` : "";
  return `<div class="wa-msg ${saida ? "wa-out" : "wa-in"}${m.apagada_em ? " wa-apagada" : ""}">${apagada}${atual ? `<p>${esc(atual)}</p>` : ""}${midia}${historico}<small class="muted">${esc(quem)} · ${esc(waHora(m.enviada_em))}${st}</small></div>`;
}

/* o contato já é lead ou cliente? (pelo telefone, últimos 9 dígitos) */
function waLigacao(c) {
  const tk = typeof telKey === "function" ? telKey(c.wa_id) : String(c.wa_id).slice(-9);
  const lead = (S.data.leads || []).filter(l => !l.excluido && tk && telKey(l.telefone || "") === tk).sort((a, b) => String(b.criadoEm || "").localeCompare(String(a.criadoEm || "")))[0];
  const cli = (S.data.clientes || []).find(x => tk && telKey(x.telefone || "") === tk);
  return { lead, cli };
}
function waLigacaoHtml(c) {
  const { lead, cli } = waLigacao(c), podeLead = typeof can === "function" && can("leads") && canWrite();
  const partes = [];
  if (cli) partes.push(`<span class="chip ok">Cliente: ${esc(cli.nome)}</span>`);
  if (lead) partes.push(`<button type="button" class="chip info" style="cursor:pointer;border:0" data-act="ld-open" data-id="${esc(lead.id)}">Lead · ${esc(typeof lStage === "function" ? lStage(lead) : lead.etapa || "Novo")} › abrir</button>`);
  if (!lead && podeLead) partes.push(`<button type="button" class="btn primary" style="min-height:32px;padding:4px 12px" data-act="wa-lead" data-id="${esc(c.id)}">${ic("plus")}Mandar para Leads (cliente novo)</button>`);
  return partes.length ? `<div class="toolbar" style="margin:0 0 8px;gap:6px;flex-wrap:wrap">${partes.join("")}</div>` : "";
}
async function waMandarLead(id) {
  const c = WA.conversas.find(x => x.id === id); if (!c) return;
  if (waLigacao(c).lead) { toast("Esse contato já está nos Leads."); return; }
  const nome = c.wa_contatos?.nome || waFone(c.wa_id);
  const msgs = (WA.aberta === id ? WA.msgs : []).filter(m => m.direcao !== "saida" && !m.apagada_em && m.texto).map(m => m.texto);
  const agora = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(new Date());
  const tel = "+" + String(c.wa_id).replace(/\D/g, "");
  const r = await guard(() => saveRec("leads", { nome, telefone: tel, email: "", telKey: telKey(tel), empresa: "", cidade: "", tipo: "WhatsApp", canal: "WhatsApp", formato: "", dataEvento: "", mensagem: (msgs.join("\n") || c.ultima_previa || "").slice(0, 3000), comoChegou: "Direto", etapa: "Novo", etapaEm: agora, criadoEm: agora, origemDado: "whatsapp", waConversa: c.id }, "Mandou do WhatsApp para os Leads"));
  if (r) { toast(`${nome} foi para os Leads como cliente novo.`); render(); }
}
function waConversa() {
  const c = WA.conversas.find(x => x.id === WA.aberta);
  if (!c) return `<section class="card wa-conv wa-vazia"><p class="muted">Escolha uma conversa.</p></section>`;
  const nome = c.wa_contatos?.nome || waFone(c.wa_id);
  const aberta = c.janela_ate && new Date(c.janela_ate).getTime() > Date.now();
  const pode = waPodeResponder(c.linha_id);
  const nApag = WA.msgs.filter(m => m.apagada_em).length;
  const caixa = waSoLeitura(c.linha_id) ? `<p class="tip">Somente leitura. As respostas são enviadas pelo WhatsApp do celular.</p>`
    : !pode ? `<p class="tip">Você pode ver esta conversa, mas não responder por este número.</p>`
    : !aberta ? `<p class="tip">Passaram 24 h desde a última mensagem do cliente. Pela regra da Meta, agora só dá para mandar um modelo aprovado.</p>`
    : `<div class="wa-caixa"><textarea id="wa-txt" rows="2" placeholder="Escreva a resposta" maxlength="4096">${esc(WA.rascunho)}</textarea><button type="button" class="btn primary" data-act="wa-enviar" data-id="${esc(c.id)}"${WA.enviando ? " disabled" : ""}>${WA.enviando ? "Enviando…" : "Enviar"}</button></div>`;
  queueMicrotask(() => {
    const box = document.querySelector(".wa-msgs"); if (box && WA.rolar) { box.scrollTop = box.scrollHeight; WA.rolar = false; }
    if (WA.foco) { const t = document.getElementById("wa-txt"); if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); } }
  });
  return `<section class="card wa-conv"><div class="sec-h"><h2><button type="button" class="link wa-voltar" data-act="wa-fechar" aria-label="Voltar">${ic("chevL")}</button>${esc(nome)}</h2><span class="sub">${esc(waFone(c.wa_id))} · ${esc(waNomeLinha(c.linha_id))}</span></div>
    ${waDono() && nApag ? `<p class="tip">${nApag} mensage${nApag > 1 ? "ns apagadas aparecem" : "m apagada aparece"} marcada${nApag > 1 ? "s" : ""} em vermelho. Só o master vê.</p>` : ""}
    ${waLigacaoHtml(c)}<div class="wa-msgs">${WA.msgs.map(waBalao).join("") || '<p class="muted">Carregando…</p>'}</div>${caixa}</section>`;
}

function waNumeros() {
  const emails = Object.keys(S.acessos || {}).sort();
  return WA.linhas.map(l => {
    const ps = WA.perms.filter(p => p.linha_id === l.phone_number_id);
    const livres = emails.filter(e => !ps.some(p => p.email === e) && ["admin", "gerente", "vendedor", "financeiro"].includes(S.acessos[e]?.papel)); // técnico nunca vê: o banco também barra
    return `<section class="card"><div class="sec-h"><h2>${esc(waNomeLinha(l.phone_number_id))}</h2><span class="sub">${esc(l.numero_exibicao || "")}</span></div>
      <div class="toolbar"><label>Apelido <input id="wa-ap-${esc(l.phone_number_id)}" value="${esc(l.apelido || "")}" maxlength="40"></label><button type="button" class="btn" data-act="wa-apelido" data-id="${esc(l.phone_number_id)}">Salvar</button></div>
      <h3>Quem vê este número</h3>
      ${ps.map(p => `<div class="member"><span class="avatar">${esc(initials(S.acessos?.[p.email]?.nome || p.email))}</span><div><strong>${esc(S.acessos?.[p.email]?.nome || p.email)}</strong><div class="sub">${esc(p.email)} · ${p.nivel === "responde" ? "vê e responde" : "só vê"}</div></div><button type="button" class="btn" data-act="wa-perm-del" data-id="${esc(l.phone_number_id)}" data-v="${esc(p.email)}">Remover</button></div>`).join("") || '<p class="muted">Só você (master) vê este número.</p>'}
      ${livres.length ? `<div class="toolbar"><select id="wa-pe-${esc(l.phone_number_id)}">${livres.map(e => `<option value="${esc(e)}">${esc(S.acessos[e]?.nome ? S.acessos[e].nome + " (" + e + ")" : e)}</option>`).join("")}</select><select id="wa-pn-${esc(l.phone_number_id)}">${waSoLeitura(l.phone_number_id) ? "" : '<option value="responde">Vê e responde</option>'}<option value="ve">Só vê</option></select><button type="button" class="btn primary" data-act="wa-perm-add" data-id="${esc(l.phone_number_id)}">${ic("plus")}Liberar</button></div>` : ""}
      <p class="tip">Técnicos não podem ver o WhatsApp. As conversas deste número ficam registradas. Avise por escrito quem atende por ele.</p></section>`;
  }).join("") || waConectar();
}

/* ---------- ações ---------- */
document.addEventListener("click", async e => {
  const el = e.target.closest("[data-act]"); if (!el) return;
  const a = el.dataset.act, id = el.dataset.id; if (!a.startsWith("wa-")) return;
  const sb = waSB(); if (!sb) return;
  switch (a) {
    case "wa-aba": WA.aba = el.dataset.v; render(); break;
    case "wa-abrir": waAbrir(id); break;
    case "wa-lead": waMandarLead(id); break;
    case "wa-ordem": WA.ordem = WA.ordem === "espera" ? "" : "espera"; render(); break;
    case "wa-fechar": WA.aberta = null; WA.foco = false; render(); break;
    case "wa-copiar-url":
      try { await navigator.clipboard.writeText(WA_WEBHOOK); toast("Endereço copiado."); } catch { toast("Selecione o endereço e copie.", true); }
      break;
    case "wa-midia": {
      const caminho = String(el.dataset.v || "").replace(/^whatsapp-midia\//, "");
      const { data, error } = await sb.storage.from("whatsapp-midia").createSignedUrl(caminho, 120);
      if (error || !data?.signedUrl) toast("Não foi possível abrir o arquivo.", true); else window.open(data.signedUrl, "_blank", "noopener");
      break;
    }
    case "wa-enviar": {
      const t = document.getElementById("wa-txt"), texto = (t?.value || "").trim();
      if (!texto) { toast("Escreva a mensagem.", true); t?.focus(); break; }
      WA.enviando = true; WA.rascunho = texto; render();
      const { data, error } = await sb.functions.invoke("whatsapp-enviar", { body: { conversa_id: id, texto } });
      WA.enviando = false;
      let msg = data?.erro;
      if (error) { try { msg = (await error.context?.json?.())?.erro || msg; } catch {} }
      if (error || !data?.ok) toast(msg || "Não foi possível enviar.", true); else { WA.rascunho = ""; WA.rolar = true; }
      render(); break;
    }
    case "wa-apelido": {
      if (!waDono()) break;
      const v = (document.getElementById("wa-ap-" + id)?.value || "").trim().slice(0, 40);
      const { error } = await sb.from("wa_linhas").update({ apelido: v }).eq("phone_number_id", id);
      if (error) toast("Não foi possível salvar.", true); else { toast("Apelido salvo."); waCarregar(); }
      break;
    }
    case "wa-perm-add": {
      if (!waDono()) break;
      const email = document.getElementById("wa-pe-" + id)?.value, nivel = document.getElementById("wa-pn-" + id)?.value || "ve";
      if (!email) break;
      const { error } = await sb.from("wa_permissoes").upsert({ email, linha_id: id, nivel });
      if (error) toast("Não foi possível liberar.", true); else { toast("Acesso liberado."); waCarregar(); }
      break;
    }
    case "wa-perm-del": {
      if (!waDono()) break;
      if (!(await ask(`Tirar o acesso de ${el.dataset.v} a este número?`, "Tirar acesso", true))) break;
      const { error } = await sb.from("wa_permissoes").delete().eq("linha_id", id).eq("email", el.dataset.v);
      if (error) toast("Não foi possível remover.", true); else { toast("Acesso removido."); waCarregar(); }
      break;
    }
  }
});
document.addEventListener("input", e => { if (e.target.id === "wa-txt") WA.rascunho = e.target.value; });
document.addEventListener("focusin", e => { if (e.target.id === "wa-txt") WA.foco = true; });
document.addEventListener("focusout", e => { if (e.target.id === "wa-txt") setTimeout(() => { WA.foco = document.activeElement?.id === "wa-txt"; }, 0); });
document.addEventListener("change", e => { if (e.target.id === "wa-linha") { WA.filtroLinha = e.target.value; render(); } });
document.addEventListener("keydown", e => { if (e.target.id === "wa-txt" && e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); document.querySelector('[data-act="wa-enviar"]')?.click(); } });

/* ---------- estilo ---------- */
(() => {
  const st = document.createElement("style");
  st.textContent = `.wa-grid{display:grid;grid-template-columns:minmax(260px,340px) minmax(0,1fr);gap:14px;align-items:start}
.wa-lista{max-height:calc(100vh - 210px);overflow:auto}.wa-row{margin-bottom:6px;width:100%}.wa-row[aria-current=true]{outline:2px solid var(--accent)}
.wa-conv{display:flex;flex-direction:column;max-height:calc(100vh - 210px)}.wa-vazia{min-height:200px;justify-content:center;align-items:center}
.wa-msgs{flex:1;overflow:auto;display:flex;flex-direction:column;gap:8px;padding:8px 2px;min-height:240px}
.wa-msg{max-width:78%;padding:8px 12px;border-radius:12px;background:var(--surface-2);border:1px solid var(--line);display:flex;flex-direction:column;gap:4px}
.wa-msg p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.wa-in{align-self:flex-start}.wa-out{align-self:flex-end;background:var(--accent-soft)}
.wa-apagada{border:1px dashed var(--late)}.wa-msg .chip.late{--tone:var(--late);align-self:flex-start}.wa-ed summary{cursor:pointer;font-size:12px;color:var(--muted)}.wa-ed ol{margin:4px 0 0;padding-left:18px;font-size:13px}
.wa-caixa{display:flex;gap:8px;align-items:flex-end;border-top:1px solid var(--line);padding-top:10px}.wa-caixa textarea{flex:1;resize:vertical;min-height:44px}
.wa-passos{padding-left:20px;display:grid;gap:10px}.wa-url{overflow-wrap:anywhere;user-select:all}.wa-voltar{display:none}.wa-sel{display:inline-flex;gap:6px;align-items:center}
@media (max-width:900px){.wa-grid{grid-template-columns:1fr}.wa-com-aberta .wa-lista{display:none}.wa-grid:not(.wa-com-aberta) .wa-conv{display:none}.wa-voltar{display:inline-flex}.wa-msg{max-width:90%}}`;
  document.head.appendChild(st);
})();

(window.VL_READY || Promise.resolve()).then(() => { if (!waSB()) return; waCarregar().then(waTempoReal).catch(() => {}); setTimeout(() => { if (!WA.carregou) waCarregar().catch(() => {}); }, 3000); });
