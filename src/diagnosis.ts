import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { mergeAnswers } from "./answers.ts";
import { ask, ClaudeError, retryReasons, type ClaudeAnswer, type FailureKind } from "./claude.ts";
import { readJson, writeJson } from "./json-file.ts";
import { byTopic } from "./locate.ts";
import {
  NOTE_LIMIT, UNSURE, type Card, type CardId, type Diagnosis, type DiagnosisAnswer, type DiagnosisQuestion,
  type DiagnosisRecord, type DiagnosisRequest, type PaperDiagnoses, type Reader,
} from "./model.ts";
import type { Paper } from "./prepare.ts";
import { diagnosisPrompt } from "./prompts.ts";

export const diagnosisFailure: Record<FailureKind, string> = {
  ...retryReasons,
  answer: "Claude의 응답으로는 진단 문제를 표시할 수 없습니다. 다시 시도하세요.",
  other: "Claude에 진단 문제를 요청하지 못했습니다. 잠시 후 다시 시도하세요.",
};

const RELATED_TO_NOTE = 15;
const RELATED_TO_CARD = 10;
const MAX_EARLIER = 10;

const normalize = (text: string) => text.normalize().trim().replace(/\s+/g, " ");

export function isDiagnosisRequest(body: unknown): body is { card: CardId; note: string } {
  return body !== null && typeof body === "object" && Object.keys(body).length === 2
    && "card" in body && typeof body.card === "string" && body.card.trim() !== ""
    && "note" in body && typeof body.note === "string" && body.note.length <= NOTE_LIMIT;
}

function isAnswer(value: unknown): value is DiagnosisAnswer {
  return value !== null && typeof value === "object" && Object.keys(value).length === 3
    && "at" in value && typeof value.at === "string" && !Number.isNaN(Date.parse(value.at))
    && "step" in value && (value.step === "probe" || value.step === "check")
    && "choice" in value && (value.choice === null || [0, 1, 2].includes(value.choice as number));
}

export const isDiagnosisAnswers = (body: unknown): body is DiagnosisAnswer[] => Array.isArray(body) && body.every(isAnswer);

function useful({ question, choices, unsure }: DiagnosisQuestion): boolean {
  if (!question.trim() || choices.length !== 3 || choices.filter((choice) => choice.correct).length !== 1) return false;
  const texts = new Set(choices.map((choice) => normalize(choice.text)));
  return texts.size === choices.length && !texts.has("") && !texts.has(UNSURE)
    && [...choices, unsure].every(({ cause, explain }) => cause.trim() && explain.trim());
}

function describe(card: Card) {
  if (card.type === "term") {
    const { symbol, en, ko, explain } = card;
    return { symbol, en, ko, explain };
  }
  return { section: card.section, explain: card.explain, math: card.math.map(({ tex, ko }) => ({ tex, ko })) };
}

const asked = ({ question, choices }: DiagnosisQuestion) => ({ question, answer: choices.find((choice) => choice.correct)!.text });

/** `earlier` holds the diagnoses of this card, oldest first. */
export function diagnose(
  reader: Reader, paper: Paper, card: Card, note: string, earlier: DiagnosisRecord[],
): Promise<ClaudeAnswer<Diagnosis>> {
  const highlighted = new Set(card.places.flatMap((place) => place.boxes));
  const excerpt = paper.extraction?.fragments.filter(({ box }) => highlighted.has(box)).map((f) => f.text).join(" ");
  const others = paper.cards.filter((other) => other !== card);
  const used = others.filter((other) => card.type === "sentence" && card.terms.includes(other.id));
  const related = new Set([
    ...used,
    // A note such as "I do not understand" names nothing, so the card also chooses.
    ...(note.trim() ? byTopic(others, note).slice(0, RELATED_TO_NOTE) : []),
    ...byTopic(others, card.explain).slice(0, RELATED_TO_CARD),
  ]);
  const text = JSON.stringify({
    note: note.trim(),
    card: describe(card),
    excerpt,
    related: Array.from(related, describe),
    earlier: earlier.slice(-MAX_EARLIER).map((past) => ({ note: past.note, questions: [asked(past.result.probe), asked(past.result.check)] })),
  });
  return ask<Diagnosis>(diagnosisPrompt(reader), [{ type: "text", text }], ({ probe, check }) =>
    useful(probe) && useful(check) && normalize(probe.question) !== normalize(check.question));
}

/**
 * The stored diagnoses, and the ones Claude is still writing. `paper` and `id` become path segments, so the caller
 * checks their form.
 */
export function createDiagnoser(dataDir: string, reader: () => Reader) {
  const folder = (paper: string) => join(dataDir, "diagnoses", paper);
  const file = (paper: string, id: string) => join(folder(paper), `${id}.json`);
  /** By paper, then by card, so an item has at most one request. A restart forgets them. */
  const requests = new Map<string, Map<CardId, DiagnosisRequest>>();

  /** Oldest first. */
  function records(paper: string): DiagnosisRecord[] {
    let names: string[];
    try {
      names = readdirSync(folder(paper));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return names.filter((name) => name.endsWith(".json"))
      .map((name) => readJson<DiagnosisRecord>(join(folder(paper), name))!)
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  /** The record appears and the request goes in the same tick, so no reader sees both or neither. */
  async function write(paper: Paper & { id: string }, card: Card, asked: DiagnosisRequest): Promise<void> {
    try {
      const earlier = records(paper.id).filter((record) => record.card === card.id);
      const answer = await diagnose(reader(), paper, card, asked.note, earlier);
      const { id, note } = asked;
      const record: DiagnosisRecord = { id, at: new Date().toISOString(), card: card.id, note, ...answer, answers: [] };
      mkdirSync(folder(paper.id), { recursive: true });
      writeJson(file(paper.id, id), record);
      requests.get(paper.id)!.delete(card.id);
    } catch (error) {
      if (!(error instanceof ClaudeError)) console.error(`diagnosing ${card.id} failed:`, error);
      asked.error = diagnosisFailure[error instanceof ClaudeError ? error.kind : "other"];
    }
  }

  return {
    list(paper: string): PaperDiagnoses {
      const asked = [...requests.get(paper)?.values() ?? []].sort((a, b) => a.at.localeCompare(b.at));
      return { records: records(paper), requests: asked };
    },
    /** Does not wait for Claude. While a request of the item runs, returns that one. A failed one is replaced. */
    request(paper: Paper & { id: string }, card: Card, note: string): DiagnosisRequest {
      let byCard = requests.get(paper.id);
      if (!byCard) requests.set(paper.id, byCard = new Map());
      const running = byCard.get(card.id);
      if (running && running.error === null) return running;
      const asked: DiagnosisRequest = { id: randomUUID(), at: new Date().toISOString(), card: card.id, note, error: null };
      byCard.set(card.id, asked);
      void write(paper, card, asked);
      return asked;
    },
    /** Marks a failed request as seen. A running one stays as it is. */
    dismiss(paper: string, id: string): void {
      for (const asked of requests.get(paper)?.values() ?? []) if (asked.id === id && asked.error !== null) asked.dismissed = true;
    },
    /** Keeps the answers that another tab stored. Null when the paper has no such diagnosis. */
    addAnswers(paper: string, id: string, answers: DiagnosisAnswer[]): DiagnosisRecord | null {
      const stored = readJson<DiagnosisRecord>(file(paper, id));
      if (!stored) return null;
      const record = { ...stored, answers: mergeAnswers(stored.answers, answers) };
      writeJson(file(paper, id), record);
      return record;
    },
    busy: () => [...requests.values()].some((byCard) => [...byCard.values()].some((asked) => asked.error === null)),
  };
}
