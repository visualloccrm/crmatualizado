// =====================================================================
// VisualLoc CRM — função "criar-acesso" (Supabase Edge Function)
// O MASTER cria o login (e-mail + senha) do funcionário por dentro do CRM:
//   1. cria a conta já confirmada (não depende de e-mail de confirmação);
//   2. põe o e-mail na lista de autorizados (docs/acessos);
//   3. cria o perfil da pessoa (docs/membros), e o papel é aplicado pelo banco.
// ação "senha": troca a senha, só de contas que nasceram aqui. Quem criou a
// própria conta (Google ou senha dela) não pode ter a senha trocada pelo CRM.
//
// "Verify JWT" LIGADO. A senha nunca é gravada nem registrada em log.
// As tabelas são gravadas com o login do próprio master (regras do banco valem).
// =====================================================================

const SB_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const PAPEIS = ["admin", "gerente", "vendedor", "financeiro", "tecnico"];

// deno-lint-ignore no-explicit-any
type J = any;

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const resp = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const txt = (v: unknown, n: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);

const admin = (path: string, method = "GET", corpo?: unknown) =>
  fetch(SB_URL + "/auth/v1/admin/users" + path, { method, headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json" }, ...(corpo ? { body: JSON.stringify(corpo) } : {}) });

const erroSenha = (j: J) => /password/i.test(String(j?.msg ?? j?.message ?? j?.error_code ?? ""))
  ? "O servidor recusou essa senha. Use uma mais longa, com letras e números."
  : "Não foi possível criar a conta agora. Tente de novo.";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return resp(405, { erro: "Método não permitido." });
  const auth = req.headers.get("authorization") ?? "";
  const como = (path: string, method = "GET", corpo?: unknown) =>
    fetch(SB_URL + "/rest/v1/" + path, { method, headers: { apikey: ANON, Authorization: auth, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" }, ...(corpo ? { body: JSON.stringify(corpo) } : {}) });

  const quem = await como("rpc/meu_acesso", "POST", {});
  if (!quem.ok || (await quem.json())?.dono !== true) return resp(403, { erro: "Só o master pode criar logins." });

  let b: J;
  try { b = await req.json(); } catch { return resp(400, { erro: "Pedido inválido." }); }
  const email = txt(b?.email, 160).toLowerCase(), senha = typeof b?.senha === "string" ? b.senha : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return resp(400, { erro: "Informe um e-mail válido." });
  if (senha.length < 8 || senha.length > 72) return resp(400, { erro: "A senha precisa ter de 8 a 72 caracteres." });

  const ler = async (col: string, filtro: string) => { const r = await como(`docs?select=id,data&col=eq.${col}&${filtro}&limit=1`); return r.ok ? (await r.json())[0] ?? null : null; };
  // conta que nasceu aqui: acha pelo perfil e confere de novo na própria conta
  const contaDoCrm = async (): Promise<string | null> => {
    const m = await ler("membros", "data->>email=eq." + encodeURIComponent(email));
    if (!m) return null;
    const r = await admin("/" + encodeURIComponent(m.id));
    if (!r.ok) return null;
    const u = await r.json();
    return String(u.email ?? "").toLowerCase() === email && u.app_metadata?.criado_pelo_crm === true ? u.id : null;
  };

  if (b.acao === "senha") {
    const id = await contaDoCrm();
    if (!id) return resp(409, { erro: "Esta pessoa criou a própria conta. Ela troca a senha em “Esqueci a senha”, na tela de entrada." });
    const r = await admin("/" + id, "PUT", { password: senha });
    if (!r.ok) return resp(400, { erro: erroSenha(await r.json().catch(() => ({}))) });
    return resp(200, { ok: true });
  }

  const nome = txt(b?.nome, 80), papel = String(b?.papel ?? "");
  if (!nome) return resp(400, { erro: "Informe o nome da pessoa." });
  if (!PAPEIS.includes(papel)) return resp(400, { erro: "Escolha o perfil." });

  const gravar = (col: string, id: string, data: J) => como("docs?on_conflict=col,id", "POST", { col, id, data, updated_at: new Date().toISOString() });
  const criarConta = async () => {
    const c = await admin("", "POST", { email, password: senha, email_confirm: true, user_metadata: { nome }, app_metadata: { criado_pelo_crm: true } });
    return { ok: c.ok, status: c.status, j: await c.json().catch(() => ({})) };
  };
  let c = await criarConta();
  if (!c.ok && (c.j?.error_code === "email_exists" || /already/i.test(String(c.j?.msg ?? "")))) {
    // o e-mail já teve conta. Se o acesso foi removido, a conta antiga sai e o e-mail fica livre:
    // nasce outra do zero, sem a senha, as sessões nem o histórico da pessoa anterior.
    const q = await fetch(SB_URL + "/rest/v1/rpc/acesso_conta_por_email", { method: "POST", headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ p_email: email }) });
    const v = q.ok ? await q.json() : null;
    if (!v?.id) return resp(500, { erro: "Não foi possível conferir este e-mail. Tente de novo." });
    if (v.dono) return resp(409, { erro: "Este é o e-mail do master." });
    if (v.autorizado) return resp(409, { erro: "Este e-mail está em uso por alguém autorizado. Para recomeçar do zero, use antes “Remover acesso”." });
    if (v.casa) return resp(409, { erro: "Este e-mail é usado no sistema Gestão CASA, e recriar a conta tiraria o acesso de lá. Use “Conta da própria pessoa” ou outro e-mail." });
    const antigo = (await ler("membros", "id=eq." + v.id))?.data;
    const d = await admin("/" + v.id, "DELETE");
    if (!d.ok) { console.error("criar-acesso liberar", d.status); return resp(500, { erro: "Não foi possível liberar este e-mail. Tente de novo." }); }
    // o nome antigo continua nos registros que a pessoa fez
    if (antigo) await gravar("membros", v.id, { ...antigo, email: "", emailAntigo: email, removido: true });
    c = await criarConta();
  }
  if (!c.ok) { console.error("criar-acesso", c.status, c.j?.error_code ?? ""); return resp(400, { erro: erroSenha(c.j) }); }
  const uid = c.j.id;

  const agora = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(new Date());
  const antes = (await ler("acessos", "id=eq." + encodeURIComponent(email)))?.data ?? {};
  // primeiro o perfil, depois a autorização: se falhar no meio, ninguém fica com acesso pela metade
  const p = await gravar("membros", uid, { desde: agora.slice(0, 10), nome, email, aguardando: true });
  const a = p.ok ? await gravar("acessos", email, { criadoEm: agora, ...antes, nome, email, papel, telefone: txt(b?.telefone, 30), login: "crm" }) : p;
  if (!a.ok) {
    console.error("criar-acesso gravar", a.status, (await a.text()).slice(0, 200));
    await como(`docs?col=eq.membros&id=eq.${uid}`, "DELETE"); await admin("/" + uid, "DELETE");
    return resp(500, { erro: "Não foi possível autorizar o acesso. Nada foi criado; tente de novo." });
  }
  return resp(200, { ok: true });
});
