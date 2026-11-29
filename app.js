/* Atendente IA - funções comuns do site (sem dependências). */
(function (root) {
  "use strict";

  var API_BASE = "https://atendente-licencas.atendente-caixa-postal.workers.dev";
  var REF_KEY = "aia_ref";
  var REF_DIAS = 90;
  var SLUG_RE = /^[a-z0-9-]{3,30}$/;

  /* ---------- formatação e validação ---------- */

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function reais(centavos) {
    var n = Number(centavos) || 0;
    var s = (n / 100).toFixed(2).replace(".", ",");
    return "R$ " + s.replace(/,00$/, "");
  }

  function reaisExato(centavos) {
    return "R$ " + ((Number(centavos) || 0) / 100).toFixed(2).replace(".", ",");
  }

  function soDigitos(s) { return String(s == null ? "" : s).replace(/\D/g, ""); }

  // Máscara (11) 91234-5678 ou (11) 1234-5678
  function maskTelefone(v) {
    var d = soDigitos(v);
    if (d.length > 12 && d.indexOf("55") === 0) d = d.slice(2);
    d = d.slice(0, 11);
    if (d.length === 0) return "";
    if (d.length <= 2) return "(" + d;
    if (d.length <= 6) return "(" + d.slice(0, 2) + ") " + d.slice(2);
    if (d.length <= 10) return "(" + d.slice(0, 2) + ") " + d.slice(2, 6) + "-" + d.slice(6);
    return "(" + d.slice(0, 2) + ") " + d.slice(2, 7) + "-" + d.slice(7);
  }

  // Devolve "55DDDNUMERO" ou null se inválido
  function telefoneE164(v) {
    var d = soDigitos(v);
    if ((d.length === 12 || d.length === 13) && d.indexOf("55") === 0) d = d.slice(2);
    if (d.length !== 10 && d.length !== 11) return null;
    var ddd = parseInt(d.slice(0, 2), 10);
    if (ddd < 11 || ddd > 99) return null;
    if (d.length === 11 && d.charAt(2) !== "9") return null;
    return "55" + d;
  }

  function maskCPF(v) {
    var d = soDigitos(v).slice(0, 11);
    if (d.length <= 3) return d;
    if (d.length <= 6) return d.slice(0, 3) + "." + d.slice(3);
    if (d.length <= 9) return d.slice(0, 3) + "." + d.slice(3, 6) + "." + d.slice(6);
    return d.slice(0, 3) + "." + d.slice(3, 6) + "." + d.slice(6, 9) + "-" + d.slice(9);
  }

  function validaCPF(v) {
    var d = soDigitos(v);
    if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
    for (var t = 9; t < 11; t++) {
      var soma = 0;
      for (var i = 0; i < t; i++) soma += parseInt(d.charAt(i), 10) * (t + 1 - i);
      var dv = ((soma * 10) % 11) % 10;
      if (dv !== parseInt(d.charAt(t), 10)) return false;
    }
    return true;
  }

  function validaSlug(s) { return SLUG_RE.test(String(s || "")); }

  function validaEmail(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || "").trim()); }

  // "47", "47,50", "R$ 47,00", "1.047,50" -> centavos (inteiro) ou null
  function parsePrecoCentavos(v) {
    var s = String(v == null ? "" : v).replace(/[Rr$\s]/g, "");
    if (!s) return null;
    if (s.indexOf(",") >= 0) s = s.replace(/\./g, "").replace(",", ".");
    else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
    return Math.round(parseFloat(s) * 100);
  }

  var PRECO_MIN_CENTAVOS = 3100;
  var BASE_VITALICIA_CENTAVOS = 3000;

  /* ---------- armazenamento (afiliado ref) ---------- */

  function lsGet(k) { try { return root.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { root.localStorage.setItem(k, v); } catch (e) { /* ignora */ } }
  function lsDel(k) { try { root.localStorage.removeItem(k); } catch (e) { /* ignora */ } }

  function cookieGet(nome) {
    try {
      var partes = (root.document.cookie || "").split(";");
      for (var i = 0; i < partes.length; i++) {
        var p = partes[i].trim();
        if (p.indexOf(nome + "=") === 0) return decodeURIComponent(p.slice(nome.length + 1));
      }
    } catch (e) { /* ignora */ }
    return null;
  }
  function cookieSet(nome, valor, dias) {
    try {
      root.document.cookie = nome + "=" + encodeURIComponent(valor) + "; max-age=" + (dias * 86400) +
        "; path=/; SameSite=Lax" + (root.location && root.location.protocol === "https:" ? "; Secure" : "");
    } catch (e) { /* ignora */ }
  }
  function cookieDel(nome) {
    try { root.document.cookie = nome + "=; max-age=0; path=/; SameSite=Lax"; } catch (e) { /* ignora */ }
  }

  // Ref ativo (slug) ou null. O primeiro afiliado que trouxe o visitante vale.
  function getRef() {
    var raw = lsGet(REF_KEY);
    if (raw) {
      try {
        var o = JSON.parse(raw);
        if (o && validaSlug(o.slug) && o.exp > Date.now()) return o.slug;
      } catch (e) { /* cai para cookie */ }
    }
    var c = cookieGet(REF_KEY);
    return c && validaSlug(c) ? c : null;
  }

  // Grava o ref só se não houver outro válido. Retorna true se gravou.
  function setRefSeNovo(slug) {
    slug = String(slug || "").toLowerCase();
    if (!validaSlug(slug) || getRef()) return false;
    lsSet(REF_KEY, JSON.stringify({ slug: slug, exp: Date.now() + REF_DIAS * 86400000 }));
    cookieSet(REF_KEY, slug, REF_DIAS);
    return true;
  }

  function limpaRef() { lsDel(REF_KEY); cookieDel(REF_KEY); }

  /* ---------- API ---------- */

  // Retorna {ok, status, data}. Lança Error("indisponivel") se a rede/servidor falhar.
  function api(caminho, opcoes) {
    opcoes = opcoes || {};
    var headers = { Accept: "application/json" };
    if (opcoes.body !== undefined) headers["Content-Type"] = "application/json";
    if (opcoes.token) headers.Authorization = "Bearer " + opcoes.token;
    var ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, opcoes.timeout || 15000) : null;
    return fetch(API_BASE + caminho, {
      method: opcoes.method || "GET",
      headers: headers,
      body: opcoes.body !== undefined ? JSON.stringify(opcoes.body) : undefined,
      signal: ctl ? ctl.signal : undefined
    }).then(function (r) {
      if (timer) clearTimeout(timer);
      return r.text().then(function (t) {
        var data = null;
        try { data = t ? JSON.parse(t) : null; } catch (e) { data = null; }
        if (data === null && r.status >= 500) throw new Error("indisponivel");
        return { ok: r.ok, status: r.status, data: data };
      });
    }, function () {
      if (timer) clearTimeout(timer);
      throw new Error("indisponivel");
    });
  }

  function enviaClique(slug) {
    return api("/clique", { method: "POST", body: { slug: slug }, timeout: 4000 }).catch(function () { return null; });
  }

  // Lê ?ref= da URL; grava e conta clique se for novo. Retorna o ref ativo.
  function capturaRefDaUrl() {
    try {
      var p = new URLSearchParams(root.location.search).get("ref");
      if (p) {
        p = p.toLowerCase();
        if (setRefSeNovo(p)) enviaClique(p);
      }
    } catch (e) { /* ignora */ }
    return getRef();
  }

  function linkComRef(href) {
    var r = getRef();
    return r ? href + (href.indexOf("?") >= 0 ? "&" : "?") + "ref=" + encodeURIComponent(r) : href;
  }

  // Mensagem amigável a partir de uma resposta de erro
  function msgErro(res) {
    if (res && res.data && res.data.erro) return String(res.data.erro);
    return "Não foi possível concluir. Tente novamente em instantes.";
  }

  var API = {
    API_BASE: API_BASE, esc: esc, reais: reais, reaisExato: reaisExato, soDigitos: soDigitos,
    maskTelefone: maskTelefone, telefoneE164: telefoneE164, maskCPF: maskCPF, validaCPF: validaCPF,
    validaSlug: validaSlug, validaEmail: validaEmail, parsePrecoCentavos: parsePrecoCentavos,
    PRECO_MIN_CENTAVOS: PRECO_MIN_CENTAVOS, BASE_VITALICIA_CENTAVOS: BASE_VITALICIA_CENTAVOS,
    getRef: getRef, setRefSeNovo: setRefSeNovo, limpaRef: limpaRef, api: api, enviaClique: enviaClique,
    capturaRefDaUrl: capturaRefDaUrl, linkComRef: linkComRef, msgErro: msgErro,
    lsGet: lsGet, lsSet: lsSet, lsDel: lsDel
  };

  root.AIA = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;

  // Em qualquer página, aceita ?ref=<slug>
  if (root.document && root.location) capturaRefDaUrl();
})(typeof window !== "undefined" ? window : globalThis);
