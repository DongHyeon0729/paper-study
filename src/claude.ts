// One request to Claude through the Claude Code CLI, on the reader's own
// subscription. No tools, no user customizations, no saved session.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Prompt } from "./prompts.ts";

export type Block =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: "image/png"; data: string } };

export type FailureKind = "auth" | "limit" | "missing" | "timeout" | "answer" | "other";

// The installer of Claude Code does not add its folder to the PATH of the terminal.
const CLAUDE = existsSync(join(homedir(), ".local/bin/claude")) ? "~/.local/bin/claude" : "claude";

/** Opens Claude Code, where the reader signs in to the account that ask() uses. */
export const LOGIN_COMMAND = process.env.CLAUDE_CONFIG_DIR ? `CLAUDE_CONFIG_DIR="${process.env.CLAUDE_CONFIG_DIR}" ${CLAUDE}` : CLAUDE;

export const retryReasons = {
  auth: `Claude Code 로그인이 필요합니다. 터미널에서 다음 명령을 실행한 후 다시 시도하세요: ${LOGIN_COMMAND}`,
  limit: "Claude 사용 한도에 도달했습니다. 한도가 초기화되면 다시 시도하세요.",
  missing: "Claude Code를 찾을 수 없습니다. 앱을 다시 설치하세요.",
  timeout: "Claude가 10분 안에 응답하지 않았습니다. 잠시 후 다시 시도하세요.",
};

const REASONS: Record<FailureKind, string> = {
  auth: `Claude Code 로그인이 필요합니다. 터미널에서 다음 명령을 실행하세요: ${LOGIN_COMMAND}`,
  limit: "Claude 사용 한도에 도달했습니다. 한도가 초기화되면 '준비 재개'를 선택하세요.",
  missing: retryReasons.missing,
  timeout: "Claude 응답 시간이 10분을 초과했습니다. '준비 재개'를 선택하세요.",
  answer: "Claude 응답을 처리하지 못했습니다. '준비 재개'를 선택하세요.",
  other: "Claude가 요청을 완료하지 못했습니다. '준비 재개'를 선택하세요.",
};

export class ClaudeError extends Error {
  readonly kind: FailureKind;
  /** Korean text for the reader. */
  readonly reason: string;

  constructor(kind: FailureKind, detail = "") {
    super(`${kind}: ${detail.slice(0, 2000)}`);
    this.kind = kind;
    // Only Claude knows the cause of these, such as an empty balance.
    const cause = kind === "other" ? detail.trim().split("\n")[0].slice(0, 120) : "";
    this.reason = REASONS[kind] + (cause && ` (원인: ${cause})`);
  }
}

const MODEL = "opus";
const EFFORT = "medium";
const TIME_LIMIT = 10 * 60 * 1000;
/** Variables of an enclosing Claude Code session. CLAUDE_CONFIG_DIR stays. */
const SESSION_VARIABLE = /^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_AGENT|CLAUDE_EFFORT|CLAUDE_PID|AI_AGENT)/;

let emptyDir: string | undefined;

export type ClaudeAnswer<T> = { result: T; responseModel: string | null };

/** `isUseful` rejects an answer that fits the schema but holds nothing. */
export async function ask<T>(prompt: Prompt, content: Block[], isUseful: (answer: T) => boolean): Promise<ClaudeAnswer<T>> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { result, responseModel } = await askOnce(prompt, content);
      if (matches(result, prompt.schema) && isUseful(result as T)) return { result: result as T, responseModel };
      throw new ClaudeError("answer", JSON.stringify(result ?? null));
    } catch (error) {
      if (attempt > 1 || !(error instanceof ClaudeError) || error.kind !== "answer") throw error;
    }
  }
}

function askOnce(prompt: Prompt, content: Block[]): Promise<ClaudeAnswer<unknown>> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !SESSION_VARIABLE.test(name)));
  const args = [
    "-p", "--safe-mode", "--model", MODEL, "--effort", EFFORT, "--tools", "", "--strict-mcp-config", "--no-session-persistence",
    "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--system-prompt", prompt.system, "--json-schema", JSON.stringify(prompt.schema),
  ];
  emptyDir ??= mkdtempSync(join(tmpdir(), "paper-study-"));
  const child = spawn("claude", args, { cwd: emptyDir, env });

  return new Promise((resolve, reject) => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new ClaudeError("timeout"));
    }, TIME_LIMIT);
    child.stdout.on("data", (data) => out.push(data));
    child.stderr.on("data", (data) => err.push(data));
    // A child that dies early closes its input; the exit status tells why.
    child.stdin.on("error", () => {});
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new ClaudeError(error.code === "ENOENT" ? "missing" : "other", error.message));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        resolve(readAnswer(Buffer.concat(out).toString(), Buffer.concat(err).toString(), code));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
  });
}

function modelId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return id && id !== "<synthetic>" && id !== MODEL ? id : null;
}

function usageModel(usage: unknown): string | null {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
  const keys = Object.keys(usage);
  return keys.length === 1 ? modelId(keys[0]) : null;
}

function readAnswer(stdout: string, stderr: string, code: number | null): ClaudeAnswer<unknown> {
  let result: Record<string, any> | undefined;
  let apiError = "";
  const outputs: { input: unknown; model: string | null }[] = [];
  const assistants = new Set<string>();
  for (const line of stdout.split("\n")) {
    let message: Record<string, any>;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    if (message?.type === "result") result = message;
    if (message?.type !== "assistant" || message.parent_tool_use_id != null) continue;
    if (typeof message.error === "string") apiError = message.error;
    if (message.error || message.is_error || message.isApiErrorMessage || message.isSynthetic) continue;
    const { model: id, content } = message.message ?? {};
    if (id === "<synthetic>") continue;
    const model = modelId(id);
    if (model) assistants.add(model);
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === "tool_use" && block.name === "StructuredOutput") outputs.push({ input: block.input, model });
    }
  }
  if (result && !result.is_error && result.subtype === "success") {
    const answer = result.structured_output;
    const matching = outputs.filter(({ input }) => isDeepStrictEqual(input, answer));
    const candidates = matching.length ? matching : outputs.filter(({ input }) => input === undefined);
    const models = outputs.length ? new Set(candidates.map(({ model }) => model)) : assistants;
    const [only] = models;
    return { result: answer, responseModel: models.size > 1 ? null : only ?? usageModel(result.modelUsage) };
  }
  if (result?.subtype === "error_max_structured_output_retries") throw new ClaudeError("answer", result.subtype);

  const detail = String(result?.result || stderr || result?.subtype || `exit ${code}`);
  const status = result?.api_error_status;
  if (apiError === "authentication_failed" || status === 401 || /not logged in|run \/login|invalid api key/i.test(detail))
    throw new ClaudeError("auth", detail);
  if (apiError === "rate_limit" || status === 429 || /usage limit|hit your .*limit|rate limit/i.test(detail))
    throw new ClaudeError("limit", detail);
  throw new ClaudeError("other", detail);
}

/** Checks the subset of JSON Schema that prompts.ts uses. */
function matches(value: unknown, schema: any): boolean {
  if (schema.enum) return schema.enum.includes(value);
  if (schema.type === "array") return Array.isArray(value) && value.every((item) => matches(item, schema.items));
  if (schema.type !== "object") return typeof value === schema.type;
  if (typeof value !== "object" || value === null) return false;
  if (schema.additionalProperties === false && Object.keys(value).some((key) => !Object.hasOwn(schema.properties, key))) return false;
  return schema.required.every((key: string) => matches((value as any)[key], schema.properties[key]));
}
