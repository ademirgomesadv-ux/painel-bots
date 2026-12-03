// Quadro (kanban) dos bots: conversão do Notion, cache, avisos sem token/sem acesso, rota /api/tarefas e vazamento.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { QUADRO_TTL_MS, QuadroSource, cartoesDoNotion, cartoesValidos, casaBotQuadro, evidenciaSegura } from "../src/quadro.js";
import { OrgSource } from "../src/organograma.js";
import { createApp } from "../src/server.js";
import { Store } from "../src/store.js";
import { panelPage } from "../src/page.js";

const AGORA = Date.parse("2026-12-03T18:00:00Z");
const SEGREDO = "SEGREDO-NAO-PODE-SAIR-123";

function pagina(o: { tarefa?: string; bot?: string; status?: string; prazo?: string; ev?: string; at?: string; obs?: string; id?: string }) {
  return {
    id: o.id ?? "pagina-id-1",
    url: "https://www.notion.so/pagina-id-1",
    archived: false,
    last_edited_time: o.at ?? "2026-12-03T17:00:00.000Z",
    properties: {
      Tarefa: { type: "title", title: [{ plain_text: o.tarefa ?? "Fazer coisa" }] },
      Bot: { type: "select", select: o.bot === undefined ? { name: "CEO ANA" } : o.bot ? { name: o.bot } : null },
      Status: { type: "status", status: { name: o.status ?? "Fazendo" } },
      Prazo: { type: "date", date: o.prazo ? { start: o.prazo } : null },
      Evidência: { type: "url", url: o.ev ?? null },
      Observação: { type: "rich_text", rich_text: [{ plain_text: o.obs ?? SEGREDO }] },
      "Atualizado em": { type: "last_edited_time", last_edited_time: o.at ?? "2026-12-03T17:00:00.000Z" },
      "Tarefa-mãe": { type: "relation", relation: [{ id: "mae-id" }] },
    },
  };
}

test("cartoesDoNotion: só tarefa, bot, status, prazo, evidência e data; nunca observação, ids ou URL do Notion", () => {
  const cs = cartoesDoNotion([pagina({ prazo: "2026-12-05", ev: "https://drive.google.com/file/d/abc/view" })], AGORA);
  assert.equal(cs.length, 1);
  assert.deepEqual(Object.keys(cs[0]!).sort(), ["atualizado", "bot", "evidencia", "prazo", "status", "tarefa"]);
  assert.equal(JSON.stringify(cs).includes(SEGREDO), false);
  assert.equal(JSON.stringify(cs).includes("notion.so"), false);
  assert.equal(JSON.stringify(cs).includes("pagina-id"), false);
});

test("cartoesDoNotion: ignora sem bot/título/status válido, arquivados, Feito com mais de 14 dias; ordena do mais novo", () => {
  const cs = cartoesDoNotion(
    [
      pagina({ tarefa: "velho feito", status: "Feito", at: "2026-11-01T10:00:00.000Z" }),
      pagina({ tarefa: "feito novo", status: "Feito", at: "2026-12-02T10:00:00.000Z" }),
      pagina({ tarefa: "sem bot", bot: "" }),
      pagina({ tarefa: "status estranho", status: "Bloqueado" }),
      { ...pagina({ tarefa: "arquivado" }), archived: true },
      pagina({ tarefa: "a fazer velho ainda aparece", status: "A fazer", at: "2026-10-01T10:00:00.000Z" }),
      pagina({ tarefa: "fazendo", status: "Fazendo", at: "2026-12-03T17:30:00.000Z" }),
    ],
    AGORA,
  );
  assert.deepEqual(cs.map((c) => c.tarefa), ["fazendo", "feito novo", "a fazer velho ainda aparece"]);
});

test("evidenciaSegura: só http(s) limpo; some com usuário/senha, javascript: e parâmetro de segredo", () => {
  assert.equal(evidenciaSegura("https://app.notion.com/p/abc"), "https://app.notion.com/p/abc");
  assert.equal(evidenciaSegura("https://www.youtube.com/watch?v=abc123"), "https://www.youtube.com/watch?v=abc123");
  for (const ruim of ["javascript:alert(1)", "file:///etc/passwd", "https://u:p@x.com/a", "https://x.com/a?token=abc", "https://x.com/a?X-Amz-Signature=1", "https://x.com/a?api_key=1", "ftp://x.com", "não é url", "", null, 5]) {
    assert.equal(evidenciaSegura(ruim), undefined, String(ruim));
  }
});

