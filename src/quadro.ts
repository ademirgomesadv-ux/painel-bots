// Quadro (kanban) dos bots: lê a base ✅ Tarefas dos Bots do Notion NO SERVIDOR (o token nunca vai ao navegador),
// com cache em memória (3 min) e em arquivo. Sem NOTION_TOKEN ou sem acesso, devolve um aviso claro e o painel segue.
// Só sai para o navegador: tarefa, bot, status, prazo, link da evidência e data de atualização.
// NUNCA saem: Observação, ids, URL do Notion, Tarefa-mãe, subtarefas nem o texto de qualquer erro.
import { promises as fs } from "node:fs";
import path from "node:path";

export type StatusQuadro = "A fazer" | "Fazendo" | "Feito";
export type AvisoQuadro = "sem_token" | "sem_acesso" | "erro";

export interface CartaoQuadro {
  tarefa: string;
  bot: string;
  status: StatusQuadro;
  /** AAAA-MM-DD (ou ISO) do Prazo, se houver. */
  prazo?: string;
  /** Só http(s) sem usuário/senha e sem parâmetro de segredo na URL. */
  evidencia?: string;
  /** ISO de "Atualizado em". */
  atualizado: string;
}

export interface QuadroPayload {
  fonte: "notion" | "cache" | "nenhuma";
  em: string | null;
  aviso: AvisoQuadro | null;
  cartoes: CartaoQuadro[];
}

const NOTION_VERSION = "2022-06-28";
/** ✅ Tarefas dos Bots (a database; o data source é collection://1e66149b-...). */
const NOTION_DB = "1fda6083-99a1-432c-a5f1-efece87ff858";
export const QUADRO_TTL_MS = 3 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const CACHE_FILE = "quadro-cache.json";
/** Feito mais antigo que isso sai do quadro (senão a coluna só cresce). */
export const FEITO_DIAS = 14;
const MAX_CARTOES = 400;
const MAX_PAGINAS = 10;

type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface QuadroOptions {
  /** NOTION_TOKEN (lido do ambiente pelo index.ts; nunca vai ao navegador nem ao log). */
  token?: string;
  /** DATA_DIR: onde espelhar quadro-cache.json. */
  dir?: string;
  fetchFn?: FetchFn;
  now?: () => number;
  database?: string;
}

const STATUS: StatusQuadro[] = ["A fazer", "Fazendo", "Feito"];
const SEGREDO = /(^|[_-])(token|key|secret|sig|signature|auth|password|passwd|pwd|access|credential)s?($|[_-])|api[_-]?key|x-amz-|x-goog-/i;

const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

function textoProp(p: unknown): string | undefined {
  const o = p as { title?: { plain_text?: string }[]; rich_text?: { plain_text?: string }[] } | undefined;
  const arr = o?.title ?? o?.rich_text;
  if (!Array.isArray(arr)) return undefined;
  return str(arr.map((x) => x?.plain_text ?? "").join(""), 200);
}

