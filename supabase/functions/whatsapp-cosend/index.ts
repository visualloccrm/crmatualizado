// =====================================================================
// VisualLoc CRM — função "whatsapp-cosend" (Supabase Edge Function)
// SÓ LEITURA: recebe da Cosend as conversas do número da empresa que continua
// no app WhatsApp Business (coexistência). Nunca envia mensagem.
// A Cosend repassa cada evento no formato da Meta:
//   • messages            cliente escreveu, editou ou apagou
//   • smb_message_echoes  atendente escreveu, editou ou apagou pelo celular
//   • history             conversas antigas, se forem repassadas
// Grava cru em wa_eventos e depois nas tabelas da tela WhatsApp.
// Cliente que escreve vira lead "Novo" nos Leads (uma vez a cada 24 h por telefone).
//
// Secret: COSEND_WEBHOOK_SECRET (Cosend > número > Developer > signing secret)
// "Verify JWT" desligado: quem chama é a Cosend, conferida pela assinatura.
// Sem o segredo, a função recusa tudo.
// =====================================================================

const SB_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const SEGREDO = (Deno.env.get("COSEND_WEBHOOK_SECRET") ?? "").trim();
const MIDIAS = ["image", "audio", "voice", "video", "document", "sticker"];

// deno-lint-ignore no-explicit-any
type J = any;

const txt = (v: unknown, n = 300) => String(v ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim().slice(0, n);
const quando = (ts: unknown) => { const n = Number(ts); return new Date(Number.isFinite(n) && n > 0 ? n * 1000 : Date.now()).toISOString(); };
// Só dígitos. Celular brasileiro sem o 9 é completado, para o mesmo cliente não
// virar duas conversas. Quem usa nome de usuário vem sem telefone: fica o id.
function fone(v: unknown, id?: unknown): string {
  const d = String(v ?? "").replace(/\D/g, "").slice(0, 20);
  if (!d) return txt(id, 100);
  return /^55\d{2}[6-9]\d{7}$/.test(d) ? d.slice(0, 4) + "9" + d.slice(4) : d;
}

const rest = async (onde: string, path: string, metodo = "GET", corpo?: unknown, prefer = "return=minimal") => {
  const r = await fetch(SB_URL + "/rest/v1/" + path, {
    method: metodo,
    headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json", ...(metodo === "GET" ? {} : { Prefer: prefer }) },
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
  });
  if (!r.ok) throw new Error(`${onde} ${r.status} ${(await r.text()).slice(0, 300)}`);
  return r;
};
const IGNORA = "resolution=ignore-duplicates,return=minimal";

async function assinaturaOk(req: Request, corpo: string): Promise<boolean> {
  const sig = (req.headers.get("x-cosend-signature-256") ?? "").toLowerCase();
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(SEGREDO), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(corpo));
  const hex = "sha256=" + Array.from(new Uint8Array(mac)).map((x) => x.toString(16).padStart(2, "0")).join("");
  if (hex.length !== sig.length) return false;
  let d = 0;
  for (let i = 0; i < hex.length; i++) d |= hex.charCodeAt(i) ^ sig.charCodeAt(i);
  return d === 0;
}

function conteudo(m: J): { texto: string; midia: J | null; previa: string } {
  const t = txt(m?.type, 30);
  if (t === "text") { const s = txt(m.text?.body, 4096); return { texto: s, midia: null, previa: s }; }
  if (MIDIAS.includes(t)) {
    const o = m[t] ?? {}, legenda = txt(o.caption, 1024);
    return { texto: legenda, midia: { media_id: txt(o.id, 200), mime: txt(o.mime_type, 100), nome: txt(o.filename, 200), legenda }, previa: legenda || "[" + t + "]" };
  }
  if (t === "location") { const s = `${m.location?.latitude ?? ""},${m.location?.longitude ?? ""} ${txt(m.location?.name, 200)}`.trim(); return { texto: s, midia: null, previa: "[localização]" }; }
  if (t === "button") { const s = txt(m.button?.text, 500); return { texto: s, midia: null, previa: s }; }
  if (t === "interactive") { const r = m.interactive?.button_reply ?? m.interactive?.list_reply ?? {}; const s = txt(r.title, 500); return { texto: s, midia: null, previa: s }; }
  if (t === "reaction") { const s = txt(m.reaction?.emoji, 20); return { texto: s, midia: null, previa: "reagiu " + s }; }
  return { texto: "", midia: null, previa: "[" + (t || "mensagem") + "]" };
}

