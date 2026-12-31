import assert from "node:assert/strict";
import { test } from "node:test";
import type { VerdictEvent } from "../src/model.ts";

const said = (card: string): VerdictEvent => ({ at: "2027-03-01T12:00:00.000Z", card, verdict: "know" });

/** Simulates a page reload. Imports a fresh copy of the module with the verdicts the last page left unsent. */
async function reload(name: string, unsent: object[], server: VerdictEvent[]) {
  const items = new Map([["paper-study:unsent", JSON.stringify(unsent)]]);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => items.set(key, value) },
  });
  globalThis.fetch = async (_path, init) => {
    if (init?.method !== "POST") return Response.json(server);
    const event = { ...said(""), ...JSON.parse(String(init.body)) };
    server.push(event);
    return Response.json(event);
  };
  const page: typeof import("../web/verdicts.ts") = await import(`../web/verdicts.ts?${name}`);
  await page.loadVerdicts();
  const shown = page.verdictLog().map((event) => event.card);
  while (JSON.parse(items.get("paper-study:unsent")!).length > 0) await new Promise((done) => setTimeout(done, 1));
  return { shown, stored: server.map((event) => event.card) };
}

test("a reload right after the server stored a verdict does not store it twice", async () => {
  const result = await reload("stored", [{ ...said("term:b"), after: 1 }], [said("term:a"), said("term:b")]);
  assert.deepEqual(result, { shown: ["term:a", "term:b"], stored: ["term:a", "term:b"] });
});

test("a reload before the server stored a verdict sends it once, even when it repeats an older one", async () => {
  const result = await reload("lost", [{ ...said("term:a"), after: 1 }], [said("term:a")]);
  assert.deepEqual(result, { shown: ["term:a", "term:a"], stored: ["term:a", "term:a"] });
});
