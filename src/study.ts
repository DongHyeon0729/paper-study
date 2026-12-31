// The learning rules. Pure functions over the verdict log, used by the server
// for counts and by the browser to pick the next card without a round trip.
import type { Card, CardId, Counts, VerdictEvent } from "./model.ts";

/** Days until the next review after each "know" that follows a "dont". */
const REVIEW_DAYS = [1, 3, 7];
const DISTINCT_CARDS_BEFORE_RETRY = 40;
/** Studying past midnight still counts as the same day. */
const DAY_STARTS_AT_HOUR = 4;

export type CardState =
  | { kind: "new" }
  | { kind: "missed"; at: number; day: number; repeated: boolean }
  /** Known after a miss. `step` indexes REVIEW_DAYS, `due` is a study day. */
  | { kind: "review"; step: number; due: number }
  | { kind: "known" };

export type Progress = { states: Map<CardId, CardState>; lastVerdict: Map<CardId, number> };

/** Number of the local study day that contains `time`. */
export function studyDay(time: Date): number {
  const shifted = new Date(time);
  shifted.setHours(shifted.getHours() - DAY_STARTS_AT_HOUR);
  return Math.round(Date.UTC(shifted.getFullYear(), shifted.getMonth(), shifted.getDate()) / 86_400_000);
}

export function nextStudyDayStart(time: Date): number {
  const next = new Date(time);
  if (time.getHours() >= DAY_STARTS_AT_HOUR) next.setDate(next.getDate() + 1);
  return next.setHours(DAY_STARTS_AT_HOUR, 0, 0, 0);
}

/** Verdicts in one set. Study pauses after every full set of the day. */
export const SET_SIZE = 20;

/** Progress in the current set. `left` counts the cards that still need a verdict today. */
export function setProgress(todayCount: number, left: number): { done: number; size: number } {
  const done = todayCount % SET_SIZE;
  return { done, size: Math.min(SET_SIZE, done + left) };
}

/** When study pauses: once for every full set, however late the pause comes. `judged` counts the verdicts of the day. */
export function setPauses(judged: () => number) {
  const full = () => Math.floor(judged() / SET_SIZE);
  let paused = full();
  return {
    due: () => full() > paused,
    /** Call before a verdict. After an undo or on a new day fewer sets are full than were paused for. */
    beforeVerdict(): void {
      paused = Math.min(paused, full());
    },
    taken(): void {
      paused = full();
    },
  };
}

/** The verdicts on `cards` that no "undo" cancelled, oldest first. */
export function standing(events: VerdictEvent[], cards: Set<CardId>): VerdictEvent[] {
  const kept: VerdictEvent[] = [];
  for (const event of events) {
    if (!cards.has(event.card)) continue;
    if (event.verdict !== "undo") kept.push(event);
    else {
      const index = kept.findLastIndex((other) => other.card === event.card);
      if (index >= 0) kept.splice(index, 1);
    }
  }
  return kept;
}

export function replay(events: VerdictEvent[]): Progress {
  const history = new Map<CardId, { event: VerdictEvent; at: number }[]>();
  events.forEach((event, at) => {
    const past = history.get(event.card) ?? [];
    if (event.verdict === "undo") past.pop();
    else past.push({ event, at });
    history.set(event.card, past);
  });

  const states = new Map<CardId, CardState>();
  const lastVerdict = new Map<CardId, number>();
  for (const [card, past] of history) {
    const latest = past.at(-1);
    if (!latest) continue;
    lastVerdict.set(card, latest.at);
    let state: CardState = { kind: "new" };
    let missedDay: number | undefined;
    for (const { event, at } of past) {
      const day = studyDay(new Date(event.at));
      if (event.verdict === "dont") {
        state = { kind: "missed", at, day, repeated: missedDay === day };
        missedDay = day;
      } else {
        state = know(state, day);
      }
    }
    states.set(card, state);
  }
  return { states, lastVerdict };
}

function know(state: CardState, today: number): CardState {
  switch (state.kind) {
    case "new":
    case "known":
      return { kind: "known" };
    case "missed":
      return { kind: "review", step: 0, due: today + REVIEW_DAYS[0] };
    case "review": {
      if (today < state.due) return state;
      const step = state.step + 1;
      return step < REVIEW_DAYS.length ? { kind: "review", step, due: today + REVIEW_DAYS[step] } : { kind: "known" };
    }
  }
}

export function stateOf(card: Card, progress: Progress): CardState {
  const judged = progress.states.get(card.id);
  if (judged) return judged;
  return card.type === "term" && card.assumed ? { kind: "known" } : { kind: "new" };
}

type ScheduledCard = { card: Card; judged: boolean } & (
  | { kind: "known" | "remaining" }
  | { kind: "due"; missedAt: number | null }
  | { kind: "later"; day: number }
);

export function schedule(cards: Card[], progress: Progress, today: number): ScheduledCard[] {
  const positions = cards.map(({ id }) => progress.lastVerdict.get(id) ?? -1);
  const retryBefore = positions.sort((a, b) => b - a)[DISTINCT_CARDS_BEFORE_RETRY - 1] ?? -1;
  return cards.map((card) => {
    const state = stateOf(card, progress);
    if (state.kind === "known") return { card, judged: progress.states.has(card.id), kind: "known" };
    if (state.kind === "new") return { card, judged: false, kind: "remaining" };
    const due = state.kind === "review" ? state.due
      : !state.repeated && state.at < retryBefore ? state.day : state.day + 1;
    if (due > today) return { card, judged: true, kind: "later", day: due };
    return { card, judged: true, kind: "due", missedAt: state.kind === "missed" ? state.at : null };
  });
}

export function nextCard(cards: ScheduledCard[]): Card | null {
  let fresh: Card | null = null;
  let missed: { card: Card; at: number } | null = null;
  for (const item of cards) {
    if (item.kind === "remaining") fresh ??= item.card;
    if (item.kind !== "due") continue;
    if (item.missedAt === null) return item.card;
    if (!missed || item.missedAt < missed.at) missed = { card: item.card, at: item.missedAt };
  }
  return missed?.card ?? fresh;
}

export function count(cards: ScheduledCard[]): Counts {
  const counts: Counts = { total: cards.length, remaining: 0, due: 0, later: 0, judged: 0 };
  for (const { kind, judged } of cards) {
    if (kind !== "known") counts[kind] += 1;
    if (judged) counts.judged += 1;
  }
  return counts;
}

export function nextReview(cards: ScheduledCard[]) {
  let next: { day: number; count: number } | null = null;
  for (const item of cards) {
    if (item.kind !== "later") continue;
    if (!next || item.day < next.day) next = { day: item.day, count: 1 };
    else if (item.day === next.day) next.count += 1;
  }
  return next;
}

export function studyTrack(cards: ScheduledCard[], judged: number, current?: Card) {
  const counts = count(cards);
  const extra = current && !nextCard(cards.filter(({ card }) => card.id === current.id));
  const set = setProgress(judged, counts.remaining + counts.due + (extra ? 1 : 0));
  return { counts, set };
}
