// The whole pipeline with real poppler and a fake `claude` on PATH.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Library, SettingsChange } from "../src/model.ts";
import { createPreparer } from "../src/prepare.ts";
import { createApp } from "../src/server.ts";

const PAGES = 4;
const LINES = 50;

/** A PDF whose page p has the lines "Sentence p n of the paper." */
function pdf(lines = LINES): string {
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", "", "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  const kids: string[] = [];
  for (let p = 1; p <= PAGES; p++) {
    const text = Array.from({ length: lines }, (_, n) => `BT /F1 10 Tf 50 ${800 - n * 14} Td (Sentence ${p} ${n + 1} of the paper.) Tj ET`).join("\n");
    objects.push(`<</Length ${text.length}>>stream\n${text}\nendstream`);
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents ${objects.length} 0 R/Resources<</Font<</F1 3 0 R>>>>>>`);
    kids.push(`${objects.length} 0 R`);
  }
  objects[1] = `<</Type/Pages/Kids[${kids.join(" ")}]/Count ${PAGES}>>`;
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0") + " 00000 n \n";
  });
  return `${out}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${out.length}\n%%EOF\n`;
}

// Leaves the last fragment of a passage out of the first answer, and hits the
// usage limit on page 3 while the file "limit" exists.
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("fs");
const dir = process.env.FAKE_CLAUDE_DIR;
const system = process.argv[process.argv.indexOf("--system-prompt") + 1];
fs.appendFileSync(dir + "/systems", JSON.stringify(system) + "\\n");
const content = JSON.parse(fs.readFileSync(0, "utf8")).message.content;
const text = content.at(-1).text;
const kind = system.includes("return its structure") ? "outline" : system.includes("half of the glossary") ? (system.includes("paper for a study service: the terms") ? "terms" : "symbols")
  : text.includes("(needs a card)") ? "followup" : "passage";
const ids = [...text.matchAll(/^\\[(\\d+\\.\\d+)\\]( \\(needs a card\\))?/gm)].filter((m) => kind !== "followup" || m[2]).map((m) => m[1]);
fs.appendFileSync(dir + "/calls", kind + " " + (ids[0] || "") + "\\n");
const reply = (o) => console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, ...o }));
if (kind === "passage" && ids.some((id) => id.startsWith("3.")) && fs.existsSync(dir + "/limit")) {
  reply({ is_error: true, result: "Claude AI usage limit reached|1800000000" });
  process.exit(1);
}
const item = (id) => ({ fragments: id, importance: 1, explain: "x", math: [], terms: ["code"] });
const answers = {
  outline: { title: "Fake paper", story: "s", sections: [{ title: "1 Intro", from: "1.1", kind: "body" }], proofs: [] },
  symbols: { terms: [] },
  terms: { terms: [{ key: "code", kind: "term", en: "code", ko: "code", explain: "x", known: false, importance: 1, from: "1.1" }] },
  passage: { items: ids.slice(0, -1).map(item), skipped: [], terms: [] },
  followup: { items: ids.map(item), skipped: [], terms: [] },
};
const model = { outline: "claude-opus-5-6", terms: "claude-opus-5-6", symbols: "claude-sonnet-5-1",
  passage: "claude-opus-5-7", followup: "claude-opus-5-8" }[kind];
console.log(JSON.stringify({ type: "assistant", message: { model, content: [{ type: "tool_use", name: "StructuredOutput" }] } }));
setTimeout(() => reply({ structured_output: answers[kind] }), 50);
`;

const nobody = { field: "", knows: "", learning: "" };

/** A folder with paper.pdf and the fake claude, which is on PATH until the test ends. */
async function setUp(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "paper-prepare-"));
  await writeFile(join(dir, "claude"), FAKE_CLAUDE);
  await chmod(join(dir, "claude"), 0o755);
  await writeFile(join(dir, "paper.pdf"), pdf());
  const path = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${path}`;
  process.env.FAKE_CLAUDE_DIR = dir;
  t.after(async () => {
    process.env.PATH = path;
    await rm(dir, { recursive: true, force: true });
  });
  /** The data folder of an app whose papers folder is `dir`. */
  const data = async (name: string) => {
    await mkdir(join(dir, name), { recursive: true });
    await writeFile(join(dir, name, "settings.json"), JSON.stringify({ reader: nobody, folder: dir }));
    return join(dir, name);
  };
  const calls = async () => (await readFile(join(dir, "calls"), "utf8").catch(() => "")).split("\n").filter(Boolean);
  /** The system prompt of every request. */
  const systems = async () => (await readFile(join(dir, "systems"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as string);
  return { dir, calls, data, systems };
}

test("a failed preparation resumes where it stopped, and two calls make one job", async (t) => {
  const { dir, calls } = await setUp(t);
  await writeFile(join(dir, "limit"), "");
  const preparer = createPreparer(join(dir, "data"), () => nobody);
  const finish = async () => {
    while (preparer.busy()) await sleep(20);
    return preparer.load("p").preparation;
  };

  assert.equal(preparer.start("p", join(dir, "paper.pdf")).step, "running");
  assert.equal(preparer.start("p", join(dir, "paper.pdf")).step, "running");
  const stopped = await finish();
  assert.equal(stopped.step, "stopped");
  assert.match((stopped as { reason: string }).reason, /사용 한도/);
  assert.equal((await calls()).filter((c) => c.startsWith("outline")).length, 1);
  assert.ok(preparer.load("p").cards.length > 1, "answers that arrived are already cards");
  assert.deepEqual(createPreparer(join(dir, "data"), () => nobody).load("p").preparation, { step: "stopped", reason: null });

  const saved = await readdir(join(dir, "data/papers/p/passages"));
  const before = (await calls()).length;
  await rm(join(dir, "limit"));
  preparer.start("p", join(dir, "paper.pdf"));
  assert.deepEqual(await finish(), { step: "ready", uncovered: 0 });

  const resumed = (await calls()).slice(before);
  assert.ok(resumed.every((c) => c.startsWith("passage") || c.startsWith("followup")), resumed.join());
  const { cards, extraction } = preparer.load("p");
  assert.equal(cards.filter((c) => c.type === "sentence").length, PAGES * LINES);
  assert.equal(extraction!.pages.length, PAGES);
  assert.equal((await readdir(join(dir, "data/papers/p/pages"))).sort().join(), "1.png,2.png,3.png,4.png");
  const all = await calls();
  for (const file of saved.filter((name) => name.endsWith(".json"))) {
    const first = JSON.parse(await readFile(join(dir, "data/papers/p/passages", file), "utf8")).items[0].fragments;
    assert.equal(all.filter((c) => c === `passage ${first}`).length, 1, `${file} was asked for once`);
  }
  assert.equal(preparer.start("p", join(dir, "paper.pdf")).step, "ready");
  assert.equal((await calls()).length, all.length);
});

test("a failure of Claude without a text of its own names the cause", async (t) => {
  const { dir } = await setUp(t);
  const failure = { type: "result", is_error: true, result: "Credit balance is too low" };
  await writeFile(join(dir, "claude"), `#!/bin/sh\ncat > /dev/null\necho '${JSON.stringify(failure)}'\nexit 1\n`);
  const preparer = createPreparer(join(dir, "data"), () => nobody);
  preparer.start("p", join(dir, "paper.pdf"));
  while (preparer.busy()) await sleep(20);
  const { preparation } = preparer.load("p");
  assert.match((preparation as { reason: string }).reason, /준비 재개.*Credit balance is too low/);
});

