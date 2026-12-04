/* =====================================================================
   VisualLoc CRM — captura de leads do site
   Instalação: veja o LEIA-ME (plugin gratuito WPCode, no rodapé do site).
   Antes deste código vem a configuração abaixo:

   window.VL_LEADS = {
     funcao: "https://rtwpzypfdatidwfktobh.supabase.co/functions/v1/captar-lead",
     whatsapp: "5511999999999",        // número da empresa, com 55 e DDD
     miniChat: true,                   // botão flutuante que pede nome e celular
     usarBotoesDoSite: true,           // links wa.me que já existem no site abrem o mini-chat antes
     variacoes: ["Fale no WhatsApp", "Orçamento rápido no WhatsApp", "Tire sua dúvida agora"]
   };
   ===================================================================== */
(function () {
  "use strict";
  var C = window.VL_LEADS || {};
  if (!C.funcao || window.__vlCaptura) return;
  window.__vlCaptura = true;
  var ATR = "vl_atrib", VAR = "vl_var", DIAS = 30;

  /* ---------- 1) de onde veio a visita (guarda 30 dias) ---------- */
  function lerAtrib() { try { var a = JSON.parse(localStorage.getItem(ATR) || "null"); return a && a.exp > Date.now() ? a : null; } catch (e) { return null; } }
  (function marcar() {
    var q = new URLSearchParams(location.search), a = lerAtrib(), novo = {};
    ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "gbraid", "wbraid", "fbclid", "ttclid"].forEach(function (k) { if (q.get(k)) novo[k] = q.get(k).slice(0, 200); });
    var ref = document.referrer, externo = ref && ref.indexOf(location.host) === -1;
    // primeira visita, ou nova visita vinda de anúncio/campanha/outro site: atualiza
    if (!a || Object.keys(novo).length || externo) {
      if (externo) novo.referrer = ref.slice(0, 300);
      novo.landing = (location.origin + location.pathname + location.search).slice(0, 300);
      novo.exp = Date.now() + DIAS * 864e5;
      try { localStorage.setItem(ATR, JSON.stringify(novo)); } catch (e) {}
    }
  })();
  function atrib() { var a = lerAtrib() || {}; var o = {}; for (var k in a) if (k !== "exp") o[k] = a[k]; return o; }

  /* ---------- 2) envio ---------- */
  function enviar(d) {
    var corpo = JSON.stringify(Object.assign({}, d, { atribuicao: atrib(), pagina: location.href }));
    // texto simples: chega mesmo se a página mudar logo depois (sendBeacon)
    try { if (navigator.sendBeacon && navigator.sendBeacon(C.funcao, new Blob([corpo], { type: "text/plain" }))) return true; } catch (e) {}
    try { fetch(C.funcao, { method: "POST", body: corpo, keepalive: true, headers: { "Content-Type": "text/plain" } }); return true; } catch (e) { return false; }
  }
  window.VLLead = { enviar: enviar };

  /* ---------- 3) formulários do site ---------- */
  function campo(form, re) {
    var els = form.querySelectorAll("input,textarea,select");
    for (var i = 0; i < els.length; i++) {
      var el = els[i], id = [el.name, el.id, el.placeholder, el.getAttribute("aria-label"), el.type, (el.labels && el.labels[0] && el.labels[0].textContent) || ""].join(" ").toLowerCase();
      if (el.type === "hidden" || el.type === "password" || el.type === "submit") continue;
      if (re.test(id) && el.value) return el.value.trim();
    }
    return "";
  }
  function dadosDoForm(form) {
    var nome = campo(form, /(^|[\s_-])(nome|name|first)/), sobre = campo(form, /sobrenome|last/);
    var tel = campo(form, /tel|cel|whats|fone|phone/), email = campo(form, /e-?mail/);
    if (sobre && nome.indexOf(sobre) === -1) nome = nome + " " + sobre;
    var d = { nome: nome, telefone: tel, email: email, empresa: campo(form, /empresa|company/), cidade: campo(form, /cidade|city/), mensagem: campo(form, /mensag|message|coment|descri|detalh/) };
    var t = form.getAttribute("data-vl-tipo") || "";
    d.tipo = t || (/or[cç]amento/i.test(form.textContent || "") ? "Orçamento" : "Contato");
    var quando = campo(form, /hor[aá]rio|quando|data/);
    if (/me ligue|ligar|liga[cç][aã]o/i.test(form.textContent || "") && !d.email) { d.tipo = "Ligação"; d.canal = "Telefone"; if (quando) d.extras = { "Ligar em": quando }; }
    return d;
  }
  function serve(form) {
    if (!form || form.getAttribute("data-vl-ignorar") !== null) return false;
    if (form.getAttribute("data-vl-lead") !== null) return true;
    if (form.getAttribute("role") === "search" || form.querySelector("input[type=search],input[type=password]")) return false;
    return !!form.querySelector("input[type=tel],input[type=email],input[name*=tel],input[name*=cel],input[name*=whats],input[name*=mail]");
  }
  var enviados = new WeakMap();
  function capturar(form) {
    if (!serve(form)) return;
    var d = dadosDoForm(form);
    if (!d.nome || (!d.telefone && !d.email)) return;
    var chave = d.nome + d.telefone + d.email;
    if (enviados.get(form) === chave) return;
    enviados.set(form, chave);
    enviar(d);
  }
  // Contact Form 7: só depois de enviar com sucesso
  document.addEventListener("wpcf7mailsent", function (e) { capturar(e.target); });
  // Elementor Pro
  if (window.jQuery) window.jQuery(document).on("submit_success", function (e) { capturar(e.target); });
  // formulários comuns: no envio, se o navegador considerar válido
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (f.closest && f.closest(".wpcf7")) return;               // CF7 usa o evento acima
    if (f.classList && f.classList.contains("elementor-form")) return;
    if (f.checkValidity && !f.checkValidity()) return;
    capturar(f);
  }, true);

  /* ---------- 4) mini-chat de WhatsApp ---------- */
  if (!C.whatsapp) return;
  var numero = String(C.whatsapp).replace(/\D/g, "");
  var vars = C.variacoes && C.variacoes.length ? C.variacoes : ["Fale no WhatsApp"];
  var vi = Number(localStorage.getItem(VAR));
  if (!(vi >= 0 && vi < vars.length)) { vi = Math.floor(Math.random() * vars.length); try { localStorage.setItem(VAR, String(vi)); } catch (e) {} }
  var letra = "ABCDEFGH"[vi];
  var css = document.createElement("style");
  css.textContent = ".vlw-btn{position:fixed;right:18px;bottom:18px;z-index:99998;display:flex;align-items:center;gap:10px;border:0;border-radius:99px;background:#25d366;color:#06301a;font:700 15px/1 system-ui,sans-serif;padding:14px 18px;box-shadow:0 8px 24px rgba(0,0,0,.22);cursor:pointer}.vlw-btn svg{width:22px;height:22px}.vlw-box{position:fixed;right:18px;bottom:84px;z-index:99999;width:min(340px,calc(100vw - 36px));background:#fff;color:#14202e;border-radius:16px;box-shadow:0 18px 50px rgba(0,0,0,.25);font:15px/1.4 system-ui,sans-serif;overflow:hidden}.vlw-h{background:#075e54;color:#fff;padding:14px 16px;display:flex;justify-content:space-between;align-items:center;gap:8px}.vlw-h b{font-size:16px}.vlw-x{background:none;border:0;color:#fff;font-size:22px;cursor:pointer;line-height:1}.vlw-f{display:grid;gap:10px;padding:16px}.vlw-f label{display:grid;gap:4px;font-size:13px;font-weight:600;color:#4a5a6e}.vlw-f input,.vlw-f select{font:inherit;font-size:16px;padding:10px 12px;border:1px solid #cfd8e3;border-radius:10px;color:#14202e;background:#fff}.vlw-f button{border:0;border-radius:10px;background:#25d366;color:#06301a;font:700 16px system-ui,sans-serif;padding:13px;cursor:pointer}.vlw-f small{color:#6b7a8c;font-size:12px}.vlw-err{color:#b3243a;font-size:13px;margin:0}.vlw-hp{position:absolute;left:-9999px}";
  document.head.appendChild(css);
  var ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm5.3 14.2c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .1-3.3-.9-2.8-1.2-4.6-4-4.7-4.2-.1-.2-1.1-1.5-1.1-2.9s.7-2 1-2.3c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 2c.1.2.1.4 0 .5l-.4.6-.4.4c-.1.2-.3.3-.1.6.2.3.8 1.3 1.6 2.1 1.1 1 2 1.3 2.3 1.4.3.2.5.1.6-.1l.9-1.1c.2-.3.4-.2.6-.1l1.9.9c.3.1.5.2.5.3.1.2.1.8-.2 1.3z"/></svg>';
  var box = null, destinoExtra = "";
  function abrir(msgSite) {
    destinoExtra = msgSite || "";
    if (box) { box.hidden = false; box.querySelector("input[name=nome]").focus(); return; }
    box = document.createElement("div");
    box.className = "vlw-box"; box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Falar no WhatsApp");
    box.innerHTML = '<div class="vlw-h"><b>' + (C.titulo || "Fale com a gente no WhatsApp") + '</b><button type="button" class="vlw-x" aria-label="Fechar">×</button></div>' +
      '<form class="vlw-f" novalidate data-vl-ignorar><label>Seu nome<input name="nome" autocomplete="name" required maxlength="120"></label>' +
      '<label>Seu celular com DDD<input name="telefone" type="tel" inputmode="tel" autocomplete="tel" placeholder="(11) 99999-9999" required></label>' +
      '<label>O que você precisa?<select name="formato"><option value="">Escolha (opcional)</option><option>LED indoor</option><option>LED outdoor</option><option>LED flexível</option><option>TV</option><option value="Outro">Totem ou outro</option><option>Não sei</option></select></label>' +
      '<input class="vlw-hp" name="site_url" tabindex="-1" autocomplete="off" aria-hidden="true">' +
      '<p class="vlw-err" hidden></p><button type="submit">Abrir o WhatsApp</button><small>Seu contato fica salvo para a gente te responder rápido.</small></form>';
    document.body.appendChild(box);
    box.querySelector(".vlw-x").onclick = function () { box.hidden = true; };
    box.querySelector("form").addEventListener("submit", function (e) {
      e.preventDefault();
      var f = e.target, nome = f.nome.value.trim(), tel = f.telefone.value.trim(), err = box.querySelector(".vlw-err");
      var dig = tel.replace(/\D/g, "");
      if (!nome) { err.textContent = "Digite seu nome."; err.hidden = false; f.nome.focus(); return; }
      if (dig.length < 10 || dig.length > 13) { err.textContent = "Digite o celular com DDD."; err.hidden = false; f.telefone.focus(); return; }
      err.hidden = true;
      var fmt = f.formato.value;
      enviar({ nome: nome, telefone: tel, tipo: "WhatsApp", canal: "WhatsApp", formato: fmt, variacao: letra, site_url: f.site_url.value, mensagem: destinoExtra });
      var texto = "Olá! Sou " + nome.split(" ")[0] + (fmt && fmt !== "Não sei" ? " e quero um orçamento de " + (fmt === "TV" ? "TV" : fmt === "Outro" ? "totem / outro equipamento" : "painel de " + fmt) : " e quero um orçamento") + ".";
      window.open("https://wa.me/" + numero + "?text=" + encodeURIComponent(destinoExtra || texto), "_blank", "noopener");
      box.hidden = true;
    });
    box.querySelector("input[name=nome]").focus();
  }
  if (C.miniChat !== false) {
    var b = document.createElement("button");
    b.type = "button"; b.className = "vlw-btn"; b.innerHTML = ICON + "<span>" + vars[vi] + "</span>";
    b.onclick = function () { abrir(); };
    document.body.appendChild(b);
  }
  if (C.usarBotoesDoSite !== false) {
    document.addEventListener("click", function (e) {
      var a = e.target.closest && e.target.closest('a[href*="wa.me/"],a[href*="api.whatsapp.com/send"],a[href*="web.whatsapp.com/send"]');
      if (!a || a.getAttribute("data-vl-ignorar") !== null) return;
      e.preventDefault();
      var t = ""; try { t = new URL(a.href).searchParams.get("text") || ""; } catch (x) {}
      abrir(t);
    }, true);
  }
})();
