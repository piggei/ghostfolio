#!/usr/bin/env bash
set -euo pipefail

archive="$1"
reference="$2"

# Docker's inspect ID can identify an index in the containerd image store.
# Hash the config blob in the Docker save archive on either storage backend.
config_path=$(tar --occurrence=1 -xOzf "$archive" manifest.json |
  jq -er --arg ref "$reference" '
    select(length == 1 and .[0].RepoTags == [$ref]) | .[0].Config |
    select(test("^(blobs/sha256/[0-9a-f]{64}|[0-9a-f]{64}\\.json)$"))
  ')
digest=$(tar --occurrence=1 -xOzf "$archive" "$config_path" | sha256sum)
printf 'sha256:%s\n' "${digest%% *}"
