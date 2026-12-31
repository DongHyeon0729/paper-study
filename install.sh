#!/bin/bash
# Installs or updates paper-study for the current user:
#   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/DongHyeon0729/paper-study/main/install.sh)"
# The code goes to ~/.paper-study and the app to ~/Applications (APP_DIR).
# CLAUDE_DIR picks the Claude account, as in mac/install.sh.
# PAPER_STUDY_SOURCE and PAPER_STUDY_BREW_PREFIXES replace the download address
# and the places to look for Homebrew, for tests.
set -euo pipefail

source_url=${PAPER_STUDY_SOURCE:-https://github.com/DongHyeon0729/paper-study/archive/refs/heads/main.tar.gz}
brew_prefixes=${PAPER_STUDY_BREW_PREFIXES-/opt/homebrew /usr/local}
target="$HOME/.paper-study"
app="${APP_DIR:-$HOME/Applications}/논문 학습.app"
tmp=""
completed=""

fail() { echo "$1" >&2; exit 1; }
has() { command -v "$1" >/dev/null 2>&1; }

finish() {
  if [ -n "$tmp" ]; then
    # An interrupt between the two moves of the swap leaves no target.
    [ -e "$target" ] || [ ! -d "$tmp/old" ] || mv "$tmp/old" "$target"
    rm -rf "$tmp"
  fi
  [ -n "$completed" ] || echo "설치를 완료하지 못했습니다. 위의 오류를 해결한 후 같은 명령을 다시 실행하세요." >&2
}

# Whether version $2 is $1 or later.
at_least() { [ "$(printf '%s\n' "$1" "$2" | sort -V | head -n 1)" = "$1" ]; }

node_ok() {
  local version
  version=$(node -v 2>/dev/null) && at_least 24.2 "${version#v}"
}

# Xpdf has tools of the same names that lack options the app needs.
poppler_ok() { has pdftoppm && [[ $(pdftotext -v 2>&1) == *poppler* ]]; }

# The first version with --safe-mode, which src/claude.ts passes.
claude_ok() {
  local version
  version=$(claude --version 2>/dev/null) && at_least 2.1.169 "${version%% *}"
}

# Homebrew has ready-made packages of Node and Poppler only for these Macs. Others would build them for hours.
packages_fit() {
  [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] && at_least 15 "$(sw_vers -productVersion)"
}

# Homebrew is often installed but missing from PATH.
load_brew() {
  local prefix
  if ! has brew; then
    for prefix in $brew_prefixes; do
      if [ -x "$prefix/bin/brew" ]; then PATH="$PATH:$prefix/bin"; break; fi
    done
  fi
  has brew || return 1
  PATH="$PATH:$(brew --prefix)/bin"
}

install_tools() {
  if node_ok && poppler_ok; then return; fi
  packages_fit || fail "이 Mac에서는 필요한 프로그램을 자동으로 설치할 수 없습니다. (Apple 칩과 macOS 15 이상 필요) Node.js 24.2 이상과 Poppler를 직접 설치한 후 같은 명령을 다시 실행하세요."
  if ! load_brew; then
    echo "Homebrew를 설치합니다. 관리자 계정이 필요합니다. Mac 암호를 물으면 입력하고 Enter를 누르세요. 입력한 암호는 화면에 표시되지 않습니다."
    echo "계속할지 물으면 Enter를 한 번 더 누르세요."
    local installer
    installer=$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)
    /bin/bash -c "$installer"
    load_brew || fail "Homebrew를 찾을 수 없습니다."
  fi
  if ! node_ok; then
    # An older node earlier on PATH must not win.
    PATH="$(brew --prefix)/bin:$PATH"
    if ! node_ok; then
      echo "Node.js를 설치합니다."
      brew install node
      hash -r
      node_ok || fail "Node.js 24.2 이상을 설치하지 못했습니다."
    fi
  fi
  if ! poppler_ok; then
    echo "Poppler를 설치합니다."
    brew install poppler
    hash -r
    poppler_ok || fail "Poppler를 설치하지 못했습니다. Xpdf가 설치되어 있으면 삭제한 후 같은 명령을 다시 실행하세요."
  fi
}