test("a stopped preparation starts no further request and resumes later", async (t) => {
  const { dir, calls } = await setUp(t);
  const preparer = createPreparer(join(dir, "data"), () => nobody);
  const stopWhen = async (reached: () => boolean | Promise<boolean>) => {
    preparer.start("p", join(dir, "paper.pdf"));
    while (!(await reached())) await sleep(5);
    preparer.stop("p");
    while (preparer.busy()) await sleep(20);
    assert.deepEqual(preparer.load("p").preparation, { step: "stopped", reason: null });
  };

  // During the text extraction.
  await stopWhen(() => true);
  assert.deepEqual(await calls(), []);
  assert.deepEqual(preparer.load("p").responseModels, []);

  // The running request keeps its answer, and nothing follows it.
  await stopWhen(async () => (await calls()).length > 0);
  assert.equal((await calls()).length, 1);
  assert.ok(preparer.load("p").outline);
  assert.deepEqual(preparer.load("p").responseModels, ["claude-opus-5-6"]);

  // Stopped while passages are being asked for: their answers are kept, and no follow-up request starts.
  await stopWhen(async () => (await calls()).some((call) => call.startsWith("passage")));
  assert.ok(!(await calls()).some((call) => call.startsWith("followup")));
  const passages = join(dir, "data/papers/p/passages");
  const saved = (await readdir(passages)).filter((name) => name.endsWith(".json"));

  assert.ok(saved.length > 0);
  const readStep = async (file: string) => JSON.parse(await readFile(join(dir, "data/papers/p", file), "utf8"));
  assert.equal((await readStep("outline.json")).responseModel, "claude-opus-5-6");
  assert.equal((await readStep("terms.json")).responseModel, "claude-opus-5-6");
  assert.equal((await readStep("symbols.json")).responseModel, "claude-sonnet-5-1");
  const initial = await readStep("passages/" + saved[0]);
  assert.equal(initial.responseModel, "claude-opus-5-7");
  assert.equal(initial.followUpModel, undefined);

  const restarted = createPreparer(join(dir, "data"), () => nobody);
  restarted.start("p", join(dir, "paper.pdf"));
  while (restarted.busy()) await sleep(20);
  const paper = restarted.load("p");
  assert.deepEqual(paper.preparation, { step: "ready", uncovered: 0 });
  assert.deepEqual(paper.responseModels, ["claude-opus-5-6", "claude-sonnet-5-1", "claude-opus-5-7", "claude-opus-5-8"]);
  const all = await calls();
  assert.equal(all.filter((call) => call.startsWith("outline")).length, 1);
  for (const file of saved) {
    const merged = await readStep("passages/" + file);
    assert.equal(merged.responseModel, "claude-opus-5-7");
    assert.equal(merged.followUpModel, "claude-opus-5-8");
    const first = merged.items[0].fragments;
    assert.equal(all.filter((call) => call === `passage ${first}`).length, 1, `${file} was asked for once`);
  }
});

