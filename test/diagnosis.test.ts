import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Diagnosis, DiagnosisAnswer, DiagnosisRecord, DiagnosisRequest, PaperDiagnoses } from "../src/model.ts";
import { createApp } from "../src/server.ts";
import { attempt, currentOf, isFinished, momentText, remaining, resultText, toResume } from "../web/diagnoses.ts";

const answer: Diagnosis = {
  probe: {
    question: "How do you find the mean?",
    choices: [
      { text: "Pick the middle", correct: false, cause: "You may mean the median.", explain: "The middle of $1,2,9$ is $2$." },
      { text: "Divide the sum by the count", correct: true, cause: "You used every value.", explain: "For $1,2,9$ divide $12$ by $3$." },
      { text: "Add the values", correct: false, cause: "This gives the total.", explain: "Share the total equally." },
    ],
    unsure: { cause: "Start with equal shares.", explain: "Distribute $12$ objects among $3$ people." },
  },
  check: {
    question: "What is the mean of $2,3,10$?",
    choices: [
      { text: "$5$", correct: true, cause: "You divided by the count.", explain: "Each share is $15/3$." },
      { text: "$3$", correct: false, cause: "That is the median.", explain: "Distribute the total of $15$ evenly." },
      { text: "$15$", correct: false, cause: "This is the sum.", explain: "Divide the sum by $3$." },
    ],
    unsure: { cause: "Count the values first.", explain: "There are $3$ values sharing a total of $15$." },
  },
};

const fake = `#!${process.execPath}
const fs = require("node:fs");
const assert = require("node:assert/strict");
assert.equal(process.argv[process.argv.indexOf("--model") + 1], "opus");
assert.equal(process.argv[process.argv.indexOf("--effort") + 1], "medium");
fs.appendFileSync(__dirname + "/calls", fs.readFileSync(0));
fs.writeFileSync(__dirname + "/system", process.argv[process.argv.indexOf("--system-prompt") + 1]);
while (fs.existsSync(__dirname + "/hold")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
if (fs.existsSync(__dirname + "/first")) {
  console.log(fs.readFileSync(__dirname + "/first", "utf8"));
  fs.unlinkSync(__dirname + "/first");
} else {
  console.log(fs.readFileSync(__dirname + "/reply", "utf8"));
}
`;

const at = (second: number) => `2027-03-01T12:00:0${second}.000Z`;
const probe = (second: number, choice: number | null): DiagnosisAnswer => ({ at: at(second), step: "probe", choice });
const check = (second: number, choice: number | null): DiagnosisAnswer => ({ at: at(second), step: "check", choice });

