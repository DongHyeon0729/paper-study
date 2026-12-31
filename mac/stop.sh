#!/bin/sh
# Stops the running paper-study server so that an install can replace it.
# Exits 1, and stops nothing, when that would cut off work or cannot be judged.
set -eu

cd "$(dirname "$0")/.."
port=$(node --no-warnings -e 'import("./src/config.ts").then(({ config }) => console.log(config().port))')

# Nothing listens, or another program answers: there is nothing to stop. Code 28 is a timeout.
health=$(curl -fsS --noproxy '*' --max-time 5 "http://127.0.0.1:$port/api/health" 2>/dev/null) || {
  [ $? -eq 28 ] || exit 0
  echo "실행 중인 논문 학습이 응답하지 않습니다. 잠시 후 다시 실행하세요. 계속 응답하지 않으면 Mac을 다시 시작하세요." >&2
  exit 1
}
case $health in *'"app":"paper-study"'*) ;; *) exit 0 ;; esac

case $health in
  *'"busy":false'*) ;;
  *'"busy":true'*)
    echo "논문 학습이 Claude의 답변을 기다리고 있습니다. 작업이 끝난 후 다시 실행하세요." >&2
    exit 1 ;;
  *)
    echo "실행 중인 이전 버전의 논문 학습은 자동으로 종료할 수 없습니다." >&2
    echo "Mac을 다시 시작하거나, 앱 화면을 닫고 30분이 지난 후 다시 실행하세요." >&2
    exit 1 ;;
esac

listener() { /usr/sbin/lsof -nP -t -iTCP@127.0.0.1:"$port" -sTCP:LISTEN; }
failed() { echo "실행 중인 논문 학습을 종료하지 못했습니다. Mac을 다시 시작한 후 다시 실행하세요." >&2; exit 1; }

pid=$(listener) || failed
kill $pid || failed
tries=0
while listener >/dev/null; do
  tries=$((tries + 1))
  [ "$tries" -le 50 ] || failed
  sleep 0.2
done
