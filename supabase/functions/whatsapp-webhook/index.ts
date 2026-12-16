// =====================================================================
// VisualLoc CRM — função "whatsapp-webhook" (Supabase Edge Function)
// Recebe da API Cloud da Meta (WhatsApp Business DA EMPRESA):
//   • messages            mensagens dos clientes, status de entrega, cliente apagou
//   • smb_message_echoes  mensagens que o atendente mandou pelo app (modo coexistência),
//                         inclusive quando ele apaga ou edita
//   • history             histórico importado na conexão (fica guardado cru por enquanto)
// Tudo é gravado primeiro cru em wa_eventos. Nada é apagado: "apagar" vira
// apagada_em / apagada_por, e editar guarda o texto anterior em wa_edicoes.
// Continua criando/atualizando o lead como a versão anterior fazia.
//
// Secrets (Supabase > Edge Functions > Secrets):
//   WHATSAPP_VERIFY_TOKEN  texto que você inventa e cola também na Meta
//   WHATSAPP_APP_SECRET    "App secret" do app na Meta (confere a assinatura)
//   WHATSAPP_TOKEN         token permanente do usuário do sistema (só para baixar mídia)
// Deixe "Verify JWT" desligado: quem chama é a Meta, protegida pela assinatura.
// =====================================================================

const SB_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const VERIFY = Deno.env.get("WHATSAPP_VERIFY_TOKEN") ?? "";
const SECRET = Deno.env.get("WHATSAPP_APP_SECRET") ?? "";
const TOKEN = Deno.env.get("WHATSAPP_TOKEN") ?? "";
const GRAPH = "https://graph.facebook.com/v21.0";
const BUCKET = "whatsapp-midia";

// deno-lint-ignore no-explicit-any
type J = any;

const txt = (v: unknown, n = 300) => String(v ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim().slice(0, n);
const dig = (v: unknown) => String(v ?? "").replace(/\D/g, "").slice(0, 20);
const agoraSP = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(new Date());
const quando = (ts: unknown) => { const n = Number(ts); return new Date(Number.isFinite(n) && n > 0 ? n * 1000 : Date.now()).toISOString(); };

const rest = (path: string, init: RequestInit = {}) =>
  fetch(SB_URL + "/rest/v1/" + path, {
    ...init,
    headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });

async function ok(r: Response, onde: string) {
  if (!r.ok) console.error("whatsapp-webhook", onde, r.status, (await r.text()).slice(0, 500));
  return r.ok;
}

async function assinaturaOk(req: Request, corpo: string): Promise<boolean> {
  if (!SECRET) return false;
  const sig = req.headers.get("x-hub-signature-256") ?? "";
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(corpo));
  const hex = "sha256=" + Array.from(new Uint8Array(mac)).map((x) => x.toString(16).padStart(2, "0")).join("");
  if (hex.length !== sig.length) return false;
  let d = 0;
  for (let i = 0; i < hex.length; i++) d |= hex.charCodeAt(i) ^ sig.charCodeAt(i);
  return d === 0;
}

// ---------- conteúdo de uma mensagem ----------
const MIDIAS = ["image", "audio", "video", "document", "sticker"];

function conteudo(m: J): { texto: string; midia: J | null; previa: string } {
  const t = txt(m.type, 30);
  if (t === "text") { const s = txt(m.text?.body, 4096); return { texto: s, midia: null, previa: s }; }
  if (MIDIAS.includes(t)) {
    const o = m[t] ?? {};
    const legenda = txt(o.caption, 1024);
    return { texto: legenda, midia: { media_id: txt(o.id, 100), mime: txt(o.mime_type, 100), nome: txt(o.filename, 200), legenda }, previa: legenda || "[" + t + "]" };
  }
  if (t === "location") { const s = `${m.location?.latitude ?? ""},${m.location?.longitude ?? ""} ${txt(m.location?.name, 200)}`.trim(); return { texto: s, midia: null, previa: "[localização]" }; }
  if (t === "button") { const s = txt(m.button?.text, 500); return { texto: s, midia: null, previa: s }; }
  if (t === "interactive") { const r = m.interactive?.button_reply ?? m.interactive?.list_reply ?? {}; const s = txt(r.title, 500); return { texto: s, midia: null, previa: s }; }
  if (t === "reaction") { const s = txt(m.reaction?.emoji, 20); return { texto: s, midia: null, previa: "reagiu " + s }; }
  return { texto: "", midia: null, previa: "[" + t + "]" };
}

