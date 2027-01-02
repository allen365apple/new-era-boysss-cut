#!/bin/bash
# 最後更新：2027-01-02 21:24（台北時間）
# 誰幫忙的：Claude Code（Claude Opus 5.6）
# 修改摘要：上架工作台換成 cut-2 那一包
#
# 用法（貼進「終端機」按 Enter）：
#   curl -fsSL https://github.com/allen365apple/new-era-boysss-cut/releases/latest/download/install.sh | bash
#
# 它做的事：下載最新一版 → 核對檔案完整 → 放進「應用程式」→ 裝上架工作台（發布檔裡有才裝）→ 打開。
# 全部好了才打開：瀏覽器一跳出來，很多人就會把終端機關掉。從剪輯台裡按更新的反過來，先打開，不讓人等。
# 上架工作台裝不起來不影響剪輯台：按「上架」會用剪輯台內建的。
# 舊的那一份會先搬到暫存資料夾（系統會自己清掉），換到一半失敗會搬回來。
# 不需要管理員密碼，也不會動到其他程式。
#
# 從剪輯台裡按「更新」時，它會用 AICUT_APP_PATH 告訴這裡「正在跑的那一份在哪」、
# 用 AICUT_APP_PID 告訴這裡「要關的是哪一個程序」，換的就是那一份。
# 測試用的變數：AICUT_BASE（下載來源）、AICUT_INSTALL_DIR（裝到哪）、AICUT_NO_OPEN（裝完不打開）、
# AICUT_STUDIO_PORT（上架工作台的埠）。
set -euo pipefail

# 核對過、可以公開的那一包上架工作台（scripts/add-studio.sh 也讀這一行）。換新的一包要先看過檔案清單和敏感掃描，再改這裡。
STUDIO_SHA256=a993845d7edd2695745d52049a55689d76d0965272af5dd0f8760ceb23742462

