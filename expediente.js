/* =====================================================================
   VisualLoc CRM: Dia de trabalho (Iniciar dia / Encerrar dia)
   - Cada pessoa com acesso abre o dia no Início e encerra no fim do dia.
   - Enquanto o dia está aberto, o celular da empresa ligado a ela
     (aba Celulares) tem a posição guardada; fora disso, nada é guardado.
   - O master vê quem está com o dia aberto e os dias trabalhados no mês.
   Tabela public.expedientes + funções exp_iniciar / exp_encerrar.
   ===================================================================== */
"use strict";
const EXP = { meu: undefined, lista: [], abertos: [], mes: "", carregado: "", ocupado: false, ultimo: 0, erro: "" };
const expSB = () => window.VL_SB || null;
const expOn = () => S.mode === "cloud" && S.ready && !!S.uid && !S.viewAs;
const expEmail = () => String(S.user?.email || "").toLowerCase();
const expMeuNome = () => (S.acessos[expEmail()]?.nome) || memberOf(S.uid)?.nome || expEmail();
const expDia = iso => diaDe(iso);
const expMin = (a, b) => Math.max(0, Math.round(((b ? Date.parse(b) : Date.now()) - Date.parse(a)) / 60000));
const expHoras = m => { const h = Math.floor(m / 60), r = m % 60; return h ? `${h} h${r ? " " + String(r).padStart(2, "0") : ""}` : `${r} min`; };
const expQuando = iso => expDia(iso) === today() ? "hoje às " + horaDe(iso) : br(expDia(iso)) + " às " + horaDe(iso);
const expMesHoje = () => today().slice(0, 7);

async function expCarregar(forcar) {
  const sb = expSB(); if (!sb || !expOn() || EXP.ocupado) return;
  const mes = EXP.mes || expMesHoje();
  if (!forcar && EXP.carregado === mes && Date.now() - EXP.ultimo < 60000) return;
  EXP.ocupado = true;
  try {
    const meu = await sb.from("expedientes").select("*").eq("email", expEmail()).is("fim", null).maybeSingle();
    if (meu.error) throw meu.error;
    EXP.meu = meu.data || null;
    if (S.owner) {
      const ini = new Date(mes + "-01T00:00:00-03:00"), fim = new Date(ini); fim.setMonth(fim.getMonth() + 1);
      const [l, ab] = await Promise.all([
        sb.from("expedientes").select("*").gte("inicio", ini.toISOString()).lt("inicio", fim.toISOString()).order("inicio").limit(5000),
        sb.from("expedientes").select("*").is("fim", null)
      ]);
      if (l.error) throw l.error;
      EXP.lista = l.data || []; EXP.abertos = ab.data || [];
    }
    EXP.erro = ""; EXP.carregado = mes;
    /* técnico entrou no CRM sem dia aberto: abre o dia sozinho (uma vez por abertura; não reabre se já encerrou hoje) */
    if (!S.owner && !EXP.meu && !EXP.autoFeito) {
      EXP.autoFeito = true;
      const ini = new Date(today() + "T00:00:00-03:00").toISOString();
      const enc = await sb.from("expedientes").select("id").eq("email", expEmail()).gte("inicio", ini).not("fim", "is", null).limit(1);
      if (!enc.error && !(enc.data || []).length) {
        const pos = await expPosicao();
        const r = await sb.rpc("exp_iniciar", { p_nome: expMeuNome(), p_lat: pos?.lat ?? null, p_lng: pos?.lng ?? null });
        if (!r.error && r.data) { EXP.meu = r.data; setTimeout(() => toast("Dia de trabalho iniciado. Só encerre no fim do expediente."), 300); }
      }
    }
  } catch (e) { EXP.erro = e?.message || "erro"; if (EXP.meu === undefined) EXP.meu = null; }
  EXP.ocupado = false; EXP.ultimo = Date.now();
  if (S.route === "inicio" || S.route === "equipe") scheduleRender();
}
setInterval(() => { if (expOn() && document.visibilityState === "visible" && (S.route === "inicio" || S.route === "equipe")) expCarregar(true); }, 60000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && expOn()) expCarregar(true); });

function expPosicao() {
  return new Promise(res => {
    if (!("geolocation" in navigator)) return res(null);
    navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lng: p.coords.longitude }), () => res(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
  });
}