test("removing a paper stops its preparation, and putting it back at once continues it", { timeout: 20_000 }, async (t) => {
  const { dir, calls, data } = await setUp(t);
  const { server } = createApp({ dataDir: await data("data") });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const api = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, init);
  const entry = async () => ((await (await api("library")).json()) as Library).papers[0];
  const { id } = await entry();
  const prepare = async () => (await api(`papers/${id}/prepare`, { method: "POST" })).status;
  const setRemoved = (removed: boolean) => api(`papers/${id}/removed`, { method: "PUT", body: JSON.stringify(removed) });
  const reach = async (step: string) => {
    while ((await entry()).preparation.step !== step) await sleep(20);
  };

  assert.equal(await prepare(), 202);
  while ((await calls()).length === 0) await sleep(5);
  await setRemoved(true);
  await reach("stopped");
  // The stop shows before the job has ended. Its last answer and the page images are still to come.
  const paperDir = join(dir, "data/papers", id);
  while (!existsSync(join(paperDir, "outline.json")) || !existsSync(join(paperDir, "pages"))) await sleep(20);
  await sleep(100);
  assert.equal((await calls()).length, 1);
  assert.equal(await prepare(), 409);

  await setRemoved(false);
  assert.equal((await entry()).preparation.step, "stopped");
  assert.equal(await prepare(), 202);
  while (!(await calls()).some((call) => call.startsWith("passage"))) await sleep(5);
  await setRemoved(true);
  await setRemoved(false);
  assert.equal((await entry()).preparation.step, "running");
  await reach("ready");
  assert.equal((await entry()).title, "Fake paper");
  const view = await (await api(`papers/${id}`)).json();
  assert.deepEqual(view.responseModels, ["claude-opus-5-6", "claude-sonnet-5-1", "claude-opus-5-7", "claude-opus-5-8"]);
  const legacy = join(paperDir, "symbols.json");
  await writeFile(legacy, JSON.stringify({ terms: [] }));
  const mixed = await (await api(`papers/${id}`)).json();
  assert.deepEqual(mixed.responseModels, ["claude-opus-5-6", null, "claude-opus-5-7", "claude-opus-5-8"]);
  assert.deepEqual(mixed.cards, view.cards);
});

test("a stop shows at once, preparing again takes it back, and restoring a paper does not", async (t) => {
  const { dir, calls, data } = await setUp(t);
  const preparer = createPreparer(join(dir, "data"), () => nobody);
  const start = () => preparer.start("p", join(dir, "paper.pdf"));

  start();
  preparer.stop("p");
  assert.deepEqual(preparer.load("p").preparation, { step: "stopped", reason: null, ending: true });
  assert.equal(preparer.busy(), true);
  assert.equal(start().step, "running");
  assert.equal(preparer.load("p").preparation.step, "running");
  while (preparer.busy()) await sleep(20);
  assert.equal(preparer.load("p").preparation.step, "ready");

  const { server } = createApp({ dataDir: await data("app") });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const api = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, init);
  const entry = async () => ((await (await api("library")).json()) as Library).papers[0];
  const { id } = await entry();
  const setRemoved = (removed: boolean) => api(`papers/${id}/removed`, { method: "PUT", body: JSON.stringify(removed) });
  const before = (await calls()).length;

  await api(`papers/${id}/prepare`, { method: "POST" });
  const stopped = await api(`papers/${id}/stop`, { method: "POST" });
  assert.deepEqual(await stopped.json(), { step: "stopped", reason: null, ending: true });
  await setRemoved(true);
  await setRemoved(false);
  assert.equal((await entry()).preparation.step, "stopped");
  // The stopped job ends right after the text extraction, without a request.
  while (!existsSync(join(dir, "app/papers", id, "extraction.json"))) await sleep(20);
  await sleep(100);
  assert.equal((await calls()).length, before);

  // Adding the PDF again puts a removed paper back too. A later stop by the reader still counts.
  await api(`papers/${id}/prepare`, { method: "POST" });
  await setRemoved(true);
  await api("papers?name=again.pdf", { method: "POST", body: await readFile(join(dir, "paper.pdf")) });
  await api(`papers/${id}/prepare`, { method: "POST" });
  assert.equal((await entry()).preparation.step, "running");
  await api(`papers/${id}/stop`, { method: "POST" });
  await setRemoved(true);
  await setRemoved(false);
  assert.equal((await entry()).preparation.step, "stopped");
});

