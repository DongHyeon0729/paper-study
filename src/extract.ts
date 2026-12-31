// Splits a PDF into positioned fragments. A fragment is a run of words on one
// line that ends at the line end or at sentence punctuation, so every sentence
// is a union of whole fragments and coverage can be checked by id.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const MAX_OUTPUT = 256 * 1024 * 1024;

export type Box = { x: number; y: number; w: number; h: number };
export type Fragment = { id: string; page: number; box: Box; text: string };
export type PageSize = { w: number; h: number };
export type Extraction = { pages: PageSize[]; fragments: Fragment[] };

type Word = Box & { text: string };

// Requires a character before the punctuation, so the dots of ". . ." do not split.
const SENTENCE_END = /[^.\s][.?!][)\]”"’']*$/;
// A period after these does not end a sentence. Splitting there is harmless,
// but it makes the listing longer.
const ABBREVIATION = /^(?:[(\[]?(?:e\.g|i\.e|et al|al|cf|resp|Fig|Sec|Thm|Def|Eq|Ref|vs|etc|no|pp|p)\.|[A-Z]\.|\d+\.)$/;

export async function extract(pdf: string): Promise<Extraction> {
  const { stdout } = await run("pdftotext", ["-tsv", pdf, "-"], { maxBuffer: MAX_OUTPUT });
  return parseTsv(stdout);
}

export function parseTsv(tsv: string): Extraction {
  const pages: PageSize[] = [];
  const fragments: Fragment[] = [];
  let words: Word[] = [];
  let count = 0;

  const flush = () => {
    if (words.length === 0) return;
    count += 1;
    const x = Math.min(...words.map((w) => w.x));
    const y = Math.min(...words.map((w) => w.y));
    const right = Math.max(...words.map((w) => w.x + w.w));
    const bottom = Math.max(...words.map((w) => w.y + w.h));
    fragments.push({
      id: `${pages.length}.${count}`,
      page: pages.length,
      box: { x, y, w: right - x, h: bottom - y },
      text: words.map((w) => w.text).join(" "),
    });
    words = [];
  };

  for (const row of tsv.split("\n").slice(1)) {
    const cells = row.split("\t");
    const [x, y, w, h] = cells.slice(6, 10).map(Number);
    switch (cells[0]) {
      case "1":
        flush();
        pages.push({ w, h });
        count = 0;
        break;
      case "3":
      case "4":
        flush();
        break;
      case "5": {
        const text = cells.slice(11).join("\t");
        words.push({ x, y, w, h, text });
        if (SENTENCE_END.test(text) && !ABBREVIATION.test(text)) flush();
        break;
      }
    }
  }
  flush();
  return { pages, fragments };
}