/* ---------- Início: card do funcionário ---------- */
function expCardInicio() {
  if (!expOn() || S.owner) return "";
  if (EXP.meu === undefined) { expCarregar(); return ""; }
  expCarregar();
  const m = EXP.meu;
  if (!m) return `<section class="card exp-card"><div class="sec-h"><h2>Seu dia de trabalho</h2><span class="chip">Não iniciado</span></div>
    <p class="tip" style="margin:0 0 12px">O dia abre sozinho quando você entra no CRM (ou toque em <b>Iniciar dia</b>). Enquanto o dia estiver aberto, a localização do celular da empresa fica registrada, mesmo com a tela apagada. No fim do expediente, entre aqui e toque em <b>Encerrar dia</b>.</p>
    <button type="button" class="btn primary exp-big" data-act="exp-iniciar"${EXP.ocupado ? " disabled" : ""}>${ic("pin")}Iniciar dia</button></section>`;
  const velho = expDia(m.inicio) !== today();
  return `<section class="card exp-card"${velho ? ' style="border-color:var(--late)"' : ""}><div class="sec-h"><h2>Seu dia de trabalho</h2><span class="chip ${velho ? "late" : "ok"}">Dia aberto</span></div>
    <p style="margin:0 0 4px"><b>Começou ${esc(expQuando(m.inicio))}</b> · ${esc(expHoras(expMin(m.inicio)))} trabalhando</p>
    ${velho ? `<p class="tip" style="margin:0 0 10px;color:var(--late)">Você esqueceu de encerrar o dia anterior. Encerre agora e avise o responsável do horário em que terminou.</p>` : `<p class="tip" style="margin:0 0 10px">Pode minimizar ou fechar o CRM: você continua em expediente (e no mapa da equipe) até tocar em Encerrar dia.</p>`}
    <button type="button" class="btn danger exp-big" data-act="exp-encerrar"${EXP.ocupado ? " disabled" : ""}>Encerrar dia</button></section>`;
}