/** Link seguro para o navegador: http(s), sem usuário/senha e sem parâmetro com cara de segredo. Senão, nada. */
export function evidenciaSegura(v: unknown): string | undefined {
  const s = str(v, 500);
  if (!s) return undefined;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
  if (u.username || u.password) return undefined;
  for (const k of u.searchParams.keys()) if (SEGREDO.test(k)) return undefined;
  if (SEGREDO.test(u.hash.replace(/^#/, "").split("=")[0] ?? "") && u.hash.includes("=")) return undefined;
  return u.toString();
}

/** Converte as páginas do Notion (API 2022-06-28) em cartões. Páginas sem título, bot ou status válidos são ignoradas. */
export function cartoesDoNotion(paginas: unknown[], agora: number): CartaoQuadro[] {
  const limite = agora - FEITO_DIAS * 86400000;
  const out: CartaoQuadro[] = [];
  for (const raw of paginas) {
    const pg = raw as { archived?: boolean; in_trash?: boolean; last_edited_time?: unknown; properties?: Record<string, unknown> } | null;
    if (!pg || pg.archived || pg.in_trash || !pg.properties) continue;
    const p = pg.properties as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const tarefa = textoProp(p["Tarefa"]);
    const bot = str(p["Bot"]?.select?.name, 80);
    const status = str(p["Status"]?.status?.name, 20) as StatusQuadro | undefined;
    if (!tarefa || !bot || !status || !STATUS.includes(status)) continue;
    const at = str(p["Atualizado em"]?.last_edited_time, 40) ?? str(pg.last_edited_time, 40);
    const t = at ? Date.parse(at) : NaN;
    if (isNaN(t)) continue;
    if (status === "Feito" && t < limite) continue;
    const c: CartaoQuadro = { tarefa, bot, status, atualizado: new Date(t).toISOString() };
    const prazo = str(p["Prazo"]?.date?.start, 40);
    if (prazo && !isNaN(Date.parse(prazo))) c.prazo = prazo;
    const ev = evidenciaSegura(p["Evidência"]?.url);
    if (ev) c.evidencia = ev;
    out.push(c);
  }
  // mais recente primeiro dentro da coluna (o navegador agrupa por status)
  out.sort((a, b) => Date.parse(b.atualizado) - Date.parse(a.atualizado));
  return out.slice(0, MAX_CARTOES);
}

/** Valida o que veio do arquivo de cache (nada de confiar em disco). */
export function cartoesValidos(v: unknown): CartaoQuadro[] | null {
  if (!Array.isArray(v)) return null;
  const out: CartaoQuadro[] = [];
  for (const x of v) {
    const c = x as Partial<CartaoQuadro> | null;
    if (!c || typeof c.tarefa !== "string" || typeof c.bot !== "string" || !STATUS.includes(c.status as StatusQuadro) || typeof c.atualizado !== "string") return null;
    const n: CartaoQuadro = { tarefa: c.tarefa.slice(0, 200), bot: c.bot.slice(0, 80), status: c.status as StatusQuadro, atualizado: c.atualizado };
    if (typeof c.prazo === "string") n.prazo = c.prazo.slice(0, 40);
    const ev = evidenciaSegura(c.evidencia);
    if (ev) n.evidencia = ev;
    out.push(n);
  }
  return out.slice(0, MAX_CARTOES);
}

/**
 * Casa o nome do bot no Notion com um nome do painel: exato; senão o painel começa com o do Notion (ou o contrário),
 * ex.: "Donna Secretária · administrativo" ↔ "Donna". Sem casamento: null (cai em "Sem andar").
 * Embutida no JS do painel (por isso sem dependências nem tipos que não sejam apagados na compilação).
 */
export function casaBotQuadro(nomeNotion: string, nomesPainel: string[]): string | null {
  var norm = function (s: string) {
    return String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  };
  var alvo = norm(nomeNotion);
  if (!alvo) return null;
  var i;
  for (i = 0; i < nomesPainel.length; i++) if (norm(nomesPainel[i] as string) === alvo) return nomesPainel[i] as string;
  for (i = 0; i < nomesPainel.length; i++) {
    var n = norm(nomesPainel[i] as string);
    if (n && (alvo.indexOf(n + " ") === 0 || n.indexOf(alvo + " ") === 0)) return nomesPainel[i] as string;
  }
  return null;
}

export class QuadroSource {
  private mem: { em: number; cartoes: CartaoQuadro[] } | null = null;
  private emVoo: Promise<void> | null = null;
  private proxima = 0;
  private diskLido = false;
  private falha: AvisoQuadro | null = null;
  private readonly token: string;
  private readonly now: () => number;
  private readonly fetchFn: FetchFn;
  private readonly db: string;

  constructor(private readonly o: QuadroOptions = {}) {
    this.token = (o.token ?? "").trim();
    this.now = o.now ?? Date.now;
    this.fetchFn = o.fetchFn ?? (fetch as unknown as FetchFn);
    this.db = o.database ?? NOTION_DB;
  }

  get temToken(): boolean {
    return this.token.length > 0;
  }

  private async lerDisco(): Promise<void> {
    if (this.diskLido) return;
    this.diskLido = true;
    if (!this.o.dir) return;
    try {
      const j = JSON.parse(await fs.readFile(path.join(this.o.dir, CACHE_FILE), "utf8")) as { em?: unknown; cartoes?: unknown };
      const cartoes = cartoesValidos(j.cartoes);
      const em = typeof j.em === "string" ? Date.parse(j.em) : NaN;
      if (cartoes && !isNaN(em)) this.mem = { em, cartoes };
    } catch {
      // sem arquivo ou arquivo ruim: segue sem cache em disco
    }
  }

  private async gravaDisco(): Promise<void> {
    if (!this.o.dir || !this.mem) return;
    try {
      const alvo = path.join(this.o.dir, CACHE_FILE);
      const tmp = `${alvo}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify({ em: new Date(this.mem.em).toISOString(), cartoes: this.mem.cartoes }), { mode: 0o600 });
      await fs.rename(tmp, alvo);
    } catch {
      // volume indisponível: o cache em memória continua valendo
    }
  }

  private async buscaNotion(): Promise<CartaoQuadro[]> {
    const paginas: unknown[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < MAX_PAGINAS; i++) {
      const body: Record<string, unknown> = { page_size: 100, sorts: [{ timestamp: "last_edited_time", direction: "descending" }] };
      if (cursor) body.start_cursor = cursor;
      const r = await this.fetchFn(`https://api.notion.com/v1/databases/${this.db}/query`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}`, "Notion-Version": NOTION_VERSION, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw new QuadroErro(r.status === 401 || r.status === 403 || r.status === 404 ? "sem_acesso" : "erro");
      const j = (await r.json()) as { results?: unknown[]; has_more?: boolean; next_cursor?: string | null };
      paginas.push(...(j.results ?? []));
      if (!j.has_more || !j.next_cursor) break;
      cursor = j.next_cursor;
    }
    return cartoesDoNotion(paginas, this.now());
  }

  private async atualiza(): Promise<void> {
    try {
      const cartoes = await this.buscaNotion();
      this.mem = { em: this.now(), cartoes };
      this.proxima = 0;
      this.falha = null;
      await this.gravaDisco();
    } catch (e) {
      // nunca derruba o painel: tenta de novo daqui a 1 min e, até lá, serve o cache. O texto do erro não é guardado.
      this.falha = e instanceof QuadroErro ? e.aviso : "erro";
      this.proxima = this.now() + RETRY_MS;
    }
  }

  async get(): Promise<QuadroPayload> {
    if (!this.temToken) return { fonte: "nenhuma", em: null, aviso: "sem_token", cartoes: [] };
    await this.lerDisco();
    const agora = this.now();
    const fresco = this.mem !== null && agora - this.mem.em < QUADRO_TTL_MS;
    if (!fresco && agora >= this.proxima) {
      this.emVoo = this.emVoo ?? this.atualiza().finally(() => (this.emVoo = null));
      await this.emVoo;
    } else if (this.emVoo) {
      await this.emVoo;
    }
    const m = this.mem;
    if (m) {
      const ok = this.now() - m.em < QUADRO_TTL_MS && this.proxima === 0;
      return { fonte: ok ? "notion" : "cache", em: new Date(m.em).toISOString(), aviso: ok ? null : this.falha, cartoes: m.cartoes };
    }
    return { fonte: "nenhuma", em: null, aviso: this.falha ?? "erro", cartoes: [] };
  }
}

class QuadroErro extends Error {
  constructor(readonly aviso: AvisoQuadro) {
    super(aviso);
  }
}
