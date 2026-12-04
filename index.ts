// =====================================================================
// VisualLoc CRM — função "captar-lead" (Supabase Edge Function, grátis)
// Recebe os pedidos do site (formulários e mini-chat de WhatsApp) e grava
// como lead na tabela docs (coleção "leads"). O CRM mostra na hora.
//
// Configuração (Supabase > Edge Functions > captar-lead > Secrets):
//   ALLOWED_ORIGINS = https://visualloc.com.br,https://www.visualloc.com.br
// Desligue "Verify JWT" desta função: o site envia sem login.
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já existem automaticamente.
// =====================================================================

const ORIGENS = (Deno.env.get("ALLOWED_ORIGINS") ?? "https://visualloc.com.br,https://www.visualloc.com.br")
  .split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
const SB_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const TIPOS = ["Orçamento", "Contato", "WhatsApp", "Ligação", "Catálogo", "Newsletter", "Outros"];
const CANAIS = ["Formulário", "WhatsApp", "Telefone", "E-mail"];
const FORMATOS = ["LED indoor", "LED outdoor", "LED flexível", "TV", "Locação fixa", "Outro", "Não sei"];

type Atrib = Record<string, string | undefined>;

const txt = (v: unknown, n = 300) => String(v ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim().slice(0, n);
const umDe = (v: unknown, lista: string[], padrao: string) => lista.find((x) => x.toLowerCase() === txt(v, 40).toLowerCase()) ?? padrao;
const agoraSP = (d = new Date()) => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(d);
const host = (u?: string) => { try { return new URL(u ?? "").hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };

// Classifica "como chegou" a partir de UTM, gclid e de onde veio a visita
export function comoChegou(a: Atrib, siteHost = ""): string {
  const src = (a.utm_source ?? "").toLowerCase(), med = (a.utm_medium ?? "").toLowerCase();
  const ref = host(a.referrer);
  const pago = /cpc|ppc|paid|pago|ads?$|display|pmax|remarketing/.test(med);
  const social = /facebook|instagram|fb|ig|meta|tiktok|linkedin|youtube|pinterest|twitter|x\.com|threads|kwai/;
  const ia = /chatgpt\.com|openai\.com|perplexity\.ai|gemini\.google\.com|bard\.google|copilot\.microsoft\.com|claude\.ai|deepseek|you\.com|meta\.ai|grok/;
  if (a.gclid || a.gbraid || a.wbraid || (pago && /google|adwords/.test(src))) return "Anúncio no Google";
  if (a.fbclid && pago || (pago && social.test(src)) || a.ttclid) return "Anúncio em rede social";
  if (ia.test(src) || ia.test(ref)) return "Assistente de IA";
  if (/e-?mail|newsletter|mailchimp|rd ?station|brevo/.test(med + " " + src)) return "E-mail";
  if (/catalogo|catálogo|qr|impresso/.test(med + " " + src)) return "Catálogo";
  if (social.test(src) || a.fbclid || /facebook\.com|instagram\.com|linkedin\.com|tiktok\.com|youtube\.com|t\.co$|pinterest/.test(ref)) return "Rede social";
  if (/(^|\.)google\.[a-z.]+$/.test(ref) || (/^google/.test(src) && !pago)) return "Busca no Google";
  if (src && !pago) return "Outro site";
  if (ref && ref !== siteHost && !ref.endsWith("." + siteHost)) return "Outro site";
  return "Direto";
}

const caminho = (u?: string) => { try { const x = new URL(u ?? ""); return (x.pathname + x.search).slice(0, 300); } catch { return txt(u, 300); } };

// limite simples por IP (melhor esforço; a deduplicação abaixo é a garantia)
const batidas = new Map<string, number[]>();
function excedeu(ip: string) {
  const agora = Date.now(), l = (batidas.get(ip) ?? []).filter((t) => agora - t < 10 * 60e3);
  l.push(agora); batidas.set(ip, l);
  if (batidas.size > 5000) batidas.clear();
  return l.length > 8;
}

function cabecalhos(origin: string) {
  return {
    "Access-Control-Allow-Origin": ORIGENS.includes(origin) ? origin : ORIGENS[0] ?? "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
    "Vary": "Origin",
    "Content-Type": "application/json; charset=utf-8",
  };
}
const resp = (corpo: unknown, status: number, h: Record<string, string>) => new Response(JSON.stringify(corpo), { status, headers: h });
const rest = (path: string, init: RequestInit = {}) => fetch(`${SB_URL}/rest/v1/${path}`, {
  ...init,
  headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
});

export async function handler(req: Request): Promise<Response> {
  const origin = (req.headers.get("origin") ?? "").replace(/\/+$/, "");
  const h = cabecalhos(origin);
  if (req.method === "OPTIONS") return new Response("ok", { headers: h });
  if (req.method !== "POST") return resp({ erro: "Use POST." }, 405, h);
  if (!ORIGENS.includes(origin)) return resp({ erro: "Origem não autorizada." }, 403, h);
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "?";
  if (excedeu(ip)) return resp({ erro: "Muitos envios. Tente em alguns minutos." }, 429, h);

  let b: Record<string, unknown>;
  try { b = JSON.parse((await req.text()).slice(0, 20000)); } catch { return resp({ erro: "Formato inválido." }, 400, h); }
  if (!b || typeof b !== "object") return resp({ erro: "Formato inválido." }, 400, h);
  if (txt(b.site_url) || txt(b.website)) return resp({ ok: true }, 200, h); // armadilha anti-robô: finge que deu certo

  const nome = txt(b.nome, 120), email = txt(b.email, 160).toLowerCase(), telefone = txt(b.telefone, 30);
  const dig = telefone.replace(/\D/g, "");
  const telOk = dig.length >= 10 && dig.length <= 13, mailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
  if (!nome || (!telOk && !mailOk)) return resp({ erro: "Informe o nome e um celular com DDD ou e-mail." }, 422, h);

  const a: Atrib = {};
  const ab = (b.atribuicao && typeof b.atribuicao === "object") ? b.atribuicao as Record<string, unknown> : {};
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "gbraid", "wbraid", "fbclid", "ttclid", "referrer", "landing"]) if (ab[k]) a[k] = txt(ab[k], 300);
  const siteHost = host(origin);
  const tipo = umDe(b.tipo, TIPOS, "Contato"), canal = umDe(b.canal, CANAIS, "Formulário");
  const telKey = dig.length >= 8 ? dig.slice(-9) : "";
  const agora = agoraSP();
  const mensagem = txt(b.mensagem, 2000);
  const extras = Object.entries((b.extras && typeof b.extras === "object") ? b.extras as Record<string, unknown> : {}).slice(0, 12).map(([k, v]) => `${txt(k, 40)}: ${txt(v, 200)}`).filter((l) => !/:\s*$/.test(l));

  // Mesmo celular nos últimos 10 minutos (ex.: chamou no WhatsApp e depois mandou o formulário): junta no mesmo lead
  if (telKey) {
    const desde = new Date(Date.now() - 10 * 60e3).toISOString();
    const r = await rest(`docs?select=id,data&col=eq.leads&data->>telKey=eq.${telKey}&updated_at=gte.${encodeURIComponent(desde)}&limit=1`);
    const rows = r.ok ? await r.json() : [];
    if (rows.length) {
      const d = rows[0].data ?? {};
      const novo = {
        ...d,
        email: d.email || email, empresa: d.empresa || txt(b.empresa, 120), cidade: d.cidade || txt(b.cidade, 80),
        tipo: tipo === "Orçamento" ? "Orçamento" : d.tipo,
        mensagem: [d.mensagem, mensagem, ...extras].filter(Boolean).join("\n").slice(0, 3000),
        paginaEnvio: caminho(txt(b.pagina, 500)) || d.paginaEnvio,
        log: [...(Array.isArray(d.log) ? d.log : []), { em: agora, por: "", txt: `Enviou de novo pelo site (${canal}${tipo !== d.tipo ? ", " + tipo : ""})` }].slice(-25),
      };
      const up = await rest(`docs?col=eq.leads&id=eq.${encodeURIComponent(rows[0].id)}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ data: novo, updated_at: new Date().toISOString() }) });
      if (!up.ok) return resp({ erro: "Não foi possível salvar." }, 500, h);
      return resp({ ok: true, id: rows[0].id, juntou: true }, 200, h);
    }
  }

  const id = crypto.randomUUID();
  const data = {
    nome, telefone, email, telKey,
    empresa: txt(b.empresa, 120), cidade: txt(b.cidade, 80),
    tipo, canal, formato: FORMATOS.includes(txt(b.formato, 40)) ? txt(b.formato, 40) : "",
    dataEvento: /^\d{4}-\d{2}-\d{2}$/.test(txt(b.dataEvento, 10)) ? txt(b.dataEvento, 10) : "",
    mensagem: [mensagem, ...extras].filter(Boolean).join("\n"),
    comoChegou: comoChegou(a, siteHost),
    paginaEntrada: caminho(a.landing), paginaEnvio: caminho(txt(b.pagina, 500)),
    utm: { source: a.utm_source ?? "", medium: a.utm_medium ?? "", campaign: a.utm_campaign ?? "", term: a.utm_term ?? "", content: a.utm_content ?? "" },
    referrer: a.referrer ?? "", gclid: a.gclid ?? "",
    variacao: txt(b.variacao, 20),
    etapa: "Novo", etapaEm: agora, criadoEm: agora, criadoPor: "", origemDado: "site",
    log: [{ em: agora, por: "", txt: `Chegou pelo site (${canal})` }],
  };
  const r = await rest("docs", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ col: "leads", id, data }) });
  if (!r.ok) { console.error("captar-lead", r.status, await r.text()); return resp({ erro: "Não foi possível salvar." }, 500, h); }
  return resp({ ok: true, id }, 200, h);
}

Deno.serve(handler);