/* ---------- Equipe (master): quem está trabalhando + dias trabalhados ---------- */
function expPessoas() {
  const m = new Map();
  Object.entries(S.acessos || {}).forEach(([em, a]) => m.set(em.toLowerCase(), { email: em.toLowerCase(), nome: a.nome || em, papel: a.papel || "", entrou: typeof acessoEntrou === "function" ? acessoEntrou(em) : true }));
  [...EXP.lista, ...EXP.abertos].forEach(x => { if (!m.has(x.email)) m.set(x.email, { email: x.email, nome: x.nome || x.email, papel: "", entrou: true }); });
  return [...m.values()].sort((a, b) => String(a.nome).localeCompare(String(b.nome), "pt-BR"));
}
function expResumo(email) {
  const dias = new Map();
  EXP.lista.filter(x => x.email === email).forEach(x => { const d = expDia(x.inicio); const o = dias.get(d) || { dia: d, min: 0, itens: [] }; o.min += expMin(x.inicio, x.fim); o.itens.push(x); dias.set(d, o); });
  const L = [...dias.values()].sort((a, b) => a.dia.localeCompare(b.dia));
  return { dias: L, total: L.reduce((s, o) => s + o.min, 0) };
}
function expEquipe() {
  if (!S.owner || S.mode !== "cloud") return "";
  if (!EXP.mes) EXP.mes = expMesHoje();
  expCarregar();
  if (EXP.erro && !EXP.carregado) return `<section class="card"><h2>Dia de trabalho</h2><p class="muted">Não foi possível carregar: ${esc(EXP.erro)}</p></section>`;
  const P = expPessoas();
  const hoje = P.map(p => {
    const ab = EXP.abertos.find(x => x.email === p.email);
    const hj = EXP.lista.filter(x => x.email === p.email && expDia(x.inicio) === today());
    let chip, sub = "";
    if (!p.entrou) chip = `<span class="chip warn">Nunca entrou no CRM</span>`;
    else if (ab) { const velho = expDia(ab.inicio) !== today(); chip = `<span class="chip ${velho ? "late" : "ok"}">${velho ? "Esqueceu de encerrar" : "Trabalhando"}</span>`; sub = `Começou ${expQuando(ab.inicio)} · ${expHoras(expMin(ab.inicio))}`; }
    else if (hj.length) { const u = hj[hj.length - 1]; chip = `<span class="chip">Dia encerrado</span>`; sub = `Hoje das ${horaDe(hj[0].inicio)} às ${horaDe(u.fim)} · ${expHoras(hj.reduce((s, x) => s + expMin(x.inicio, x.fim), 0))}`; }
    else chip = `<span class="chip">Não iniciou hoje</span>`;
    return `<div class="row" style="cursor:default"><span class="avatar">${esc(initials(p.nome))}</span><span class="row-main"><strong>${esc(p.nome)}</strong>
      <span class="sub">${esc(p.email)}${sub ? " · " + esc(sub) : ""}</span><span class="chips">${chip}</span></span>
      ${ab ? `<button type="button" class="btn" data-act="exp-encerrar-de" data-id="${esc(ab.id)}">Encerrar</button>` : ""}</div>`;
  }).join("");
  const tab = P.map(p => ({ p, r: expResumo(p.email) })).filter(o => o.r.dias.length);
  const tabela = tab.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Nome</th><th style="text-align:right">Dias trabalhados</th><th style="text-align:right">Horas no mês</th><th style="text-align:right">Média por dia</th></tr></thead><tbody>
    ${tab.map(({ p, r }) => `<tr><td><details><summary><b>${esc(p.nome)}</b></summary><div class="sub" style="margin-top:6px">${r.dias.map(o => `${esc(br(o.dia))}: ${o.itens.map(x => `${esc(horaDe(x.inicio))}–${x.fim ? esc(horaDe(x.fim)) : "aberto"}`).join(", ")} (${esc(expHoras(o.min))})`).join("<br>")}</div></details></td>
      <td style="text-align:right">${r.dias.length}</td><td style="text-align:right">${esc(expHoras(r.total))}</td><td style="text-align:right">${esc(expHoras(Math.round(r.total / r.dias.length)))}</td></tr>`).join("")}</tbody></table></div>`
    : emptyBox("Nenhum dia de trabalho registrado neste mês.");
  return `<section class="card"><div class="sec-h"><h2>Dia de trabalho · hoje</h2><span class="sub">${EXP.abertos.length} com o dia aberto</span></div>
    <div class="list">${hoje || emptyBox("Ninguém com acesso ainda.")}</div>
    <p class="tip" style="margin-top:10px">Cada pessoa toca em "Iniciar dia" no Início do CRM e em "Encerrar dia" no fim. O celular da empresa ligado a ela (aba Celulares) só tem a posição guardada com o dia aberto.</p></section>
    <section class="card"><div class="sec-h"><h2>Dias trabalhados</h2><input type="month" id="exp-mes" value="${esc(EXP.mes)}" max="${esc(expMesHoje())}" style="min-height:40px;border:1px solid var(--line);border-radius:10px;padding:6px 10px;background:var(--surface);color:var(--ink)"></div>
    ${tabela}</section>`;
}

function shExpEncerrar(id) {
  const x = EXP.abertos.find(r => r.id === id);
  const agora = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date()).replace(" ", "T");
  return {
    form: true,
    title: () => "Encerrar o dia",
    body: () => x ? `<form id="sheet-form" class="form" novalidate>
      <p class="wide" style="margin:0"><b>${esc(x.nome)}</b> começou ${esc(expQuando(x.inicio))}.</p>
      <label class="wide">Terminou em<input type="datetime-local" name="fim" value="${esc(agora)}" required></label>
      ${area("Observação (opcional)", "obs", "", 2)}
      <p class="tip wide" style="margin:0">Use quando a pessoa esqueceu de encerrar. O horário fica registrado como encerrado por você.</p></form>` : gone(),
    foot: () => x ? saveFoot("Encerrar dia") : "",
    mount: w => w.querySelector("#sheet-form")?.addEventListener("submit", async e => {
      e.preventDefault();
      const v = formVals(e.target); if (!v.fim) return toast("Informe o horário.", true);
      const fim = new Date(v.fim + ":00-03:00");
      if (isNaN(fim) || fim < new Date(x.inicio)) return toast("O fim não pode ser antes do início.", true);
      const { error } = await expSB().rpc("exp_encerrar", { p_id: x.id, p_fim: fim.toISOString(), p_obs: v.obs || "" });
      if (error) return toast("Não foi possível encerrar: " + error.message, true);
      toast("Dia encerrado."); closeSheet(); expCarregar(true);
    })
  };
}

document.addEventListener("click", async e => {
  const el = e.target.closest("[data-act]"); if (!el) return;
  const a = el.dataset.act; if (!a.startsWith("exp-")) return;
  const sb = expSB(); if (!sb || !expOn()) return;
  if (a === "exp-iniciar") {
    EXP.ocupado = true; render();
    const pos = await expPosicao();
    const { data, error } = await sb.rpc("exp_iniciar", { p_nome: expMeuNome(), p_lat: pos?.lat ?? null, p_lng: pos?.lng ?? null });
    EXP.ocupado = false;
    if (error) { toast("Não foi possível iniciar o dia: " + error.message, true); render(); return; }
    EXP.meu = data; toast("Dia iniciado. Bom trabalho!"); render();
  } else if (a === "exp-encerrar") {
    if (!(await ask("Encerrar o seu dia de trabalho agora? A localização para de ser registrada.", "Encerrar dia", true))) return;
    EXP.ocupado = true; render();
    const pos = await expPosicao();
    const { error } = await sb.rpc("exp_encerrar", { p_lat: pos?.lat ?? null, p_lng: pos?.lng ?? null });
    EXP.ocupado = false;
    if (error) { toast("Não foi possível encerrar: " + error.message, true); render(); return; }
    EXP.meu = null; toast("Dia encerrado. Até amanhã!"); render();
  } else if (a === "exp-encerrar-de" && S.owner) openSheet(shExpEncerrar(el.dataset.id));
});
document.addEventListener("change", e => { if (e.target.id === "exp-mes" && e.target.value) { EXP.mes = e.target.value; expCarregar(true); } });

(window.VL_READY || Promise.resolve()).then(() => { if (expOn()) expCarregar(true); });

(() => { const st = document.createElement("style"); st.textContent = `.exp-big{width:100%;min-height:52px;font-size:16px;justify-content:center}
.tbl-wrap{overflow-x:auto}.tbl{width:100%;border-collapse:collapse;font-size:14px}.tbl th,.tbl td{padding:9px 8px;border-bottom:1px solid var(--line);vertical-align:top;font-variant-numeric:tabular-nums}.tbl th{font-size:12px;color:var(--muted);text-align:left;font-weight:600}
.tbl summary{cursor:pointer}`; document.head.appendChild(st); })();
