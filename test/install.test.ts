// Runs install.sh against a temporary HOME. Stubs stand in for the commands that
// would install software or open a window.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, describe, test } from "node:test";

const repo = join(import.meta.dirname, "..");
const script = readFileSync(join(repo, "install.sh"), "utf8");
const npm = join(dirname(process.execPath), "npm");

let shared: string;
let source: string;

before(async () => {
  shared = await mkdtemp(join(tmpdir(), "paper-install-"));
  const tarball = join(shared, "source.tar.gz");
  // Includes uncommitted changes to tracked files. Prints nothing when there are none.
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  git("archive", "--prefix=paper-study-main/", "-o", tarball, git("stash", "create") || "HEAD");
  source = pathToFileURL(tarball).href;
});
after(() => rm(shared, { recursive: true, force: true }));

const sh = async (file: string, body: string) => {
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
};
const logged = (name: string) => `echo "${name} $*" >> "$LOG"`;
const claude = `${logged("claude")}
echo "claude-account \${CLAUDE_CONFIG_DIR:-default}" >> "$LOG"
echo "claude-key \${ANTHROPIC_API_KEY:-none}" >> "$LOG"
case "$1 $2" in
  "--version ") echo "$(cat "$ROOT/claude-version") (Claude Code)" ;;
  "update ") [ -f "$ROOT/no-update" ] || echo 2.1.169 > "$ROOT/claude-version" ;;
  "auth status") [ -f "$ROOT/signed-in" ] ;;
esac`;
const pdftotext = "echo 'The Poppler Developers - http://poppler.freedesktop.org' >&2";
const brew = `${logged("brew")}
bin="$ROOT/brew/bin"
case "$1 $2" in
  "--prefix ") echo "$ROOT/brew" ;;
  "install node") ln -s '${process.execPath}' "$bin/node"; ln -s '${npm}' "$bin/npm" ;;
  "install poppler") for tool in pdftotext pdftoppm; do printf '%s\\n' '#!/bin/sh' "${pdftotext}" > "$bin/$tool"; chmod +x "$bin/$tool"; done ;;
esac`;

function freePort(): Promise<number> {
  return new Promise((done) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });
}

