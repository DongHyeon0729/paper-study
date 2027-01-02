// The local server: the paper library, preparation, verdicts, and the page.
import { realpathSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { transformSync } from "amaro";
import { ClaudeError } from "./claude.ts";
import { config } from "./config.ts";
import { createDiagnoser, isDiagnosisAnswers, isDiagnosisRequest } from "./diagnosis.ts";
import { chooseFolder } from "./folder.ts";
import { createLibrary, type PdfFile } from "./library.ts";
import { isLocateRequest, locate, locateFailure } from "./locate.ts";
import { PDF_LIMIT, type Library, type LibraryEntry, type PaperView, type VerdictEvent } from "./model.ts";
import { createPreparer, estimate, knownProblem } from "./prepare.ts";
import { createSettings, isSettingsChange } from "./settings.ts";
import { count, replay, schedule, studyDay } from "./study.ts";
import { isVerdict, verdictLog } from "./verdicts.ts";

const ROOT = join(import.meta.dirname, "..");
const IDLE_LIMIT = 30 * 60 * 1000;
const BODY_LIMIT = 64 * 1024;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".ts": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".pdf": "application/pdf",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(http.STATUS_CODES[status]);
    this.status = status;
  }
}

export function createApp({ dataDir }: { dataDir: string }) {
  const settings = createSettings(dataDir);
  const reader = () => settings.read().reader;
  const preparer = createPreparer(dataDir, reader);
  const verdicts = verdictLog(join(dataDir, "verdicts.jsonl"));
  const diagnoses = createDiagnoser(dataDir, reader);
  const library = createLibrary(dataDir, () => settings.read().folder);
  let locating = 0;
  const busy = () => preparer.busy() || diagnoses.busy() || locating > 0;
  /** Restoring one of these continues its preparation. A stop by the reader stays. */
  const stoppedByRemoval = new Set<string>();

  async function find(id: string): Promise<PdfFile> {
    const file = (await library.list()).papers.find((f) => f.id === id);
    if (!file) throw new HttpError(404);
    return file;
  }

  async function entries(): Promise<Library> {
    const progress = replay(await verdicts.read());
    const today = studyDay(new Date());
    const { papers, folderProblem } = await library.list();
    const described = papers.map(({ id, code, title, removed }): LibraryEntry => {
      const { outline, cards, preparation } = preparer.load(id);
      const counts = cards.length > 0 ? count(schedule(cards, progress, today)) : null;
      return { id, code, title: title === code ? outline?.title || title : title, removed, preparation, counts };
    });
    return { papers: described, folderProblem };
  }

  async function view(id: string): Promise<PaperView> {
    const file = await find(id);
    const { extraction, outline, cards, preparation, responseModels } = preparer.load(id);
    const text = Map.groupBy(extraction?.fragments ?? [], ({ page }) => page);
    return {
      id,
      code: file.code,
      title: outline?.title || file.title,
      story: outline?.story ?? "",
      responseModels,
      pages: (extraction?.pages ?? []).map((size, i) => ({ ...size, text: (text.get(i + 1) ?? []).map(({ box }) => box) })),
      cards,
      preparation,
    };
  }

  async function handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const port = request.socket.localPort;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    // A page elsewhere must not reach the server, through DNS rebinding or a form.
    if (!hosts.includes(request.headers.host ?? "")) throw new HttpError(403);
    const { origin } = request.headers;
    if (request.method !== "GET" && origin !== undefined && !hosts.some((host) => origin === `http://${host}`))
      throw new HttpError(403);

    let path: string;
    try {
      path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    } catch {
      throw new HttpError(400);
    }
    const json = (value: unknown, status = 200) => send(response, status, TYPES[".json"], JSON.stringify(value));
    const route = `${request.method} ${path}`;
    let match: RegExpMatchArray | null;

    if (route === "GET /api/health") return json({ app: "paper-study", busy: busy() });
    if (route === "GET /api/settings") return json(settings.read());
    if (route === "PATCH /api/settings") {
      const body = await readBody(request);
      if (!isSettingsChange(body)) throw new HttpError(400);
      const { folder } = body;
      const moved = folder !== undefined && folder !== settings.read().folder;
      // Only a new choice is checked, so a folder that is away right now does not block saving the rest.
      if (moved && folder !== null && !(await canOpen(folder)))
        return json({ reason: "폴더를 열 수 없습니다. 다른 폴더를 선택하세요." }, 400);
      const before = moved && preparer.busy() ? (await library.list()).papers : [];
      const saved = settings.save(body);
      if (before.length > 0) {
        // The page can no longer stop the preparation of a paper that left the list with its folder.
        const listed = new Set((await library.list()).papers.map(({ id }) => id));
        for (const { id } of before) if (!listed.has(id)) preparer.stop(id);
      }
      return json(saved);
    }
    if (route === "POST /api/folder") return json({ path: await chooseFolder() });
    if (route === "GET /api/library") return json(await entries());
    if (route === "POST /api/papers") {
      const name = new URL(request.url!, "http://localhost").searchParams.get("name")?.trim();
      if (!name) throw new HttpError(400);
      const bytes = await readBytes(request, PDF_LIMIT);
      if (!bytes.subarray(0, 1024).includes("%PDF-")) return json({ reason: "PDF 파일이 아닙니다." }, 400);
      return json(await library.add(name, bytes), 201);
    }
    if ((match = route.match(/^PUT \/api\/papers\/([0-9a-f]{12})\/removed$/))) {
      const removed = await readBody(request);
      if (typeof removed !== "boolean") throw new HttpError(400);
      const { id } = await find(match[1]);
      library.setRemoved(id, removed);
      if (removed && preparer.load(id).preparation.step === "running") {
        stoppedByRemoval.add(id);
        preparer.stop(id);
      } else if (!removed && stoppedByRemoval.delete(id)) preparer.resume(id);
      return json({ id, removed });
    }
    if (route === "GET /api/verdicts") return json(await verdicts.read());
    if (route === "POST /api/verdicts") {
      const body = await readBody(request);
      if (!isVerdict(body)) throw new HttpError(400);
      const event: VerdictEvent = { at: new Date().toISOString(), card: body.card, verdict: body.verdict };
      await verdicts.append(event);
      return json(event, 201);
    }
    if ((match = route.match(/^GET \/api\/papers\/([0-9a-f]{12})\/estimate$/))) {
      const { path } = await find(match[1]);
      try {
        return json(await estimate(path));
      } catch (error) {
        const reason = knownProblem(error);
        if (reason === null) throw error;
        return json({ reason }, 422);
      }
    }
    if ((match = route.match(/^POST \/api\/papers\/([0-9a-f]{12})\/prepare$/))) {
      const file = await find(match[1]);
      if (file.removed) throw new HttpError(409);
      return json(preparer.start(file.id, file.path), 202);
    }
    if ((match = route.match(/^POST \/api\/papers\/([0-9a-f]{12})\/stop$/))) {
      const { id } = await find(match[1]);
      preparer.stop(id);
      stoppedByRemoval.delete(id);
      return json(preparer.load(id).preparation);
    }
    if ((match = route.match(/^GET \/api\/papers\/([0-9a-f]{12})\/original\.pdf$/)))
      return sendFile(response, (await find(match[1])).path);
    if ((match = route.match(/^POST \/api\/papers\/([0-9a-f]{12})\/locate$/))) {
      const body = await readBody(request);
      if (!isLocateRequest(body)) throw new HttpError(400);
      const { id, removed } = await find(match[1]);
      if (removed) return json({ reason: "삭제된 논문입니다. '내 논문'의 '삭제됨' 탭에서 논문을 복원하세요." }, 409);
      const images = new Set(await readdir(join(preparer.paperDir(id), "pages")).catch(() => []));
      const paper = preparer.load(id);
      const cards = paper.cards.filter((card) => card.explain.trim() && card.places.length > 0
        && card.places.every(({ page, boxes }) => paper.extraction?.pages[page - 1] && boxes.length && images.has(`${page}.png`)));
      if (!cards.length) return json({ reason: "원문과 설명이 준비된 항목이 없습니다. 학습 준비 상태를 확인하세요." }, 409);
      locating++;
      try {
        return json(await locate(cards, body.question.trim()));
      } catch (error) {
        if (error instanceof ClaudeError) return json({ reason: locateFailure[error.kind] }, 502);
        throw error;
      } finally {
        locating--;
      }
    }
    if ((match = route.match(/^GET \/api\/papers\/([0-9a-f]{12})\/diagnoses$/))) return json(diagnoses.list(match[1]));
    if ((match = route.match(/^POST \/api\/papers\/([0-9a-f]{12})\/diagnoses$/))) {
      const body = await readBody(request);
      if (!isDiagnosisRequest(body)) throw new HttpError(400);
      const file = await find(match[1]);
      const paper = preparer.load(file.id);
      const card = paper.cards.find((item) => item.id === body.card);
      if (!card) throw new HttpError(404);
      return json(diagnoses.request({ ...paper, id: file.id }, card, body.note), 202);
    }
    if ((match = route.match(/^DELETE \/api\/papers\/([0-9a-f]{12})\/diagnoses\/requests\/([0-9a-f-]{36})$/))) {
      diagnoses.dismiss(match[1], match[2]);
      return json({});
    }
    if ((match = route.match(/^POST \/api\/papers\/([0-9a-f]{12})\/diagnoses\/([0-9a-f-]{36})\/answers$/))) {
      const body = await readBody(request);
      if (!isDiagnosisAnswers(body)) throw new HttpError(400);
      const record = diagnoses.addAnswers(match[1], match[2], body);
      if (!record) throw new HttpError(404);
      return json(record);
    }
    if ((match = route.match(/^GET \/api\/papers\/([0-9a-f]{12})$/))) return json(await view(match[1]));
    if ((match = route.match(/^GET \/api\/papers\/([0-9a-f]{12})\/pages\/([1-9]\d*)\.png$/))) {
      return sendFile(response, join(preparer.paperDir(match[1]), "pages", `${match[2]}.png`));
    }
    if (request.method !== "GET" || path.startsWith("/api/")) throw new HttpError(404);

    if (path.startsWith("/src/")) {
      if (!path.endsWith(".ts")) throw new HttpError(404);
      return sendFile(response, inside(join(ROOT, "src"), path.slice("/src/".length)));
    }
    if (path.startsWith("/katex/"))
      return sendFile(response, inside(join(ROOT, "node_modules/katex/dist"), path.slice("/katex/".length)));
    return sendFile(response, inside(join(ROOT, "web"), path === "/" ? "index.html" : path.slice(1)));
  }

  let lastRequest = Date.now();
  const server = http.createServer((request, response) => {
    lastRequest = Date.now();
    handle(request, response).catch((error) => {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) console.error(`${request.method} ${request.url} failed:`, error);
      if (!response.headersSent) send(response, status, TYPES[".json"], JSON.stringify({ error: http.STATUS_CODES[status] }));
      else response.destroy();
    });
  });

  return { server, idleSince: () => (busy() ? Date.now() : lastRequest) };
}

