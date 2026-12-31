// Where things live. Every path and the port can be overridden for tests.
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

/** Each macOS account has its own port, or the app of one would open the papers of another. The first account is 501. */
const ownPort = () => 4817 + (Math.max(0, userInfo().uid - 501) % 1000);

export function config(env: NodeJS.ProcessEnv = process.env) {
  return {
    port: Number(env.PAPER_STUDY_PORT || ownPort()),
    dataDir: env.PAPER_STUDY_DATA || join(homedir(), "Library/Application Support/paper-study"),
  };
}