test("casaBotQuadro: nome exato, com prefixo (Donna) e sem casamento", () => {
  const painel = ["CEO ANA", "Donna Secretária", "Grok Bot", "Programador"];
  assert.equal(casaBotQuadro("CEO ANA", painel), "CEO ANA");
  assert.equal(casaBotQuadro("ceo ana", painel), "CEO ANA");
  assert.equal(casaBotQuadro("Donna Secretária · administrativo", painel), "Donna Secretária");
  assert.equal(casaBotQuadro("Obsidian", painel), null);
  assert.equal(casaBotQuadro("", painel), null);
});

type Chamada = { url: string; auth: string; body: string };
function fakeFetch(respostas: Array<{ status: number; json?: unknown } | Error>, chamadas: Chamada[] = []) {
  let i = 0;
  const fn = async (url: string, init: { headers: Record<string, string>; body: string }) => {
    chamadas.push({ url, auth: init.headers.Authorization ?? "", body: init.body });
    const r = respostas[Math.min(i++, respostas.length - 1)]!;
    if (r instanceof Error) throw r;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.json };
  };
  return fn as never;
}
const OK = (...ps: unknown[]) => ({ status: 200, json: { results: ps, has_more: false, next_cursor: null } });

test("QuadroSource sem token: aviso sem_token, nenhuma chamada ao Notion", async () => {
  const chamadas: Chamada[] = [];
  const q = new QuadroSource({ token: "  ", fetchFn: fakeFetch([OK()], chamadas) });
  const r = await q.get();
  assert.deepEqual(r, { fonte: "nenhuma", em: null, aviso: "sem_token", cartoes: [] });
  assert.equal(chamadas.length, 0);
});

test("QuadroSource com token: lê a base certa, usa o token só no cabeçalho e cacheia por 3 min", async () => {
  const chamadas: Chamada[] = [];
  let t = AGORA;
  const q = new QuadroSource({ token: "tok-de-teste", now: () => t, fetchFn: fakeFetch([OK(pagina({}))], chamadas) });
  const a = await q.get();
  assert.equal(a.fonte, "notion");
  assert.equal(a.aviso, null);
  assert.equal(a.cartoes.length, 1);
  assert.match(chamadas[0]!.url, /api\.notion\.com\/v1\/databases\/1fda6083-99a1-432c-a5f1-efece87ff858\/query$/);
  assert.equal(chamadas[0]!.auth, "Bearer tok-de-teste");
  assert.equal(JSON.stringify(a).includes("tok-de-teste"), false);
  await q.get();
  assert.equal(chamadas.length, 1, "dentro do TTL não chama de novo");
  t += QUADRO_TTL_MS + 1;
  await q.get();
  assert.equal(chamadas.length, 2, "passado o TTL busca de novo");
});

test("QuadroSource: 403/404 do Notion vira aviso sem_acesso (base não compartilhada); falha de rede vira erro; nunca lança", async () => {
  for (const [resp, aviso] of [
    [{ status: 404, json: { message: "object_not_found " + SEGREDO } }, "sem_acesso"],
    [{ status: 403 }, "sem_acesso"],
    [{ status: 401 }, "sem_acesso"],
    [{ status: 500 }, "erro"],
    [new Error("rede caiu " + SEGREDO), "erro"],
  ] as const) {
    const q = new QuadroSource({ token: "t", now: () => AGORA, fetchFn: fakeFetch([resp as never]) });
    const r = await q.get();
    assert.equal(r.aviso, aviso);
    assert.equal(r.fonte, "nenhuma");
    assert.deepEqual(r.cartoes, []);
    assert.equal(JSON.stringify(r).includes(SEGREDO), false, "texto de erro do Notion não vaza");
  }
});

test("QuadroSource: Notion cai depois de ler → serve o cache com aviso e tenta de novo em 1 min", async () => {
  const chamadas: Chamada[] = [];
  let t = AGORA;
  const q = new QuadroSource({ token: "t", now: () => t, fetchFn: fakeFetch([OK(pagina({})), { status: 500 }, OK(pagina({}), pagina({ tarefa: "outra" }))], chamadas) });
  await q.get();
  t += QUADRO_TTL_MS + 1;
  const b = await q.get();
  assert.equal(b.fonte, "cache");
  assert.equal(b.aviso, "erro");
  assert.equal(b.cartoes.length, 1);
  t += 30_000;
  await q.get();
  assert.equal(chamadas.length, 2, "antes de 1 min não insiste");
  t += 31_000;
  const c = await q.get();
  assert.equal(chamadas.length, 3);
  assert.equal(c.fonte, "notion");
  assert.equal(c.cartoes.length, 2);
});

