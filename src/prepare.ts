// Prepares one paper in steps that each leave a file, so a crash or a usage
// limit loses at most the calls that were running. The state of a paper is
// read from those files and the running job, never stored.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { ask, ClaudeError, type Block, type ClaudeAnswer } from "./claude.ts";
import { extract, type Extraction, type Fragment } from "./extract.ts";
import { readJson, writeJson } from "./json-file.ts";
import type { Card, Estimate, Preparation, Reader } from "./model.ts";
import { assemble, rangeResolver, splitBody, uncovered, type Segment } from "./passages.ts";
import { glossaryPrompts, outlinePrompt, passagePrompt, type Glossary, type Outline, type Passage } from "./prompts.ts";

const run = promisify(execFile);
const PARALLEL_PASSAGES = 6;
const DPI = 160;

type GlossaryHalf = keyof typeof glossaryPrompts;
const GLOSSARY_HALVES: GlossaryHalf[] = ["terms", "symbols"];

type Stored<T> = T & { responseModel?: string | null };
/** `complete` is false while fragments without a card still wait for a second request. */
type StoredPassage = Stored<Passage> & { complete: boolean; followUpModel?: string | null };

export type Paper = {
  extraction: Extraction | null;
  outline: Outline | null;
  responseModels: (string | null)[];
  cards: Card[];
  preparation: Preparation;
};

/** A problem with the PDF itself. The message is Korean text for the reader. */
class PaperError extends Error {}

/** The structure and the two halves of the glossary, one request each. */
const FIXED_REQUESTS = 3;

type Running = Extract<Preparation, { step: "running" }>;

/**
 * The first error wins. After it no new request starts, but running ones finish and keep their answers.
 * `wanted` is false after a stop. A job that is wanted again by then is followed by another one.
 */
type Job = { progress: Running; errors: unknown[]; wanted: boolean };

/** Stops a job the way an error does, without being one. */
const STOPPED = Symbol("stopped by the reader");