// Baixa a mídia na Meta (o link dela expira) e guarda no bucket privado
async function guardarMidia(midia: J, wamid: string) {
  if (!TOKEN || !midia?.media_id) return midia;
  try {
    const info = await fetch(`${GRAPH}/${encodeURIComponent(midia.media_id)}`, { headers: { Authorization: "Bearer " + TOKEN } });
    if (!info.ok) return midia;
    const { url, mime_type } = await info.json();
    if (!url) return midia;
    const arq = await fetch(url, { headers: { Authorization: "Bearer " + TOKEN } });
    if (!arq.ok) return midia;
    const caminho = `${new Date().toISOString().slice(0, 7)}/${wamid.replace(/[^A-Za-z0-9_-]/g, "_")}`;
    const up = await fetch(`${SB_URL}/storage/v1/object/${BUCKET}/${caminho}`, {
      method: "POST",
      headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": mime_type || midia.mime || "application/octet-stream", "x-upsert": "false" },
      body: await arq.arrayBuffer(),
    });
    if (up.ok || up.status === 409) return { ...midia, arquivo: `${BUCKET}/${caminho}` };
  } catch (e) {
    console.error("whatsapp-webhook midia", String(e));
  }
  return midia;
}

// ---------- gravação ----------
type Linha = { id: string; waba: string; numero: string };

async function gravarMensagem(l: Linha, m: J, op: { direcao: "entrada" | "saida"; origem: "cliente" | "app"; cliente: string; nome: string }) {
  const wamid = txt(m.id, 200);
  if (!wamid || !op.cliente) return;
  const ja = await rest(`wa_mensagens?select=id&wamid=eq.${encodeURIComponent(wamid)}&limit=1`);
  if (ja.ok && (await ja.json()).length) return; // reenvio da Meta: já gravada
  const em = quando(m.timestamp);
  const c = conteudo(m);
  const r = await rest("rpc/wa_conversa_tocar", {
    method: "POST",
    body: JSON.stringify({ p_linha: l.id, p_waba: l.waba, p_numero: l.numero, p_wa_id: op.cliente, p_nome: op.nome, p_em: em, p_previa: c.previa, p_entrada: op.direcao === "entrada" }),
  });
  if (!(await ok(r, "conversa"))) return;
  const conversa = await r.json();
  const midia = c.midia ? await guardarMidia(c.midia, wamid) : null;
  await ok(await rest("wa_mensagens?on_conflict=wamid", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify({
      wamid, conversa_id: conversa, linha_id: l.id, direcao: op.direcao, origem: op.origem,
      tipo: txt(m.type, 30), texto: c.texto, midia, contexto_wamid: txt(m.context?.id, 200) || null,
      enviada_em: em, payload: m,
    }),
  }), "mensagem");
}

async function marcarApagada(original: string, por: "cliente" | "atendente", ts: unknown) {
  if (!original) return;
  await ok(await rest(`wa_mensagens?wamid=eq.${encodeURIComponent(original)}&apagada_em=is.null`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ apagada_em: quando(ts), apagada_por: por }),
  }), "apagada");
}

async function registrarEdicao(ev: J) {
  const original = txt(ev.edit?.original_message_id, 200);
  if (!original) return;
  const r = await rest(`wa_mensagens?select=id,texto,editada_em&wamid=eq.${encodeURIComponent(original)}&limit=1`);
  const rows = r.ok ? await r.json() : [];
  if (!rows.length) return; // original de antes da integração: fica só em wa_eventos
  const novo = conteudo(ev.edit?.message ?? {}).texto;
  // texto anterior = último texto editado, ou o original
  const ult = await rest(`wa_edicoes?select=texto_novo&mensagem_id=eq.${rows[0].id}&order=editada_em.desc&limit=1`);
  const ant = ult.ok ? (await ult.json())[0]?.texto_novo ?? rows[0].texto : rows[0].texto;
  const em = quando(ev.timestamp);
  await ok(await rest("wa_edicoes", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ mensagem_id: rows[0].id, texto_anterior: ant, texto_novo: novo, editada_em: em, payload: ev }) }), "edicao");
  await ok(await rest(`wa_mensagens?id=eq.${rows[0].id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ editada_em: em }) }), "editada");
}

// status só avança: sent -> delivered -> read (failed vale sempre)
const ANTES: Record<string, string> = { sent: "status.is.null", delivered: "status.is.null,status.eq.sent", read: "status.is.null,status.eq.sent,status.eq.delivered" };
async function atualizarStatus(s: J) {
  const wamid = txt(s.id, 200), st = txt(s.status, 20);
  if (!wamid || !st) return;
  const filtro = st === "failed" ? "" : ANTES[st] ? `&or=(${ANTES[st]})` : null;
  if (filtro === null) return;
  await ok(await rest(`wa_mensagens?wamid=eq.${encodeURIComponent(wamid)}${filtro}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ status: st, status_em: quando(s.timestamp), ...(s.errors ? { erro: s.errors } : {}) }),
  }), "status");
}

