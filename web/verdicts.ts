// The verdict log the browser studies from: what the server has stored, plus
// what it has not stored yet. A new verdict counts at once and is sent in order
// in the background. Unsent verdicts survive a reload in localStorage.
import type { CardId, VerdictEvent } from "../src/model.ts";
import { request } from "./backend.ts";

const STORAGE_KEY = "paper-study:unsent";
const RETRY_MS = 3_000;

type Unsent = VerdictEvent & {
  /** Length of the server log when this was first sent. Set means it may already be stored. */
  after?: number;
};

export type SaveState = { unsent: number; failing: boolean };

let stored: VerdictEvent[] = [];
let unsent: Unsent[] = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
let failing = false;
let sending = false;
let loaded = false;
let loading: Promise<void> | undefined;
let notify: (state: SaveState) => void = () => {};

export function onSaveState(listener: (state: SaveState) => void): void {
  notify = listener;
}

/** Fetches the stored log once, then sends what an earlier visit left unsent. */
export function loadVerdicts(): Promise<void> {
  loading ??= request<VerdictEvent[]>("/api/verdicts").then(
    (log) => {
      stored = log;
      if (unsent.length > 0 && holds(log, unsent[0])) {
        unsent.shift();
        persist();
      }
      loaded = true;
      void send();
    },
    (error) => {
      loading = undefined;
      throw error;
    },
  );
  return loading;
}

export function verdictLog(): VerdictEvent[] {
  return unsent.length === 0 ? stored : [...stored, ...unsent];
}

export function addVerdict(card: CardId, verdict: VerdictEvent["verdict"]): void {
  addVerdicts([{ card, verdict }]);
}

export function addVerdicts(verdicts: Omit<VerdictEvent, "at">[]): void {
  const at = new Date().toISOString();
  unsent.push(...verdicts.map((verdict) => ({ at, ...verdict })));
  persist();
  void send();
}

function persist(): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(unsent));
  notify({ unsent: unsent.length, failing });
}

async function send(): Promise<void> {
  if (sending || !loaded) return;
  sending = true;
  while (unsent.length > 0) {
    const next = unsent[0];
    try {
      const log = next.after === undefined ? null : await request<VerdictEvent[]>("/api/verdicts");
      if (log && holds(log, next)) stored = log;
      else stored.push(await post(next));
      unsent.shift();
      failing = false;
      persist();
    } catch {
      failing = true;
      persist();
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
  sending = false;
}

function post(event: Unsent): Promise<VerdictEvent> {
  event.after ??= stored.length;
  persist();
  return request<VerdictEvent>("/api/verdicts", { card: event.card, verdict: event.verdict });
}

// The answer to a POST can be lost after the server stored it. Sending "undo"
// twice would cancel two verdicts, so look before sending again.
function holds(log: VerdictEvent[], event: Unsent): boolean {
  return event.after !== undefined &&
    log.slice(event.after).some((other) => other.card === event.card && other.verdict === event.verdict);
}