main() {
  local repo="${AICUT_REPO:-allen365apple/new-era-boysss-cut}"
  local base="${AICUT_BASE:-https://github.com/$repo/releases/latest/download}"
  local name="${AICUT_APP_NAME:-直男戰士剪輯台}"
  local asset tmp want got dir app pid comm exe

  say() { printf '%s\n' "$*"; }
  # 第一句是哪裡出問題，第二句是怎麼辦
  fail() { printf '\n✗ 安裝沒有完成：%s\n  怎麼辦：%s\n' "$1" "${2:-再貼一次同一行指令試試。還是不行，把這個視窗截圖傳給給你指令的人。}" >&2; exit 1; }
  local net="確認網路有通（能打開網頁），再貼一次同一行指令。"

  [ "$(uname -s)" = Darwin ] || fail "這一行只給 Mac 用" "Windows 請用另一行，在 https://new-era-boysss.pages.dev/studio/"
  # 在 Rosetta 底下的終端機 uname 會說自己是 Intel，所以直接問晶片
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then asset="cut-macos-arm64.tar.gz"; else asset="cut-macos-x86_64.tar.gz"; fi

  tmp="$(mktemp -d)"
  say ""
  say "開始安裝「${name}」。不用輸入密碼，這個視窗先不要關。"
  say ""
  say "1. 下載（約 35 MB）…"
  # 人在看的時候給進度條；從剪輯台裡按更新時不用
  local bar="-sS"
  [ ! -t 2 ] || bar="-#"
  curl -fL --retry 3 "$bar" -o "$tmp/$asset" "$base/$asset" || fail "下載不下來" "$net"
  curl -fL --retry 3 -sS -o "$tmp/SHA256SUMS" "$base/SHA256SUMS" || fail "下載不下來" "$net"
  want="$(awk -v f="$asset" '$2==f{print $1}' "$tmp/SHA256SUMS")"
  got="$(shasum -a 256 "$tmp/$asset" | awk '{print $1}')"
  [ -n "$want" ] && [ "$want" = "$got" ] || fail "下載的檔案不完整" "$net"

  say "2. 放進「應用程式」…"
  mkdir "$tmp/new"
  tar -xzf "$tmp/$asset" -C "$tmp/new" || fail "解不開下載的檔案"
  [ -x "$tmp/new/Cut.app/Contents/MacOS/ai-podcast-cut" ] || fail "下載的檔案內容不對"
  # 用 curl 抓的本來就不會被標成「從網路下載」；保險再清一次，免得被系統擋下來
  xattr -dr com.apple.quarantine "$tmp/new/Cut.app" 2>/dev/null || true

  if [ -n "${AICUT_APP_PATH:-}" ]; then
    case "$AICUT_APP_PATH" in /*.app) ;; *) fail "不認得要更新的位置" ;; esac
    app="$AICUT_APP_PATH"
    dir="$(dirname "$app")"
  else
    dir="${AICUT_INSTALL_DIR:-}"
    if [ -z "$dir" ]; then
      # 不是管理員的帳號寫不進 /Applications，改放自己的「應用程式」
      if [ -w /Applications ]; then dir="/Applications"; else dir="$HOME/Applications"; fi
    fi
    app="$dir/$name.app"
  fi
  mkdir -p "$dir"

  if [ -d "$app" ]; then
    # 只關這一份自己的主程式，不碰別的。
    # ps 要指定語系：沒有語系設定時（從程式裡跑就是這樣）它會把中文路徑印成別的樣子，比對不到。
    exe="$app/Contents/MacOS/ai-podcast-cut"
    running() { LC_ALL=en_US.UTF-8 ps -axo pid=,comm= | while read -r pid comm; do [ "$comm" != "$exe" ] || echo "$pid"; done; }
    for pid in ${AICUT_APP_PID:-} $(running); do kill "$pid" 2>/dev/null || true; done
    for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
      if [ -z "$(running)" ] && ! { [ -n "${AICUT_APP_PID:-}" ] && kill -0 "$AICUT_APP_PID" 2>/dev/null; }; then break; fi
      sleep 0.5
    done
    # 還沒動到任何東西：關不掉就停在這裡，原本那一份照舊能用
    if [ -n "$(running)" ] || { [ -n "${AICUT_APP_PID:-}" ] && kill -0 "$AICUT_APP_PID" 2>/dev/null; }; then
      fail "關不掉正在用的剪輯台" "把電腦重新開機，再貼一次同一行指令。原本的剪輯台還在，沒有被動到。"
    fi
    mv "$app" "$tmp/old.app" || fail "換不掉原本的剪輯台" "把電腦重新開機，再貼一次同一行指令。原本的剪輯台還在，沒有被動到。"
  fi
  if ! mv "$tmp/new/Cut.app" "$app"; then
    [ ! -d "$tmp/old.app" ] || mv "$tmp/old.app" "$app"
    fail "放不進「${dir}」" "看看硬碟是不是滿了，清出 1 GB 以上再貼一次同一行指令。"
  fi

  if [ -n "${AICUT_UPDATE:-}" ] && [ -z "${AICUT_NO_OPEN:-}" ]; then
    # 從程式裡按的更新：原本那一頁會自己接回來，不用再開一個分頁
    open --env AICUT_UPDATE=1 "$app"
  fi

  studio "$tmp" "$base"

  # 變數後面緊接中文時要加大括號：macOS 內建的 bash 3.2 會把中文字當成變數名的一部分
  if [ -n "${AICUT_NO_OPEN:-}" ]; then
    say "裝好了：${app}"
  elif [ -z "${AICUT_UPDATE:-}" ]; then
    say "打開剪輯台…"
    open "$app"
    say ""
    say "✓ 裝好了！接下來："
    say "  1. 看瀏覽器，剪輯台已經自己打開了。沒看到的話，在瀏覽器網址列輸入 localhost:5480"
    say "  2. 畫面上會有新手教學，跟著做就好。"
    say "  3. 如果跳出「想要取用檔案夾」，按「允許」，不然讀不到你的錄音。"
    say "  下次要用：到「應用程式」點「${name}」。"
    say ""
    say "這個視窗可以關掉了。"
  fi
}

# 上架工作台：只有發布檔裡有 studio.tar.gz 才裝。哪一步失敗都只說一聲，不影響已經裝好的剪輯台。
# 它是 Python 寫的；這裡用 uv 帶一份專用的 Python，放在自己的資料夾，不動電腦上原本的。
studio() {
  local tmp="$1" base="$2" want got tools uv
  local support="$HOME/Library/Application Support"
  want="$(awk '$2=="studio.tar.gz"{print $1}' "$tmp/SHA256SUMS")"
  [ -n "$want" ] || return 0
  printf '%s\n' "3. 裝「上架工作台」（寫標題、簡介用的），第一次要 2–5 分鐘，看網路快慢。裝好會自己打開，視窗先不要關…"
  if (
    # 在 if 的條件裡 set -e 沒有作用，每一步都要自己寫失敗就停
    curl -fL --retry 3 -sS -o "$tmp/studio.tar.gz" "$base/studio.tar.gz" || exit 1
    got="$(shasum -a 256 "$tmp/studio.tar.gz" | awk '{print $1}')"
    [ "$want" = "$got" ] || { echo "下載的檔案不完整"; exit 1; }
    [ "$got" = "$STUDIO_SHA256" ] || { echo "不是核對過的那一包"; exit 1; }
    tar -xzf "$tmp/studio.tar.gz" -C "$tmp" && cd "$tmp/studio" || exit 1
    tools="$support/episode-studio-tools"
    uv="$tools/bin/uv"
    if [ ! -x "$uv" ]; then
      curl -fsSL -o "$tmp/uv.sh" https://astral.sh/uv/install.sh || exit 1
      UV_UNMANAGED_INSTALL="$tools/bin" sh "$tmp/uv.sh" || exit 1
    fi
    export UV_PYTHON_INSTALL_DIR="$tools/python" UV_CACHE_DIR="$tools/cache" UV_PYTHON_PREFERENCE=only-managed
    STUDIO_UV="$uv" "$uv" --no-config run --no-project --python 3.12 python local/install.py --to "$support/episode-studio" --port "${AICUT_STUDIO_PORT:-5580}" || exit 1
  ) > "$tmp/studio.log" 2>&1 < /dev/null; then
    printf '%s\n' "   上架工作台裝好了。"
  else
    printf '%s\n' "   上架工作台這次沒裝好，不影響剪接：按「上架」會先用剪輯台內建的。之後更新剪輯台時會再試一次。"
    tail -n 3 "$tmp/studio.log" 2>/dev/null | sed 's/^/  /' || true
  fi
}

main "$@"
