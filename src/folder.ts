// The macOS window that asks for the folder with the reader's PDFs.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** JavaScript for Automation. It prints the chosen path, and nothing after "cancel" (error -128). */
export const CHOOSE_FOLDER_SCRIPT = `function run() {
  const app = Application.currentApplication();
  app.includeStandardAdditions = true;
  app.activate();
  try {
    return app.chooseFolder({ withPrompt: "논문 PDF가 있는 폴더를 선택하세요." }).toString();
  } catch (error) {
    if (error.errorNumber !== -128) throw error;
  }
}`;

let open: Promise<string | null> | undefined;

async function ask(): Promise<string | null> {
  const { stdout } = await run("osascript", ["-l", "JavaScript", "-e", CHOOSE_FOLDER_SCRIPT]);
  const path = stdout.replace(/\n$/, "");
  return path === "" ? null : path.replace(/(?<=.)\/$/, "");
}

/** Null when the reader cancels. A second call while the window is open joins the first. */
export function chooseFolder(): Promise<string | null> {
  open ??= ask().finally(() => (open = undefined));
  return open;
}
