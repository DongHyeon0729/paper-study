// What the app icon runs: start the server if it is not running, then open the page.
// On a failure that the reader can solve, prints the Korean reason for the alert of the launcher.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { config } from "./config.ts";

const START_LIMIT = 15_000;

const { port, dataDir } = config();
const url = `http://127.0.0.1:${port}/`;

/** Who answers on the port. "nobody" also covers a program that does not speak HTTP. */
async function answering(): Promise<"app" | "other" | "nobody"> {
  let response: Response;
  try {
    response = await fetch(`${url}api/health`, { signal: AbortSignal.timeout(1000) });
  } catch {
    return "nobody";
  }
  const health = (await response.json().catch(() => null)) as { app?: string } | null;
  return health?.app === "paper-study" ? "app" : "other";
}

/** The name of the program that holds the port, null when macOS does not show one. */
function portHolder(): string | null {
  const args = ["-nP", "+c0", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fc"];
  // Without a UTF-8 locale, lsof prints a Korean name as escaped bytes.
  const { stdout } = spawnSync("/usr/sbin/lsof", args, { encoding: "utf8", env: { LC_ALL: "en_US.UTF-8" } });
  return stdout?.match(/^c(.+)$/m)?.[1] ?? null;
}

function failOnPort(holder: string | null): never {
  console.log(`이 앱에 필요한 포트 ${port}번을 사용하는 프로그램${holder ? `(${holder})` : ""}이 이미 실행 중입니다. 그 프로그램을 종료하거나 Mac을 다시 시작한 후 앱을 다시 실행하세요.`);
  process.exit(1);
}

const before = await answering();
if (before === "other") failOnPort(portHolder());
if (before === "nobody") {
  mkdirSync(dataDir, { recursive: true });
  const log = openSync(join(dataDir, "server.log"), "a");
  spawn(process.execPath, [join(import.meta.dirname, "server.ts")], { detached: true, stdio: ["ignore", log, log] }).unref();
  closeSync(log);
  const deadline = Date.now() + START_LIMIT;
  while ((await answering()) !== "app") {
    if (Date.now() > deadline) {
      const holder = portHolder();
      if (holder) failOnPort(holder);
      console.error(`The server did not start. See ${join(dataDir, "server.log")}`);
      process.exit(1);
    }
    await sleep(200);
  }
}

if (!process.argv.includes("--no-open")) spawn("open", [url], { stdio: "ignore" });