test("card diagnosis through the local server", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "paper-diagnosis-"));
  const dataDir = join(dir, "data");
  const papersDir = join(dir, "library");
  const path = process.env.PATH;
  const { server, idleSince } = createApp({ dataDir });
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
  await writeFile(join(papersDir, "Other.pdf"), "unprepared");
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const [paper, other] = (await (await fetch(`${base}/library`)).json()).papers;
  const folder = join(dataDir, "papers", paper.id);
  await mkdir(join(folder, "passages"), { recursive: true });
  const save = (name: string, data: unknown) => writeFile(join(folder, name + ".json"), JSON.stringify(data));
  await save("extraction", { pages: [{ w: 200, h: 200 }], fragments: [
    { id: "1.1", text: "Take the arithmetic mean.", page: 1, box: { x: 10, y: 1, w: 100, h: 20 } },
    { id: "1.2", text: "Unrelated paragraph", page: 1, box: { x: 10, y: 25, w: 100, h: 20 } },
  ] });
  await save("outline", { title: "Means", story: "Private summary", sections: [{ from: "1.1", kind: "body", title: "Data" }], proofs: [] });
  const mean = { key: "mean", kind: "term", en: "mean", ko: "mean", explain: "An equal share", known: false, importance: 1, from: "1.1" };
  const others = Array.from({ length: 40 }, (_, i) => ({ ...mean, key: `other ${i}`, en: `other ${i}`, ko: "", explain: "Nothing in common" }));
  await save("terms", { terms: [
    mean, ...others, { ...mean, key: "no source", from: "unknown" },
    { ...mean, key: "range", en: "range", ko: "", explain: "Largest minus smallest", importance: 3 },
  ] });
  await save("symbols", { terms: [{ ...mean, key: "m", kind: "symbol", en: "m", explain: "Sample average" }] });
  await save("passages/001", { complete: true, skipped: [], terms: [], items: [
    { fragments: "1.1", importance: 1, explain: "Average the samples", math: [{ tex: "S/n", ko: "Divide" }], terms: ["mean", "m"] },
  ] });
  const send = (url: string, body: unknown) => fetch(url, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const post = (body: unknown, id = paper.id) => send(`${base}/papers/${id}/diagnoses`, body);
  const listed = async (from = base): Promise<PaperDiagnoses> => (await fetch(`${from}/papers/${paper.id}/diagnoses`)).json();
  const stored = async (from = base) => (await listed(from)).records;
  const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
  /** Waits until the request has become a record or has failed. */
  const settledRequest = async (id: string): Promise<{ record?: DiagnosisRecord; error?: string }> => {
    for (;;) {
      const { records, requests } = await listed();
      const record = records.find((other) => other.id === id);
      const asked = requests.find((other) => other.id === id);
      assert.ok(Boolean(record) !== Boolean(asked), "a request and its record replace each other");
      if (record) return { record };
      if (asked!.error !== null) return { error: asked!.error };
      await sleep(10);
    }
  };
  const diagnose = async (body: unknown) => {
    const response = await post(body);
    assert.equal(response.status, 202);
    return settledRequest((await response.json()).id);
  };
  const dismissRequest = (id: string) => fetch(`${base}/papers/${paper.id}/diagnoses/requests/${id}`, { method: "DELETE" });
  const reply = (data: object, events: object[] = [], file = "reply") =>
    writeFile(join(dir, file), [...events, { type: "result", subtype: "success", ...data }].map((event) => JSON.stringify(event)).join("\n"));
  const init = { type: "system", subtype: "init", model: "claude-opus-5-4" };
  const assistant = (model: string, input?: unknown) => ({
    type: "assistant", message: { model, content: [{ type: "tool_use", name: "StructuredOutput", input }] },
  });
  const calls = () => readFile(join(dir, "calls"), "utf8");
  type Input = { note: string; card: { explain: string; math?: object[] }; excerpt: string; related: { explain: string }[]; earlier: object[] };
  const inputs = async (): Promise<Input[]> => (await calls()).trim().split("\n")
    .map((line) => JSON.parse(JSON.parse(line).message.content[0].text));
  const term = { card: "term:mean", note: "" };

  await t.test("unknown cards, wrong papers and invalid requests never start Claude", async () => {
    for (const body of [null, {}, { ...term, note: 2 }, { ...term, note: "x".repeat(501) }, { ...term, card: {} }, { ...term, prompt: "extra" }])
      assert.equal((await post(body)).status, 400);
    assert.equal((await post({ ...term, card: "term:unknown" })).status, 404);
    assert.equal((await post(term, other.id)).status, 404);
    assert.equal(await calls(), "");
    assert.deepEqual(await stored(), []);
  });

  await t.test("one call per request includes the card, its context and the other cards of the paper", async () => {
    const legacy = await (await fetch(`${base}/papers/${paper.id}`)).json();
    assert.deepEqual(legacy.responseModels, [null]);
    await reply({ structured_output: answer, modelUsage: { "claude-opus-5-4": {} } }, [
      init, assistant("claude-opus-5-6"),
      { ...assistant("error-model"), error: "rate_limit" },
      { ...assistant("subagent-model"), parent_tool_use_id: "tool" },
      { type: "assistant", message: { model: "other-model", content: [{ type: "text", text: "Done" }] } },
    ]);
    const note = "Why divide by the count?";
    const created: DiagnosisRecord[] = [];
    for (const body of [term, { card: `symbol:${paper.id}:m`, note: "x".repeat(500) }, { card: `sentence:${paper.id}:1.1`, note }]) {
      const record = (await diagnose(body)).record!;
      assert.equal(record.responseModel, "claude-opus-5-6");
      assert.deepEqual({ card: record.card, note: record.note, result: record.result, answers: record.answers },
        { ...body, result: answer, answers: [] });
      created.push(record);
    }
    assert.deepEqual(await stored(), created);
    const sent = await inputs();
    assert.deepEqual(sent.map(({ card, note }) => [card.explain, note]),
      [["An equal share", ""], ["Sample average", "x".repeat(500)], ["Average the samples", note]]);
    assert.equal(sent[2].excerpt, "Take the arithmetic mean.");
    assert.deepEqual(sent[2].card.math, [{ tex: "S/n", ko: "Divide" }]);
    const explained = sent[2].related.map(({ explain }) => explain);
    assert.ok(["An equal share", "Sample average"].every((used) => explained.includes(used)));
    assert.ok(sent.every(({ earlier }) => earlier.length === 0));
    assert.doesNotMatch(await calls(), /Unrelated paragraph|Private summary|image/);
    assert.deepEqual(await (await fetch(`${base}/verdicts`)).json(), []);
  });

  await t.test("the note and the card choose the related cards", async () => {
    const symbol = `symbol:${paper.id}:m`;
    for (const note of ["Is it the range?", "I do not get it", ""]) await diagnose({ card: symbol, note });
    const [named, vague, empty] = (await inputs()).slice(-3).map(({ related }) => related.map(({ explain }) => explain));
    assert.ok(named.includes("Largest minus smallest"));
    for (const related of [named, vague, empty]) {
      assert.ok(related.includes("Average the samples"), "shares a word with the card");
      assert.ok(related.length <= 25);
    }
  });

  await t.test("a new diagnosis knows the latest questions of its card", async () => {
    await diagnose({ ...term, note: "And with one value?" });
    const { probe, check } = answer;
    const questions = [
      { question: probe.question, answer: "Divide the sum by the count" },
      { question: check.question, answer: "$5$" },
    ];
    assert.deepEqual((await inputs()).at(-1)!.earlier, [{ note: "", questions }]);
    await diagnose(term);
    assert.deepEqual((await inputs()).at(-1)!.earlier, [{ note: "", questions }, { note: "And with one value?", questions }]);
    for (let i = 0; i < 10; i++) await diagnose({ ...term, note: `Again ${i}` });
    await diagnose(term);
    assert.deepEqual((await inputs()).at(-1)!.earlier, Array.from({ length: 10 }, (_, i) => ({ note: `Again ${i}`, questions })));
  });

  await t.test("answers add up, count once, and survive a restart", async (t) => {
    const [first, second] = await stored();
    const answers = (body: unknown, id = first.id, owner = paper.id) => send(`${base}/papers/${owner}/diagnoses/${id}/answers`, body);
    const given = [probe(1, 0), probe(2, 1), check(3, null)];
    await answers([given[1]]);
    for (const part of [given, given, [given[0]], []]) {
      const response = await answers(part);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ...first, answers: given });
    }
    for (const body of [null, {}, given[0], [null], [{ at: at(4), step: "probe" }], [{ step: "probe", choice: 0 }],
      ...[{ step: "other" }, { choice: 3 }, { choice: -1 }, { choice: 1.5 }, { choice: "1" }, { at: "now" }, { extra: 1 }].map((wrong) => [{ ...given[0], ...wrong }])])
      assert.equal((await answers(body)).status, 400, JSON.stringify(body));
    assert.equal((await answers(given, "00000000-0000-0000-0000-000000000000")).status, 404);
    assert.equal((await answers([], first.id, other.id)).status, 404);

    const restarted = createApp({ dataDir }).server;
    t.after(() => restarted.close());
    await new Promise<void>((done) => restarted.listen(0, "127.0.0.1", done));
    const records = await stored(`http://127.0.0.1:${(restarted.address() as AddressInfo).port}/api`);
    assert.deepEqual(records.slice(0, 2), [{ ...first, answers: given }, second]);
    assert.equal(records[2].note, "Why divide by the count?");
  });

  await t.test("tabs find diagnoses made elsewhere and keep each other's answers, also after an outage", { timeout: 15_000 }, async (t) => {
    const real = globalThis.fetch;
    let down = false;
    globalThis.fetch = async (url, init) => {
      if (down) throw new TypeError("fetch failed");
      return real(new URL(String(url), base), init);
    };
    t.after(() => { globalThis.fetch = real; });
    const open = (name: string): Promise<typeof import("../web/diagnoses.ts")> => import(`../web/diagnoses.ts?${name}`);
    const [one, two] = [await open("one"), await open("two")];
    const settled = (tab: typeof one) => new Promise((done) => tab.changes.addEventListener("change", done, { once: true }));

    let changed = 0;
    one.changes.addEventListener("change", () => changed++);
    const before = [...(await one.loadDiagnoses(paper.id)).records];
    await one.loadDiagnoses(paper.id);
    assert.equal(changed, 1);
    await reply({ structured_output: answer });
    const id = (await diagnose(term)).record!.id;
    const after = (await one.loadDiagnoses(paper.id)).records;
    assert.deepEqual(after.map((record) => record.id), [...before.map((record) => record.id), id]);
    assert.ok(before.every((record, i) => record === after[i]));
    assert.equal(changed, 2);

    const mine = after.at(-1)!;
    const theirs = (await two.loadDiagnoses(paper.id)).records.at(-1)!;
    const save = (tab: typeof one, record: DiagnosisRecord, given: DiagnosisAnswer) => {
      record.answers.push(given);
      const done = settled(tab);
      void tab.saveAnswers(paper.id, record);
      return done;
    };
    await save(two, theirs, probe(1, 0));
    await save(two, theirs, check(2, 1));
    await save(one, mine, probe(3, 1));
    const all = [probe(1, 0), check(2, 1), probe(3, 1)];
    assert.deepEqual((await stored()).at(-1)!.answers, all);
    assert.deepEqual(mine.answers, all);
    await save(two, theirs, check(5, 0));
    changed = 0;
    await one.loadDiagnoses(paper.id);
    await one.loadDiagnoses(paper.id);
    assert.equal(changed, 1);

    down = true;
    await save(one, mine, check(4, 0));
    assert.deepEqual([one.isFailing(mine), one.hasUnsaved()], [true, true]);
    down = false;
    await settled(one);
    assert.deepEqual((await stored()).at(-1)!.answers, [...all, check(4, 0), check(5, 0)]);
    assert.deepEqual([one.isFailing(mine), one.hasUnsaved()], [false, false]);
  });

  await t.test("empty, ambiguous or repeated questions never reach the reader", async () => {
    const before = await stored();
    const { probe, check } = answer;
    const [a, b, c] = probe.choices;
    for (const invalid of [
      { probe: { ...probe, unsure: { ...probe.unsure, correct: true } } },
      { check: probe }, { probe: { ...probe, choices: [a, b] } }, { probe: { ...probe, choices: [a, b, { ...c, correct: true }] } },
      { probe: { ...probe, choices: [a, b, { ...c, text: ` ${a.text} ` }] } },
      { check: { ...check, unsure: { ...check.unsure, cause: " " } } }, { check: { question: "incomplete" } },
    ]) {
      await reply({ structured_output: { ...answer, ...invalid } });
      assert.ok((await diagnose(term)).error);
    }
    assert.deepEqual(await stored(), before);
  });

  await t.test("only the accepted attempt supplies the diagnosis model", async () => {
    await reply({ structured_output: { ...answer, check: answer.probe } }, [assistant("rejected-model")], "first");
    await reply({ structured_output: answer }, [init, { type: "assistant", message: { model: "provider/model-v2" } }]);
    const record = (await diagnose(term)).record!;
    assert.equal(record.responseModel, "provider/model-v2");
    assert.deepEqual((await stored()).at(-1), record);
  });

  await t.test("the saved output identifies its model when several replies arrive", async () => {
    const accepted = assistant("claude-opus-5-5", answer);
    await reply({ structured_output: answer }, [accepted, assistant("claude-opus-5-6", { check: answer.probe })]);
    assert.equal((await diagnose(term)).record!.responseModel, "claude-opus-5-5");
    await reply({ structured_output: answer }, [accepted, assistant("claude-opus-5-6", answer)]);
    assert.equal((await diagnose(term)).record!.responseModel, null);
    await reply({ structured_output: answer }, [assistant("claude-opus-5-6", { check: answer.probe })]);
    assert.equal((await diagnose(term)).record!.responseModel, null);
  });

  await t.test("without an assistant model only one valid usage key identifies the model", async () => {
    for (const [modelUsage, expected] of [
      [{ "claude-sonnet-5-1": {} }, "claude-sonnet-5-1"],
      [{ "claude-opus-5-6": {}, "claude-sonnet-5-1": {} }, null],
      [{ "<synthetic>": {} }, null], [{ opus: {} }, null], [{ " ": {} }, null], [undefined, null],
    ] as const) {
      await reply({ structured_output: answer, modelUsage }, [init, assistant("<synthetic>"), { ...assistant("failed"), error: "rate_limit" }]);
      const record = (await diagnose(term)).record!;
      assert.equal(record.responseModel, expected);
      assert.deepEqual((await stored()).at(-1), record);
    }
  });

  await t.test("an unlabelled structured answer does not inherit another assistant's model", async () => {
    await reply({ structured_output: answer }, [
      { type: "assistant", message: { model: "earlier-model", content: [{ type: "text", text: "Thinking" }] } },
      assistant(""),
    ]);
    const record = (await diagnose(term)).record!;
    assert.equal(record.responseModel, null);
  });

  await t.test("Claude failures expose safe messages specific to diagnosis", async () => {
    const before = await stored();
    for (const [status, expected] of [[401, /로그인/], [429, /사용 한도/], [500, /진단/]] as const) {
      await reply({ is_error: true, api_error_status: status, result: "sensitive internal error" });
      const reason = (await diagnose(term)).error!;
      assert.match(reason, expected);
      assert.doesNotMatch(reason, /준비 재개|sensitive/);
    }
    assert.deepEqual(await stored(), before);
  });

  await t.test("a running request is answered at once, shared, and becomes the record with its id", async () => {
    await reply({ structured_output: answer });
    const hold = join(dir, "hold");
    const before = (await calls()).split("\n").length;
    await writeFile(hold, "");
    const range = { card: "term:range", note: "Why subtract?" };
    const response = await post(range);
    assert.equal(response.status, 202);
    const asked: DiagnosisRequest = await response.json();
    assert.deepEqual({ card: asked.card, note: asked.note, error: asked.error }, { ...range, error: null });
    assert.deepEqual(await (await post({ ...range, note: "Another note" })).json(), asked);
    assert.deepEqual((await listed()).requests.filter((other) => other.card === range.card), [asked]);
    assert.equal((await dismissRequest(asked.id)).status, 200);
    assert.ok((await listed()).requests.some((other) => other.id === asked.id), "a running request cannot be dismissed");
    const later = Date.now() + 60_000;
    t.mock.method(Date, "now", () => later);
    assert.equal(idleSince(), later, "the server does not count as idle");
    const busy = async () => (await (await fetch(`${base}/health`)).json()).busy;
    assert.equal(await busy(), true);
    t.mock.restoreAll();
    await rm(hold);
    const { record } = await settledRequest(asked.id);
    assert.deepEqual({ card: record!.card, note: record!.note }, range);
    assert.equal((await calls()).split("\n").length, before + 1);
    t.mock.method(Date, "now", () => later);
    assert.notEqual(idleSince(), later, "the server counts as idle again");
    assert.equal(await busy(), false);
    t.mock.restoreAll();
  });

  await t.test("a failed request stays until it is dismissed or asked again", async () => {
    const range = { card: "term:range", note: "Again" };
    const of = async () => (await listed()).requests.filter((other) => other.card === range.card && !other.dismissed);
    await reply({ is_error: true, api_error_status: 429, result: "limit" });
    const { error } = await diagnose(range);
    const [failed] = await of();
    assert.equal(failed.error, error);
    await reply({ structured_output: answer });
    const retried = await (await post(range)).json();
    assert.notEqual(retried.id, failed.id);
    assert.ok((await settledRequest(retried.id)).record);
    assert.deepEqual(await of(), []);

    await reply({ is_error: true, api_error_status: 429, result: "limit" });
    await diagnose(range);
    const [again] = await of();
    for (let i = 0; i < 2; i++) assert.equal((await dismissRequest(again.id)).status, 200);
    assert.deepEqual(await of(), []);
  });

  await t.test("tabs see the same running request, outlast a failed poll and stop polling when it is done",
    { timeout: 30_000 }, async (t) => {
      const real = globalThis.fetch;
      let reads = 0;
      let failures = 0;
      /** Lets a test keep the answer of one read back. */
      let delay: Promise<unknown> | undefined;
      globalThis.fetch = async (url, init) => {
        const read = (init?.method ?? "GET") === "GET";
        if (read) reads++;
        if (read && failures > 0) {
          failures--;
          throw new TypeError("fetch failed");
        }
        const held = read ? delay : undefined;
        if (held) delay = undefined;
        const response = await real(new URL(String(url), base), init);
        await held;
        return response;
      };
      t.after(() => { globalThis.fetch = real; });
      const open = (name: string): Promise<typeof import("../web/diagnoses.ts")> => import(`../web/diagnoses.ts?${name}`);
      const [one, two] = [await open("three"), await open("four")];
      const running = (tab: typeof one) => tab.diagnosesOf(paper.id).requests.filter(tab.isRunning);
      await reply({ structured_output: answer });
      const hold = join(dir, "hold");
      await writeFile(hold, "");

      let release!: () => void;
      delay = new Promise<void>((done) => { release = done; });
      const early = one.loadDiagnoses(paper.id);
      const asked = await one.askDiagnosis(paper.id, "term:range", "");
      release();
      await early;
      assert.deepEqual(running(one), [asked], "a read sent before the request does not take it away");
      await two.loadDiagnoses(paper.id);
      assert.deepEqual(running(two), [asked]);

      failures = 2;
      await rm(hold);
      for (const tab of [one, two])
        while (!tab.diagnosesOf(paper.id).records.some((record) => record.id === asked.id)) await sleep(50);
      assert.deepEqual([running(one), running(two), failures], [[], [], 0]);
      await sleep(100);
      const done = reads;
      await sleep(2_500);
      assert.equal(reads, done);

      await reply({ is_error: true, api_error_status: 500, result: "broken" });
      const failing = await one.askDiagnosis(paper.id, "term:range", "Kept");
      while (running(one).length) await sleep(50);
      const [failed] = one.diagnosesOf(paper.id).requests.filter((other) => other.id === failing.id);
      assert.equal(failed.note, "Kept");
      one.dismiss(paper.id, failed);
      assert.ok(!one.diagnosesOf(paper.id).requests.some((other) => other.id === failing.id));
      while (!(await listed()).requests.some((other) => other.id === failing.id && other.dismissed)) await sleep(10);

      await writeFile(hold, "");
      const seen = await one.askDiagnosis(paper.id, "term:range", "Seen elsewhere");
      await two.loadDiagnoses(paper.id);
      assert.deepEqual(running(two), [seen]);
      await rm(hold);
      await settledRequest(seen.id);
      await dismissRequest(seen.id);
      await two.loadDiagnoses(paper.id);
      assert.ok(!two.diagnosesOf(paper.id).requests.some((other) => other.id === seen.id), "a failure dismissed elsewhere is over");
    });

  await t.test("a request that the server lost in a restart stays as a failure with its note until it is asked again",
    { timeout: 20_000 }, async (t) => {
      const real = globalThis.fetch;
      let origin = base;
      globalThis.fetch = (url, init) => real(new URL(String(url), origin), init);
      t.after(() => { globalThis.fetch = real; });
      const tab: typeof import("../web/diagnoses.ts") = await import(`../web/diagnoses.ts?${"five"}`);
      const waiting = () => tab.remaining(tab.diagnosesOf(paper.id)).filter(({ item }) => item.card === "term:range" && !("result" in item));
      await reply({ structured_output: answer });
      const hold = join(dir, "hold");
      await writeFile(hold, "");
      const asked = await tab.askDiagnosis(paper.id, "term:range", "Kept over a restart");

      const restarted = createApp({ dataDir }).server;
      t.after(() => restarted.close());
      await new Promise<void>((done) => restarted.listen(0, "127.0.0.1", done));
      origin = `http://127.0.0.1:${(restarted.address() as AddressInfo).port}/api`;
      for (let i = 0; i < 2; i++) {
        await tab.loadDiagnoses(paper.id);
        assert.deepEqual(waiting().map(({ state, item }) => [state, item.id, item.note]), [["failed", asked.id, "Kept over a restart"]]);
      }
      const again = await tab.askDiagnosis(paper.id, "term:range", "Once more");
      await tab.loadDiagnoses(paper.id);
      assert.deepEqual(waiting().map(({ state, item }) => [state, item.id]), [["running", again.id]]);
      await rm(hold);
      while (waiting().length) await sleep(50);
      assert.ok(tab.diagnosesOf(paper.id).records.some((record) => record.id === again.id));
    });

  await t.test("the reader's words reach Claude, and a change counts from the next request", async () => {
    const system = () => readFile(join(dir, "system"), "utf8");
    await diagnose(term);
    assert.match(await system(), /has not said what they already know\. Count no term as known\./);
    assert.match(await system(), /Explain from the basics whatever the reader has not said they know\./);

    const reader = { field: "economics", knows: "calculus", learning: "game theory" };
    const save = (next: object) => fetch(`${base}/settings`, { method: "PATCH", body: JSON.stringify({ reader: next }) });
    assert.equal((await save(reader)).status, 200);
    await diagnose(term);
    for (const words of ["field as: economics", "already knows: calculus", "does not know: game theory"])
      assert.ok((await system()).includes(words), words);
    assert.doesNotMatch(await system(), /has not said what they already know/);
  });
});

