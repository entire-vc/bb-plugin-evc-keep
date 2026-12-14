#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
PG_CONTAINER=""
SERVER_PID=""

cleanup() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  if [ -n "$PG_CONTAINER" ]; then
    docker rm -f "$PG_CONTAINER" >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

free_port() {
  node -e '
    const net = require("node:net");
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      console.log(srv.address().port);
      srv.close();
    });
  '
}

if [ -n "${KEEP_LIVE_SERVER_BIN:-}" ]; then
  SERVER_BIN="$KEEP_LIVE_SERVER_BIN"
else
  if [ -z "${KEEP_SOURCE_DIR:-}" ]; then
    if [ -f "$ROOT_DIR/../evc-keep-k1/go.mod" ]; then
      KEEP_SOURCE_DIR="$ROOT_DIR/../evc-keep-k1"
    elif [ -f "$ROOT_DIR/../evc-keep/go.mod" ]; then
      KEEP_SOURCE_DIR="$ROOT_DIR/../evc-keep"
    else
      echo "Set KEEP_SOURCE_DIR or KEEP_LIVE_SERVER_BIN to a Keep server checkout or binary" >&2
      exit 1
    fi
  fi
  SERVER_BIN="$WORK/keep-server"
  (cd "$KEEP_SOURCE_DIR" && go build -o "$SERVER_BIN" ./cmd/keep-server)
fi

if [ -n "${KEEP_LIVE_DATABASE_URL:-}" ]; then
  DB_URL="$KEEP_LIVE_DATABASE_URL"
  run_psql() {
    psql "$DB_URL" -v ON_ERROR_STOP=1 "$@"
  }
else
  PG_PORT="$(free_port)"
  PG_SUPER_PASS="$(openssl rand -hex 16)"
  PG_APP_PASS="$(openssl rand -hex 16)"
  PG_CONTAINER="keep-live-pg-$$"
  docker run -d --rm --name "$PG_CONTAINER" \
    -p "127.0.0.1:${PG_PORT}:5432" \
    -e "POSTGRES_PASSWORD=${PG_SUPER_PASS}" \
    -e "POSTGRES_DB=postgres" \
    postgres:17-alpine \
    -c log_error_verbosity=terse \
    -c log_min_error_statement=panic \
    -c log_statement=none \
    -c log_min_duration_statement=-1 \
    -c log_min_duration_sample=-1 \
    -c log_transaction_sample_rate=0 \
    -c log_min_messages=panic >/dev/null

  for _ in $(seq 1 40); do
    if docker exec "$PG_CONTAINER" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then
      break
    fi
    sleep 0.25
  done
  docker exec "$PG_CONTAINER" pg_isready -h 127.0.0.1 -U postgres >/dev/null

  docker exec -i "$PG_CONTAINER" psql -U postgres -v ON_ERROR_STOP=1 <<SQL >/dev/null
CREATE ROLE keepapp WITH LOGIN NOSUPERUSER CREATEROLE PASSWORD '${PG_APP_PASS}';
CREATE DATABASE keep OWNER keepapp;
ALTER DATABASE keep SET log_error_verbosity = terse;
ALTER DATABASE keep SET log_min_error_statement = panic;
ALTER DATABASE keep SET log_statement = 'none';
ALTER DATABASE keep SET log_min_duration_statement = -1;
ALTER DATABASE keep SET log_min_duration_sample = -1;
ALTER DATABASE keep SET log_transaction_sample_rate = 0;
ALTER DATABASE keep SET log_min_messages = 'panic';
SQL

  DB_URL="postgres://keepapp:${PG_APP_PASS}@127.0.0.1:${PG_PORT}/keep?sslmode=disable"
  run_psql() {
    docker exec -i "$PG_CONTAINER" psql -U keepapp -d keep -v ON_ERROR_STOP=1 "$@"
  }
fi

openssl rand 32 > "$WORK/root.key"
chmod 600 "$WORK/root.key"

