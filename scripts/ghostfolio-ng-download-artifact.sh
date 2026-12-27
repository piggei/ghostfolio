#!/usr/bin/env bash
set -euo pipefail

id="$1"
digest="$2"
file="$3"
[[ "$id" =~ ^[1-9][0-9]*$ && "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]
gh api "repos/piggei/ghostfolio/actions/artifacts/$id/zip" > "$file"
printf '%s  %s\n' "${digest#sha256:}" "$file" | sha256sum --strict --check >&2
