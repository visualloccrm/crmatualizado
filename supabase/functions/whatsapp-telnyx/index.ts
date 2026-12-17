// =====================================================================
// VisualLoc CRM — função "whatsapp-telnyx" (Supabase Edge Function)
// SÓ LEITURA: recebe da Telnyx as conversas do número da empresa que continua
// no app WhatsApp Business (coexistência). Nunca envia mensagem.
//   • message.received  cliente escreveu, editou ou apagou
//   • message.echo      atendente escreveu pelo app do celular
// Grava cru em wa_eventos e depois nas mesmas tabelas da tela WhatsApp.
// Não cria lead: o número também fala com fornecedor e com quem já é cliente.
//
// Secret: TELNYX_PUBLIC_KEY (portal da Telnyx > Keys & Credentials > Public Key)
// "Verify JWT" desligado: quem chama é a Telnyx, conferida pela assinatura.
// Sem a chave, a função recusa tudo.
// =====================================================================

const SB_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const CHAVE = (Deno.env.get("TELNYX_PUBLIC_KEY") ?? "").trim();
const BUCKET = "whatsapp-midia";
const MIDIA_MAX = 25 * 1024 * 1024;
const MIDIAS = ["image", "audio", "voice", "video", "document", "sticker"];

// deno-lint-ignore no-explicit-any
type J = any;