export function createPreparer(dataDir: string, reader: () => Reader) {
  const jobs = new Map<string, Job>();
  /** Why the last job of a paper stopped. Forgotten on restart. */
  const failures = new Map<string, string>();

  const paperDir = (id: string) => join(dataDir, "papers", id);
  const glossaryFile = (dir: string, half: GlossaryHalf) => join(dir, `${half}.json`);
  const passageFile = (dir: string, i: number) => join(dir, "passages", `${String(i + 1).padStart(3, "0")}.json`);

  function load(id: string): Paper {
    const dir = paperDir(id);
    const extraction = readJson<Extraction>(join(dir, "extraction.json"));
    const outline = readJson<Stored<Outline>>(join(dir, "outline.json"));
    const halves = GLOSSARY_HALVES.map((half) => readJson<Stored<Glossary>>(glossaryFile(dir, half)));
    // Symbols often arrive first, but their explanations build on the terms.
    const glossary = halves.every((half) => half !== null) ? { terms: halves.flatMap((half) => half.terms) } : null;
    const segments = extraction && outline ? splitBody(extraction.fragments, outline) : [];
    const passages = segments.map((_, i) => readJson<StoredPassage>(passageFile(dir, i)));
    const cards =
      extraction && outline && glossary
        ? assemble(id, extraction, outline, glossary, passages.filter((passage) => passage !== null))
        : [];

    const job = jobs.get(id);
    const ready = glossary && segments.length > 0 && passages.every((p) => p?.complete) && existsSync(join(dir, "pages"));
    let preparation: Preparation;
    // A stopped job may still be ending. To the reader it has stopped already.
    if (job?.wanted) preparation = { ...job.progress };
    else if (ready) {
      const left = segments.reduce((sum, segment, i) => sum + uncovered(segment, passages[i]!).length, 0);
      preparation = { step: "ready", uncovered: left };
    } else if (job) preparation = { step: "stopped", reason: null, ending: true };
    else if (extraction || failures.has(id)) preparation = { step: "stopped", reason: failures.get(id) ?? null };
    else preparation = { step: "none" };

    const models = new Set<string | null>();
    for (const step of [outline, ...halves, ...passages]) if (step) models.add(step.responseModel ?? null);
    for (const passage of passages) if (passage?.followUpModel !== undefined) models.add(passage.followUpModel);
    return { extraction, outline, cards, preparation, responseModels: [...models] };
  }

  /** Starts or resumes the preparation. A second call joins the running job. */
  function start(id: string, pdf: string): Preparation {
    if (!resume(id)) {
      const current = load(id).preparation;
      if (current.step === "ready") return current;
      const job: Job = { progress: { step: "running", stage: "structure", done: 0, total: 1 }, errors: [], wanted: true };
      jobs.set(id, job);
      failures.delete(id);
      prepare(id, pdf, job)
        .catch((error) => {
          if (job.errors[0] === STOPPED) return;
          console.error(`preparing ${id} failed:`, error);
          failures.set(id, reasonOf(error));
        })
        .finally(() => {
          jobs.delete(id);
          if (job.errors[0] === STOPPED && job.wanted) start(id, pdf);
        });
    }
    return { ...jobs.get(id)!.progress };
  }

  function stop(id: string): void {
    const job = jobs.get(id);
    if (!job) return;
    job.errors.push(STOPPED);
    job.wanted = false;
  }

  /** Takes a stop back while the job still ends. False when no job runs. */
  function resume(id: string): boolean {
    const job = jobs.get(id);
    if (job) job.wanted = true;
    return job !== undefined;
  }

  async function prepare(id: string, pdf: string, { progress, errors }: Job): Promise<void> {
    const dir = paperDir(id);
    await mkdir(join(dir, "passages"), { recursive: true });

    const extractionFile = join(dir, "extraction.json");
    let extraction = readJson<Extraction>(extractionFile);
    if (!extraction) {
      extraction = await extract(pdf);
      writeJson(extractionFile, extraction);
    }
    const { fragments } = extraction;
    requireText(fragments);

    if (errors.length > 0) throw errors[0];

    const guard = <T>(work: Promise<T>) => work.catch((error: unknown) => void errors.push(error));
    const read = (part: Fragment[]): Block[] => [{ type: "text", text: listing(part) }];

    // The structure comes first, so the glossary requests read only what is
    // studied. In a long paper that is about half of the text.
    const outlineFile = join(dir, "outline.json");
    const glossaryStep = async (half: GlossaryHalf, body: Fragment[]) => {
      const file = glossaryFile(dir, half);
      // A paper without notation has no symbols, so an empty half is an answer.
      if (existsSync(file)) return;
      const { result, responseModel } = await ask<Glossary>(glossaryPrompts[half](reader()), read(body), () => true);
      writeJson(file, { ...result, responseModel });
    };
    const readingSteps = async () => {
      if (!existsSync(outlineFile)) {
        const { result, responseModel } = await ask<Outline>(outlinePrompt(reader()), read(fragments), (o) => splitBody(fragments, o).length > 0);
        writeJson(outlineFile, { ...result, responseModel });
      }
      if (errors.length > 0) return;
      progress.stage = "terms";
      const body = splitBody(fragments, readJson<Outline>(outlineFile)!).flat();
      await Promise.all(GLOSSARY_HALVES.map((half) => guard(glossaryStep(half, body))));
    };
    await Promise.all([guard(renderPages(pdf, dir)), guard(readingSteps())]);
    if (errors.length > 0) throw errors[0];

    const outline = readJson<Outline>(outlineFile)!;
    const terms = GLOSSARY_HALVES.flatMap((half) => readJson<Glossary>(glossaryFile(dir, half))!.terms);
    const segments = splitBody(fragments, outline);
    const queue = segments.map((_, i) => i).filter((i) => !readJson<StoredPassage>(passageFile(dir, i))?.complete);
    progress.stage = "sentences";
    progress.total = segments.length;
    progress.done = segments.length - queue.length;

    const intro: Block = {
      type: "text",
      text: `Paper: ${outline.title}\nSummary: ${outline.story}\n\nGlossary:\n${terms.map((t) => `${t.key} | ${t.ko}`).join("\n")}`,
    };

    async function studyPassage(i: number): Promise<void> {
      const segment = segments[i];
      const file = passageFile(dir, i);
      const images = await pageImages(dir, segment);
      const request = (text: string) =>
        ask<Passage>(passagePrompt(reader()), [intro, ...images, { type: "text", text }], (p) => p.items.length + p.skipped.length > 0);

      let stored = readJson<StoredPassage>(file);
      if (!stored) {
        if (errors.length > 0) return;
        const { result, responseModel } = await request(listing(segment));
        stored = { ...result, responseModel, complete: false };
        writeJson(file, stored);
      }
      const missing = uncovered(segment, stored);
      if (missing.length > 0) {
        if (errors.length > 0) return;
        try {
          stored = merge(stored, await request(followUp(segment, missing)), segment, missing);
        } catch (error) {
          // A second useless answer leaves the fragments uncovered, and counted.
          if (!(error instanceof ClaudeError && error.kind === "answer")) throw error;
        }
      }
      writeJson(file, { ...stored, complete: true });
      progress.done += 1;
    }

    const worker = async () => {
      while (errors.length === 0 && queue.length > 0) await guard(studyPassage(queue.shift()!));
    };
    await Promise.all(Array.from({ length: PARALLEL_PASSAGES }, worker));
    if (errors.length > 0) throw errors[0];
  }

  return { load, start, stop, resume, busy: () => jobs.size > 0, paperDir };
}

