// The folder window with a fake `osascript` on PATH, so that no window opens.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { CHOOSE_FOLDER_SCRIPT } from "../src/folder.ts";
import { createApp } from "../src/server.ts";

// Stays open while the file "hold" exists, then prints the file "answer".
const FAKE_OSASCRIPT = `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(__dirname + "/calls", "open\\n");
while (fs.existsSync(__dirname + "/hold")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
process.stdout.write(fs.readFileSync(__dirname + "/answer"));
`;

async function setUp(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "paper-folder-"));
  await writeFile(join(dir, "osascript"), FAKE_OSASCRIPT, { mode: 0o755 });
  await writeFile(join(dir, "calls"), "");
  const path = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${path}`;
  const { server } = createApp({ dataDir: join(dir, "data") });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(async () => {
    process.env.PATH = path;
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/folder`;
  const choose = async (headers: Record<string, string> = {}) => {
    const response = await fetch(url, { method: "POST", headers });
    return { status: response.status, body: await response.json() };
  };
  const answer = (printed: string) => writeFile(join(dir, "answer"), printed);
  const windows = async () => (await readFile(join(dir, "calls"), "utf8")).split("\n").filter(Boolean).length;
  return { dir, choose, answer, windows };
}

test("the chosen folder comes back without its trailing slash, and cancelling gives none", async (t) => {
  const { choose, answer } = await setUp(t);
  for (const [printed, path] of [["/Users/me/논문 모음/\n", "/Users/me/논문 모음"], ["/\n", "/"], ["", null]] as const) {
    await answer(printed);
    assert.deepEqual(await choose(), { status: 200, body: { path } });
  }
});

test("a second call while the window is open joins it, and a later one opens a new window", async (t) => {
  const { dir, choose, answer, windows } = await setUp(t);
  await answer("/tmp/pdfs/\n");
  await writeFile(join(dir, "hold"), "");
  const first = choose();
  while ((await windows()) === 0) await sleep(5);
  const second = choose();
  await sleep(100);
  await rm(join(dir, "hold"));
  const chosen = { status: 200, body: { path: "/tmp/pdfs" } };
  assert.deepEqual(await Promise.all([first, second]), [chosen, chosen]);
  assert.equal(await windows(), 1);

  await choose();
  assert.equal(await windows(), 2);
});

test("a page elsewhere cannot open the window", async (t) => {
  const { choose, windows } = await setUp(t);
  assert.equal((await choose({ origin: "https://evil.example" })).status, 403);
  assert.equal(await windows(), 0);
});

test("the script prints the chosen path, prints nothing after cancel, and fails on other errors", () => {
  const runScript = (chooseFolder: () => unknown) => new Function("Application", `${CHOOSE_FOLDER_SCRIPT}\nreturn run();`)(
    { currentApplication: () => ({ activate() {}, chooseFolder }) });
  const fail = (errorNumber: number) => () => {
    throw Object.assign(new Error("failed"), { errorNumber });
  };
  assert.equal(runScript(() => "/Users/me/pdfs/"), "/Users/me/pdfs/");
  assert.equal(runScript(fail(-128)), undefined);
  assert.throws(() => runScript(fail(-1743)));
});