// The right choice is 1 for the probe and 0 for the check.
const record = (...answers: DiagnosisAnswer[]) => ({ result: answer, answers });

test("each question is solved by its right choice, whatever was tried before or after", () => {
  assert.deepEqual(attempt(record(), "probe"), { tried: new Set(), solved: false });
  assert.deepEqual(attempt(record(probe(1, 0), probe(2, null), probe(3, 0)), "probe"), { tried: new Set([0, null]), solved: false });
  assert.deepEqual(attempt(record(probe(1, 1), probe(2, 0)), "probe"), { tried: new Set([1, 0]), solved: true });
  // Records from before could answer the probe again after the check. The check stays answered.
  assert.deepEqual(attempt(record(probe(1, 1), check(2, 0), probe(3, 0)), "check"), { tried: new Set([0]), solved: true });
});

test("a record is finished when both questions are solved, and counts the questions with a miss", () => {
  const result = (...answers: DiagnosisAnswer[]) => [isFinished(record(...answers)), resultText(record(...answers))];
  assert.deepEqual(result(), [false, "풀기 전"]);
  assert.deepEqual(result(probe(1, 1)), [false, "진행 중"]);
  assert.deepEqual(result(probe(1, 0), check(2, 0)), [false, "진행 중"]);
  assert.deepEqual(result(probe(1, 1), check(2, 0)), [true, "모두 정답"]);
  assert.deepEqual(result(probe(1, 0), probe(2, 2), probe(3, 1), check(4, 0)), [true, "다시 볼 문제 1개"]);
  assert.deepEqual(result(probe(1, null), probe(2, 1), check(3, 2), check(4, 0)), [true, "다시 볼 문제 2개"]);
  assert.deepEqual(result(probe(1, 1), probe(2, 0), check(3, 0)), [true, "다시 볼 문제 1개"]);
});