function requireText(fragments: Fragment[]): void {
  if (fragments.length === 0) throw new PaperError("PDF에서 텍스트를 추출할 수 없습니다. 스캔한 PDF는 지원하지 않습니다.");
}

/**
 * About how often a preparation asks, as if all text were one section of the body. Appendices and proofs make it
 * fewer. Many sections and second requests for missed text make it more. Writes nothing, because a saved extraction
 * would turn the paper into a stopped one.
 */
export async function estimate(pdf: string): Promise<Estimate> {
  const { pages, fragments } = await extract(pdf);
  requireText(fragments);
  const sections = [{ title: "", from: fragments[0].id, kind: "body" as const }];
  const passages = splitBody(fragments, { title: "", story: "", sections, proofs: [] });
  return { pages: pages.length, requests: FIXED_REQUESTS + passages.length };
}

function listing(fragments: Fragment[]): string {
  return fragments.map((f) => `[${f.id}] ${f.text}`).join("\n");
}

function followUp(segment: Segment, missing: Fragment[]): string {
  const wanted = new Set(missing.map((f) => f.id));
  const lines = segment.map((f) => `[${f.id}]${wanted.has(f.id) ? " (needs a card)" : ""} ${f.text}`);
  return `The other fragments of this passage already have cards. Return items and skipped only for the fragments marked "(needs a card)".\n\n${lines.join("\n")}`;
}

/** Adds what the second answer says about the missing fragments, nothing else. */
function merge(stored: StoredPassage, reply: ClaudeAnswer<Passage>, segment: Segment, missing: Fragment[]): StoredPassage {
  const { result: answer, responseModel } = reply;
  const resolve = rangeResolver(segment);
  const wanted = new Set(missing.map((f) => f.id));
  const touches = (entry: { fragments: string }) => resolve(entry.fragments).some((i) => wanted.has(segment[i].id));
  return {
    ...stored,
    followUpModel: responseModel,
    items: [...stored.items, ...answer.items.filter(touches)],
    skipped: [...stored.skipped, ...answer.skipped.filter(touches)],
    terms: [...stored.terms, ...answer.terms],
  };
}

async function renderPages(pdf: string, dir: string): Promise<void> {
  const pages = join(dir, "pages");
  if (existsSync(pages)) return;
  const temporary = `${pages}.tmp`;
  await rm(temporary, { recursive: true, force: true });
  await mkdir(temporary, { recursive: true });
  await run("pdftoppm", ["-png", "-r", String(DPI), pdf, join(temporary, "page")]);
  for (const name of await readdir(temporary)) {
    const number = Number(name.match(/(\d+)\.png$/)![1]);
    await rename(join(temporary, name), join(temporary, `${number}.png`));
  }
  await rename(temporary, pages);
}

async function pageImages(dir: string, segment: Segment): Promise<Block[]> {
  const pages = [...new Set(segment.map((f) => f.page))];
  return Promise.all(
    pages.map(async (page): Promise<Block> => {
      const data = await readFile(join(dir, "pages", `${page}.png`), "base64");
      return { type: "image", source: { type: "base64", media_type: "image/png", data } };
    }),
  );
}

/** Korean text for a problem of the PDF or of the installation, null for any other error. */
export function knownProblem(error: unknown): string | null {
  if (error instanceof PaperError) return error.message;
  const { code, path } = error as NodeJS.ErrnoException;
  if (code === "ENOENT" && path?.startsWith("pdfto")) return `${path} 명령을 찾을 수 없습니다. 앱을 다시 설치하세요.`;
  return null;
}

function reasonOf(error: unknown): string {
  if (error instanceof ClaudeError) return error.reason;
  return knownProblem(error)
    ?? `학습 준비 중 오류가 발생했습니다. (${(error as Error).message.split("\n")[0].slice(0, 120)})`;
}