test("every request of a preparation carries the reader's words, also after a change without a restart", async (t) => {
  const { data, systems } = await setUp(t);
  const { server } = createApp({ dataDir: await data("data") });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const api = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, init);
  const entry = async () => ((await (await api("library")).json()) as Library).papers[0];
  const { id } = await entry();

  const reader = { field: "marine biology", knows: "cell division,\n  genetics", learning: "statistics" };
  assert.equal((await api("settings", { method: "PATCH", body: JSON.stringify({ reader }) })).status, 200);
  await api(`papers/${id}/prepare`, { method: "POST" });
  while ((await entry()).preparation.step !== "ready") await sleep(20);

  const sent = await systems();
  assert.ok(sent.length >= 5);
  for (const system of sent) {
    for (const words of [
      "The reader describes their field as: marine biology\n",
      "The reader already knows: cell division, genetics\n",
      "The reader does not know: statistics. Explain these from the basics.",
    ]) assert.ok(system.includes(words), words);
  }
});

test("leaving a folder stops the preparation of its papers, and changing only the reader or keeping the paper does not", async (t) => {
  const { dir, calls, data } = await setUp(t);
  const { server } = createApp({ dataDir: await data("data") });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const api = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, init);
  const papers = async () => ((await (await api("library")).json()) as Library).papers;
  const save = (change: SettingsChange) => api("settings", { method: "PATCH", body: JSON.stringify(change) });
  const [{ id }] = await papers();
  const { folder } = await (await api("settings")).json();

  await api(`papers/${id}/prepare`, { method: "POST" });
  while ((await calls()).length === 0) await sleep(5);
  await save({ reader: { field: "biology" } });
  assert.equal((await papers())[0].preparation.step, "running");
  const other = join(dir, "other");
  await mkdir(other);
  await copyFile(join(dir, "paper.pdf"), join(other, "Renamed.pdf"));
  await save({ folder: other });
  assert.equal((await papers())[0].preparation.step, "running", "the paper is in the new folder too");

  await save({ folder: null });
  assert.deepEqual(await papers(), []);
  while ((await (await api("health")).json()).busy) await sleep(20);
  assert.ok(!(await calls()).some((call) => call.startsWith("passage")));
  assert.ok(existsSync(join(dir, "data/papers", id, "outline.json")), "the answer that was under way is kept");
  await save({ folder });
  assert.equal((await papers())[0].preparation.step, "stopped");
});

test("the estimate counts pages and requests without starting anything", async (t) => {
  const { dir, calls, data } = await setUp(t);
  await writeFile(join(dir, "scan.pdf"), pdf(0));
  const { server } = createApp({ dataDir: await data("data") });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const api = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, init);
  const papers = async () => ((await (await api("library")).json()) as Library).papers;
  const health = async () => (await api("health")).json();
  const [paper, scan] = await papers();
  const estimate = async (id: string) => {
    const response = await api(`papers/${id}/estimate`);
    return { status: response.status, body: await response.json() };
  };

  const expected = await estimate(paper.id);
  assert.equal(expected.status, 200);
  assert.equal(expected.body.pages, PAGES);
  assert.deepEqual(await estimate(scan.id), {
    status: 422, body: { reason: "PDF에서 텍스트를 추출할 수 없습니다. 스캔한 PDF는 지원하지 않습니다." },
  });
  const path = process.env.PATH;
  process.env.PATH = join(dir, "empty");
  const missing = await estimate(paper.id);
  process.env.PATH = path;
  assert.deepEqual(missing, { status: 422, body: { reason: "앱에 필요한 프로그램이 없습니다. 앱을 다시 설치하세요." } });
  assert.equal((await estimate("000000000000")).status, 404);
  assert.deepEqual((await papers()).map((entry) => entry.preparation), [{ step: "none" }, { step: "none" }]);
  assert.deepEqual(await calls(), []);

  // The estimate matches a preparation that needs no second request.
  assert.deepEqual(await health(), { app: "paper-study", busy: false });
  await api(`papers/${paper.id}/prepare`, { method: "POST" });
  assert.deepEqual(await health(), { app: "paper-study", busy: true });
  while ((await papers())[0].preparation.step !== "ready") await sleep(20);
  assert.deepEqual(await health(), { app: "paper-study", busy: false });
  assert.equal((await calls()).filter((call) => !call.startsWith("followup")).length, expected.body.requests);
});