test("only the latest diagnosis of an item is resumed, and only while it is unfinished", () => {
  const made = (id: string, card: string, ...answers: DiagnosisAnswer[]): DiagnosisRecord => ({ id, at: at(1), card, note: "", ...record(...answers) });
  const done = [probe(1, 1), check(2, 0)];
  assert.equal(toResume([], "a"), undefined);
  assert.equal(toResume([made("1", "a"), made("2", "a", ...done)], "a"), undefined);
  assert.equal(toResume([made("1", "a", ...done), made("2", "a", probe(1, 0)), made("3", "b", ...done)], "a")?.id, "2");
  assert.equal(toResume([made("1", "b")], "a"), undefined);
});

const made = (id: string, card: string, second: number, ...answers: DiagnosisAnswer[]): DiagnosisRecord =>
  ({ id, at: at(second), card, note: "", ...record(...answers) });
const waiting = (id: string, card: string, error: string | null = null): DiagnosisRequest => ({ id, at: at(9), card, note: "", error });
const solved = [probe(1, 1), check(2, 0)];

test("a card opens its running request, else its unfinished record, else its failed request", () => {
  const current = (records: DiagnosisRecord[], requests: DiagnosisRequest[]) => currentOf({ records, requests }, "a")?.id;
  const open = made("open", "a", 1);
  const done = made("done", "a", 2, ...solved);
  assert.equal(current([], []), undefined);
  assert.equal(current([done], [waiting("other", "b")]), undefined);
  assert.equal(current([open], []), "open");
  assert.equal(current([open], [waiting("running", "a")]), "running");
  assert.equal(current([open], [waiting("failed", "a", "no")]), "open");
  assert.equal(current([done], [waiting("failed", "a", "no")]), "failed");
});

test("what remains: unfinished records oldest first, then running requests, then failed ones", () => {
  const records = [
    made("old", "a", 1), made("started", "b", 2, probe(1, 0)), made("replaced", "c", 3), made("latest", "a", 4),
    made("finished", "d", 5, ...solved), made("retried", "e", 6),
  ];
  const requests = [waiting("failed", "e", "no"), waiting("running", "c")];
  assert.deepEqual(remaining({ records, requests }).map(({ state, item }) => [state, item.id]),
    [["started", "started"], ["ready", "latest"], ["ready", "retried"], ["running", "running"], ["failed", "failed"]]);
  assert.deepEqual(remaining({ records: [], requests: [] }), []);
});

test("a diagnosis of the same day is dated today, an older one by its date", () => {
  const made = new Date(2027, 2, 1, 12, 15);
  assert.equal(momentText(made.toISOString(), new Date(2027, 2, 1, 23, 59)), "오늘 오후 12:15");
  assert.equal(momentText(made.toISOString(), new Date(2027, 2, 2, 0, 1)), "2027년 3월 1일 오후 12:15");
});
