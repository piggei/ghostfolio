#!/usr/bin/env bash
set -euo pipefail

if [[ "$#" -ne 4 ]]; then
  echo "Usage: $0 REPOSITORY TAG SHA CANDIDATE_BRANCH" >&2
  exit 2
fi

repository="$1"
tag="$2"
sha="$3"
branch="$4"
tag_pattern='^(integration-[0-9]+\.[0-9]+\.[0-9]+-([1-9][0-9]{0,15}))(\.[0-9]+)?$'
if [[ "$repository" != piggei/ghostfolio || ! "$sha" =~ ^[a-f0-9]{40}$ ||
  ! "$branch" =~ ^integration/ghostfolio-[0-9]+(\.[0-9]+)*-candidate$ ||
  ! "$tag" =~ $tag_pattern ]]; then
  echo "Invalid integration release context" >&2
  exit 2
fi

[[ "$tag" =~ $tag_pattern ]]
base="${BASH_REMATCH[1]}"
number="${BASH_REMATCH[2]}"

authorization_pattern='^ng-promote-([1-9][0-9]*)-([1-9][0-9]*)-([a-f0-9]{40})$'
if [[ ! "${GITHUB_REF_NAME:-}" =~ $authorization_pattern || "${BASH_REMATCH[3]}" != "$sha" ]]; then
  echo "Invalid promotion authorization tag" >&2
  exit 2
fi
run_id="${BASH_REMATCH[1]}"
attempt="${BASH_REMATCH[2]}"

if ! gh api "repos/$repository/git/ref/tags/$GITHUB_REF_NAME" |
  jq -e --arg sha "$sha" '.object.type == "commit" and .object.sha == $sha' >/dev/null; then
  echo "Authorization tag no longer points to the qualified commit" >&2
  exit 10
fi
if ! gh api "repos/$repository/branches/integration%2Fghostfolio-all-pr" |
  jq -e --arg sha "$sha" '.protected == true and .commit.sha == $sha' >/dev/null; then
  echo "Protected integration branch no longer points to the qualified commit" >&2
  exit 10
fi
head=$(gh api "repos/$repository/git/ref/heads/$branch" --jq .object.sha)
if [[ "$head" != "$sha" ]]; then
  echo "Branch $branch no longer points to the qualified commit" >&2
  exit 10
fi
if ! gh api "repos/$repository/actions/runs/$run_id" |
  jq -e --arg attempt "$attempt" --arg sha "$sha" '
    (.run_attempt | tostring) == $attempt and .head_sha == $sha and
    .status == "completed" and .conclusion == "success"
  ' >/dev/null; then
  echo "The authorized candidate attempt is no longer the latest successful attempt of the run" >&2
  exit 10
fi

if ! tags=$(gh api --paginate "repos/$repository/releases?per_page=100" \
  --jq '.[] | select(.draft == false) | .tag_name'); then
  echo "Cannot retrieve published GitHub releases" >&2
  exit 1
fi

latest_number=0
latest_tag=
while IFS= read -r previous; do
  [[ "$previous" =~ $tag_pattern ]] || continue
  previous_number="${BASH_REMATCH[2]}"
  if (( previous_number > number )); then
    echo "A newer integration release already exists: $previous" >&2
    exit 10
  fi
  if (( previous_number == number )) && [[ "${BASH_REMATCH[1]}" != "$base" ]]; then
    echo "Conflicting release tags use the same build number" >&2
    exit 1
  fi
  if (( previous_number > latest_number )); then
    latest_number="$previous_number"
    latest_tag="$previous"
  fi
done <<< "$tags"

if [[ -n "$latest_tag" ]]; then
  status=$(gh api "repos/$repository/compare/$latest_tag...${sha}?per_page=1" --jq .status)
  if [[ "$status" != ahead && "$status" != identical ]]; then
    echo "Qualified commit must descend from the latest published release" >&2
    exit 10
  fi
fi

echo "Integration release ordering verified"