type Linha = { id: string; waba: string; numero: string };
type Op = { saida: boolean; cliente: string; nome: string };

// a linha nasce como "coexistencia": a tela mostra só leitura
const garantirLinha = (l: Linha) =>
  rest("linha", "wa_linhas?on_conflict=phone_number_id", "POST", { phone_number_id: l.id, waba_id: l.waba, numero_exibicao: l.numero, modo: "coexistencia" }, IGNORA);

const tocar = async (l: Linha, cliente: string, nome: string, em: string, previa: string, entrada: boolean) =>
  await (await rest("conversa", "rpc/wa_conversa_tocar", "POST", { p_linha: l.id, p_waba: l.waba, p_numero: l.numero, p_wa_id: cliente, p_nome: nome, p_em: em, p_previa: previa, p_entrada: entrada }, "return=representation")).json();

const registro = (l: Linha, conversa: string, m: J, saida: boolean, origem: string) => {
  const c = conteudo(m);
  return { wamid: txt(m.id, 200), conversa_id: conversa, linha_id: l.id, direcao: saida ? "saida" : "entrada", origem, tipo: txt(m.type, 30) || "desconhecido", texto: c.texto, midia: c.midia, contexto_wamid: txt(m.context?.id, 200) || null, enviada_em: quando(m.timestamp), payload: m };
};

async function tratar(l: Linha, m: J, op: Op) {
  if (m.type === "revoke") {
    const id = txt(m.revoke?.original_message_id, 200);
    if (id) await rest("apagada", `wa_mensagens?wamid=eq.${encodeURIComponent(id)}&apagada_em=is.null`, "PATCH", { apagada_em: quando(m.timestamp), apagada_por: op.saida ? "atendente" : "cliente" });
    return;
  }
  if (m.type === "edit") {
    const id = txt(m.edit?.original_message_id, 200);
    if (!id) return;
    const o = (await (await rest("original", `wa_mensagens?select=id,texto&wamid=eq.${encodeURIComponent(id)}&limit=1`)).json())[0];
    if (!o) return;
    const novo = conteudo(m.edit?.message ?? {}).texto, em = quando(m.timestamp);
    const ult = (await (await rest("edicoes", `wa_edicoes?select=texto_novo,editada_em&mensagem_id=eq.${o.id}&order=editada_em.desc&limit=1`)).json())[0];
    if (ult && ult.texto_novo === novo && new Date(ult.editada_em).getTime() === new Date(em).getTime()) return; // reenvio
    await rest("edicao", "wa_edicoes", "POST", { mensagem_id: o.id, texto_anterior: ult?.texto_novo ?? o.texto, texto_novo: novo, editada_em: em, payload: m });
    await rest("editada", `wa_mensagens?id=eq.${o.id}`, "PATCH", { editada_em: em });
    return;
  }
  const wamid = txt(m.id, 200);
  if (!wamid || !op.cliente) { console.error("whatsapp-cosend sem id ou contato; ficou em wa_eventos"); return; }
  if ((await (await rest("duplicada", `wa_mensagens?select=id&wamid=eq.${encodeURIComponent(wamid)}&limit=1`)).json()).length) return;
  await garantirLinha(l);
  const conversa = await tocar(l, op.cliente, op.nome, quando(m.timestamp), conteudo(m).previa, !op.saida);
  await rest("mensagem", "wa_mensagens?on_conflict=wamid", "POST", registro(l, conversa, m, op.saida, op.saida ? "app" : "cliente"), IGNORA);
  if (!op.saida) { try { await salvarLead(op.cliente, op.nome, conteudo(m).previa); } catch (e) { console.error("whatsapp-cosend lead", String(e)); } }
}

