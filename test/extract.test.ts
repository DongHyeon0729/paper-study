import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTsv } from "../src/extract.ts";

const row = (level: number, x: number, y: number, w: number, h: number, text = "") =>
  [level, 1, 0, 0, 0, 0, x, y, w, h, 100, text].join("\t");
const words = (y: number, ...texts: string[]) => texts.map((text, i) => row(5, 10 + i * 20, y, 15, 10, text));

test("fragments end at line ends and sentences, and carry the page and a box", () => {
  const { pages, fragments } = parseTsv(
    [
      "header",
      row(1, 0, 0, 600, 800),
      row(4, 0, 0, 0, 0),
      ...words(100, "Codes", "exist.", "See", "Fig.", "2"),
      row(1, 0, 0, 600, 700),
      row(4, 0, 0, 0, 0),
      ...words(50, "Proof."),
    ].join("\n"),
  );
  assert.deepEqual(pages, [{ w: 600, h: 800 }, { w: 600, h: 700 }]);
  assert.deepEqual(fragments.map((f) => [f.id, f.text]), [
    ["1.1", "Codes exist."],
    ["1.2", "See Fig. 2"],
    ["2.1", "Proof."],
  ]);
  assert.deepEqual(fragments[0].box, { x: 10, y: 100, w: 35, h: 10 });
});
