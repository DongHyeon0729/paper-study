// Used by the server and the browser, so that both end with the same list.
import type { DiagnosisAnswer } from "./model.ts";

/** Both lists as one, oldest first. The same choice at the same moment is one answer. */
export function mergeAnswers(one: DiagnosisAnswer[], other: DiagnosisAnswer[]): DiagnosisAnswer[] {
  const all = new Map([...one, ...other].map((answer) => [`${answer.at} ${answer.step} ${answer.choice}`, answer]));
  return [...all.values()].sort((a, b) => a.at.localeCompare(b.at));
}
