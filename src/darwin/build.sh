#!/bin/sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../seed/darwin-guest"
mkdir -p "$out"
flags="-arch arm64 -mmacosx-version-min=11.0 -Os -Wall -Wextra -Wno-unused-parameter"
clang $flags -o "$out/slicc-darwin-agent" "$here/agent.c"
clang $flags -dynamiclib -install_name /System/Library/Frameworks/GSS.framework/Versions/A/GSS \
  -current_version 1.0 -compatibility_version 1.0 -o "$out/GSS" "$here/gss.c"
strip -x "$out/slicc-darwin-agent" "$out/GSS"
codesign -f -s - "$out/slicc-darwin-agent" "$out/GSS" 2>/dev/null
shasum -a 256 "$out/slicc-darwin-agent" "$out/GSS"
