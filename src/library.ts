// The list of papers: the PDFs of the reader's folder and those added in the app, without the removed ones.
// The folder is only read. Removing hides a paper and deletes nothing.
import { createHash } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { readJson, writeJson } from "./json-file.ts";
import type { FolderProblem } from "./model.ts";

/** library.json: what the reader changed about the list. */
type Changes = { added: Record<string, string> /* id -> file name */; removed: string[] };
export type PdfFile = { id: string; code: string; title: string; path: string; removed: boolean };

const hashOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex").slice(0, 12);

function namesOf(fileName: string): { code: string; title: string } {
  const base = fileName.replace(/\.pdf$/i, "");
  const dash = base.indexOf(" - ");
  return dash < 0 ? { code: base, title: base } : { code: base.slice(0, dash), title: base.slice(dash + 3) };
}

export function createLibrary(dataDir: string, folder: () => string | null) {
  const addedDir = join(dataDir, "added");
  const changesFile = join(dataDir, "library.json");
  const hashes = new Map<string, { size: number; mtime: number; id: string }>();

  // Reading and saving are synchronous, so two requests cannot lose each other's change.
  const changes = (): Changes => readJson<Changes>(changesFile) ?? { added: {}, removed: [] };
  function save(next: Changes): void {
    mkdirSync(dataDir, { recursive: true });
    writeJson(changesFile, next);
  }

  async function scan(dir: string | null) {
    const files: { id: string; name: string; path: string }[] = [];
    let problem: FolderProblem | null = null;
    if (dir === null) return { files, problem };
    const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") problem = "missing";
      else if (error.code === "EACCES" || error.code === "EPERM") problem = "denied";
      else throw error;
      return [];
    });
    // A copy such as "Paper (1).pdf" comes after its original and is left out.
    names.sort((a, b) => a.length - b.length || a.localeCompare(b));
    for (const name of names) {
      if (name.startsWith(".") || !/\.pdf$/i.test(name)) continue;
      const path = join(dir, name);
      // One entry that cannot be read must not take the others off the list.
      try {
        const info = await stat(path);
        if (!info.isFile()) continue;
        let cached = hashes.get(path);
        if (!cached || cached.size !== info.size || cached.mtime !== info.mtimeMs) {
          cached = { size: info.size, mtime: info.mtimeMs, id: hashOf(await readFile(path)) };
          hashes.set(path, cached);
        }
        const { id } = cached;
        if (!files.some((file) => file.id === id)) files.push({ id, name, path });
      } catch {}
    }
    return { files, problem };
  }

  async function list(): Promise<{ papers: PdfFile[]; folderProblem: FolderProblem | null }> {
    const { files, problem } = await scan(folder());
    const { added, removed } = changes();
    const inFolder = new Set(files.map((file) => file.id));
    for (const [id, name] of Object.entries(added)) {
      if (!inFolder.has(id)) files.push({ id, name, path: join(addedDir, `${id}.pdf`) });
    }
    const papers = files
      .map(({ id, name, path }) => ({ id, ...namesOf(name), path, removed: removed.includes(id) }))
      .sort((a, b) => a.code.localeCompare(b.code));
    return { papers, folderProblem: problem };
  }

  function setRemoved(id: string, removed: boolean): void {
    const current = changes();
    const others = current.removed.filter((other) => other !== id);
    save({ ...current, removed: removed ? [...others, id] : others });
  }

  /** `added` is false when the paper was already on the list. */
  async function add(name: string, bytes: Buffer): Promise<{ id: string; added: boolean }> {
    const id = hashOf(bytes);
    const known = (await list()).papers.find((file) => file.id === id);
    // A paper of the folder is stored too, because the folder may drop it later.
    // The PDF is in place before library.json names it.
    const file = join(addedDir, `${id}.pdf`);
    mkdirSync(addedDir, { recursive: true });
    writeFileSync(`${file}.tmp`, bytes);
    renameSync(`${file}.tmp`, file);

    const { added, removed } = changes();
    save({ added: { [id]: name.normalize("NFC"), ...added }, removed: removed.filter((other) => other !== id) });
    return { id, added: !known || known.removed };
  }

  return { list, add, setRemoved };
}
