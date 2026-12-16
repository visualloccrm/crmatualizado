// =====================================================================
// VisualLoc CRM — função "whatsapp-enviar" (Supabase Edge Function)
// O atendente responde pelo CRM. A função confere quem está logado, se ele
// pode responder por aquele número e se a janela de 24 h está aberta,
// manda pela API Cloud da Meta e grava a cópia em wa_mensagens.
//
// Deixe "Verify JWT" LIGADO nesta função (só quem está logado chama).
// Secrets: WHATSAPP_TOKEN (o mesmo do webhook)
//          APP_ORIGINS = endereço do CRM no Vercel, ex.: https://crmatualizado.vercel.app
// =====================================================================

const SB_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const TOKEN = Deno.env.get("WHATSAPP_TOKEN") ?? "";
const GRAPH = "https://graph.facebook.com/v21.0";
const ORIGENS = (Deno.env.get("APP_ORIGINS") ?? "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);

const cors = (req: Request) => {
  const o = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ORIGENS.length === 0 || ORIGENS.includes(o) ? o || "*" : ORIGENS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
};
const resp = (req: Request, status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json" } });

const servico = (path: string, init: RequestInit = {}) =>
  fetch(SB_URL + "/rest/v1/" + path, { ...init, headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json", ...(init.headers ?? {}) } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return resp(req, 405, { erro: "Método não permitido." });
  if (!TOKEN) return resp(req, 503, { erro: "O WhatsApp ainda não foi conectado (falta o token da Meta)." });

  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const u = await fetch(SB_URL + "/auth/v1/user", { headers: { apikey: ANON, Authorization: "Bearer " + jwt } });
  if (!u.ok) return resp(req, 401, { erro: "Entre de novo no CRM." });
  const email = String((await u.json()).email ?? "").toLowerCase();

  let b: { conversa_id?: string; texto?: string };
  try { b = await req.json(); } catch { return resp(req, 400, { erro: "Pedido inválido." }); }
  const texto = String(b.texto ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim().slice(0, 4096);
  if (!b.conversa_id || !texto) return resp(req, 400, { erro: "Escreva a mensagem." });

  const c = await servico(`wa_conversas?select=id,linha_id,wa_id,janela_ate&id=eq.${encodeURIComponent(b.conversa_id)}&limit=1`);
  const conv = c.ok ? (await c.json())[0] : null;
  if (!conv) return resp(req, 404, { erro: "Conversa não encontrada." });

  // a permissão é conferida com o login da própria pessoa (mesma regra do banco)
  const p = await fetch(SB_URL + "/rest/v1/rpc/wa_pode_responder", {
    method: "POST",
    headers: { apikey: ANON, Authorization: "Bearer " + jwt, "Content-Type": "application/json" },
    body: JSON.stringify({ linha: conv.linha_id }),
  });
  if (!p.ok || (await p.json()) !== true) return resp(req, 403, { erro: "Você não pode responder por este número." });

  if (!conv.janela_ate || new Date(conv.janela_ate).getTime() < Date.now()) {
    return resp(req, 409, { erro: "Passaram 24 h desde a última mensagem do cliente. Pela regra da Meta, só dá para mandar um modelo aprovado." });
  }

  const envio = { messaging_product: "whatsapp", recipient_type: "individual", to: conv.wa_id, type: "text", text: { body: texto, preview_url: false } };
  const g = await fetch(`${GRAPH}/${encodeURIComponent(conv.linha_id)}/messages`, {
    method: "POST",
    headers: { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(envio),
  });
  const gj = await g.json().catch(() => ({}));
  const wamid = gj?.messages?.[0]?.id;
  if (!g.ok || !wamid) {
    console.error("whatsapp-enviar meta", g.status, JSON.stringify(gj).slice(0, 500));
    return resp(req, 502, { erro: "A Meta recusou o envio: " + String(gj?.error?.message ?? g.status) });
  }

  const agora = new Date().toISOString();
  await servico("rpc/wa_conversa_tocar", {
    method: "POST",
    body: JSON.stringify({ p_linha: conv.linha_id, p_waba: "", p_numero: "", p_wa_id: conv.wa_id, p_nome: "", p_em: agora, p_previa: texto, p_entrada: false }),
  });
  const ins = await servico("wa_mensagens?on_conflict=wamid", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify({ wamid, conversa_id: conv.id, linha_id: conv.linha_id, direcao: "saida", origem: "crm", autor_email: email, tipo: "text", texto, enviada_em: agora, status: "sent", status_em: agora, payload: { envio, resposta: gj } }),
  });
  if (!ins.ok) console.error("whatsapp-enviar gravar", ins.status, await ins.text());
  await servico("wa_log", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ quem: email, acao: "enviou", conversa_id: conv.id }) });

  return resp(req, 200, { ok: true, wamid });
});