// ---------- lead: cliente escreveu → aparece nos Leads como "Novo" ----------
const agoraSP = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(new Date());
async function salvarLead(cliente: string, nome: string, mensagem: string) {
  const d = cliente.replace(/\D/g, ""); if (d.length < 8) return;
  const telKey = d.slice(-9), agora = agoraSP(), tel = "+" + d;
  const desde = new Date(Date.now() - 24 * 3600e3).toISOString();
  const rows = await (await rest("lead?", "docs?select=id,data&col=eq.leads&data->>telKey=eq." + telKey + "&updated_at=gte." + encodeURIComponent(desde) + "&order=updated_at.desc&limit=1")).json();
  if (rows.length) {
    const x = rows[0].data ?? {};
    const novo = { ...x, mensagem: [x.mensagem, mensagem].filter(Boolean).join("\n").slice(0, 3000), log: [...(Array.isArray(x.log) ? x.log : []), { em: agora, por: "", txt: "Nova mensagem no WhatsApp" }].slice(-25) };
    await rest("lead+", "docs?col=eq.leads&id=eq." + encodeURIComponent(rows[0].id), "PATCH", { data: novo, updated_at: new Date().toISOString() });
    return;
  }
  const id = crypto.randomUUID();
  const data = { nome: nome || tel, telefone: tel, email: "", telKey, empresa: "", cidade: "", tipo: "WhatsApp", canal: "WhatsApp", formato: "", dataEvento: "", mensagem, comoChegou: "Direto", paginaEntrada: "", paginaEnvio: "", utm: { source: "", medium: "", campaign: "", term: "", content: "" }, referrer: "", gclid: "", variacao: "", etapa: "Novo", etapaEm: agora, criadoEm: agora, criadoPor: "", origemDado: "whatsapp", log: [{ em: agora, por: "", txt: "Chegou pelo WhatsApp" }] };
  await rest("lead", "docs", "POST", { col: "leads", id, data });
  await rest("lead-contato", "wa_contatos?wa_id=eq." + encodeURIComponent(cliente), "PATCH", { lead_id: id }).catch(() => {});
}

async function historico(l: Linha, v: J) {
  const meu = fone(l.numero);
  await garantirLinha(l);
  for (const h of v.history ?? []) {
    for (const t of h.threads ?? []) {
      const cliente = fone(t.id, t.user_id);
      const ms = (t.messages ?? []).filter((m: J) => m?.id && m.type !== "revoke" && m.type !== "edit");
      if (!cliente || !ms.length) continue;
      const fim = ms.reduce((a: J, b: J) => (Number(b.timestamp) > Number(a.timestamp) ? b : a));
      const conversa = await tocar(l, cliente, "", quando(fim.timestamp), conteudo(fim).previa, false);
      for (let i = 0; i < ms.length; i += 300) {
        await rest("historico", "wa_mensagens?on_conflict=wamid", "POST", ms.slice(i, i + 300).map((m: J) => registro(l, conversa, m, fone(m.from) === meu, "historico")), IGNORA);
      }
    }
  }
}

async function processar(waba: string, campo: string, v: J) {
  const l: Linha = { id: txt(v.metadata?.phone_number_id, 60), waba, numero: txt(v.metadata?.display_phone_number, 30) };
  if (!l.id) return;
  if (campo === "messages") {
    const nomes: Record<string, string> = {};
    for (const c of v.contacts ?? []) nomes[fone(c.wa_id, c.user_id)] = txt(c.profile?.name, 120);
    for (const m of v.messages ?? []) { const cli = fone(m.from, m.from_user_id); await tratar(l, m, { saida: false, cliente: cli, nome: nomes[cli] ?? "" }); }
  } else if (campo === "smb_message_echoes") {
    for (const m of v.message_echoes ?? []) await tratar(l, m, { saida: true, cliente: fone(m.to, m.to_user_id), nome: "" });
  } else if (campo === "history") await historico(l, v);
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  if (!SEGREDO) return new Response("not configured", { status: 503 });
  const corpo = await req.text();
  if (corpo.length > 10_000_000) return new Response("too large", { status: 413 });
  if (!(await assinaturaOk(req, corpo))) return new Response("invalid signature", { status: 401 });
  let b: J;
  try { b = JSON.parse(corpo); } catch { return new Response("bad request", { status: 400 }); }
  try {
    for (const e of b.entry ?? []) {
      for (const c of e.changes ?? []) {
        const campo = txt(c.field, 60);
        await rest("evento", "wa_eventos", "POST", { campo: "cosend:" + campo, payload: c }); // 1º grava cru
        await processar(txt(e.id, 60), campo, c.value ?? {});
      }
    }
  } catch (err) {
    console.error("whatsapp-cosend", String(err));
    return new Response("retry", { status: 500 }); // a Cosend tenta de novo
  }
  return new Response("ok");
});