// ---------- lead (comportamento da versão anterior) ----------
async function salvarLead(tel: string, nome: string, mensagem: string) {
  const d = tel.replace(/\D/g, ""); const telKey = d.length >= 8 ? d.slice(-9) : ""; const agora = agoraSP();
  if (telKey) {
    const desde = new Date(Date.now() - 24 * 3600e3).toISOString();
    const r = await rest("docs?select=id,data&col=eq.leads&data->>telKey=eq." + telKey + "&updated_at=gte." + encodeURIComponent(desde) + "&limit=1");
    const rows = r.ok ? await r.json() : [];
    if (rows.length) {
      const x = rows[0].data ?? {};
      const novo = { ...x, mensagem: [x.mensagem, mensagem].filter(Boolean).join("\n").slice(0, 3000), log: [...(Array.isArray(x.log) ? x.log : []), { em: agora, por: "", txt: "Nova mensagem no WhatsApp" }].slice(-25) };
      await rest("docs?col=eq.leads&id=eq." + encodeURIComponent(rows[0].id), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ data: novo, updated_at: new Date().toISOString() }) });
      return;
    }
  }
  const data = { nome: nome || tel, telefone: tel, email: "", telKey, empresa: "", cidade: "", tipo: "WhatsApp", canal: "WhatsApp", formato: "", dataEvento: "", mensagem, comoChegou: "Direto", paginaEntrada: "", paginaEnvio: "", utm: { source: "", medium: "", campaign: "", term: "", content: "" }, referrer: "", gclid: "", variacao: "", etapa: "Novo", etapaEm: agora, criadoEm: agora, criadoPor: "", origemDado: "whatsapp", log: [{ em: agora, por: "", txt: "Chegou pelo WhatsApp (webhook)" }] };
  await ok(await rest("docs", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ col: "leads", id: crypto.randomUUID(), data }) }), "lead");
}

// ---------- roteamento por campo ----------
async function processar(waba: string, campo: string, v: J) {
  const l: Linha = { id: txt(v.metadata?.phone_number_id, 60), waba, numero: txt(v.metadata?.display_phone_number, 30) };
  if (!l.id) return;

  if (campo === "messages") {
    const nomes: Record<string, string> = {};
    for (const ct of v.contacts ?? []) nomes[dig(ct.wa_id)] = txt(ct.profile?.name, 120);
    for (const m of v.messages ?? []) {
      const cli = dig(m.from);
      if (m.type === "revoke") { await marcarApagada(txt(m.revoke?.original_message_id, 200), "cliente", m.timestamp); continue; }
      if (m.type === "edit") { await registrarEdicao(m); continue; }
      await gravarMensagem(l, m, { direcao: "entrada", origem: "cliente", cliente: cli, nome: nomes[cli] ?? "" });
      if (cli) await salvarLead("+" + cli, nomes[cli] ?? "", conteudo(m).previa);
    }
    for (const s of v.statuses ?? []) await atualizarStatus(s);
    return;
  }

  if (campo === "smb_message_echoes") {
    for (const m of v.message_echoes ?? []) {
      if (m.type === "revoke") { await marcarApagada(txt(m.revoke?.original_message_id, 200), "atendente", m.timestamp); continue; }
      if (m.type === "edit") { await registrarEdicao(m); continue; }
      await gravarMensagem(l, m, { direcao: "saida", origem: "app", cliente: dig(m.to), nome: "" });
    }
  }
  // "history" e demais campos: já ficaram em wa_eventos; a importação vem numa próxima etapa.
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    if (VERIFY && url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === VERIFY) return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
    return new Response("forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  const corpo = await req.text();
  if (corpo.length > 3_000_000) return new Response("too large", { status: 413 });
  if (!(await assinaturaOk(req, corpo))) return new Response("invalid signature", { status: 401 });
  let b: J;
  try { b = JSON.parse(corpo); } catch { return new Response("bad request", { status: 400 }); }

  for (const e of b.entry ?? []) {
    for (const c of e.changes ?? []) {
      const campo = txt(c.field, 60);
      // 1º grava cru: se algo abaixo falhar, o evento continua guardado
      const cru = await rest("wa_eventos", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ campo, payload: c }) });
      if (!(await ok(cru, "evento"))) return new Response("retry", { status: 500 }); // a Meta reenvia
      try { await processar(txt(e.id, 60), campo, c.value ?? {}); } catch (err) { console.error("whatsapp-webhook processar", String(err)); }
    }
  }
  return new Response("ok", { status: 200 });
});
