#!/bin/bash
set -euo pipefail
control=$(cd "$(dirname "$0")" && pwd -P)
p() { head -n 1 "$WB/params/$1"; }
stage() { printf '%s\n' "$1" > "$WB/stage"; echo "stage: $1"; }
BENCH=$(mktemp -d "$RUNNER_TEMP/bench.XXXXXXXX")
export BENCH
mkdir -p "$BENCH"/home "$BENCH"/config "$BENCH"/cache "$BENCH"/data "$BENCH"/state "$BENCH"/npm "$BENCH"/tmp "$BENCH"/bin \
  "$BENCH"/uv/cache "$BENCH"/uv/tools "$BENCH"/uv/bin "$BENCH"/uv/python "$BENCH"/pnpm "$BENCH"/corepack "$WB/out"
: > "$BENCH/npmrc"
stage wrapper
curl -fsSL --proto '=https' --tlsv1.2 --retry 3 --max-time 60 -o "$BENCH/bin/git" "$(p wrapper_url)"
node "$control/hook.mjs" wrapper "$BENCH/bin/git"
chmod 0555 "$BENCH/bin/git"
node_dir=$(dirname "$(command -v node)")
uv_dir=$(dirname "$(command -v uv)")
run() {
  env -i \
    HOME="$BENCH/home" PATH="$BENCH/bin:$node_dir:$uv_dir:/usr/bin:/bin" TMPDIR="$BENCH/tmp" LANG=C.UTF-8 TERM=dumb \
    XDG_CONFIG_HOME="$BENCH/config" XDG_CACHE_HOME="$BENCH/cache" XDG_DATA_HOME="$BENCH/data" XDG_STATE_HOME="$BENCH/state" \
    npm_config_cache="$BENCH/npm" npm_config_userconfig="$BENCH/npmrc" npm_config_globalconfig="$BENCH/npmrc" npm_config_update_notifier=false \
    UV_CACHE_DIR="$BENCH/uv/cache" UV_TOOL_DIR="$BENCH/uv/tools" UV_TOOL_BIN_DIR="$BENCH/uv/bin" UV_PYTHON_INSTALL_DIR="$BENCH/uv/python" \
    PNPM_HOME="$BENCH/pnpm" COREPACK_HOME="$BENCH/corepack" GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 \
    "$@"
}
parent=$(p parent)
source=$(p source)
pr=$(p pr)
stage clone
run git clone --quiet --no-tags --single-branch --branch main https://github.com/ai-ecoverse/slicc-bios.git "$BENCH/bios"
cd "$BENCH/bios"
run git remote set-url --push origin "file://$BENCH/no-push"
run git fetch --quiet --no-tags origin "$parent" "$source"
test "$(run git rev-parse --verify "$parent^{commit}")" = "$parent"
test "$(run git rev-parse --verify "$source^{commit}")" = "$source"
run git switch --quiet -c "workbench/pr-$pr" "$parent"
test "$(run git rev-parse HEAD)" = "$parent"
test "$(run git rev-parse HEAD:package-lock.json)" = "$(p lock)"
test -z "$(run git config --global --list 2>/dev/null || true)"
run git config --local user.name "$(p human_name)"
run git config --local user.email "$(p human_email)"
stage install
run node --version
run uv --version
run npm ci --ignore-scripts --no-audit --no-fund
run npm run prepare
stage hooks-installed
test "$(run git config --local core.hooksPath)" = .githooks
test "$(run git ls-files -s .githooks/pre-commit | cut -c1-6)" = 100755
test -x .githooks/pre-commit
test -x node_modules/.git-hooks/pre-commit
run node test/integration/browser-free.mjs --why > "$WB/out/why.txt"
run node test/integration/browser-free.mjs --list > "$WB/out/list.txt"
stage staged
while read -r path id; do
  run git checkout "$source" -- "$path"
  test "$(run git rev-parse ":$path")" = "$id"
done < "$WB/params/paths"
test "$(run git diff --cached --name-only)" = "$(cut -d' ' -f1 "$WB/params/paths")"
test -z "$(run git diff --name-only)"
test -z "$(run git ls-files --others --exclude-standard)"
staged_tree=$(run git write-tree)
test "$staged_tree" = "$(p tree)"
node -e 'const fs=require("fs");const [,f,o,t,w,l]=process.argv;const why=fs.readFileSync(w,"utf8").split("\n");const paths=fs.readFileSync(f,"utf8").trim().split("\n").map(x=>x.split(" ")[0]);fs.writeFileSync(o,JSON.stringify({node:process.version,stagedTree:t,why:Object.fromEntries(paths.map(p=>[p,(why.find(x=>x.startsWith(p+": "))||"").slice(p.length+2)])),browserFree:fs.readFileSync(l,"utf8").trim().split("\n").filter(Boolean).length},null,2)+"\n")' \
  "$WB/params/paths" "$WB/bench.json" "$staged_tree" "$WB/out/why.txt" "$WB/out/list.txt"
stage commit
set +e
run env PI_CODING_AGENT=true timeout 20m git commit -s --vibe-level=prompt -F "$WB/message" > "$WB/commit.raw" 2>&1
printf '%s\n' "$?" > "$WB/commit.exit"
set -e
cat "$WB/commit.raw"
stage verify
run env WB="$WB" BENCH="$BENCH" RUNNER_TEMP="$RUNNER_TEMP" node "$control/hook.mjs" verify
stage bundle
run git bundle create --quiet "$BENCH/pr-$pr.bundle" "workbench/pr-$pr" "^$parent"
run git bundle verify --quiet "$BENCH/pr-$pr.bundle"
heads=$(run git bundle list-heads "$BENCH/pr-$pr.bundle")
test "$heads" = "$(run git rev-parse HEAD) refs/heads/workbench/pr-$pr"
cp "$BENCH/pr-$pr.bundle" "$WB/out/"
node -e 'const fs=require("fs"),c=require("crypto");const [,b,o,h,p]=process.argv;const x=fs.readFileSync(b);fs.writeFileSync(o,JSON.stringify({file:require("path").basename(b),size:x.length,sha256:c.createHash("sha256").update(x).digest("hex"),heads:h,prerequisite:p,verified:true},null,2)+"\n")' \
  "$WB/out/pr-$pr.bundle" "$WB/bundle.json" "$heads" "$parent"
stage done
