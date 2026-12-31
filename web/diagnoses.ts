// The diagnoses of a paper, those still being written, and what their answers add up to.
import { mergeAnswers } from "../src/answers.ts";
import type { CardId, Diagnosis, DiagnosisQuestion, DiagnosisRecord, DiagnosisRequest, PaperDiagnoses } from "../src/model.ts";
import { request } from "./backend.ts";

const RETRY_MS = 3_000;
const POLL_MS = 2_000;
/** The error of a request that the server no longer knows, as after its restart. */
const LOST = "진단 문제 작성이 중단되었습니다. 다시 시도하세요.";

export type Step = keyof Diagnosis;

/** Fires "change" when a record, an answer or a request changes, and when a save of answers fails or ends. */
export const changes = new EventTarget();
const changed = () => changes.dispatchEvent(new Event("change"));

const path = (paper: string) => `/api/papers/${encodeURIComponent(paper)}/diagnoses`;

/** What this tab knows of a paper. `applied` is the age of `requests`, on `clock`. */
type Known = PaperDiagnoses & { applied: number };
const known = new Map<string, Known>();
/** Orders reads and new requests, so that a read sent before a request cannot take that request away. */
let clock = 0;
const dismissed = new Set<string>();
const polling = new Set<string>();

/** What this tab knows now, without asking the server. */
export function diagnosesOf(paper: string): Known {
  let state = known.get(paper);
  if (!state) known.set(paper, state = { records: [], requests: [], applied: 0 });
  return state;
}

export const isRunning = (asked: DiagnosisRequest) => asked.error === null;

/** Fetches every time, because another tab or a request from before a reload can have added something. */
export async function loadDiagnoses(paper: string): Promise<PaperDiagnoses> {
  const sent = ++clock;
  const fetched = await request<PaperDiagnoses>(path(paper));
  return update(paper, (state) => {
    for (const record of fetched.records) keep(state.records, record);
    if (sent < state.applied) return;
    state.applied = sent;
    const lost = state.requests.filter((asked) => (isRunning(asked) || asked.error === LOST)
      && !fetched.requests.some(({ card }) => card === asked.card));
    state.requests = [...fetched.requests, ...lost.map((asked) => ({ ...asked, error: LOST }))];
  });
}

export async function askDiagnosis(paper: string, card: CardId, note: string): Promise<DiagnosisRequest> {
  const asked = await request<DiagnosisRequest>(path(paper), { card, note });
  update(paper, (state) => {
    state.applied = ++clock;
    state.requests = [...state.requests.filter((other) => other.card !== card), asked];
  });
  return asked;
}

/** Takes a failed request out, also on the server. When that fails, another tab may show the error again. */
export function dismiss(paper: string, asked: DiagnosisRequest): void {
  dismissed.add(asked.id);
  update(paper, () => {});
  request(`${path(paper)}/requests/${asked.id}`, undefined, "DELETE").catch(() => {});
}

// Records and answers are only ever added, so their numbers tell whether anything is new.
const signature = ({ records, requests }: PaperDiagnoses) => JSON.stringify([records.map((r) => r.answers.length), requests]);

function update(paper: string, change: (state: Known) => void): Known {
  const state = diagnosesOf(paper);
  const before = signature(state);
  change(state);
  // A request is over once it is dismissed or its item has a later record, whatever an older read says.
  state.requests = state.requests.filter((asked) => !asked.dismissed && !dismissed.has(asked.id)
    && !state.records.some((record) => record.card === asked.card && record.at >= asked.at));
  if (signature(state) !== before) changed();
  if (state.requests.some(isRunning)) void poll(paper);
  return state;
}

/** One loop for each paper, whatever screen is shown. */
async function poll(paper: string): Promise<void> {
  if (polling.has(paper)) return;
  polling.add(paper);
  while (diagnosesOf(paper).requests.some(isRunning)) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    await loadDiagnoses(paper).catch(() => {});
  }
  polling.delete(paper);
}

// A record stays the same object, so an open dialog and the list never disagree.
function keep(records: DiagnosisRecord[], record: DiagnosisRecord): void {
  const same = records.find((other) => other.id === record.id);
  if (same) {
    same.answers = mergeAnswers(same.answers, record.answers);
    return;
  }
  records.push(record);
  records.sort((a, b) => a.at.localeCompare(b.at));
}