cat > "$WORK/tls.cnf" <<'EOF'
[req]
distinguished_name = dn
x509_extensions = v3_ext
prompt = no
[dn]
CN = 127.0.0.1
[v3_ext]
subjectAltName = IP:127.0.0.1,DNS:localhost
basicConstraints = CA:FALSE
keyUsage = digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
EOF

openssl req -x509 -newkey rsa:2048 -nodes -days 2 \
  -keyout "$WORK/server.key" -out "$WORK/server.crt" \
  -config "$WORK/tls.cnf" >/dev/null 2>&1
chmod 600 "$WORK/server.key"

HTTP_PORT="$(free_port)"
HTTPS_PORT="$(free_port)"
BASE_URL="https://127.0.0.1:${HTTPS_PORT}"

export KEEP_DATABASE_URL="$DB_URL"
export KEEP_ROOT_KEY_FILE="$WORK/root.key"
export KEEP_SERVER_TLS_CERT_FILE="$WORK/server.crt"
export KEEP_SERVER_TLS_KEY_FILE="$WORK/server.key"
export KEEP_HTTP_ADDR="127.0.0.1:${HTTP_PORT}"
export KEEP_RUNNER_ADDR="127.0.0.1:${HTTPS_PORT}"
export KEEP_PUBLIC_URL="$BASE_URL"

"$SERVER_BIN" migrate up >/dev/null
if [ -n "$PG_CONTAINER" ]; then
  docker exec -i "$PG_CONTAINER" psql -U postgres -v ON_ERROR_STOP=1 -c "ALTER ROLE keepapp NOCREATEROLE;" >/dev/null
fi
BOOTSTRAP_OUT="$("$SERVER_BIN" bootstrap-org \
  --name "live-integration-org" \
  --admin-email "admin@live.example.test" \
  --token-file "$WORK/admin.token" \
  --ttl "1h")"
ORG_ID="$(printf '%s\n' "$BOOTSTRAP_OUT" | sed -n 's/^org_id=//p')"
if [ -z "$ORG_ID" ]; then
  echo "Failed to parse org_id from bootstrap-org output" >&2
  exit 1
fi

"$SERVER_BIN" >"$WORK/server.log" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 40); do
  if curl -fsS --cacert "$WORK/server.crt" "${BASE_URL}/readyz" >/dev/null 2>&1; then
    break
  fi
  sleep 0.25
done
curl -fsS --cacert "$WORK/server.crt" "${BASE_URL}/readyz" >/dev/null

RUNNER_ID="$(node -e 'console.log(require("node:crypto").randomUUID())')"
HOST_ID="live-host-1"
run_psql >/dev/null <<SQL
INSERT INTO runners (id, org_id, host, cert_serial, cert_not_after, hpke_public_key, uid_shared, host_labels, attrs_source)
VALUES ('${RUNNER_ID}', '${ORG_ID}', '${HOST_ID}', 'live-serial-1', now() + interval '1 day', decode(repeat('11', 32), 'hex'), true, '{}', 'enroll_token');
SQL

