// What the list shows when the reader's folder or one of its entries is not as expected.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Library } from "../src/model.ts";
import { createApp } from "../src/server.ts";

async function setUp(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "paper-library-"));
  const folder = join(dir, "pdfs");
  const { server } = createApp({ dataDir: join(dir, "data") });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(async () => {
    server.close();
    await chmod(folder, 0o755).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const add = async (name: string, content: string) =>
    assert.equal((await fetch(`${base}/papers?name=${name}`, { method: "POST", body: content })).status, 201);
  const choose = async (path: string | null) => {
    const response = await fetch(`${base}/settings`, { method: "PATCH", body: JSON.stringify({ folder: path }) });
    assert.equal(response.status, 200);
  };
  const library = async () => {
    const response = await fetch(`${base}/library`);
    assert.equal(response.status, 200);
    const { papers, folderProblem } = (await response.json()) as Library;
    return { titles: papers.map((paper) => paper.title), folderProblem };
  };
  return { folder, add, choose, library };
}

test("without a folder only the added papers are listed, and nothing is wrong", async (t) => {
  const { add, library } = await setUp(t);
  assert.deepEqual(await library(), { titles: [], folderProblem: null });
  await add("Added.pdf", "%PDF-1.4 added");
  assert.deepEqual(await library(), { titles: ["Added"], folderProblem: null });
});

test("a missing or unreadable folder is reported, and the added papers stay listed", async (t) => {
  const { folder, add, choose, library } = await setUp(t);
  await add("Added.pdf", "%PDF-1.4 added");
  await mkdir(folder);
  await writeFile(join(folder, "Kept.pdf"), "kept");
  await choose(folder);
  assert.deepEqual(await library(), { titles: ["Added", "Kept"], folderProblem: null });

  if (process.getuid?.() !== 0) {
    await chmod(folder, 0);
    assert.deepEqual(await library(), { titles: ["Added"], folderProblem: "denied" });
    await chmod(folder, 0o755);
  }
  await rm(folder, { recursive: true });
  assert.deepEqual(await library(), { titles: ["Added"], folderProblem: "missing" });
  await writeFile(folder, "a file in its place");
  assert.deepEqual(await library(), { titles: ["Added"], folderProblem: "missing" });

  await choose(null);
  assert.deepEqual(await library(), { titles: ["Added"], folderProblem: null });
});

test("a second copy of a PDF in the folder is not listed", async (t) => {
  const { folder, choose, library } = await setUp(t);
  await mkdir(folder);
  for (const name of ["Same (1).pdf", "Same.pdf", "Same copy.pdf"]) await writeFile(join(folder, name), "same");
  await choose(folder);
  assert.deepEqual(await library(), { titles: ["Same"], folderProblem: null });
});

test("an entry that is not a readable PDF file is skipped", async (t) => {
  const { folder, choose, library } = await setUp(t);
  await mkdir(join(folder, "Directory.pdf"), { recursive: true });
  await symlink(join(folder, "nowhere"), join(folder, "Dangling.pdf"));
  await writeFile(join(folder, "Locked.pdf"), "locked", { mode: 0 });
  await writeFile(join(folder, "Good.pdf"), "good");
  await choose(folder);
  const titles = process.getuid?.() === 0 ? ["Good", "Locked"] : ["Good"];
  assert.deepEqual(await library(), { titles, folderProblem: null });
});
