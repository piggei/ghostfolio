#!/usr/bin/env bash
set -euo pipefail

mode="$1"
artifacts="$2"
digest_pattern='^sha256:[0-9a-f]{64}$'
[[ "$ARCH" =~ ^(amd64|arm64)$ ]]
[[ "$CANDIDATE_RUN_ID" =~ ^[1-9][0-9]*$ && "$CANDIDATE_ATTEMPT" =~ ^[1-9][0-9]*$ ]]
[[ "$IMAGE" == ghcr.io/piggei/ghostfolio-ng && "$TAG" == "integration-$VERSION-$BUILD_NUMBER" ]]

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
zip="$work/qualified.zip"
archive="$artifacts/ghostfolio-ng-$TAG-linux-$ARCH.tar.gz"
reference="$IMAGE:candidate-$CANDIDATE_RUN_ID-$CANDIDATE_ATTEMPT-$ARCH"

bash scripts/ghostfolio-ng-download-artifact.sh "$ARTIFACT_ID" "$ARTIFACT_DIGEST" "$zip"
[[ "$(unzip -Z1 "$zip" | LC_ALL=C sort)" == $'image.json\nimage.tar.gz' ]]
unzip -p "$zip" image.json > "$work/image.json"
jq -e --arg pattern "$digest_pattern" '
  .arch == env.ARCH and .image == env.IMAGE and .tag == env.TAG and
  .sha == env.GITHUB_SHA and .run == env.CANDIDATE_RUN_ID and
  .attempt == env.CANDIDATE_ATTEMPT and .build == env.BUILD_NUMBER and
  .version == env.VERSION and (.archive | test($pattern)) and (.config | test($pattern))
' "$work/image.json" >/dev/null
mkdir -p "$artifacts"
unzip -p "$zip" image.tar.gz > "$archive"
expected_archive=$(jq -er .archive "$work/image.json")
printf '%s  %s\n' "${expected_archive#sha256:}" "$archive" | sha256sum --strict --check >&2
config=$(jq -er .config "$work/image.json")

inspect_registry() {
  local result
  result=$(docker buildx imagetools inspect "$reference" 2>"$work/registry-error") || return
  awk '$1 == "Digest:" { print $2; count++ } END { if (count != 1) exit 1 }' <<< "$result"
}

if [[ "$mode" == stage ]]; then
  # Import and inspect the qualified image without creating or running a container.
  actual_config=$(bash scripts/ghostfolio-ng-archive-config.sh "$archive" "$IMAGE:$TAG")
  [[ "$actual_config" == "$config" ]]
  docker load --input "$archive" >&2
  docker image inspect "$IMAGE:$TAG" | jq -e '
    length == 1 and (.[0] | .Os == "linux" and
      .Architecture == env.ARCH and
      .Config.Labels["org.opencontainers.image.source"] == "https://github.com/piggei/ghostfolio" and
      .Config.Labels["org.opencontainers.image.revision"] == env.GITHUB_SHA and
      .Config.Labels["org.opencontainers.image.version"] == env.VERSION and
      .Config.Labels["io.ghostfolio.ng.build-number"] == env.BUILD_NUMBER)
  ' >/dev/null

  if ! digest=$(inspect_registry); then
    # Any registry error other than a missing tag must fail closed.
    if [[ "$(cat "$work/registry-error")" != "ERROR: $reference: not found" ]]; then
      cat "$work/registry-error" >&2
      exit 1
    fi
    docker tag "$IMAGE:$TAG" "$reference"
    docker push --platform "linux/$ARCH" "$reference" >&2
    digest=$(inspect_registry)
  fi
elif [[ "$mode" == verify ]]; then
  digest=$(inspect_registry)
else
  exit 2
fi

[[ "$digest" =~ $digest_pattern ]]
docker buildx imagetools inspect --raw "$IMAGE@$digest" |
  jq -e --arg config "$config" '
    .schemaVersion == 2 and
    (.mediaType == "application/vnd.oci.image.manifest.v1+json" or
     .mediaType == "application/vnd.docker.distribution.manifest.v2+json") and
    .config.digest == $config
  ' >/dev/null
printf '%s\n' "$digest"
