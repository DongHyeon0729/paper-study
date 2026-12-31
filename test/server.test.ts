import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createApp } from "../src/server.ts";

let dataDir: string;
let papersDir: string;
let port: number;
let close: () => void;

before(async () => {
  const root = await mkdtemp(join(tmpdir(), "paper-server-"));
  dataDir = join(root, "data");
  papersDir = join(root, "papers");
  await mkdir(papersDir);
  await mkdir(dataDir);
  await writeFile(join(papersDir, "zz99 - Last.pdf"), "one");
  await writeFile(join(papersDir, "aa01 - First - Part.pdf"), "two");
  const reader = { field: "", knows: "", learning: "" };
  await writeFile(join(dataDir, "settings.json"), JSON.stringify({ reader, folder: papersDir }));
  const { server } = createApp({ dataDir });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
  close = () => server.close();
});
after(() => close());

function call(method: string, path: string, headers: Record<string, string> = {}, body?: string | Buffer) {
  return new Promise<{ status: number; type: string; text: string }>((done, fail) => {
    const request = http.request({ host: "127.0.0.1", port, method, path, headers }, (response) => {
      let text = "";
      response.on("data", (data) => (text += data));
      response.on("end", () => done({ status: response.statusCode!, type: response.headers["content-type"]!, text }));
    });
    request.on("error", fail);
    request.end(body);
  });
}
const post = (card: string, verdict: string, headers = {}) =>
  call("POST", "/api/verdicts", headers, JSON.stringify({ card, verdict }));
const log = async () => JSON.parse((await call("GET", "/api/verdicts")).text);

test("the library lists the PDFs by code", async () => {
  const entries = await listed();
  assert.deepEqual(entries.map((e: any) => [e.code, e.title, e.preparation.step, e.counts]), [
    ["aa01", "First - Part", "none", null],
    ["zz99", "Last", "none", null],
  ]);
  const view = JSON.parse((await call("GET", `/api/papers/${entries[0].id}`)).text);
  assert.deepEqual([view.cards, view.pages, view.preparation], [[], [], { step: "none" }]);
});

test("a line torn by a crash breaks neither reading nor the next append", async () => {
  assert.equal((await post("term:a", "know")).status, 201);
  const file = join(dataDir, "verdicts.jsonl");
  await writeFile(file, (await readFile(file, "utf8")) + '{"at":"2027-01-01T00:00:00Z","card":"ter');
  assert.deepEqual((await log()).map((e: any) => e.card), ["term:a"]);
  await Promise.all([post("term:b", "dont"), post("term:c", "undo")]);
  assert.deepEqual((await log()).map((e: any) => e.card), ["term:a", "term:b", "term:c"]);
});

test("foreign hosts, foreign origins and bad bodies are refused", async () => {
  assert.equal((await call("GET", "/api/health", { host: "evil.example" })).status, 403);
  assert.equal((await call("GET", "/api/health", { host: `localhost:${port}` })).status, 200);
  assert.equal((await post("term:x", "know", { origin: "https://evil.example" })).status, 403);
  assert.equal((await post("term:x", "know", { origin: `http://127.0.0.1:${port}` })).status, 201);
  assert.equal((await post("term:x", "maybe")).status, 400);
  assert.equal((await call("POST", "/api/verdicts", {}, "{")).status, 400);
});

test("no other site can show the app in a frame", async () => {
  const page = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(page.headers.get("content-security-policy"), "frame-ancestors 'none'");
});

test("TypeScript is served as JavaScript and paths stay inside their folders", async () => {
  const study = await call("GET", "/src/study.ts");
  assert.equal(study.type, "text/javascript; charset=utf-8");
  assert.ok(!study.text.includes("import type") && study.text.includes("export function replay"));
  for (const path of [
    "/src/%2e%2e%2fpackage.json",
    "/src/%2e%2e%2ftest%2fserver.test.ts",
    "/katex/%2e%2e%2f%2e%2e%2f%2e%2e%2fpackage.json",
    "/%2e%2e%2fpackage.json",
    "/api/papers/000000000000",
  ])
    assert.equal((await call("GET", path)).status, 404, path);
  assert.equal((await call("GET", "/katex/katex.min.css")).status, 200);
});

const add = (name: string, content: string | Buffer) => call("POST", `/api/papers?name=${encodeURIComponent(name)}`, {}, content);
const setRemoved = (id: string, removed: unknown, headers = {}) =>
  call("PUT", `/api/papers/${id}/removed`, headers, JSON.stringify(removed));
const listed = async (): Promise<any[]> => JSON.parse((await call("GET", "/api/library")).text).papers;
const idOf = async (code: string) => (await listed()).find((e) => e.code === code).id;