const canOpen = (folder: string) => readdir(folder).then(() => true, () => false);

/** `name` resolved in `folder`, refused when it leads outside. */
function inside(folder: string, name: string): string {
  const file = resolve(folder, name);
  const way = relative(folder, file);
  if (way === "" || way === ".." || way.startsWith(`..${sep}`) || isAbsolute(way)) throw new HttpError(404);
  return file;
}

function send(response: http.ServerResponse, status: number, type: string, body: string | Buffer): void {
  response.writeHead(status, {
    "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff",
    // Another site could show the page in a hidden frame and have the reader click its buttons.
    "content-security-policy": "frame-ancestors 'none'",
  });
  response.end(body);
}

async function sendFile(response: http.ServerResponse, file: string): Promise<void> {
  let body: Buffer;
  try {
    body = await readFile(file);
  } catch {
    throw new HttpError(404);
  }
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  send(response, 200, type, extname(file) === ".ts" ? transformSync(body.toString(), { mode: "strip-only" }).code : body);
}

async function readBytes(request: http.IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readBody(request: http.IncomingMessage): Promise<unknown> {
  const bytes = await readBytes(request, BODY_LIMIT);
  try {
    return JSON.parse(bytes.toString());
  } catch {
    throw new HttpError(400);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const { port, dataDir } = config();
  const { server, idleSince } = createApp({ dataDir });
  server.listen(port, "127.0.0.1", () => {
    console.log(`paper-study listening on http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  });
  setInterval(() => {
    if (Date.now() - idleSince() > IDLE_LIMIT) process.exit(0);
  }, 60_000);
}
