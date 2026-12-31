// The append-only log of the reader's verdicts, one JSON object per line.
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { VerdictEvent } from "./model.ts";

const CARD = /^(term|symbol|sentence):./;
const VERDICTS: unknown[] = ["know", "dont", "undo"];

export function isVerdict(value: unknown): value is Omit<VerdictEvent, "at"> {
  const event = value as Partial<VerdictEvent> | null;
  return typeof event?.card === "string" && CARD.test(event.card) && VERDICTS.includes(event.verdict);
}

export function verdictLog(file: string) {
  // One append at a time, so the check for a torn line sees the finished file.
  let last: Promise<unknown> = Promise.resolve();

  async function text(): Promise<string> {
    try {
      return await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }

  return {
    async read(): Promise<VerdictEvent[]> {
      return (await text()).split("\n").flatMap((line) => {
        try {
          const event = JSON.parse(line);
          return isVerdict(event) && typeof (event as VerdictEvent).at === "string" ? [event as VerdictEvent] : [];
        } catch {
          // A line cut off by a crash, or the empty one at the end.
          return [];
        }
      });
    },
    append(event: VerdictEvent): Promise<void> {
      const done = last.then(async () => {
        await mkdir(dirname(file), { recursive: true });
        const before = await text();
        const separator = before === "" || before.endsWith("\n") ? "" : "\n";
        await appendFile(file, `${separator}${JSON.stringify(event)}\n`);
      });
      last = done.catch(() => {});
      return done;
    },
  };
}