/** A computer of its own. Everything is installed and signed in unless named in `without`. */
async function machine(without: ("node" | "poppler" | "claude" | "brew")[] = []) {
  const root = await mkdtemp(join(shared, "mac-"));
  const home = join(root, "home");
  const bin = join(root, "bin");
  await Promise.all([home, bin, join(root, "brew/bin")].map((folder) => mkdir(folder, { recursive: true })));
  await writeFile(join(root, "log"), "");
  await writeFile(join(root, "signed-in"), "");
  await writeFile(join(root, "claude-version"), "2.1.354");
  if (!without.includes("node")) {
    await symlink(process.execPath, join(bin, "node"));
    await symlink(npm, join(bin, "npm"));
  }
  if (!without.includes("poppler")) for (const tool of ["pdftotext", "pdftoppm"]) await sh(join(bin, tool), pdftotext);
  if (!without.includes("claude")) await sh(join(bin, "claude"), claude);
  if (!without.includes("brew")) await sh(join(bin, "brew"), brew);
  // What the two official installers would leave behind.
  await writeFile(join(root, "claude.stub"), `#!/bin/sh\n${claude}\n`);
  await writeFile(join(root, "brew.stub"), `#!/bin/sh\n${brew}\n`);
  await sh(join(bin, "curl"), `for last; do :; done
case "$*" in
  *claude.ai/install.sh*) ${logged("curl")}
    echo 'mkdir -p "$HOME/.local/bin" && cp "$ROOT/claude.stub" "$HOME/.local/bin/claude" && chmod +x "$HOME/.local/bin/claude" && rm "$ROOT/signed-in"' ;;
  *Homebrew/install*) ${logged("curl")}
    echo 'cp "$ROOT/brew.stub" "$ROOT/brew/bin/brew" && chmod +x "$ROOT/brew/bin/brew"' ;;
  *) exec /usr/bin/curl "$@" ;;
esac`);
  for (const name of ["open", "osascript"]) await sh(join(bin, name), logged(name));

  const port = await freePort();
  const env: Record<string, string> = {
    HOME: home,
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    ROOT: root,
    LOG: join(root, "log"),
    PAPER_STUDY_PORT: String(port),
    PAPER_STUDY_SOURCE: source,
    PAPER_STUDY_BREW_PREFIXES: join(root, "brew"),
    npm_config_cache: join(shared, "npm-cache"),
    npm_config_update_notifier: "false",
  };
  const target = join(home, ".paper-study");

  return {
    root,
    home,
    bin,
    port,
    env,
    target,
    app: join(home, "Applications/논문 학습.app"),
    run: (command: string, args: string[], extra: Record<string, string> = {}) =>
      new Promise<{ code: number | null; output: string }>((done, fail) => {
        const child = spawn(command, args, { env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
        let output = "";
        for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (output += data));
        child.on("error", fail).on("close", (code) => done({ code, output }));
      }),
    /** The same way as the one-line command: the whole script as an argument of bash. */
    install(extra: Record<string, string> = {}) {
      return this.run("/bin/bash", ["-c", script], extra);
    },
    /** The calls that would have changed the computer. */
    async calls() {
      const lines = (await readFile(join(root, "log"), "utf8")).split("\n");
      return lines.filter((line) => /^(brew install|claude (?!--version|auth status)|curl|open)/.test(line));
    },
    async oldVersion() {
      await mkdir(target);
      await writeFile(join(target, "old-version"), "");
    },
    async assertOldVersionKept() {
      assert.deepEqual(await readdir(target), ["old-version"]);
      assert.deepEqual((await readdir(home)).filter((name) => name.startsWith(".paper-study")), [".paper-study"]);
      assert.ok(!(await this.calls()).some((line) => line.startsWith("open")));
    },
  };
}

/** A process on the port that answers every request with `health`. */
async function fakeServer(port: number, health: object): Promise<ChildProcess> {
  const code = `require("node:http").createServer((_, response) => response.end(process.argv[2]))
    .listen(Number(process.argv[1]), "127.0.0.1", () => console.log("ready"))`;
  const child = spawn(process.execPath, ["-e", code, String(port), JSON.stringify(health)], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((done, fail) => child.stdout!.once("data", done).once("error", fail));
  return child;
}
const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

describe("install.sh", { concurrency: true, timeout: 60_000 }, () => {
  test("installs an app that serves from ~/.paper-study, and replaces it when run again", async () => {
    const mac = await machine();
    const first = await mac.install();
    assert.equal(first.code, 0, first.output);
    assert.deepEqual(await mac.calls(), [`open ${mac.app}`]);

    const launcher = join(mac.app, "Contents/MacOS/launcher");
    const started = await mac.run(launcher, ["--no-open"], { PAPER_STUDY_DATA: join(mac.root, "data") });
    assert.equal(started.code, 0, started.output);
    const pid = execFileSync("/usr/sbin/lsof", ["-nP", "-t", `-iTCP@127.0.0.1:${mac.port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).trim();
    try {
      const health = await (await fetch(`http://127.0.0.1:${mac.port}/api/health`)).json();
      assert.equal((health as { app: string }).app, "paper-study");
      const command = execFileSync("/bin/ps", ["-o", "command=", "-p", pid], { encoding: "utf8" });
      assert.ok(command.includes(join(await realpath(mac.target), "src/server.ts")), command);
      // Homebrew always installs the newest Node, so a feature that Node may still change could break a new install.
      const page = await fetch(`http://127.0.0.1:${mac.port}/app.ts`);
      assert.match(await page.text(), /import /);
      assert.doesNotMatch(await readFile(join(mac.root, "data/server.log"), "utf8"), /ExperimentalWarning/);
    } finally {
      process.kill(Number(pid));
    }

    await writeFile(join(mac.target, "old-version"), "");
    const second = await mac.install();
    assert.equal(second.code, 0, second.output);
    assert.ok(!existsSync(join(mac.target, "old-version")));
    assert.ok(existsSync(join(mac.target, "node_modules/katex")));
    assert.deepEqual((await readdir(mac.home)).filter((name) => name.startsWith(".paper-study")), [".paper-study"]);
  });

  test("keeps the old version when the download fails", async () => {
    const mac = await machine();
    await mac.oldVersion();
    const { code, output } = await mac.install({ PAPER_STUDY_SOURCE: pathToFileURL(join(mac.root, "none.tar.gz")).href });
    assert.notEqual(code, 0);
    assert.match(output, /최신 버전을 내려받지 못했습니다[\s\S]*설치를 완료하지 못했습니다/);
    await mac.assertOldVersionKept();
  });

  test("replaces an old node, adds poppler, and tells how to sign in to the chosen Claude account", async () => {
    const mac = await machine(["node", "poppler"]);
    await sh(join(mac.bin, "node"), "echo v24.1.0");
    await rm(join(mac.root, "signed-in"));
    const account = join(mac.root, "work-account");
    await mkdir(account);
    const { code, output } = await mac.install({ CLAUDE_DIR: account });
    assert.equal(code, 0, output);
    assert.deepEqual(await mac.calls(), ["brew install node", "brew install poppler"]);
    assert.ok((await readFile(mac.env.LOG, "utf8")).includes(`claude-account ${account}\n`));
    assert.ok(output.includes(`\n  CLAUDE_CONFIG_DIR="${account}" claude\n`), output);

    // The next run checks the account that the app kept, without CLAUDE_DIR.
    await writeFile(mac.env.LOG, "");
    await writeFile(join(mac.root, "signed-in"), "");
    const again = await mac.install();
    assert.equal(again.code, 0, again.output);
    assert.ok((await readFile(mac.env.LOG, "utf8")).includes(`claude-account ${account}\n`));
    assert.deepEqual(await mac.calls(), [`open ${mac.app}`]);
  });

  test("installs Homebrew first when node is missing and there is no brew", async () => {
    const mac = await machine(["node", "brew"]);
    const { code, output } = await mac.install();
    assert.equal(code, 0, output);
    const [installer, ...rest] = await mac.calls();
    assert.match(installer, /^curl .*Homebrew\/install/);
    assert.deepEqual(rest, ["brew install node", `open ${mac.app}`]);
  });

  test("installs Claude Code when it is missing, and leaves the login to the reader", async () => {
    const mac = await machine(["claude"]);
    const { code, output } = await mac.install();
    assert.equal(code, 0, output);
    const [installer, ...rest] = await mac.calls();
    assert.match(installer, /^curl .*claude\.ai\/install\.sh/);
    assert.deepEqual(rest, []);
    assert.ok(output.includes("\n  ~/.local/bin/claude\n"), output);
    assert.doesNotMatch(output, /설치를 완료하지 못했습니다/);
  });

  for (const [name, health] of [
    ["is busy", { app: "paper-study", busy: true }],
    ["is too old to say whether it is busy", { app: "paper-study" }],
  ] as const) {
    test(`replaces nothing while the running app ${name}`, async () => {
      const mac = await machine();
      await mac.oldVersion();
      const server = await fakeServer(mac.port, health);
      try {
        const { code, output } = await mac.install();
        assert.notEqual(code, 0);
        assert.match(output, /다시 실행하세요[\s\S]*설치를 완료하지 못했습니다/);
        await mac.assertOldVersionKept();
        assert.ok(running(server));
      } finally {
        server.kill();
      }
    });
  }

  test("stops an idle app and installs", async () => {
    const mac = await machine();
    const server = await fakeServer(mac.port, { app: "paper-study", busy: false });
    try {
      const { code, output } = await mac.install();
      assert.equal(code, 0, output);
      await new Promise((done) => (running(server) ? server.once("exit", done) : done(null)));
      assert.equal(server.signalCode, "SIGTERM");
    } finally {
      server.kill();
    }
  });

  test("the app names the program that holds its port", async () => {
    const mac = await machine();
    assert.equal((await mac.install()).code, 0);
    const server = await fakeServer(mac.port, { app: "something-else" });
    try {
      const { code } = await mac.run(join(mac.app, "Contents/MacOS/launcher"), ["--no-open"]);
      assert.equal(code, 1);
      const alerts = (await readFile(mac.env.LOG, "utf8")).split("\n").filter((line) => line.startsWith("osascript"));
      assert.equal(alerts.length, 1);
      assert.match(alerts[0], new RegExp(`포트 ${mac.port}번을 사용하는 프로그램\\(node\\)이 이미 실행 중입니다`));
      assert.ok(running(server));
    } finally {
      server.kill();
    }
  });

  test("leaves another program on the port alone", async () => {
    const mac = await machine();
    const server = await fakeServer(mac.port, { app: "something-else", busy: false });
    try {
      const { code, output } = await mac.run(join(repo, "mac/stop.sh"), []);
      assert.equal(code, 0, output);
      assert.ok(running(server));
    } finally {
      server.kill();
    }
  });

  test("stops nothing and replaces nothing when the app does not answer", async () => {
    const mac = await machine();
    await mac.oldVersion();
    await sh(join(mac.bin, "curl"), `case "$*" in */api/health*) exit 28 ;; esac; exec /usr/bin/curl "$@"`);
    const { code, output } = await mac.install();
    assert.notEqual(code, 0);
    assert.match(output, /응답하지 않습니다/);
    await mac.assertOldVersionKept();
  });

  test("puts the old version back when the swap fails halfway", async () => {
    const mac = await machine();
    await mac.oldVersion();
    await sh(join(mac.bin, "mv"), `case "$1" in */new) exit 1 ;; esac; exec /bin/mv "$@"`);
    assert.notEqual((await mac.install()).code, 0);
    await mac.assertOldVersionKept();
  });

  test("updates a Claude Code that lacks an option of the app, and refuses one that stays old", async () => {
    const mac = await machine();
    await writeFile(join(mac.root, "claude-version"), "2.1.168");
    await writeFile(join(mac.root, "no-update"), "");
    const refused = await mac.install();
    assert.notEqual(refused.code, 0);
    assert.match(refused.output, /Claude Code 2\.1\.169 이상이 필요합니다/);
    assert.ok(!existsSync(mac.target));

    await rm(join(mac.root, "no-update"));
    const { code, output } = await mac.install();
    assert.equal(code, 0, output);
    assert.deepEqual(await mac.calls(), ["claude update", "claude update", `open ${mac.app}`]);
  });

  test("installs nothing on a Mac without ready-made packages, unless the tools are there", async () => {
    for (const [name, stub] of [["sw_vers", "echo 14.8.1"], ["sysctl", "exit 1"]]) {
      const old = await machine(["poppler"]);
      await sh(join(old.bin, name), stub);
      const { code, output } = await old.install();
      assert.notEqual(code, 0);
      assert.match(output, /Node\.js 24\.2 이상과 Poppler를 직접 설치/);
      assert.deepEqual(await old.calls(), []);

      const ready = await machine();
      await sh(join(ready.bin, name), stub);
      const installed = await ready.install();
      assert.equal(installed.code, 0, installed.output);
    }
  });

  test("checks the login that the app will have, not the one of the terminal", async () => {
    const mac = await machine();
    const { code, output } = await mac.install({ CLAUDE_CONFIG_DIR: "/elsewhere", ANTHROPIC_API_KEY: "key" });
    assert.equal(code, 0, output);
    const log = await readFile(mac.env.LOG, "utf8");
    assert.match(log, /claude auth status\nclaude-account default\nclaude-key none\n/);
  });

  test("an empty CLAUDE_DIR goes back to the default account, also when the kept one is gone", async () => {
    const mac = await machine();
    const account = join(mac.root, "work-account");
    await mkdir(account);
    assert.equal((await mac.install({ CLAUDE_DIR: account })).code, 0);
    await rm(account, { recursive: true });
    const gone = await mac.install();
    assert.notEqual(gone.code, 0);
    assert.match(gone.output, /export CLAUDE_DIR=/);
    const { code, output } = await mac.install({ CLAUDE_DIR: "" });
    assert.equal(code, 0, output);
    assert.ok(!existsSync(join(mac.app, "Contents/Resources/claude-dir")));
  });

  test("mac/install.sh refuses an old node", async () => {
    const mac = await machine(["node"]);
    await sh(join(mac.bin, "node"), `[ "$1" = -e ] && exec '${process.execPath}' -e "process.exit(1)"`);
    const { code, output } = await mac.run(join(repo, "mac/install.sh"), []);
    assert.notEqual(code, 0);
    assert.match(output, /Node\.js 24\.2 이상이 필요합니다/);
    assert.ok(!existsSync(mac.app));
  });
});
