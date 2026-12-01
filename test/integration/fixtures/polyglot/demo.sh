#!/bin/bash
P=${DEMO_PAUSE:-1}
for c in curl jq tar unzip xxd linux windows darwin; do command -v "$c" >/dev/null || { echo "demo.sh needs $c: install it from Install / Update → Optional packages" >&2; exit 1; }; done
mkfifo /tmp/.demo-tick 2>/dev/null; exec 3<>/tmp/.demo-tick
K=qwertyuiopasdfghjklzxcvbnm
tick() { read -t "$1" -u 3; }
ms() { local v; printf -v v '%d.%03d' $(($1 / 1000)) $(($1 % 1000)); tick "$v"; }
slip() { local r="${K%%"$1"*}" w; w="${K:$((${#r} + 1)):1}"; printf '%s' "${w:-a}"; ms $((120 + RANDOM % 180)); printf '\b'; ms $((60 + RANDOM % 80)); }
typed() { local s="$1" d="$2" n="$3" t="$4" i c; for ((i = 0; i < ${#s}; i += n)); do c="${s:i:n}"; if ((t)) && [[ $c == [a-z] ]] && ((RANDOM % t == 0)); then slip "$c"; fi; printf '%s' "$c"; ms $((d + RANDOM % (d + 1))); if [[ $c == [\ ,.?] ]] && ((n == 1 && RANDOM % 4 == 0)); then ms $((80 + RANDOM % 220)); fi; done; }
say() { printf '\033[36m# '; typed "$*" 32 1 40; printf '\033[0m\n'; tick "$P"; }
run() { printf '\033[1;33m$\033[0m \033[1m'; if ((${#1} > 110)); then typed "$1" 3 5 0; else typed "$1" 16 1 55; fi; printf '\033[0m\n'; tick 0.4; eval "$1"; tick "$P"; }
clear
tick 1.5
run 'echo hi'
run 'whoami'
run 'uptime'
say "It even has curl. And jq."
run 'curl -s https://registry.npmjs.org/unkernel | jq -r '\''.name + " " + .["dist-tags"].latest'\'''
say "Let's use them to get some fresh squeezed curl binaries."
run 'rm -rf /home/show && mkdir -p /home/show && cd /home/show'
run 'curl -sSLO https://github.com/stunnel/static-curl/releases/download/8.23.0-1/curl-linux-aarch64-musl-8.23.0-1.tar.xz'
run 'curl -sSLO https://github.com/stunnel/static-curl/releases/download/8.23.0-1/curl-macos-arm64-8.23.0-1.tar.xz'
say "And one for Windows. curl.se has retired it, but the Internet Archive kept a copy."
run 'curl -sSL -o curl-8.15.0_5-win32-mingw.zip https://web.archive.org/web/20260104161912id_/https://curl.se/windows/dl-8.15.0_5/curl-8.15.0_5-win32-mingw.zip'
run 'tar -xof curl-linux-aarch64-musl-8.23.0-1.tar.xz curl && mv curl curl-linux'
run 'tar -xof curl-macos-arm64-8.23.0-1.tar.xz curl && mv curl curl-macos'
run 'unzip -jq curl-8.15.0_5-win32-mingw.zip '\''*/bin/curl.exe'\'''
run 'ls -l curl-*'
say "Always double-check your supply chain."
run 'sha256sum curl-linux-aarch64-musl-8.23.0-1.tar.xz curl-macos-arm64-8.23.0-1.tar.xz curl-8.15.0_5-win32-mingw.zip'
say "And compare with what the publishers say:"
run 'curl -s https://github.com/stunnel/static-curl/releases/expanded_assets/8.23.0-1 | grep -oE '\''sha256:[0-9a-f]{64}" aria-label="Copy to clipboard digest for curl-(linux-aarch64-musl|macos-arm64)-8[^"]*'\'' | sed '\''s/" aria-label="Copy to clipboard digest for /  /'\'''
run 'curl -s https://web.archive.org/web/20250827065116id_/https://curl.se/windows/ | grep -o '\''curl-8.15.0_5-win32-mingw.zip.txt">sha256</a>: [0-9a-f]*'\'''
run 'rm curl-linux-aarch64-musl-8.23.0-1.tar.xz curl-macos-arm64-8.23.0-1.tar.xz curl-8.15.0_5-win32-mingw.zip'
say "All three match. So, which one is right for this machine?"
run 'xxd -l 16 curl-linux'
run 'xxd -l 16 curl.exe'
run 'xxd -l 16 curl-macos'
say "Linux, Windows, macOS. By the way, what operating system is this?"
run 'uname -a'
say "Linux, but on wasm32? And what about the curl we used earlier?"
run 'curl --version | head -1'
say "Built with Emscripten. Looks like none of them is right..."
tick 1
say "Unless... we make them dance."
run './curl-linux -sS -w '\''%{stderr}  [Linux   curl] %{http_code}, %{size_download} bytes\n'\'' http://registry.npmjs.org/unkernel \
  | jq -r '\''"url = \"http://registry.npmjs.org/unkernel/" + .["dist-tags"].latest + "\""'\'' | tee /dev/stderr \
  | ./curl.exe -sS -K - -w '\''%{stderr}  [Windows curl] %{http_code}, %{size_download} bytes\n'\'' \
  | jq -r '\''"url = \"" + (.dist.tarball | sub("^https:"; "http:")) + "\""'\'' | tee /dev/stderr \
  | ./curl-macos -sS -K - -o /dev/null -w '\''%{stderr}  [macOS   curl] %{http_code}, %{size_download} bytes\n%{stdout}%{http_code} %{size_download} bytes\n'\'''
say "Wait, what?"
run './curl-linux --version | head -1'
run './curl.exe --version | head -1'
run './curl-macos --version | head -1'
say "A Linux curl, a Windows curl and a macOS curl, in one pipe."
say "Once again. This time, with a stopwatch."
run 'time ( ./curl-linux -sS -w '\''%{stderr}  [Linux   curl] %{http_code}, %{size_download} bytes\n'\'' http://registry.npmjs.org/unkernel \
  | jq -r '\''"url = \"http://registry.npmjs.org/unkernel/" + .["dist-tags"].latest + "\""'\'' | tee /dev/stderr \
  | ./curl.exe -sS -K - -w '\''%{stderr}  [Windows curl] %{http_code}, %{size_download} bytes\n'\'' \
  | jq -r '\''"url = \"" + (.dist.tarball | sub("^https:"; "http:")) + "\""'\'' | tee /dev/stderr \
  | ./curl-macos -sS -K - -o /dev/null -w '\''%{stderr}  [macOS   curl] %{http_code}, %{size_download} bytes\n%{stdout}%{http_code} %{size_download} bytes\n'\'' )'
say "Here's how it works."
say "Before a program starts, its first bytes decide where it runs."
say "7f 45 4c 46: Linux. A real Linux kernel, compiled to WebAssembly."
say "4d 5a: Windows. Wine, on an emulated PC, compiled to WebAssembly."
say "cf fa ed fe: macOS. Apple's XNU kernel, compiled to WebAssembly."
say "Each one gets the network, and the shell pipes them together."
tick 3
