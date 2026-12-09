// Testes do visual v2: destaque de status, movimento reduzido e CSP.
import { test } from "node:test";
import assert from "node:assert/strict";
import { panelPage } from "../src/page.js";

const html = panelPage("nonce-teste");
const script = html.slice(html.indexOf('<script nonce="nonce-teste">') + 28, html.lastIndexOf("</script>"));

test("script do painel é JavaScript válido", () => {
  assert.doesNotThrow(() => new Function(script));
});

test("respeita prefers-reduced-motion", () => {
  assert.match(html, /@media \(prefers-reduced-motion:reduce\)\{[^}]*animation:none!important/);
});

test("estilos de destaque por status existem (trabalhando, esperando, erro, descansando)", () => {
  for (const sel of [".bot-g.working", ".bot-g.waiting_user", ".bot-g.idle", ".contas .on-waiting_user", ".contas .on-error", ".card.alerta", ".tag.w", ".tag.e", ".anel"]) {
    assert.ok(html.includes(sel), "faltou " + sel);
  }
  assert.match(script, /esperando há /);
});

test("sem atributo style nem recurso externo (CSP com nonce, sem CDN)", () => {
  assert.ok(!/\sstyle=/.test(html), "atributo style bloqueado pela CSP");
  assert.ok(!/https?:\/\//.test(html.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, "")), "URL externa no HTML");
  assert.ok(!html.includes("onclick="), "handler inline");
});

test("árvore de Natal fica até 30/12/2026 e some em 31/12/2026 00:00 -03:00, num instante absoluto", () => {
  assert.match(html, /Date\.parse\('2026-12-31T00:00:00-03:00'\)/);
  assert.match(html, /function mostraNatal\(\)\{return Date\.now\(\)<NATAL_ATE;\}/);
  assert.match(html, /if\(!mostraNatal\(\)\)return;presentesNatal/);
  const corte = Date.parse("2026-12-31T00:00:00-03:00");
  assert.equal(corte, Date.UTC(2026, 11, 31, 3, 0, 0));
  assert.ok(Date.parse("2026-12-30T23:59:59-03:00") < corte);
  assert.equal(Date.parse("2026-12-31T00:00:00-03:00"), corte);
});

test("rótulos dos três cards de números ficam dentro do próprio card", () => {
  assert.match(script, /\[\[rec\.length,'passos'\],\[\(b\.routines\|\|\[\]\)\.length,'rotinas'\],\[vcons,'consumo'\]\]/);
  assert.ok(!script.includes("'passos recentes'"), "rótulo longo volta a invadir o card vizinho");
  const css = html.slice(html.indexOf("<style"), html.indexOf("</style>"));
  assert.match(css, /\.mt\{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css, /\.mt div\{[^}]*min-width:0[^}]*overflow:hidden/);
  assert.match(css, /\.mt span\{[^}]*overflow:hidden[^}]*text-overflow:ellipsis[^}]*white-space:nowrap/);
  assert.doesNotMatch(css, /\.mt span\{[^}]*overflow:visible/);
});

test("abas MAPA/LISTA/ORGANOGRAMA nunca encolhem (flex:none) e a barra do topo compacta antes de cortar", () => {
  assert.match(html, /\.abas\{display:flex;flex:none;/);
  assert.match(html, /@media \(max-width:1800px\)\{#topo\{gap:12px/);
});