const txt = (v: unknown, n = 300) => String(v ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim().slice(0, n);
const seg = (ts: unknown, alt: unknown) => {
  const n = Number(ts);
  if (Number.isFinite(n) && n > 0) return new Date(n * 1000).toISOString();
  const d = new Date(String(alt ?? ""));
  return (Number.isNaN(d.getTime()) ? new Date() : d).toISOString();
};
// Só dígitos. Celular brasileiro que vem sem o 9 é completado, para o mesmo
// cliente não virar duas conversas (uma na entrada, outra na saída).
function fone(v: J): string {
  const x = Array.isArray(v) ? v[0] : v;
  const d = String((x && typeof x === "object" ? x.phone_number : x) ?? "").replace(/\D/g, "").slice(0, 20);
  return /^55\d{2}[6-9]\d{7}$/.test(d) ? d.slice(0, 4) + "9" + d.slice(4) : d;
}

const rest = (path: string, init: RequestInit = {}) =>
  fetch(SB_URL + "/rest/v1/" + path, {
    ...init,
    headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
async function exigir(r: Response, onde: string) {
  if (!r.ok) throw new Error(`${onde} ${r.status} ${(await r.text()).slice(0, 300)}`);
  return r;
}

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function assinaturaOk(req: Request, corpo: string): Promise<boolean> {
  const sig = req.headers.get("telnyx-signature-ed25519") ?? "", ts = req.headers.get("telnyx-timestamp") ?? "";
  if (!sig || !/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  try {
    const k = await crypto.subtle.importKey("raw", b64(CHAVE), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, k, b64(sig), new TextEncoder().encode(ts + "|" + corpo));
  } catch (e) {
    console.error("whatsapp-telnyx assinatura", String(e));
    return false;
  }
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

// Copia o arquivo para o bucket privado, quando a Telnyx manda um link
async function guardarMidia(p: J, m: J, midia: J, wamid: string) {
  const o = m[m.type] ?? {};
  const link = [o.link, o.url, p.media?.[0]?.url].find((u) => typeof u === "string" && u.startsWith("https://"));
  if (!link) return;
  try {
    const arq = await fetch(link, { signal: AbortSignal.timeout(20_000) });
    if (!arq.ok || Number(arq.headers.get("content-length") ?? 0) > MIDIA_MAX) return;
    const dados = await arq.arrayBuffer();
    if (dados.byteLength > MIDIA_MAX) return;
    const caminho = `${new Date().toISOString().slice(0, 7)}/${wamid.replace(/[^A-Za-z0-9_-]/g, "_")}`;
    const up = await fetch(`${SB_URL}/storage/v1/object/${BUCKET}/${caminho}`, {
      method: "POST",
      headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": midia.mime || arq.headers.get("content-type") || "application/octet-stream", "x-upsert": "false" },
      body: dados,
    });
    if (!up.ok && up.status !== 409) return;
    await exigir(await rest(`wa_mensagens?wamid=eq.${encodeURIComponent(wamid)}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ midia: { ...midia, arquivo: `${BUCKET}/${caminho}` } }) }), "midia");
  } catch (e) {
    console.error("whatsapp-telnyx midia", String(e));
  }
}

// O aviso de edição/apagada pode citar o id da Telnyx ou o wamid da Meta
async function acharOriginal(id: string, linha: string): Promise<J | null> {
  if (!id) return null;
  for (const f of ["wamid", "payload->>_telnyx_id"]) {
    const r = await exigir(await rest(`wa_mensagens?select=id,texto,apagada_em&linha_id=eq.${encodeURIComponent(linha)}&${f}=eq.${encodeURIComponent(id)}&limit=1`), "original");
    const rows = await r.json();
    if (rows.length) return rows[0];
  }
  return null;
}

async function processar(tipo: string, p: J) {
  const saida = tipo === "message.echo";
  if (!saida && tipo !== "message.received") return;
  if (txt(p.type, 20).toUpperCase() !== "WHATSAPP") return; // SMS e afins não entram
  const m = p.body ?? {};
  const numero = fone(saida ? p.from : p.to), cliente = fone(saida ? p.to : p.from);
  if (!numero || !cliente) return;
  const linha = "telnyx-" + numero, em = seg(m.timestamp, p.received_at);

  if (m.type === "revoke") {
    const o = await acharOriginal(txt(m.revoke?.original_message_id, 200), linha);
    if (o && !o.apagada_em) await exigir(await rest(`wa_mensagens?id=eq.${o.id}&apagada_em=is.null`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ apagada_em: em, apagada_por: saida ? "atendente" : "cliente" }) }), "apagada");
    return;
  }
  if (m.type === "edit") {
    const o = await acharOriginal(txt(m.edit?.original_message_id, 200), linha);
    if (!o) return;
    const novo = conteudo(m.edit?.message ?? {}).texto;
    const ult = await (await exigir(await rest(`wa_edicoes?select=texto_novo,editada_em&mensagem_id=eq.${o.id}&order=editada_em.desc&limit=1`), "edicoes")).json();
    if (ult[0] && ult[0].texto_novo === novo && new Date(ult[0].editada_em).getTime() === new Date(em).getTime()) return; // reenvio
    await exigir(await rest("wa_edicoes", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ mensagem_id: o.id, texto_anterior: ult[0]?.texto_novo ?? o.texto, texto_novo: novo, editada_em: em, payload: m }) }), "edicao");
    await exigir(await rest(`wa_mensagens?id=eq.${o.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ editada_em: em }) }), "editada");
    return;
  }

  const wamid = txt(m.foreign_id || p.id || m.id, 200);
  if (!wamid) return;
  const ja = await (await exigir(await rest(`wa_mensagens?select=id&wamid=eq.${encodeURIComponent(wamid)}&limit=1`), "duplicada")).json();
  if (ja.length) return;
  // a linha nasce como "coexistencia": a tela mostra só leitura
  await exigir(await rest("wa_linhas?on_conflict=phone_number_id", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify({ phone_number_id: linha, waba_id: "telnyx", numero_exibicao: "+" + numero, modo: "coexistencia" }) }), "linha");
  const c = conteudo(m);
  const conversa = await (await exigir(await rest("rpc/wa_conversa_tocar", {
    method: "POST",
    body: JSON.stringify({ p_linha: linha, p_waba: "telnyx", p_numero: "+" + numero, p_wa_id: cliente, p_nome: saida ? "" : txt(m.profile?.name ?? m.contacts?.[0]?.profile?.name ?? p.from?.name, 120), p_em: em, p_previa: c.previa, p_entrada: !saida }),
  }), "conversa")).json();
  await exigir(await rest("wa_mensagens?on_conflict=wamid", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify({ wamid, conversa_id: conversa, linha_id: linha, direcao: saida ? "saida" : "entrada", origem: saida ? "app" : "cliente", tipo: txt(m.type, 30) || "desconhecido", texto: c.texto, midia: c.midia, contexto_wamid: txt(m.context?.id, 200) || null, enviada_em: em, payload: { ...m, _telnyx_id: txt(p.id, 100) } }),
  }), "mensagem");
  if (c.midia) {
    const tarefa = guardarMidia(p, m, c.midia, wamid); // depois da resposta: a Telnyx espera no máximo 10 s
    const rt = (globalThis as J).EdgeRuntime;
    if (rt?.waitUntil) rt.waitUntil(tarefa); else await tarefa;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  if (!CHAVE) return new Response("not configured", { status: 503 });
  const corpo = await req.text();
  if (corpo.length > 3_000_000) return new Response("too large", { status: 413 });
  if (!(await assinaturaOk(req, corpo))) return new Response("invalid signature", { status: 401 });
  let d: J;
  try { d = JSON.parse(corpo)?.data; } catch { return new Response("bad request", { status: 400 }); }
  if (!d?.event_type) return new Response("ok");
  const tipo = txt(d.event_type, 60);
  try {
    // 1º grava cru: a Telnyx só tenta de novo uma vez
    await exigir(await rest("wa_eventos", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ campo: "telnyx:" + tipo, payload: d }) }), "evento");
    await processar(tipo, d.payload ?? {});
  } catch (e) {
    console.error("whatsapp-telnyx", tipo, String(e));
    return new Response("retry", { status: 500 });
  }
  return new Response("ok");
});