SEED_JSON="$(node -e '
  const fs = require("node:fs");
  const https = require("node:https");
  const baseUrl = process.argv[1];
  const orgId = process.argv[2];
  const token = fs.readFileSync(process.argv[3], "utf8").trim();
  const agent = new https.Agent({ ca: fs.readFileSync(process.argv[4], "utf8") });

  function req(method, path, body, bearer) {
    return new Promise((resolve, reject) => {
      const u = new URL(baseUrl + path);
      const headers = { Accept: "application/json" };
      if (bearer) headers.Authorization = `Bearer ${bearer}`;
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const r = https.request({
        hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers, agent
      }, res => {
        const chunks = [];
        res.on("data", c => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if (res.statusCode >= 300) reject(new Error(`${method} ${path} -> ${res.statusCode}`));
          else resolve(JSON.parse(text));
        });
      });
      r.on("error", reject);
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  }

  (async () => {
    const staging = await req("POST", `/orgs/${orgId}/secrets`, {
      scope_level: "org", scope_id: orgId, name: "STAGING_SECRET", class: "staging",
      type: "api_key", provider_ref: "builtin://live-staging"
    }, token);
    const verify = await req("POST", `/orgs/${orgId}/secrets`, {
      scope_level: "org", scope_id: orgId, name: "VERIFY_SECRET", class: "dev",
      type: "api_key", provider_ref: "builtin://live-verify"
    }, token);
    const prod = await req("POST", `/orgs/${orgId}/secrets`, {
      scope_level: "org", scope_id: orgId, name: "PROD_SECRET", class: "prod",
      type: "api_key", provider_ref: "builtin://live-prod"
    }, token);
    console.log(JSON.stringify({ stagingId: staging.id, verifyId: verify.id, prodId: prod.id }));
  })().catch(err => { console.error(err); process.exit(1); });
' "$BASE_URL" "$ORG_ID" "$WORK/admin.token" "$WORK/server.crt")"

STAGING_SECRET_ID="$(node -e 'console.log(JSON.parse(process.argv[1]).stagingId)' "$SEED_JSON")"
VERIFY_SECRET_ID="$(node -e 'console.log(JSON.parse(process.argv[1]).verifyId)' "$SEED_JSON")"
PROD_SECRET_ID="$(node -e 'console.log(JSON.parse(process.argv[1]).prodId)' "$SEED_JSON")"

STAGING_VER_ID="$(node -e 'console.log(require("node:crypto").randomUUID())')"
VERIFY_VER_ID="$(node -e 'console.log(require("node:crypto").randomUUID())')"
PROD_VER_ID="$(node -e 'console.log(require("node:crypto").randomUUID())')"
CARRIER_ENV_ID="$(node -e 'console.log(require("node:crypto").randomUUID())')"
CARRIER_FILE_ID="$(node -e 'console.log(require("node:crypto").randomUUID())')"

run_psql >/dev/null <<SQL
INSERT INTO secret_versions (id, org_id, secret_id, provider_version, fingerprint, length)
VALUES
  ('${STAGING_VER_ID}', '${ORG_ID}', '${STAGING_SECRET_ID}', 'v1', 'kfp1:k1:abcdefghijklmnop', 24),
  ('${VERIFY_VER_ID}', '${ORG_ID}', '${VERIFY_SECRET_ID}', 'v1', 'kfp1:k1:abcdefghijklmnop', 24),
  ('${PROD_VER_ID}', '${ORG_ID}', '${PROD_SECRET_ID}', 'v1', 'kfp1:k1:abcdefghijklmnop', 24);
INSERT INTO carriers (id, org_id, secret_id, version, host, target_kind, target_path, target_field, last_fp, state)
VALUES
  ('${CARRIER_ENV_ID}', '${ORG_ID}', '${VERIFY_SECRET_ID}', 'v1', '${HOST_ID}', 'env-file', '/srv/live/app.env', 'APP_TOKEN', 'kfp1:k1:abcdefghijklmnop', 'registered'),
  ('${CARRIER_FILE_ID}', '${ORG_ID}', '${VERIFY_SECRET_ID}', 'v1', '${HOST_ID}', 'file', '/srv/live/app.key', '', 'kfp1:k1:abcdefghijklmnop', 'registered');
SQL

export KEEP_LIVE_BASE_URL="$BASE_URL"
export KEEP_LIVE_CA_FILE="$WORK/server.crt"
export KEEP_LIVE_ORG_ID="$ORG_ID"
export KEEP_LIVE_ADMIN_TOKEN_FILE="$WORK/admin.token"
export KEEP_LIVE_RUNNER_ID="$RUNNER_ID"
export KEEP_LIVE_HOST="$HOST_ID"
export KEEP_LIVE_VERIFY_SECRET_ID="$VERIFY_SECRET_ID"

cd "$ROOT_DIR"
npx vitest run test/live-keep-server.integration.test.ts
