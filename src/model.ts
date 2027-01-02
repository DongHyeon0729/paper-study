// Shared shapes. The server builds them, the browser reads them.
import type { Box, PageSize } from "./extract.ts";

/** What the reader says about themself, in their own words. Each is empty until they fill it in. */
export type Reader = { field: string; knows: string; learning: string };
/** `folder` is an absolute path. Null when only the papers added in the app are listed. */
export type Settings = { reader: Reader; folder: string | null };
/** Only the parts to change, so that two open pages do not undo each other's changes. */
export type SettingsChange = { reader?: Partial<Reader>; folder?: string | null };
export const READER_LIMIT = 500;

export const mergeSettings = ({ reader, folder }: Settings, change: SettingsChange): Settings =>
  ({ reader: { ...reader, ...change.reader }, folder: change.folder === undefined ? folder : change.folder });

export type FolderProblem = "missing" | "denied";
export type Library = { papers: LibraryEntry[]; folderProblem: FolderProblem | null };

/** Counted from the PDF before the preparation. The real number of requests can differ. */
export type Estimate = { pages: number; requests: number };

/** 1 = the contribution stands on it, 2 = supporting, 3 = history and remarks. */
export type Tier = 1 | 2 | 3;

/** Where something is in the original: one entry per page it touches. */
export type Place = { page: number; boxes: Box[] };

/**
 * `term:<key>` is global, so a term learned in one paper is known in the next.
 * `symbol:<paper>:<key>` and `sentence:<paper>:<fragments>` belong to one paper,
 * because the same letter means different things in different papers.
 */
export type CardId = string;

export type TermCard = {
  type: "term";
  id: CardId;
  tier: Tier;
  symbol: boolean;
  /** As written in the paper. LaTeX without dollar signs when `symbol`. */
  en: string;
  ko: string;
  /** Korean text with LaTeX between dollar signs. */
  explain: string;
  /** Belongs to a field the reader knows, so it starts as known. */
  assumed: boolean;
  places: Place[];
};

export type SentenceCard = {
  type: "sentence";
  id: CardId;
  tier: Tier;
  section: string;
  explain: string;
  math: { tex: string; ko: string }[];
  /** Ids of TermCards that the sentence uses. */
  terms: CardId[];
  places: Place[];
};

export type Card = TermCard | SentenceCard;

export type StudyMatch = { card: Card; reason: string };

export const NOTE_LIMIT = 500;
export const PDF_LIMIT = 200 * 1024 * 1024;
export const UNSURE = "잘 모르겠습니다";

type Feedback = { cause: string; explain: string };

export type DiagnosisQuestion = {
  question: string;
  choices: (Feedback & { text: string; correct: boolean })[];
  unsure: Feedback;
};

export type Diagnosis = { probe: DiagnosisQuestion; check: DiagnosisQuestion };

/** `choice` indexes `choices` of the question. Null is "I don't know". */
export type DiagnosisAnswer = { at: string; step: keyof Diagnosis; choice: number | null };

/** A diagnosis as it is stored, one file each. */
export type DiagnosisRecord = {
  id: string;
  /** When the questions were ready. */
  at: string;
  card: CardId;
  /** What the reader asked, often empty. */
  note: string;
  result: Diagnosis;
  /** Absent on older records. */
  responseModel?: string | null;
  /** Every answer in the order given. */
  answers: DiagnosisAnswer[];
};

/** A diagnosis whose questions do not exist yet. Kept in memory by the server. `id` becomes the id of the record. */
export type DiagnosisRequest = {
  id: string;
  at: string;
  card: CardId;
  note: string;
  /** Korean text for the reader. Null while Claude is writing. */
  error: string | null;
  /** The reader has seen the error. The request stays, so that a tab can tell this from a loss in a restart. */
  dismissed?: true;
};

export type PaperDiagnoses = { records: DiagnosisRecord[]; requests: DiagnosisRequest[] };

export type Preparation =
  | { step: "none" }
  | { step: "running"; stage: "structure" | "terms" | "sentences"; done: number; total: number }
  /**
   * Unfinished with no job running. `reason` is Korean text for the reader, null after a plain restart or a stop
   * by the reader. After such a stop it is `ending` until the requests that already run have kept their answers.
   */
  | { step: "stopped"; reason: string | null; ending?: true }
  /** `uncovered` counts text fragments that got no card and no reason to be skipped. */
  | { step: "ready"; uncovered: number };

export type LibraryEntry = {
  id: string;
  /** Part of the file name before " - ", for example "smith24". */
  code: string;
  title: string;
  /** Hidden from the list by the reader. Nothing of it is deleted. */
  removed: boolean;
  preparation: Preparation;
  /** Null while the paper has no cards. */
  counts: Counts | null;
};

export type Counts = {
  total: number;
  /** New cards available for study. */
  remaining: number;
  /** Reviews due today, including missed cards ready for another try. */
  due: number;
  /** Future reviews, including misses waiting for more cards or a new day. */
  later: number;
  /** Cards with a verdict that no "undo" cancelled. */
  judged: number;
};

export type PaperView = {
  id: string;
  code: string;
  title: string;
  /** Korean introduction to the whole paper. */
  story: string;
  /** Distinct models of saved steps. Null means a step has no model record. */
  responseModels: (string | null)[];
  /** `text` holds the boxes of everything written on the page. */
  pages: (PageSize & { text: Box[] })[];
  /** In study order. Grows while the preparation runs. */
  cards: Card[];
  preparation: Preparation;
};

export type Verdict = "know" | "dont";
/** One line of the append-only log. "undo" cancels the last verdict on the card. */
export type VerdictEvent = { at: string; card: CardId; verdict: Verdict | "undo" };
