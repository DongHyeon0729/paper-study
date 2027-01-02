import assert from "node:assert/strict";
import { test } from "node:test";
import { wholeLines } from "../web/crop.ts";

const line = (y: number, h = 10) => ({ x: 50, y, w: 400, h });
/** One line every 14 points from the top of the page. */
const page = Array.from({ length: 20 }, (_, i) => line(14 * i));

test("a picture shows whole lines around the marked ones, and no part of another line", () => {
  const { top, bottom, cover } = wholeLines(page, [page[8], page[9]], 30);
  assert.ok(top >= page[5].y + 10 && top <= page[6].y);
  assert.ok(bottom >= page[11].y + 10 && bottom <= page[12].y);
  assert.deepEqual(cover, []);
});

test("a line that reaches into the picture is covered", () => {
  const tall = line(100, 20);
  const { top, bottom, cover } = wholeLines([line(84), tall, line(121)], [tall], 3);
  assert.deepEqual([top, bottom], [98, 122]);
  assert.deepEqual(cover, [line(120, 11)]);
});

test("a line that overlaps the marked one is covered only outside of it", () => {
  const { cover } = wholeLines([line(100, 20), line(112, 20)], [line(100, 20)], 3);
  assert.deepEqual(cover, [line(120, 12)]);
});

test("a line above is covered down to the marked one", () => {
  const { cover } = wholeLines([line(88, 20), line(100, 20)], [line(100, 20)], 3);
  assert.deepEqual(cover, [line(86, 14)]);
});

test("a line beside the marked one does not limit the cover", () => {
  const beside = { ...line(112, 20), x: 500, w: 50 };
  const { cover } = wholeLines([beside], [line(100, 20)], 3);
  assert.deepEqual(cover, [{ ...beside, y: 110, h: 22 }]);
});

test("a tall formula keeps its foot, and the line below is covered beside it", () => {
  const formula = { x: 200, y: 98, w: 50, h: 20 };
  const { cover } = wholeLines([line(112)], [line(100), formula], 3);
  assert.deepEqual(cover, [
    { x: 50, y: 111, w: 150, h: 11 },
    { x: 200, y: 118, w: 50, h: 4 },
    { x: 250, y: 111, w: 200, h: 11 },
  ]);
});

test("a line whose parts have different heights is shown in full", () => {
  const words = { x: 50, y: 124, w: 200, h: 10 };
  const formula = { x: 250, y: 122, w: 200, h: 15 };
  const { bottom, cover } = wholeLines([words, formula], [line(100)], 25);
  assert.equal(bottom, 139);
  assert.deepEqual(cover, []);
});

test("a page without stored text still shows the marked lines", () => {
  assert.deepEqual(wholeLines([], [line(100)], 30), { top: 98, bottom: 112, cover: [] });
});
