// Mesa de conferência do Ademir: ele não conta como esperando e não vai para a copa.
// A lista persiste pelo waiting_user (prefixo "Na mesa do Ademir:"), não pelo handoff.
import { test } from "node:test";
import assert from "node:assert/strict";
import { conferencias, contaComoEsperando, sentaNaMesa } from "../src/painel.js";
import { panelPage } from "../src/page.js";

const AGORA = Date.parse("2026-12-09T18:00:00Z");
const ha = (min: number) => new Date(AGORA - min * 60000).toISOString();

test("Ademir não conta como esperando; os outros waiting_user contam", () => {
  assert.equal(contaComoEsperando("Ademir Gomes", "waiting_user"), false);
  assert.equal(contaComoEsperando("Ademir Gomes", "working"), false);
  assert.equal(contaComoEsperando("Ademir Gomes", "idle"), false);
  assert.equal(contaComoEsperando("Pesquisador", "waiting_user"), true);
  assert.equal(contaComoEsperando("Pesquisador", "working"), false);
  assert.equal(contaComoEsperando("Pesquisador", "idle"), false);
});

test("Ademir senta na mesa em qualquer status; os outros só trabalhando, esperando ou erro", () => {
  for (const s of ["idle", "done", "none", "", "waiting_user", "working", "error"])
    assert.equal(sentaNaMesa(s, "Ademir Gomes"), true, s);
  assert.equal(sentaNaMesa(undefined, "Ademir Gomes"), true);
  assert.equal(sentaNaMesa(null, "Ademir Gomes"), true);
  assert.equal(sentaNaMesa("idle", "Redator"), false);
  assert.equal(sentaNaMesa("done", "Redator"), false);
  assert.equal(sentaNaMesa("working", "Redator"), true);
});

test("lista: waiting_user com o prefixo, texto depois do prefixo, mais antigo primeiro", () => {
  const r = conferencias([
    { nome: "Redator", status: "waiting_user", step: "Na mesa do Ademir: revisar a minuta de impugnação", status_at: ha(40) },
    { nome: "Calculista", status: "waiting_user", step: "Na mesa do Ademir:validar a memória de cálculo", status_at: ha(15) },
    { nome: "Pesquisador", status: "waiting_user", step: "Na mesa do Ademir:   conferir o parecer interno de ICMS", status_at: ha(130) },
    { nome: "Monitor", status: "working", step: "Na mesa do Ademir: isto não entra", status_at: ha(5) },
    { nome: "Arquivista", status: "waiting_user", step: "Aguardando um retorno interno", status_at: ha(500) },
    { nome: "Ademir Gomes", status: "waiting_user", step: "Na mesa do Ademir: o dono não entra", status_at: ha(900) },
    { nome: "SemHora", status: "waiting_user", step: "Na mesa do Ademir: sem horário", status_at: null },
  ]);
  assert.deepEqual(
    r.map((x) => x.nome),
    ["Pesquisador", "Redator", "Calculista", "SemHora"],
  );
  assert.equal(r[0]!.texto, "conferir o parecer interno de ICMS");
  assert.equal(r[1]!.texto, "revisar a minuta de impugnação");
  assert.equal(r[2]!.texto, "validar a memória de cálculo");
  assert.equal(r[3]!.texto, "sem horário");
  assert.equal(r[0]!.at, ha(130));
});

test("handoff não coloca ninguém na lista; o task só preenche quando o step não diz o quê", () => {
  const handoffs = [
    { from: "Pesquisador", to: "Ademir Gomes", task: "texto do handoff, que expira" },
    { from: "Redator", to: "Ademir Gomes", task: "revisar a minuta que o step não repetiu" },
    { from: "Visitante", to: "Ademir Gomes", task: "só o handoff, sem waiting_user" },
    { from: "Calculista", to: "Outro Bot", task: "destino errado" },
  ];
  const r = conferencias(
    [
      { nome: "Pesquisador", status: "waiting_user", step: "Na mesa do Ademir: conferir o parecer", status_at: ha(20) },
      { nome: "Redator", status: "waiting_user", step: "Na mesa do Ademir:", status_at: ha(10) },
      { nome: "Visitante", status: "idle", step: "parado", status_at: ha(1) },
      { nome: "Calculista", status: "waiting_user", step: "Na mesa do Ademir: ", status_at: ha(5) },
    ],
    handoffs,
  );
  assert.deepEqual(
    r.map((x) => [x.nome, x.texto]),
    [
      ["Pesquisador", "conferir o parecer"],
      ["Redator", "revisar a minuta que o step não repetiu"],
      ["Calculista", "conferência"],
    ],
  );
  assert.deepEqual(conferencias([], handoffs), []);
  assert.deepEqual(
    conferencias([{ nome: "Visitante", status: "waiting_user", step: "Na mesa do Ademir: ok", status_at: ha(3) }], null).map((x) => x.texto),
    ["ok"],
  );
});

test("o painel usa a lista persistente, tira o Ademir da conta de esperando e o senta pelo nome", () => {
  const html = panelPage("nonce-conf");
  const e = html.slice(html.indexOf("function esquerda("), html.indexOf("function direita("));
  assert.ok(e.includes("'Na mesa do Ademir'"));
  assert.ok(e.includes("'Nada aguardando sua conferência'"));
  assert.ok(e.includes("st.handoffs||[]"), "o task do handoff pode completar o texto");
  assert.ok(e.includes("linhaBot(p.nome,p.nome,p.texto,linkChat(p.nome,'bt'))"), "clicar na linha seleciona o bot");
  const topo = html.slice(html.indexOf("function topo("), html.indexOf("function faixaErro("));
  assert.ok(topo.includes("if(s==='waiting_user'&&!contaComoEsperando(n,s)){cnt.resto++;return;}"));
  assert.ok(html.includes("sentaNaMesa(stt(nome),nome)"));
  assert.ok(html.includes("!sentaNaMesa(stt(nn),nn)"));
  assert.ok(html.includes("sentaNaMesa(stt(n),n)"));
  assert.ok(html.includes("function stVis(n){var s=stt(n);return s==='waiting_user'&&!contaComoEsperando(n,s)?'idle':s;}"));
  assert.ok(html.includes("else if(nome==='Ademir Gomes')bals.push"), "o dono leva rótulo de mesa, sem contar como espera");
  assert.ok(html.includes("b.s==='dono'?(b.step?trunc(b.step,30):'mesa de conferência')"));
  assert.ok(html.includes("if(s==='waiting_user')cab.appendChild(botaoResolver(botSel))"));
});