/** Records with answers the server does not have, and whether an attempt to send them has failed. */
const unsaved = new Map<DiagnosisRecord, { failing: boolean }>();

export const isFailing = (record: DiagnosisRecord) => unsaved.get(record)?.failing === true;
export const hasUnsaved = () => unsaved.size > 0;

/** Tries until the server has every answer, also those given meanwhile. */
export async function saveAnswers(paper: string, record: DiagnosisRecord): Promise<void> {
  if (unsaved.has(record)) return;
  const state = { failing: false };
  unsaved.set(record, state);
  for (let saved = false; !saved;) {
    try {
      const stored = await request<DiagnosisRecord>(`${path(paper)}/${record.id}/answers`, record.answers);
      keep(diagnosesOf(paper).records, stored);
      saved = stored.answers.length === record.answers.length;
    } catch {
      if (!state.failing) {
        state.failing = true;
        changed();
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
  unsaved.delete(record);
  changed();
}

/** What the reader did with one question. Null is "잘 모르겠습니다". */
export type Attempt = { tried: Set<number | null>; solved: boolean };

export const isRight = ({ choices }: DiagnosisQuestion, choice: number | null) => choice !== null && choices[choice].correct;

export function attempt({ result, answers }: Pick<DiagnosisRecord, "result" | "answers">, step: Step): Attempt {
  const tried = new Set(answers.filter((answer) => answer.step === step).map((answer) => answer.choice));
  return { tried, solved: [...tried].some((choice) => isRight(result[step], choice)) };
}

export const isFinished = (record: Pick<DiagnosisRecord, "result" | "answers">) =>
  attempt(record, "probe").solved && attempt(record, "check").solved;

/** The latest record of an item, unless it is finished. */
export function toResume(records: DiagnosisRecord[], card: CardId): DiagnosisRecord | undefined {
  const latest = records.findLast((record) => record.card === card);
  return latest && !isFinished(latest) ? latest : undefined;
}

/** What the card button of an item opens: the running request, else the unfinished record, else the failed request. */
export function currentOf({ records, requests }: PaperDiagnoses, card: CardId): DiagnosisRecord | DiagnosisRequest | undefined {
  const asked = requests.find((other) => other.card === card);
  return (asked && isRunning(asked) ? asked : toResume(records, card)) ?? asked;
}

export type DiagnosisState = "ready" | "started" | "running" | "failed";

/** The words for a state, wherever it is shown. */
export const STATE_NAMES: Record<DiagnosisState, string> = { ready: "풀기 전", started: "진행 중", running: "작성 중", failed: "작성 실패" };

/** Of an unfinished record or of a request. */
export function diagnosisState(item: DiagnosisRecord | DiagnosisRequest): DiagnosisState {
  if ("result" in item) return item.answers.length ? "started" : "ready";
  return isRunning(item) ? "running" : "failed";
}

export type Remaining = { state: DiagnosisState; item: DiagnosisRecord | DiagnosisRequest };

/** Everything that still waits: unfinished records that no running request replaces, then running, then failed. */
export function remaining({ records, requests }: PaperDiagnoses): Remaining[] {
  const running = requests.filter(isRunning);
  const open = records.filter((record) =>
    toResume(records, record.card) === record && !running.some(({ card }) => card === record.card));
  return [...open, ...running, ...requests.filter((asked) => !isRunning(asked))]
    .map((item) => ({ state: diagnosisState(item), item }));
}

export function resultText(record: Pick<DiagnosisRecord, "result" | "answers">): string {
  if (!isFinished(record)) return STATE_NAMES[record.answers.length ? "started" : "ready"];
  const missed = (["probe", "check"] as const)
    .filter((step) => [...attempt(record, step).tried].some((choice) => !isRight(record.result[step], choice))).length;
  return missed ? `다시 볼 문제 ${missed}개` : "모두 정답";
}

export const dateText = (at: string) =>
  new Date(at).toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" });

/** "오늘" or the date, then the time. */
export function momentText(at: string, now = new Date()): string {
  const then = new Date(at);
  const day = then.toDateString() === now.toDateString() ? "오늘" : dateText(at);
  return `${day} ${then.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })}`;
}
