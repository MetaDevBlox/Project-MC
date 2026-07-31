#!/usr/bin/env bash
# No git in this project, so review packages are snapshot-based.
#   snap.sh save N   -> copy lib/ and test/ into snap/N-before
#   snap.sh diff N   -> unified diff of snap/N-before vs current, to review-N.diff
set -euo pipefail
root="c:/Users/Joshu/OneDrive/Desktop/Project MC"
sdd="$root/.superpowers/sdd"
agent="$root/LORE-Agent"
case "$1" in
  save) rm -rf "$sdd/snap/$2-before"; mkdir -p "$sdd/snap/$2-before"
        cp -r "$agent/lib" "$agent/test" "$sdd/snap/$2-before/" ;;
  diff) out="$sdd/review-task-$2.diff"
        { echo "=== Task $2 review package (snapshot diff; project has no git) ==="; echo
          diff -ruN "$sdd/snap/$2-before/lib" "$agent/lib" || true
          diff -ruN "$sdd/snap/$2-before/test" "$agent/test" || true
        } > "$out"
        echo "$out" ;;
esac