install_claude() {
  if ! has claude && [ -x "$HOME/.local/bin/claude" ]; then PATH="$HOME/.local/bin:$PATH"; fi
  if ! has claude; then
    echo "Claude Code를 설치합니다."
    curl -fsSL https://claude.ai/install.sh | bash
    PATH="$HOME/.local/bin:$PATH"
    has claude || fail "Claude Code를 설치하지 못했습니다."
  fi
  if ! claude_ok; then
    echo "Claude Code를 업데이트합니다."
    claude update || true
    hash -r
    claude_ok || fail "Claude Code 2.1.169 이상이 필요합니다. Claude Code를 업데이트한 후 같은 명령을 다시 실행하세요. Homebrew로 설치했다면 brew upgrade claude-code를 실행합니다."
  fi
}

# Selects the account that the app will use: CLAUDE_DIR, else the one an earlier install kept.
use_account() {
  local account
  account=${CLAUDE_DIR-$(cat "$app/Contents/Resources/claude-dir" 2>/dev/null || true)}
  # The app starts from the Dock, which does not have the terminal's variables. Another login there would hide
  # that this one is missing.
  unset CLAUDE_CONFIG_DIR ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_OAUTH_TOKEN \
    CLAUDE_CODE_USE_BEDROCK CLAUDE_CODE_USE_VERTEX CLAUDE_CODE_USE_FOUNDRY
  if [ -n "$account" ]; then
    [ -d "$account" ] || fail "Claude 설정 폴더를 찾을 수 없습니다. ($account) 이 Mac의 기본 Claude 계정을 사용하려면 export CLAUDE_DIR= 을 실행한 후 같은 명령을 다시 실행하세요."
    CLAUDE_CONFIG_DIR=$(cd "$account" && pwd)
    export CLAUDE_CONFIG_DIR
  fi
}

install_source() {
  tmp=$(mktemp -d "$HOME/.paper-study-download.XXXXXX")
  echo "최신 버전을 내려받습니다."
  curl -fsSL "$source_url" -o "$tmp/source.tar.gz" || fail "최신 버전을 내려받지 못했습니다. 인터넷 연결을 확인하세요."
  mkdir "$tmp/new"
  tar -xzf "$tmp/source.tar.gz" -C "$tmp/new" --strip-components=1
  echo "앱에 필요한 파일을 설치합니다."
  (cd "$tmp/new" && npm ci --omit=dev --no-audit --no-fund --no-update-notifier --loglevel=error >/dev/null)
  "$tmp/new/mac/stop.sh"
  if [ -e "$target" ]; then mv "$target" "$tmp/old"; fi
  mv "$tmp/new" "$target"
}

main() {
  trap finish EXIT
  [ "$(uname -s)" = Darwin ] || fail "논문 학습은 Mac에서만 설치할 수 있습니다."
  echo "필요한 프로그램을 확인합니다."
  install_tools
  install_claude
  use_account
  install_source
  "$target/mac/install.sh"
  # Includes what a run that was killed left behind.
  rm -rf "$HOME"/.paper-study-download.*
  completed=yes
  # The reader signs in to Claude Code themself. Anthropic does not let other programs offer that login.
  if claude auth status >/dev/null 2>&1; then
    echo "앱을 엽니다."
    open "$app"
  else
    echo
    echo "Claude Code에 로그인해야 합니다. 다음 명령을 실행하고 Claude를 구독 중인 계정으로 로그인하세요."
    echo
    echo "  $(cd "$target" && node --no-warnings -e 'import("./src/claude.ts").then(({ LOGIN_COMMAND }) => console.log(LOGIN_COMMAND))')"
    echo
    echo "로그인한 후 Command + Space를 누르고 '논문 학습'을 입력해 앱을 실행하세요."
  fi
}

main
