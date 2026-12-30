#!/usr/bin/env bash
set -euo pipefail

image=${1:?Usage: ghostfolio-ng-oci-secrets.sh IMAGE:TAG EVIDENCE_DIRECTORY}
evidence=${2:?Supply an evidence directory}
mkdir -p "$evidence"
private=$(mktemp -d)
network="gf-ng-secrets-${private##*.}"
containers=()
app=''

cleanup() {
  local status=$? container logs capture
  trap - EXIT
  for container in "${containers[@]}"; do
    if [[ $(docker inspect -f '{{.State.Running}}' "$container") == true ]]; then
      docker stop --time 45 "$container" >/dev/null || status=1
    fi
    docker inspect -f '{{.Name}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}} running={{.State.Running}}' \
      "$container" >> "$evidence/shutdown-state.txt" || status=1
    if [[ $(docker inspect -f '{{.State.OOMKilled}}' "$container") != false ]]; then
      status=1
    fi
    logs="$private/$container.log"
    capture="$evidence/$container.log"
    docker logs "$container" > "$logs" 2>&1 || status=1
    if grep -Fq -f "$private/secret-values" "$logs"; then
      printf '%s\n' "$container" >> "$evidence/secret-log-matches.txt"
      grep -vF -f "$private/secret-values" "$logs" > "$capture" || true
      status=1
    else
      cp "$logs" "$capture"
    fi
  done
  for container in "$app" "${pg:-}" "${redis:-}"; do
    if [[ -n $container && $(docker inspect -f '{{.State.ExitCode}}' "$container") != 0 ]]; then
      status=1
    fi
  done
  if (("${#containers[@]}")); then
    docker rm -v "${containers[@]}" >/dev/null || status=1
  fi
  if docker network inspect "$network" >/dev/null 2>&1; then
    docker network rm "$network" >/dev/null || status=1
  fi
  rm -rf -- "$private"
  printf '%s\n' "$status" > "$evidence/runtime.exit"
  exit "$status"
}

generate() {
  node -p "require('node:crypto').randomBytes(32).toString('hex')"
}
: > "$private/secret-values"
: > "$evidence/secret-log-matches.txt"
trap cleanup EXIT
for secret in postgres_password redis_password jwt_secret_key access_token_salt conflict; do
  generate > "$private/$secret"
done
printf 'postgresql://q05:%s@postgres:5432/q05\n' "$(<"$private/postgres_password")" > "$private/database_url"
printf 'requirepass %s\nsave ""\nappendonly no\n' "$(<"$private/redis_password")" > "$private/redis.conf"
cat "$private"/{postgres_password,redis_password,jwt_secret_key,access_token_salt,database_url,conflict} > "$private/secret-values"
chmod 0444 "$private"/{postgres_password,redis_password,jwt_secret_key,access_token_salt,database_url,redis.conf}

docker network create --internal "$network" > "$evidence/network-id.txt"
pg=$(docker run -d --network "$network" --network-alias postgres --memory 384m \
  --mount "type=bind,source=$private/postgres_password,target=/run/secrets/postgres_password,readonly" \
  -e POSTGRES_DB=q05 -e POSTGRES_USER=q05 -e POSTGRES_PASSWORD_FILE=/run/secrets/postgres_password postgres:15-alpine)
containers+=("$pg")
redis=$(docker run -d --network "$network" --network-alias redis --memory 128m \
  --mount "type=bind,source=$private/redis.conf,target=/run/secrets/redis.conf,readonly" \
  --mount "type=bind,source=$private/redis_password,target=/run/secrets/redis_password,readonly" \
  redis:8-alpine redis-server /run/secrets/redis.conf)
containers=("$redis" "${containers[@]}")
for _ in {1..60}; do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U q05 -d q05 >/dev/null &&
     docker exec "$redis" sh -c 'REDISCLI_AUTH="$(cat /run/secrets/redis_password)" redis-cli ping' | grep -Fxq PONG; then
    break
  fi
  sleep 1
done
docker exec "$pg" pg_isready -h 127.0.0.1 -U q05 -d q05 > "$evidence/postgres-ready.txt"
docker exec "$redis" sh -c 'REDISCLI_AUTH="$(cat /run/secrets/redis_password)" redis-cli ping' | grep -Fx PONG > "$evidence/redis-ready.txt"

