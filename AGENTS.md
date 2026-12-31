# Spend little Claude usage on tests

The app sends its requests through Claude Code on the subscription of the person you work for, called the owner here. They need that usage for their own work and study, so every test that prepares a paper, starts a diagnosis (이해도 진단), or searches for where to study (학습할 곳 찾기) takes some of it away. One replay of real notes used up a 5-hour limit, and the app stopped working until the reset.

1. **Test without Claude first.** `npm test` and `npm run check` use no usage, because the tests put a fake `claude` first on `PATH`. For screens, run the app on a copy of the prepared data with Claude blocked, as shown below.
2. **Send a real request only when nothing else can show the result**, such as after a change to a prompt. Send as few as possible, usually one or two. Reuse a saved answer for screenshots and repeated checks.
3. **Do not prepare a whole paper.** That takes dozens of requests. To test the preparation, take a paper in the copy that is fully prepared, delete one file from its `papers/<id>/passages`, and select 준비 재개. Only that passage is requested again, in one to four requests.
4. **Use Sonnet at low effort for real requests.** Use medium effort when low is too weak to judge the change. Use Opus only when the quality of the Opus answers is what you test, and ask the owner first with the number of requests.
5. **Report the usage.** At the end, tell the owner how many real requests you sent, and with which model and effort.

These rules also cover replays, comparisons, and agents that grade answers.

## Run the app for a test

In a new worktree, run `npm ci` first. This starts the app on a copy of the study data, with a `claude` that always fails. No button can use Claude, and test answers stay out of the owner's data.

```sh
t=$(mktemp -d)
echo "test folder: $t"
cp -R ~/Library/Application\ Support/paper-study "$t/data"
mkdir "$t/bin"
printf '#!/bin/sh\nexit 1\n' > "$t/bin/claude"
chmod +x "$t/bin/claude"
PATH="$t/bin:$PATH" PAPER_STUDY_PORT=4818 PAPER_STUDY_DATA="$t/data" npm start
```

If the port is in use, choose another one. Do not test on a server that you did not start.

When you need a real request, let this server use Sonnet. Set `t` to the test folder in another shell and run this. No restart is needed.

```sh
printf '#!/bin/sh\necho >> "%s/requests"\nexec "%s" "$@" --model sonnet --effort low\n' "$t" "$(command -v claude)" > "$t/bin/claude"
```

`wc -l < "$t/requests"` counts the requests. One click can send several, because the app retries unusable answers. When you finish, stop the server and delete the test folder.

Do not change `MODEL` or `EFFORT` in `src/claude.ts` for a test. The owner's app uses those values.

# Keep the app free of one person's details

Anyone can install this app. What depends on the reader, such as their field, what they know, and their paper folder, belongs in `settings.json` of the data folder, which `src/settings.ts` owns. Do not write it into prompts, defaults, or examples.

# Do not open windows during a test

**폴더 선택** opens a macOS window through `osascript`. Put a fake `osascript` first on `PATH`, as `test/` does.
