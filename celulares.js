/* =====================================================================
   VisualLoc CRM: Celulares da empresa (só o master)
   Mapa com a última posição de cada celular, o trajeto de um dia,
   o cadastro dos celulares (código para parear o app) e o horário de
   trabalho + aviso que o funcionário aceita no app.
   Lê as tabelas loc_* (supabase-localizacao.sql); as regras do banco
   garantem que só o master vê.
   ===================================================================== */
"use strict";
const CEL = {
  carregou: false, aba: "mapa", aparelhos: [], config: null, consent: [],
  codigo: null, sel: "", dia: "", hist: null, histCarregando: false,
  map: null, mapEl: null, camada: null, ajustar: true, salvando: false,
  app: null, appLink: null, appEnviando: false
};
const CEL_APK = "visualloc-celular.apk";
const celSB = () => window.VL_SB || null;
const celDono = () => !!S.owner && S.mode === "cloud";
const CEL_DIAS = [[1, "Seg"], [2, "Ter"], [3, "Qua"], [4, "Qui"], [5, "Sex"], [6, "Sáb"], [7, "Dom"]];
const celHora = iso => { if (!iso) return ""; const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }); };
const celHoje = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format(new Date());
const celMin = iso => iso ? Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)) : null;
const celHa = m => m == null ? "" : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} dia${m >= 2880 ? "s" : ""}`;
const celPessoas = () => Object.entries(S.acessos || {}).map(([em, a]) => ({ email: em.toLowerCase(), nome: a.nome || em })).sort((a, b) => String(a.nome).localeCompare(String(b.nome), "pt-BR"));
const celPessoaSel = (id, atual) => `<select id="${id}"><option value="">Escolha a pessoa…</option>${celPessoas().map(p => `<option value="${esc(p.email)}"${p.email === String(atual || "").toLowerCase() ? " selected" : ""}>${esc(p.nome)}</option>`).join("")}</select>`;
const celDiaAberto = a => typeof EXP !== "undefined" && (EXP.abertos || []).some(x => x.email === String(a.email || "").toLowerCase());
const celCod = c => c ? c.slice(0, 4) + "-" + c.slice(4) : "";

function celNoHorario(cfg, quando = new Date()) {
  if (!cfg) return false;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(quando).map(x => [x.type, x.value]));
  const dow = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday];
  const hm = `${p.hour}:${p.minute}`;
  return (cfg.dias || []).includes(dow) && hm >= String(cfg.hora_inicio).slice(0, 5) && hm < String(cfg.hora_fim).slice(0, 5);
}

/* Situação de um celular, em palavras. cls: ok (verde), warn (amarelo), late (vermelho) */
function celStatus(a) {
  const cfg = CEL.config, st = a.ultimo_status || {};
  if (!a.ativo) return { cls: "", txt: "Desligado do CRM", vivo: false };
  if (!a.pareado_em) return { cls: "warn", txt: "Esperando o código no celular", vivo: false };
  if (a.consentimento === "retirado") return { cls: "late", txt: "Funcionário retirou o consentimento", vivo: false };
  if (a.consentimento !== "aceito" || (cfg && a.aviso_versao_aceita !== cfg.aviso_versao)) return { cls: "warn", txt: "Falta aceitar o aviso no celular", vivo: false };
  if (st.permissao_precisa === false || st.permissao_tempo_todo === false) return { cls: "late", txt: "Sem permissão de localização", vivo: false };
  if (st.notificacoes === false) return { cls: "late", txt: "Notificação do app desligada (parado)", vivo: false };
  if (st.gps_ligado === false) return { cls: "late", txt: "Localização do celular desligada", vivo: false };
  const contato = celMin(a.ultimo_contato);
  if (contato == null || contato > 30) return { cls: "late", txt: contato == null ? "Sem contato ainda" : `Sem contato há ${celHa(contato)}`, vivo: false };
  if (!a.email) return { cls: "warn", txt: "Escolha com quem está o celular", vivo: false };
  if (!celDiaAberto(a)) return { cls: "", txt: "Dia de trabalho não iniciado", vivo: false };
  const pos = celMin(a.ultima_posicao_em), lim = (cfg?.intervalo_min || 5) * 3;
  if (pos != null && pos <= lim) return { cls: "ok", txt: "Agora", vivo: true };
  return { cls: "warn", txt: pos == null ? "Ainda sem posição hoje" : `Sem posição há ${celHa(pos)}`, vivo: false };
}

/* ---------- app do celular (bucket privado loc-app: só o master lê e envia) ---------- */
async function celAppInfo() {
  const sb = celSB(); if (!sb) return;
  const { data, error } = await sb.storage.from("loc-app").list("", { search: CEL_APK });
  CEL.app = error ? { erro: true } : (data || []).find(f => f.name === CEL_APK) || { falta: true };
}

function celAppCard() {
  const a = CEL.app;
  if (!a) return `<section class="card"><h2>App do celular</h2><p class="muted">Carregando…</p></section>`;
  const enviar = `<button type="button" class="btn" data-act="cel-app-enviar"${CEL.appEnviando ? " disabled" : ""}>${CEL.appEnviando ? "Enviando…" : a.falta ? "Enviar o APK" : "Enviar nova versão"}</button>`;
  if (a.erro) return `<section class="card"><h2>App do celular</h2><p class="tip">Não foi possível ver o arquivo do app agora. Recarregue a página.</p></section>`;
  if (a.falta) return `<section class="card"><h2>App do celular</h2><p class="tip">Envie o arquivo do app (APK) uma vez. Ele fica guardado no CRM e só o master consegue baixar.</p><div class="toolbar">${enviar}</div></section>`;
  const tipoErrado = a.metadata?.mimetype && a.metadata.mimetype !== "application/vnd.android.package-archive";
  const quando = a.updated_at || a.created_at, tam = a.metadata?.size, mb = tam ? (tam < 1048576 ? Math.max(1, Math.round(tam / 1024)) + " KB" : (tam / 1048576).toFixed(1).replace(".", ",") + " MB") : "";
  const link = CEL.appLink ? `<div class="banner" style="margin:10px 0"><p>Link para abrir no celular, válido até ${esc(celHora(CEL.appLink.ate))}:</p><p style="word-break:break-all;font-size:12px" class="muted">${esc(CEL.appLink.url)}</p><div class="toolbar" style="margin:0"><button type="button" class="btn" data-act="cel-app-copiar">Copiar link</button></div></div>` : "";
  return `<section class="card"><div class="sec-h"><h2>App do celular</h2><span class="sub">${[mb, quando ? "enviado " + celHora(quando) : ""].filter(Boolean).map(esc).join(" · ")}</span></div>
    ${tipoErrado ? `<p class="tip" style="color:var(--late)">Este arquivo foi guardado sem o tipo de app, e o Android não oferece instalar. Toque em Enviar nova versão e escolha o mesmo APK de novo.</p>` : ""}
    <div class="toolbar"><button type="button" class="btn primary" data-act="cel-app-baixar">Baixar app</button>${enviar}</div>${link}
    <p class="tip">Abra o link no celular da empresa, instale e digite o código do celular. O link vale por 1 hora; depois é só gerar outro.</p></section>`;
}

/* ---------- dados ---------- */
let celRecarga = 0;
function celRecarregar() { clearTimeout(celRecarga); celRecarga = setTimeout(() => celCarregar().catch(() => {}), 500); }

async function celCarregar() {
  const sb = celSB(); if (!sb || !celDono()) return;
  const [a, c, k] = await Promise.all([
    sb.from("loc_aparelhos").select("*").is("excluido_em", null).order("nome"),
    sb.from("loc_config").select("*").eq("id", 1).maybeSingle(),
    sb.from("loc_consentimentos").select("id, aparelho_id, acao, nome, aviso_versao, em").order("em", { ascending: false }).limit(300)
  ]);
  if (a.error) { CEL.erro = a.error.message; CEL.carregou = true; scheduleRender(); return; }
  CEL.erro = ""; CEL.aparelhos = a.data || []; CEL.config = c.data || null; CEL.consent = k.data || [];
  if (CEL.sel && !CEL.aparelhos.some(x => x.id === CEL.sel)) { CEL.sel = ""; CEL.hist = null; }
  CEL.carregou = true;
  scheduleRender();
}

async function celHistorico() {
  const sb = celSB(); if (!sb || !CEL.sel || !CEL.dia) return;
  CEL.histCarregando = true; render();
  const { data, error } = await sb.rpc("loc_historico", { p_aparelho: CEL.sel, p_dia: CEL.dia });
  CEL.histCarregando = false;
  if (error) { toast("Não foi possível abrir o trajeto.", true); CEL.hist = null; }
  else { CEL.hist = { id: CEL.sel, dia: CEL.dia, pts: data || [] }; CEL.ajustar = true; }
  render();
}

function celTempoReal() {
  const sb = celSB(); if (!sb || celTempoReal.ok) return; celTempoReal.ok = true;
  sb.channel("celulares").on("postgres_changes", { event: "*", schema: "public", table: "loc_aparelhos" }, () => celRecarregar()).subscribe();
  setInterval(() => { if (S.route === "celulares") scheduleRender(); }, 60000); // "há X min" anda sozinho
}

/* ---------- telas ---------- */
function viewCelulares() {
  if (!celDono()) return emptyBox("Só o master vê os celulares da empresa.");
  if (!CEL.carregou) { celCarregar().then(celTempoReal).catch(() => {}); return `<section class="card"><p class="muted">Carregando…</p></section>`; }
  if (CEL.erro) return `<section class="card"><h2>Falta preparar o banco</h2><p class="tip">Rode o arquivo supabase-localizacao.sql no Supabase e recarregue a página.</p><p class="muted">${esc(CEL.erro)}</p></section>`;
  const abas = `<div class="seg" role="group" aria-label="Visão">${[["mapa", "Mapa"], ["lista", "Celulares"], ["regras", "Aviso"]].map(([k, t]) => `<button type="button" data-act="cel-aba" data-v="${k}" aria-pressed="${CEL.aba === k}">${t}</button>`).join("")}</div>`;
  const corpo = CEL.aba === "lista" ? celLista() : CEL.aba === "regras" ? celRegras() : celMapa();
  return `<div class="toolbar">${abas}</div>${corpo}`;
}

function celMapa() {
  const ap = CEL.aparelhos.filter(a => a.ativo);
  if (!ap.length) return `<section class="card"><h2>Nenhum celular cadastrado</h2><p class="tip">Cadastre os celulares da empresa na aba Celulares. Cada um recebe um código para ligar o app.</p><button type="button" class="btn primary" data-act="cel-aba" data-v="lista">${ic("plus")}Cadastrar celular</button></section>`;
  const vivos = ap.filter(a => celStatus(a).vivo).length;
  const linhas = ap.map(a => {
    const st = celStatus(a), b = a.ultimo_status?.bateria;
    return `<div class="row" style="cursor:default"><span class="avatar">${esc(initials(a.nome))}</span><span class="row-main"><strong>${esc(a.nome)}</strong>
      <span class="sub">${esc(a.responsavel || "Sem responsável")}${a.ultima_posicao_em ? " · última posição " + esc(celHora(a.ultima_posicao_em)) : ""}</span>
      <span class="chips"><span class="chip ${st.cls}">${esc(st.txt)}</span>${b != null ? `<span class="chip${b <= 15 ? " late" : ""}">bateria ${esc(b)}%</span>` : ""}${a.ultima_precisao && st.vivo ? `<span class="chip">precisão ${esc(fmtDist(Math.round(a.ultima_precisao)))}</span>` : ""}</span></span>
      <button type="button" class="btn" data-act="cel-trajeto" data-id="${esc(a.id)}">Trajeto</button></div>`;
  }).join("");
  const sel = CEL.aparelhos.find(a => a.id === CEL.sel);
  const h = CEL.hist && CEL.hist.id === CEL.sel && CEL.hist.dia === CEL.dia ? CEL.hist : null;
  let resumo = "";
  if (CEL.histCarregando) resumo = `<p class="muted">Carregando o trajeto…</p>`;
  else if (h) {
    let km = 0; for (let i = 1; i < h.pts.length; i++) km += distM({ lat: h.pts[i - 1].lat, lng: h.pts[i - 1].lng }, { lat: h.pts[i].lat, lng: h.pts[i].lng });
    resumo = h.pts.length ? `<p class="tip">${h.pts.length} posições, das ${esc(horaDe(h.pts[0].capturada_em))} às ${esc(horaDe(h.pts[h.pts.length - 1].capturada_em))}, cerca de ${esc(fmtDist(km))} percorridos.</p>` : `<p class="tip">Nenhuma posição nesse dia.</p>`;
  }
  const trajeto = sel ? `<section class="card"><div class="sec-h"><h2>Trajeto: ${esc(sel.nome)}</h2><button type="button" class="link" data-act="cel-trajeto-fechar">Fechar</button></div>
    <div class="form cel-form"><label>Dia<input type="date" id="cel-dia" value="${esc(CEL.dia)}" max="${esc(celHoje())}"></label></div>${resumo}
    <p class="muted" style="font-size:12px">Cada trajeto aberto fica registrado.</p></section>` : "";
  return `<section class="card"><div class="sec-h"><h2>Celulares no mapa</h2><span class="sub">${vivos} de ${ap.length} enviando agora</span></div>
    <div id="cel-mapa-slot" style="height:440px;border-radius:12px;overflow:hidden;background:var(--surface-2,#eef1f5)"></div>
    <p class="tip" style="margin:8px 0 0">Verde: enviando agora · Cinza: dia não iniciado ou sem sinal · Linha: trajeto do dia escolhido.</p></section>
    ${trajeto}
    <section class="card"><h2 style="margin-bottom:10px">Situação</h2><div class="list">${linhas}</div>
    <p class="tip" style="margin-top:10px">Sem horário fixo: a posição só é guardada enquanto a pessoa com o celular estiver com o dia aberto (Iniciar dia / Encerrar dia no Início do CRM). A notificação do app fica sempre visível no celular.</p></section>`;
}

function celLista() {
  if (!CEL.app) celAppInfo().then(render).catch(() => {});
  const form = celAppCard() + `<section class="card"><h2>Cadastrar celular</h2>
    <div class="form cel-form"><label>Nome do celular<input id="cel-novo-nome" maxlength="40" placeholder="Ex.: Celular 3"></label><label>Com quem está${celPessoaSel("cel-novo-resp", "")}</label></div>
    <div class="toolbar" style="margin-top:12px"><button type="button" class="btn primary" data-act="cel-novo"${CEL.salvando ? " disabled" : ""}>${ic("plus")}Cadastrar e gerar código</button></div>
    <p class="tip">Instale o app no celular, abra e digite o código. O funcionário lê o aviso, aceita e libera a localização uma vez só.</p></section>`;
  const itens = CEL.aparelhos.map(a => {
    const st = celStatus(a), cod = CEL.codigo && CEL.codigo.id === a.id ? CEL.codigo : null;
    const hist = CEL.consent.filter(k => k.aparelho_id === a.id).slice(0, 5);
    const app = [a.modelo, a.versao_app ? "app " + a.versao_app : ""].filter(Boolean).join(" · ");
    return `<section class="card"><div class="sec-h"><h2>${esc(a.nome)}</h2><span class="chip ${st.cls}">${esc(st.txt)}</span></div>
      ${app ? `<p class="sub">${esc(app)}</p>` : ""}
      <div class="cel-linha"><label>Com quem está${celPessoaSel("cel-resp-" + a.id, a.email)}</label>${!a.email && a.responsavel ? `<p class="tip" style="margin:0;flex-basis:100%">Antes estava escrito: ${esc(a.responsavel)}. Escolha a pessoa na lista.</p>` : ""}<button type="button" class="btn" data-act="cel-resp" data-id="${esc(a.id)}">Salvar</button></div>
      ${cod ? `<div class="banner" style="margin:10px 0"><p>Código para o app: <strong style="font-size:26px;letter-spacing:3px;font-family:ui-monospace,monospace">${esc(celCod(cod.cod))}</strong></p><p class="tip" style="margin:0">Vale por 24 horas e serve uma vez só. Ele não aparece de novo depois que você sair desta tela.</p></div>` : ""}
      ${a.consentimento !== "pendente" || a.aceito_em ? `<p class="tip">${a.aceito_em ? `Aviso aceito por ${esc(a.aceito_por)} em ${esc(celHora(a.aceito_em))} (versão ${esc(a.aviso_versao_aceita)}).` : ""}</p>` : ""}
      ${hist.length ? `<details><summary class="muted">Histórico do consentimento</summary><ul>${hist.map(k => `<li>${esc(celHora(k.em))}: ${k.acao === "aceitou" ? "aceitou" : "retirou"}${k.nome ? " (" + esc(k.nome) + ")" : ""}, aviso versão ${esc(k.aviso_versao)}</li>`).join("")}</ul></details>` : ""}
      <div class="toolbar">
        <button type="button" class="btn" data-act="cel-codigo" data-id="${esc(a.id)}">${a.pareado_em ? "Trocar de celular (código novo)" : "Gerar código"}</button>
        <button type="button" class="btn" data-act="cel-ativo" data-id="${esc(a.id)}" data-v="${a.ativo ? "0" : "1"}">${a.ativo ? "Desligar do CRM" : "Religar"}</button>
        <button type="button" class="btn danger" data-act="cel-excluir" data-id="${esc(a.id)}">Excluir</button>
      </div></section>`;
  }).join("");
  return form + (itens || `<section class="card"><p class="muted">Nenhum celular cadastrado ainda.</p></section>`);
}

function celRegras() {
  const c = CEL.config;
  if (!c) return `<section class="card"><p class="muted">Configuração não encontrada. Rode o supabase-localizacao.sql de novo.</p></section>`;
  return `<section class="card"><h2>Quando o app envia a localização</h2>
    <div class="form cel-form">
    <p class="tip wide" style="margin:0">Sem horário fixo: o app fica ligado e a posição só é guardada enquanto a pessoa estiver com o dia de trabalho aberto no CRM (Iniciar dia / Encerrar dia).</p>
    <label>Envia a posição a cada<select id="cel-int">${[1, 2, 5, 10, 15, 30].map(m => `<option value="${m}"${c.intervalo_min === m ? " selected" : ""}>${m} min</option>`).join("")}</select></label>
    <label>Guarda as posições por<select id="cel-ret">${[30, 60, 90, 180, 365].map(d => `<option value="${d}"${c.retencao_dias === d ? " selected" : ""}>${d} dias</option>`).join("")}</select></label>
    <label class="wide">Aviso que o funcionário lê e aceita no app<textarea id="cel-aviso" rows="12">${esc(c.aviso_texto)}</textarea></label>
    </div>
    <p class="tip" style="margin-top:10px">{intervalo} e {retencao} são trocados pelos valores acima. Versão atual do aviso: ${esc(c.aviso_versao)}.</p>
    <p class="tip">Ao salvar uma mudança, cada celular mostra o aviso de novo e só volta a enviar depois que o funcionário aceitar.</p>
    <button type="button" class="btn primary" data-act="cel-regras"${CEL.salvando ? " disabled" : ""}>Salvar</button></section>`;
}

/* ---------- mapa (o mesmo mapa é reaproveitado entre as atualizações da tela) ---------- */
async function celDepoisRender() {
  const slot = document.getElementById("cel-mapa-slot"); if (!slot) return;
  try { await loadLeaflet(); } catch { slot.innerHTML = `<p class="tip" style="padding:16px">Não foi possível carregar o mapa. Verifique a internet.</p>`; return; }
  if (!document.body.contains(slot)) return;
  if (!CEL.mapEl) { CEL.mapEl = document.createElement("div"); CEL.mapEl.style.cssText = "width:100%;height:100%"; }
  if (CEL.mapEl.parentNode !== slot) slot.appendChild(CEL.mapEl);
  if (!CEL.map) {
    CEL.map = L.map(CEL.mapEl);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(CEL.map);
    CEL.camada = L.layerGroup().addTo(CEL.map);
    CEL.map.setView([-23.55, -46.63], 10);
  }
  CEL.map.invalidateSize();
  celDesenhar();
}

function celDesenhar() {
  const m = CEL.map; if (!m) return;
  CEL.camada.clearLayers();
  const pts = [];
  const h = CEL.hist && CEL.hist.id === CEL.sel && CEL.hist.dia === CEL.dia ? CEL.hist : null;
  if (h && h.pts.length) {
    const linha = h.pts.map(p => [p.lat, p.lng]);
    L.polyline(linha, { color: "#0E7C86", weight: 4, opacity: .85 }).addTo(CEL.camada);
    h.pts.forEach((p, i) => {
      const ponta = i === 0 || i === h.pts.length - 1;
      L.circleMarker([p.lat, p.lng], { radius: ponta ? 7 : 3, color: "#fff", weight: ponta ? 2 : 1, fillColor: i === 0 ? "#16a34a" : ponta ? "#dc2626" : "#0E7C86", fillOpacity: 1 })
        .addTo(CEL.camada).bindTooltip(`${esc(horaDe(p.capturada_em))}${p.precisao ? " · ±" + esc(fmtDist(Math.round(p.precisao))) : ""}`);
    });
    pts.push(...linha);
  }
  CEL.aparelhos.filter(a => a.ativo && a.ultima_lat != null).forEach(a => {
    const st = celStatus(a);
    if (h && a.id !== h.id) return;
    if (!h) pts.push([a.ultima_lat, a.ultima_lng]);
    L.circleMarker([a.ultima_lat, a.ultima_lng], { radius: 9, color: "#fff", weight: 2, fillColor: st.vivo ? "#16a34a" : "#9ca3af", fillOpacity: 1 })
      .addTo(CEL.camada)
      .bindTooltip(esc(a.nome) + (st.vivo ? "" : " · " + esc(st.txt)), { permanent: true, direction: "top", offset: [0, -8] });
  });
  if (CEL.ajustar && pts.length) { m.fitBounds(pts, { padding: [40, 40], maxZoom: 16 }); CEL.ajustar = false; }
}

/* Pede a senha da conta do master antes de excluir. Devolve a senha digitada ou null se cancelar. */
function celPedirSenha(msg) {
  return new Promise(res => {
    const c = document.getElementById("confirm"), prev = document.activeElement;
    c.hidden = false;
    c.innerHTML = `<div class="scrim"></div><div class="dlg" role="alertdialog" aria-modal="true" aria-labelledby="cel-dlg-t"><p id="cel-dlg-t">${esc(msg)}</p>
      <div class="form" style="margin:12px 0 0;grid-template-columns:1fr"><label>Senha da sua conta<input type="password" id="cel-senha" autocomplete="current-password"></label></div>
      <div class="dlg-a"><button type="button" class="btn" id="cel-dlg-no">Cancelar</button><button type="button" class="btn danger-fill" id="cel-dlg-yes">Excluir</button></div></div>`;
    const inp = document.getElementById("cel-senha");
    const done = v => { c.hidden = true; c.innerHTML = ""; c.onkeydown = null; prev?.focus?.({ preventScroll: true }); res(v); };
    document.getElementById("cel-dlg-no").onclick = () => done(null);
    document.getElementById("cel-dlg-yes").onclick = () => { if (inp.value) done(inp.value); else inp.focus(); };
    c.onkeydown = e => { if (e.key === "Escape") { e.stopPropagation(); done(null); } else if (e.key === "Enter" && inp.value) done(inp.value); };
    inp.focus();
  });
}

async function celExcluir(sb, id) {
  const ap = CEL.aparelhos.find(x => x.id === id); if (!ap) return;
  if (!(await ask(`Tem certeza que quer excluir ${ap.nome}? O celular para de enviar e as posições dele são apagadas. Os registros de aceite e retirada do aviso ficam guardados, porque são a prova exigida pela LGPD.`, "Continuar", true))) return;
  const senha = await celPedirSenha(`Para excluir ${ap.nome}, digite a senha da sua conta.`);
  if (!senha) return;
  const { data: u } = await sb.auth.getUser();
  const email = u?.user?.email;
  if (!email) { toast("Não foi possível confirmar sua conta. Entre de novo e tente outra vez.", true); return; }
  const { error: e1 } = await sb.auth.signInWithPassword({ email, password: senha });
  if (e1) { toast("Senha incorreta. Nada foi excluído.", true); return; }
  const { data, error } = await sb.rpc("loc_excluir_aparelho", { p_aparelho: id });
  if (error || data?.erro) { toast("Não foi possível excluir o celular.", true); return; }
  if (CEL.sel === id) { CEL.sel = ""; CEL.hist = null; }
  toast(`${ap.nome} foi excluído.`);
  await celCarregar();
}

/* ---------- ações ---------- */
/* O seletor de arquivo é criado fora da tela: se o CRM redesenhar a aba enquanto a janela de
   arquivos está aberta, o arquivo escolhido não se perde. */
function celEscolherApk() {
  const inp = document.createElement("input");
  inp.type = "file"; // sem filtro: no Windows o filtro por tipo esconde o .apk
  inp.onchange = () => celEnviarApk(inp.files?.[0]);
  CEL.apkInput = inp; inp.click();
}

async function celEnviarApk(f) {
  const sb = celSB(); if (!sb || !celDono() || !f) return;
  // Confere pelo conteúdo (todo APK começa como um zip: "PK"), não pelo tipo que o navegador informa.
  let pk = false; try { const b = new Uint8Array(await f.slice(0, 2).arrayBuffer()); pk = b[0] === 0x50 && b[1] === 0x4b; } catch {}
  if (!pk) { toast(`"${f.name}" não é o arquivo do app. Escolha o visualloc-celular.apk.`, true); return; }
  if (f.size > 50 * 1048576) { toast("O arquivo passa de 50 MB.", true); return; }
  if (CEL.app && !CEL.app.falta && !(await ask("Trocar o app guardado por este arquivo? Os próximos downloads vão pegar a versão nova.", "Trocar", false))) return;
  CEL.appEnviando = true; render();
  try {
    // O navegador manda o .apk sem tipo; sem o tipo certo o Android abre "Abrir com" em vez de instalar.
    const apk = new Blob([f], { type: "application/vnd.android.package-archive" });
    const { error } = await sb.storage.from("loc-app").upload(CEL_APK, apk, { upsert: true, contentType: "application/vnd.android.package-archive" });
    CEL.appLink = null;
    if (error) toast("Não foi possível enviar o APK: " + (error.message || "erro desconhecido"), true);
    else { toast("App guardado. Já pode usar o Baixar app."); try { await celAppInfo(); } catch {} }
  } catch (e) { toast("Não foi possível enviar o APK: " + (e?.message || "sem conexão"), true); }
  finally { CEL.appEnviando = false; render(); }
}

document.addEventListener("click", async e => {
  const el = e.target.closest("[data-act]"); if (!el) return;
  const a = el.dataset.act, id = el.dataset.id; if (!a.startsWith("cel-")) return;
  if (a === "cel-instalar") {
    const sb = celSB(); if (!sb) return;
    const { data, error } = await sb.storage.from("loc-app").createSignedUrl(CEL_APK, 900, { download: CEL_APK });
    if (error || !data?.signedUrl) { toast("O app ainda não está liberado para download. Fale com o responsável pelo CRM.", true); return; }
    location.href = data.signedUrl; return;
  }
  const sb = celSB(); if (!sb || !celDono()) return;
  switch (a) {
    case "cel-aba": CEL.aba = el.dataset.v; CEL.codigo = null; CEL.ajustar = true; render(); break;
    case "cel-trajeto": CEL.sel = id; CEL.dia = CEL.dia || celHoje(); CEL.aba = "mapa"; celHistorico(); break;
    case "cel-trajeto-fechar": CEL.sel = ""; CEL.hist = null; CEL.ajustar = true; render(); break;
    case "cel-app-baixar": {
      const { data, error } = await sb.storage.from("loc-app").createSignedUrl(CEL_APK, 3600, { download: CEL_APK });
      if (error || !data?.signedUrl) { toast("Não foi possível gerar o link do app.", true); break; }
      CEL.appLink = { url: data.signedUrl, ate: new Date(Date.now() + 3600e3).toISOString() };
      render(); location.href = data.signedUrl; break;
    }
    case "cel-app-enviar": celEscolherApk(); break;
    case "cel-excluir": await celExcluir(sb, id); break;
    case "cel-app-copiar": {
      try { await navigator.clipboard.writeText(CEL.appLink.url); toast("Link copiado."); } catch { toast("Não deu para copiar. Selecione o link e copie.", true); }
      break;
    }
    case "cel-novo": {
      const nome = (document.getElementById("cel-novo-nome")?.value || "").trim().slice(0, 40);
      const email = document.getElementById("cel-novo-resp")?.value || "";
      const resp = celPessoas().find(p => p.email === email)?.nome || "";
      if (!nome) { toast("Dê um nome ao celular.", true); break; }
      if (!email) { toast("Escolha com quem o celular vai ficar.", true); break; }
      CEL.salvando = true; render();
      const { data, error } = await sb.from("loc_aparelhos").insert({ nome, responsavel: resp, email }).select().single();
      if (error) { CEL.salvando = false; toast("Não foi possível cadastrar.", true); render(); break; }
      const c = await sb.rpc("loc_novo_codigo", { p_aparelho: data.id });
      CEL.salvando = false;
      if (c.error) toast("Cadastrado, mas o código não foi gerado. Tente de novo.", true); else CEL.codigo = { id: data.id, cod: c.data };
      await celCarregar(); break;
    }
    case "cel-codigo": {
      const ap = CEL.aparelhos.find(x => x.id === id);
      if (ap?.pareado_em && !(await ask(`Gerar um código novo para ${ap.nome}? O celular que está ligado agora para de enviar até alguém digitar o código novo.`, "Gerar código", true))) break;
      const c = await sb.rpc("loc_novo_codigo", { p_aparelho: id });
      if (c.error) { toast("Não foi possível gerar o código.", true); break; }
      CEL.codigo = { id, cod: c.data }; await celCarregar(); break;
    }
    case "cel-ativo": {
      const ap = CEL.aparelhos.find(x => x.id === id), ligar = el.dataset.v === "1";
      if (!ligar && !(await ask(`Desligar ${ap?.nome || "este celular"} do CRM? O app para de enviar e o histórico continua guardado.`, "Desligar", true))) break;
      const { error } = await sb.from("loc_aparelhos").update({ ativo: ligar }).eq("id", id);
      if (error) toast("Não foi possível salvar.", true); else { toast(ligar ? "Celular religado. Gere um código se o app pedir." : "Celular desligado."); celCarregar(); }
      break;
    }
    case "cel-resp": {
      const email = document.getElementById("cel-resp-" + id)?.value || "";
      if (!email) { toast("Escolha a pessoa.", true); break; }
      const v = celPessoas().find(p => p.email === email)?.nome || "";
      const { error } = await sb.from("loc_aparelhos").update({ responsavel: v, email }).eq("id", id);
      if (error) toast("Não foi possível salvar.", true); else { toast("Salvo."); celCarregar(); }
      break;
    }
    case "cel-regras": {
      const dias = [1, 2, 3, 4, 5, 6, 7], ini = "00:00", fim = "23:59";
      const intervalo = +document.getElementById("cel-int")?.value, ret = +document.getElementById("cel-ret")?.value;
      const aviso = (document.getElementById("cel-aviso")?.value || "").trim();
      if (!dias.length) { toast("Escolha pelo menos um dia.", true); break; }
      if (!ini || !fim || fim <= ini) { toast("O horário final precisa ser depois do inicial.", true); break; }
      if (aviso.length < 80) { toast("O aviso está curto demais. Explique o que é coletado, para quê e quem vê.", true); break; }
      if (!(await ask("Salvar? Cada celular vai mostrar o aviso de novo e só volta a enviar depois do aceite do funcionário.", "Salvar"))) break;
      CEL.salvando = true; render();
      const { error } = await sb.from("loc_config").update({ dias, hora_inicio: ini, hora_fim: fim, intervalo_min: intervalo, retencao_dias: ret, aviso_texto: aviso }).eq("id", 1);
      CEL.salvando = false;
      if (error) toast("Não foi possível salvar.", true); else toast("Salvo. Os celulares vão pedir o aceite de novo.");
      celCarregar(); break;
    }
  }
});
document.addEventListener("change", e => {
  if (e.target.id === "cel-dia") { CEL.dia = e.target.value; if (CEL.dia) celHistorico(); }
});

/* Botão "Instalar app" na tela inicial de quem não é master: só baixa o app, não mostra localização nenhuma. */
function celBotaoInstalar() {
  if (S.mode !== "cloud" || S.owner || !S.uid || !celSB()) return;
  const ok = typeof routeOk === "function" ? routeOk : () => true;
  const inicio = ok("inicio") ? "inicio" : ["leads", "pedidos", "agenda", "tarefas", "estoque", "clientes", "relatorios"].find(ok);
  if (S.route !== inicio) return;
  const view = document.getElementById("view"); if (!view || view.querySelector("#cel-instalar")) return;
  const card = document.createElement("section");
  card.className = "card"; card.id = "cel-instalar";
  card.innerHTML = `<div class="sec-h"><h2>App do celular da empresa</h2></div>
    <p class="tip">Abra o CRM no celular da empresa e toque em Instalar. Depois abra o app e digite o código que o responsável passou.</p>
    <div class="toolbar" style="margin:0"><button type="button" class="btn primary" data-act="cel-instalar">Instalar app</button></div>`;
  view.prepend(card);
}

/* Liga o mapa depois que a tela é desenhada (sem mexer no render do CRM) */
new MutationObserver(() => { celBotaoInstalar(); if (S.route === "celulares" && document.getElementById("cel-mapa-slot")) celDepoisRender(); })
  .observe(document.getElementById("view") || document.body, { childList: true });

(window.VL_READY || Promise.resolve()).then(() => { if (celDono()) celCarregar().then(celTempoReal).catch(() => {}); });

/* cores das situações */
(() => { const st = document.createElement("style"); st.textContent = `.chip.ok{--tone:var(--ok)}.chip.warn{--tone:var(--warn)}.chip.late{--tone:var(--late)}
.cel-form{margin:4px 0 0}.cel-form textarea{min-height:240px;line-height:1.5}
.cel-dias label{flex:1 1 64px;min-width:64px}
.cel-linha{display:flex;flex-wrap:wrap;gap:10px;align-items:end;margin:10px 0}
.cel-linha label{flex:1 1 220px;display:grid;gap:6px;font-size:13px;font-weight:600;color:var(--muted)}
.cel-linha input{width:100%;min-width:0;border:1px solid var(--line);background:var(--surface);border-radius:10px;padding:10px 11px;color:var(--ink);min-height:44px;font-weight:500}
@media(max-width:640px){.cel-form{grid-template-columns:1fr}}`; document.head.appendChild(st); })();