test("QuadroSource: pagina até acabar e espelha em arquivo 0600 sem observação", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "quadro-"));
  try {
    const chamadas: Chamada[] = [];
    const q = new QuadroSource({
      token: "t",
      dir,
      now: () => AGORA,
      fetchFn: fakeFetch([{ status: 200, json: { results: [pagina({ tarefa: "p1" })], has_more: true, next_cursor: "c2" } }, OK(pagina({ tarefa: "p2" }))], chamadas),
    });
    const r = await q.get();
    assert.equal(r.cartoes.length, 2);
    assert.equal(JSON.parse(chamadas[1]!.body).start_cursor, "c2");
    const raw = await readFile(path.join(dir, "quadro-cache.json"), "utf8");
    assert.equal(raw.includes(SEGREDO), false);
    // reinício do servidor com o Notion fora: usa o arquivo
    const q2 = new QuadroSource({ token: "t", dir, now: () => AGORA + 10 * QUADRO_TTL_MS, fetchFn: fakeFetch([{ status: 500 }]) });
    const r2 = await q2.get();
    assert.equal(r2.fonte, "cache");
    assert.equal(r2.cartoes.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("cartoesValidos: rejeita lixo e limpa evidência perigosa do arquivo", () => {
  assert.equal(cartoesValidos("x"), null);
  assert.equal(cartoesValidos([{ tarefa: 1 }]), null);
  const v = cartoesValidos([{ tarefa: "a", bot: "b", status: "Feito", atualizado: "2026-12-01T00:00:00.000Z", evidencia: "javascript:alert(1)" }]);
  assert.equal(v![0]!.evidencia, undefined);
});

async function sobe(quadro: QuadroSource) {
  const store = await Store.open(undefined);
  const server = createApp({ token: "a".repeat(40), store, org: new OrgSource(), quadro, log: () => {} });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, fecha: () => new Promise<void>((r) => server.close(() => r())) };
}

test("GET /api/tarefas: 401 sem login, 405 fora de GET, 200 com aviso sem token e sem o token no corpo", async () => {
  const { base, fecha } = await sobe(new QuadroSource({ token: "" }));
  try {
    assert.equal((await fetch(`${base}/api/tarefas`)).status, 401);
    assert.equal((await fetch(`${base}/api/tarefas`, { method: "POST", headers: { Authorization: "Bearer " + "a".repeat(40) } })).status, 405);
    const r = await fetch(`${base}/api/tarefas`, { headers: { Authorization: "Bearer " + "a".repeat(40) } });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { fonte: "nenhuma", em: null, aviso: "sem_token", cartoes: [] });
  } finally {
    await fecha();
  }
});

test("GET /api/tarefas com login: devolve cartões e nenhum campo sensível nem o token", async () => {
  const { base, fecha } = await sobe(new QuadroSource({ token: "tok-secreto-do-notion", now: () => AGORA, fetchFn: fakeFetch([OK(pagina({ ev: "https://x.com/a" }))]) }));
  try {
    const r = await fetch(`${base}/api/tarefas`, { headers: { Authorization: "Bearer " + "a".repeat(40) } });
    const txt = await r.text();
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(txt).cartoes.length, 1);
    for (const s of ["tok-secreto-do-notion", SEGREDO, "notion.so", "pagina-id", "mae-id"]) assert.equal(txt.includes(s), false, "vazou " + s);
  } finally {
    await fecha();
  }
});

test("página: aba QUADRO com 3 colunas, filtros, link da evidência seguro e sem token no HTML", () => {
  const html = panelPage("nonce-teste");
  for (const s of ['data-aba="quadro"', 'id="quadro"', "/api/tarefas", "A fazer", "Fazendo", "Feito", "Filtrar por bot", "Filtrar por andar", "noopener noreferrer", "NOTION_TOKEN"]) {
    assert.ok(html.includes(s), "faltou " + s);
  }
  assert.ok(!/\sstyle=/.test(html), "atributo style bloqueado pela CSP");
  assert.ok(!html.includes("1fda6083"), "id da base não vai para o navegador");
  const script = html.slice(html.indexOf('<script nonce="nonce-teste">') + 28, html.lastIndexOf("</script>"));
  assert.doesNotThrow(() => new Function(script));
});
