#!/bin/sh
# Builds "논문 학습.app", a launcher for src/launch.ts. APP_DIR overrides the
# target folder. Run it again after moving this repository or changing Node.
# A running server is stopped first, so that the next start uses this code.
# CLAUDE_DIR picks the Claude account: the config folder of a Claude Code login.
# The app keeps the choice for later runs; an empty value removes it.
set -eu

repo=$(cd "$(dirname "$0")/.." && pwd)
app="${APP_DIR:-$HOME/Applications}/논문 학습.app"

# Quotes a value for the launcher script.
quote() { printf "'%s'" "$(printf %s "$1" | sed "s/'/'\\\\''/g")"; }

# A Dock launch has no nvm or Homebrew PATH, so record where the tools are now.
dirs=""
for tool in node claude pdftotext pdftoppm; do
  found=$(command -v "$tool") || { echo "$tool 명령을 찾을 수 없습니다. 설치한 후 앱을 다시 설치하세요." >&2; exit 1; }
  dirs="$dirs${dirs:+:}$(dirname "$found")"
done
node=$(command -v node)
"$node" -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 24 || (major === 24 && minor >= 2) ? 0 : 1)' ||
  { echo "Node.js 24.2 이상이 필요합니다. Node.js를 업데이트한 후 앱을 다시 설치하세요." >&2; exit 1; }
if [ -n "${CLAUDE_DIR:-}" ]; then
  [ -d "$CLAUDE_DIR" ] || { echo "Claude 설정 폴더를 찾을 수 없습니다. ($CLAUDE_DIR)" >&2; exit 1; }
  # Claude Code finds a login by the exact text of its folder path.
  CLAUDE_DIR=$(cd "$CLAUDE_DIR" && pwd)
fi
"$repo/mac/stop.sh"

mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
# icon.icns is icon.svg rendered at each size with rsvg-convert and packed with iconutil.
cp "$repo/mac/icon.icns" "$app/Contents/Resources/icon.icns"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>논문 학습</string>
  <key>CFBundleIdentifier</key><string>local.paper-study</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>launcher</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><true/>
  <!-- The executable is a script, so macOS cannot tell its architecture and would offer to install Rosetta. -->
  <key>LSRequiresNativeExecution</key><true/>
  <key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>
</dict>
</plist>
PLIST

cat > "$app/Contents/MacOS/launcher" <<LAUNCHER
#!/bin/sh
PATH=$(quote "$dirs"):"\$PATH"
export PATH
claude_dir="\${0%/*}/../Resources/claude-dir"
if [ -f "\$claude_dir" ]; then
  CLAUDE_CONFIG_DIR=\$(cat "\$claude_dir")
  export CLAUDE_CONFIG_DIR
fi
node=$(quote "$node")
alert() { osascript -e 'on run {reason}' -e 'display alert "논문 학습" message reason' -e 'end run' "\$1"; exit 1; }
[ -x "\$node" ] || alert "Node.js를 찾을 수 없습니다. 앱을 다시 설치하세요."
reason=\$("\$node" $(quote "$repo/src/launch.ts") "\$@") || alert "\${reason:-앱을 실행하지 못했습니다. 앱을 다시 설치하세요.}"
LAUNCHER
chmod +x "$app/Contents/MacOS/launcher"

if [ -n "${CLAUDE_DIR:-}" ]; then
  printf '%s\n' "$CLAUDE_DIR" > "$app/Contents/Resources/claude-dir"
elif [ -n "${CLAUDE_DIR+set}" ]; then
  rm -f "$app/Contents/Resources/claude-dir"
fi

# Without this, macOS keeps the icon of the previous install.
touch "$app"

echo "설치를 완료했습니다. ($app)"