app=$(docker run -d --init --network "$network" --memory 1050m \
  --mount "type=bind,source=$private/database_url,target=/run/secrets/database_url,readonly" \
  --mount "type=bind,source=$private/database_url,target=/run/secrets/direct_url,readonly" \
  --mount "type=bind,source=$private/redis_password,target=/run/secrets/redis_password,readonly" \
  --mount "type=bind,source=$private/jwt_secret_key,target=/run/secrets/jwt_secret_key,readonly" \
  --mount "type=bind,source=$private/access_token_salt,target=/run/secrets/access_token_salt,readonly" \
  -e DATABASE_URL_FILE=/run/secrets/database_url -e DIRECT_URL_FILE=/run/secrets/direct_url \
  -e REDIS_HOST=redis -e REDIS_PORT=6379 -e REDIS_PASSWORD_FILE=/run/secrets/redis_password \
  -e JWT_SECRET_KEY_FILE=/run/secrets/jwt_secret_key -e ACCESS_TOKEN_SALT_FILE=/run/secrets/access_token_salt \
  -e ENABLE_FEATURE_MCP=true -e ROOT_URL=http://127.0.0.1:3333 "$image")
containers=("$app" "${containers[@]}")
docker inspect -f '{{json .Mounts}}' "$app" |
  jq -e 'map(select(.Destination | startswith("/run/secrets/"))) |
    length == 5 and all(.[]; .RW == false)' > "$evidence/mounts-readonly.txt"
for _ in {1..110}; do
  if docker exec "$app" curl -fsS --max-time 2 http://127.0.0.1:3333/api/v1/health > "$evidence/health.json" 2>/dev/null; then
    break
  fi
  test "$(docker inspect -f '{{.State.Running}}' "$app")" = true
  sleep 2
done
docker exec "$app" curl -fsS http://127.0.0.1:3333/api/v1/info > "$evidence/info.json"
jq -e --arg version "${EXPECT_BUILD_VERSION:-}" --arg build "${EXPECT_BUILD_NUMBER:-}" \
  '.isGhostfolioNg and ($version == "" or .ghostfolioNgBuildInfo.upstreamVersion == $version)
    and ($build == "" or .ghostfolioNgBuildInfo.buildNumber == $build)' "$evidence/info.json" > /dev/null
docker exec "$app" curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3333/mcp > "$evidence/mcp-unauthenticated.status"
grep -Fxq 401 "$evidence/mcp-unauthenticated.status"
docker exec "$pg" psql -X -U q05 -d q05 -Atc \
  'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL' > "$evidence/migration-count.txt"
if [[ -n ${EXPECT_MIGRATION_COUNT:-} ]]; then
  grep -Fxq "$EXPECT_MIGRATION_COUNT" "$evidence/migration-count.txt"
fi
docker exec -i "$app" node > "$evidence/native-modules-and-locales.log" <<'NODE'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {createRequire} = require('node:module');

const pdfRequire = createRequire(require.resolve('pdfjs-dist/package.json'));
const {createCanvas} = pdfRequire('@napi-rs/canvas');
assert.ok(createCanvas(1, 1).toBuffer('image/png').length > 0);
const bullRequire = createRequire(require.resolve('bull'));
const {pack, unpack} = bullRequire('msgpackr');
assert.deepEqual(unpack(pack({queue: 'snapshot'})), {queue: 'snapshot'});
const nativeModules = Object.keys(require.cache).filter(path => path.endsWith('.node'));
assert.ok(nativeModules.some(path => path.includes('canvas')));
console.log({architecture: process.arch, nativeModules});

for (const locale of 'en ca de es fr hu it ja ko nl pl pt sv tr uk zh'.split(' ')) {
  for (const asset of ['index.html', 'ngsw.json', 'ngsw-worker.js']) {
    assert.ok(fs.existsSync(`/ghostfolio/apps/client/${locale}/${asset}`), `${locale}/${asset}`);
  }
  console.log(locale);
}
NODE
docker exec "$app" curl -fsS http://127.0.0.1:3333/sitemap.xml > "$evidence/sitemap.xml"
docker exec "$app" curl -fsS http://127.0.0.1:3333/api/assets/en/site.webmanifest > "$evidence/site.webmanifest"
jq -e '.name | contains("Ghostfolio")' "$evidence/site.webmanifest" > /dev/null

for mode in nonempty empty; do
  value=$(<"$private/conflict")
  [[ $mode == nonempty ]] || value=''
  conflict=$(docker create --network none \
    --mount "type=bind,source=$private/database_url,target=/run/secrets/database_url,readonly" \
    -e "DATABASE_URL=$value" -e DATABASE_URL_FILE=/run/secrets/database_url "$image")
  containers+=("$conflict")
  docker start "$conflict" >/dev/null
  docker wait "$conflict" > "$evidence/conflict-$mode.exit"
  grep -Fxq 1 "$evidence/conflict-$mode.exit"
  docker logs "$conflict" > "$private/conflict-$mode.log" 2>&1
  grep -Fq 'Both DATABASE_URL and DATABASE_URL_FILE are set, but they are exclusive' "$private/conflict-$mode.log"
  if grep -Eq 'Running database migrations|Starting the server' "$private/conflict-$mode.log"; then
    exit 1
  fi
done