test("an added PDF is listed once under its file name, and stays when the folder drops it", async () => {
  const plain = await add("copy.pdf", "one");
  assert.equal(plain.status, 400);
  assert.deepEqual(JSON.parse(plain.text), { reason: "PDF 파일이 아닙니다." });
  assert.equal((await add("  ", "%PDF-1.4 new")).status, 400);

  const middle = join(papersDir, "mm50 - Middle.pdf");
  await writeFile(middle, "%PDF-1.4 folder");
  const known = await add("copy.pdf", "%PDF-1.4 folder");
  assert.equal(known.status, 201);
  const { id, added: isNew } = JSON.parse(known.text);
  assert.equal(isNew, false);
  const titles = async () => (await listed()).filter((e) => e.id === id).map((e) => e.title);
  assert.deepEqual(await titles(), ["Middle"]);
  await rm(middle);
  assert.deepEqual(await titles(), ["copy"]);
  await writeFile(middle, "%PDF-1.4 folder");

  const added = JSON.parse((await add("bb02 - 새 논문.pdf".normalize("NFD"), "%PDF-1.4 new")).text);
  assert.equal(added.added, true);
  const entry = (await listed()).find((e) => e.id === added.id);
  assert.deepEqual([entry.code, entry.title, entry.removed], ["bb02", "새 논문", false]);

  await rm(join(dataDir, "added", `${added.id}.pdf`));
  assert.equal(JSON.parse((await add("other name.pdf", "%PDF-1.4 new")).text).added, false);
  assert.equal((await listed()).find((e) => e.id === added.id).title, "새 논문");
  assert.equal(await readFile(join(dataDir, "added", `${added.id}.pdf`), "utf8"), "%PDF-1.4 new");

  const outside = JSON.parse((await add("../../x.pdf", "%PDF-1.4 outside")).text);
  assert.deepEqual((await readdir(join(dataDir, "added"))).sort(), [id, added.id, outside.id].map((name) => `${name}.pdf`).sort());
});

test("removing hides a paper and keeps its file, and it can be put back", async (t) => {
  const id = await idOf("mm50");
  const before = (await listed()).map((e) => e.id);
  const removed = async () => (await listed()).find((e) => e.id === id).removed;

  assert.equal((await setRemoved(id, true, { origin: "https://evil.example" })).status, 403);
  assert.equal((await setRemoved(id, "yes")).status, 400);
  assert.equal((await setRemoved("000000000000", true)).status, 404);
  assert.equal(await removed(), false);

  assert.deepEqual(JSON.parse((await setRemoved(id, true)).text), { id, removed: true });
  assert.equal(await removed(), true);
  assert.deepEqual((await listed()).map((e) => e.id), before);
  assert.equal(await readFile(join(papersDir, "mm50 - Middle.pdf"), "utf8"), "%PDF-1.4 folder");

  const again = createApp({ dataDir }).server;
  t.after(() => again.close());
  await new Promise<void>((done) => again.listen(0, "127.0.0.1", done));
  const response = await fetch(`http://127.0.0.1:${(again.address() as AddressInfo).port}/api/library`);
  assert.equal(((await response.json()) as any).papers.find((e: any) => e.id === id).removed, true);

  assert.equal((await setRemoved(id, false)).status, 200);
  assert.equal(await removed(), false);
  const other = await idOf("bb02");
  await setRemoved(other, true);
  await setRemoved(id, true);
  assert.equal(JSON.parse((await add("any.pdf", "%PDF-1.4 folder")).text).added, true);
  assert.deepEqual((await listed()).filter((e) => e.removed).map((e) => e.id), [other]);
});

test("the original PDF of a paper is served as one, and stopping answers its preparation", async () => {
  const id = await idOf("aa01");
  const original = await call("GET", `/api/papers/${id}/original.pdf`);
  assert.deepEqual([original.status, original.type, original.text], [200, "application/pdf", "two"]);
  const stopped = await call("POST", `/api/papers/${id}/stop`);
  assert.deepEqual([stopped.status, JSON.parse(stopped.text)], [200, { step: "none" }]);
  assert.equal((await call("POST", `/api/papers/${id}/stop`, { origin: "https://evil.example" })).status, 403);

  assert.equal((await call("GET", "/api/papers/000000000000/original.pdf")).status, 404);
  assert.equal((await call("POST", "/api/papers/000000000000/stop")).status, 404);
  const gone = JSON.parse((await add("cc03 - Gone.pdf", "%PDF-1.4 gone")).text).id;
  await rm(join(dataDir, "added", `${gone}.pdf`));
  assert.equal((await call("GET", `/api/papers/${gone}/original.pdf`)).status, 404);
});
