import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { NOTE_LIMIT, type PaperView } from "../src/model.ts";
import { createApp } from "../src/server.ts";

const fake = `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(__dirname + "/calls", fs.readFileSync(0));
console.log(fs.readFileSync(__dirname + "/reply", "utf8"));
`;

test("locating study material through the local server", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "paper-locate-"));
  const dataDir = join(dir, "data");
  const papersDir = join(dir, "library");
  const { server } = createApp({ dataDir });
  const path = process.env.PATH;
  t.after(async () => {
    process.env.PATH = path;
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, "claude"), fake, { mode: 0o755 });
  await writeFile(join(dir, "calls"), "");
  process.env.PATH = dir;
  await mkdir(papersDir);
  await mkdir(dataDir);
  const reader = { field: "", knows: "", learning: "" };
  await writeFile(join(dataDir, "settings.json"), JSON.stringify({ reader, folder: papersDir }));
  await writeFile(join(papersDir, "Means.pdf"), "sample");
  await writeFile(join(papersDir, "Other.pdf"), "other");
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const [{ id }, other] = (await (await fetch(`${base}/library`)).json()).papers;
  const url = `${base}/papers/${id}`;
  const folder = join(dataDir, "papers", id);
  await mkdir(join(folder, "passages"), { recursive: true });
  const save = (name: string, data: unknown) => writeFile(join(folder, name + ".json"), JSON.stringify(data));
  const box = { x: 10, y: 40, w: 100, h: 10 };
  const size = { w: 200, h: 200 };
  await save("extraction", { pages: [size, size], fragments: [
    { id: "1.1", page: 1, box, text: "Raw sample text" }, { id: "2.1", page: 2, box, text: "More raw text" },
  ] });
  await save("outline", { title: "Means", story: "Private summary", sections: [{ from: "1.1", kind: "body", title: "Data" }], proofs: [] });
  const mean = { key: "mean", kind: "term", en: "mean", ko: "average", explain: "Equal share", known: false, importance: 1, from: "1.1" };
  await save("terms", { terms: [{ ...mean, key: "range", explain: "No reference", from: "3.1" }, mean] });
  await save("symbols", { terms: [{ ...mean, key: "n", kind: "symbol", en: "n", ko: "size", explain: "Sample count" }] });
  await save("passages/001", { complete: false, skipped: [], terms: [], items: [
    { fragments: "1.1-2.1", importance: 1, explain: "Average the measurements", math: [{ tex: "S/n", ko: "Divide" }], terms: ["mean", "n"] },
  ] });

  const post = (body: unknown, paper = id) => fetch(`${base}/papers/${paper}/locate`, { method: "POST", body: JSON.stringify(body) });
  const removed = (state: boolean) => fetch(`${url}/removed`, { method: "PUT", body: JSON.stringify(state) });
  const reply = (matches: unknown) => writeFile(join(dir, "reply"), JSON.stringify({
    type: "result", subtype: "success", structured_output: { matches },
  }));
  const calls = () => readFile(join(dir, "calls"), "utf8");
  const request = { question: "Where do I start?" };
  const first = { index: 1, reason: "Start with the definition." };

  await t.test("bad requests and unavailable sources do not spend a call", async () => {
    for (const body of [null, {}, { question: 1 }, { question: "  " }, { question: "x".repeat(NOTE_LIMIT + 1) }, { ...request, card: "x" }])
      assert.equal((await post(body)).status, 400);
    assert.equal((await post(request, "000000000000")).status, 404);
    assert.equal((await post(request, other.id)).status, 409);
    assert.equal((await post(request)).status, 409);
    await mkdir(join(folder, "pages"));
    for (const page of [1, 2]) await writeFile(join(folder, "pages", `${page}.png`), "image");
    await removed(true);
    assert.equal((await post(request)).status, 409);
    await removed(false);
    assert.equal(await calls(), "");
  });

  await t.test("partial preparation gives ordered original cards with all highlighted pages", async () => {
    const paper: PaperView = await (await fetch(url)).json();
    const reason = "The measurements illustrate how the mean is used.";
    await reply([{ index: 3, reason }, first]);
    const response = await post(request);
    assert.equal(response.status, 200);
    const matches = await response.json();
    assert.deepEqual(matches, [{ card: paper.cards[3], reason }, { card: paper.cards[1], reason: first.reason }]);
    assert.deepEqual(matches[0].card.places, [{ page: 1, boxes: [box] }, { page: 2, boxes: [box] }]);
    const sent = await calls();
    for (const value of [request.question, "Equal share", "Sample count", "Data", "Average the measurements", "S/n"])
      assert.ok(sent.includes(value), value);
    assert.doesNotMatch(sent, /Raw sample text|Private summary|No reference|image|assumed|term:mean/);
    assert.deepEqual(await (await fetch(`${base}/verdicts`)).json(), []);
    assert.deepEqual(await (await fetch(`${url}/diagnoses`)).json(), { records: [], requests: [] });
  });

  await t.test("no match is a valid answer, including for a maximum length question", async () => {
    await reply([]);
    assert.deepEqual(await (await post({ question: "x".repeat(NOTE_LIMIT) })).json(), []);
  });

  await t.test("duplicate, invalid and fabricated locations cannot reach the reader", async () => {
    for (const invalid of [
      [first, first], [{ ...first, reason: " " }], [{ ...first, reason: "x".repeat(121) }],
      [{ ...first, page: 200 }], ...[0, 1.5, 4, "2"].map((index) => [{ ...first, index }]),
    ]) {
      await reply(invalid);
      const response = await post(request);
      assert.equal(response.status, 502);
      assert.doesNotMatch((await response.json()).reason, /200|Start with/);
    }
  });

  await t.test("late topics remain available while a long index stays bounded", async () => {
    const terms = Array.from({ length: 1000 }, (_, i) => ({ ...mean, key: `row ${i}`, explain: "x".repeat(1000) }));
    await save("terms", { terms: [...terms, { ...mean, key: "median", en: "median" }] });
    await reply([first]);
    const response = await post({ question: "Where is the median?" });
    assert.equal((await response.json())[0].card.en, "median");
    const sent = (await calls()).trim().split("\n").at(-1)!;
    assert.ok(sent.includes("Average the measurements"));
    assert.ok(sent.length < 150_000);

    const symbol = await post({ question: "n" });
    assert.equal((await symbol.json())[0].card.en, "n");
    assert.ok((await calls()).trim().split("\n").at(-1)!.includes("Sample count"));

    await reply([1, 2, 3, 4].map((index) => ({ ...first, index })));
    assert.equal((await post(request)).status, 502);
  });

  await t.test("a request under way counts as work, so an install does not cut it off", async () => {
    const busy = async () => (await (await fetch(`${base}/health`)).json()).busy;
    const pending = post(request);
    while (!(await busy())) await sleep(5);
    await pending;
    assert.equal(await busy(), false);
  });

  await t.test("a usage limit explains the failure without exposing Claude output", async () => {
    await writeFile(join(dir, "reply"), JSON.stringify({ type: "result", is_error: true, api_error_status: 429, result: "private detail" }));
    const response = await post(request);
    assert.equal(response.status, 502);
    const { reason } = await response.json();
    assert.match(reason, /Claude/);
    assert.doesNotMatch(reason, /private detail/);
  });
});
