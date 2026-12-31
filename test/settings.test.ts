import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { READER_LIMIT, type Settings } from "../src/model.ts";
import { createApp } from "../src/server.ts";

const nobody: Settings = { reader: { field: "", knows: "", learning: "" }, folder: null };

/** An app on an empty data folder. `start` gives another one on the same folder, as after a restart. */
async function setUp(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "paper-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dataDir = join(dir, "data");
  async function start() {
    const { server } = createApp({ dataDir });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const get = async () => (await (await fetch(`${base}/settings`)).json()) as Settings;
    const save = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${base}/settings`, { method: "PATCH", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
    return { base, get, save };
  }
  return { dir, dataDir, start, ...(await start()) };
}

test("settings are empty at first, and saved ones are read back trimmed, also after a restart", async (t) => {
  const { dir, get, save, start } = await setUp(t);
  assert.deepEqual(await get(), nobody);

  const folder = join(dir, "pdfs");
  await mkdir(folder);
  const saved = { reader: { field: "physics", knows: "linear algebra", learning: "" }, folder };
  const response = await save({ ...saved, reader: { field: " physics ", knows: "linear algebra\n", learning: "  " } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), saved);
  assert.deepEqual(await get(), saved);
  assert.deepEqual(await (await start()).get(), saved);
});

test("a page that changes one setting keeps what another page saved", async (t) => {
  const { dir, get, save } = await setUp(t);
  await save({ reader: { field: "biology" } });
  await save({ folder: dir });
  await save({ reader: { knows: "algebra" } });
  assert.deepEqual(await get(), { reader: { field: "biology", knows: "algebra", learning: "" }, folder: dir });
  await save({ reader: { field: "" }, folder: null });
  assert.deepEqual(await get(), { reader: { field: "", knows: "algebra", learning: "" }, folder: null });
});

test("a part of the settings file that cannot be understood reads as empty, and the rest stays", async (t) => {
  const { dataDir, get } = await setUp(t);
  await mkdir(dataDir);
  const reader = { ...nobody.reader, knows: "algebra" };
  for (const [content, expected] of [
    ["{", nobody],
    ["null", nobody],
    [JSON.stringify({ reader: null, folder: "relative/path" }), nobody],
    [JSON.stringify({ reader: { field: 3, knows: "algebra" }, later: true }), { reader, folder: null }],
    [JSON.stringify({ folder: "/pdfs" }), { ...nobody, folder: "/pdfs" }],
  ] as const) {
    await writeFile(join(dataDir, "settings.json"), content);
    assert.deepEqual(await get(), expected, content);
  }
});

test("bad bodies and foreign origins are refused and change nothing", async (t) => {
  const { get, save } = await setUp(t);
  const { reader } = nobody;
  for (const body of [
    "{", null, 3, { ...nobody, extra: 1 }, { folder: "relative/path" }, { folder: 3 }, { reader: null }, { reader: { more: "" } },
    { ...nobody, reader: { ...reader, knows: 1 } }, { ...nobody, reader: { ...reader, field: "x".repeat(READER_LIMIT + 1) } },
  ])
    assert.equal((await save(body)).status, 400, JSON.stringify(body));
  const change = { ...nobody, reader: { ...reader, field: "x".repeat(READER_LIMIT) } };
  assert.equal((await save(change, { origin: "https://evil.example" })).status, 403);
  assert.deepEqual(await get(), nobody);
  assert.equal((await save(change)).status, 200);
});

test("a new folder that cannot be opened is refused, and an unchanged missing one does not block saving", async (t) => {
  const { dir, get, save } = await setUp(t);
  const folder = join(dir, "pdfs");
  const file = join(dir, "file");
  await writeFile(file, "");
  for (const unusable of [folder, file]) {
    const response = await save({ ...nobody, folder: unusable });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { reason: "폴더를 열 수 없습니다. 다른 폴더를 선택하세요." });
  }
  assert.deepEqual(await get(), nobody);

  await mkdir(folder);
  assert.equal((await save({ ...nobody, folder })).status, 200);
  await rm(folder, { recursive: true });
  const changed = { reader: { ...nobody.reader, field: "math" }, folder };
  assert.equal((await save(changed)).status, 200);
  assert.deepEqual(await get(), changed);
});
