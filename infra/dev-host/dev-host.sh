#!/usr/bin/env bash
# 개발 서버에서 Mandu를 상시로 띄우고, 이미 운영 중인 Keycloak과 게이트웨이에 연결한다.
#
#   infra/dev-host/dev-host.sh setup      DB 시작, 마이그레이션, API 서비스 설치와 재시작
#   infra/dev-host/dev-host.sh status     DB, API, 게이트웨이 상태
#   infra/dev-host/dev-host.sh switch     게이트웨이가 도메인 요청을 이 API로 보내게 전환
#   infra/dev-host/dev-host.sh rollback   게이트웨이를 전환 전 설정으로 되돌림
#   infra/dev-host/dev-host.sh accounts   로그인한 적 있는 계정과 권한
#   infra/dev-host/dev-host.sh grant <계정 코드> <항목>...   계정 권한 변경
#       항목: create-projects, no-create-projects, install-admin, no-install-admin, disable, enable
#   infra/dev-host/dev-host.sh agent-session <이름> [표시 이름] [책임지는 사람의 계정 코드]   AI 팀원 계정의 8시간짜리 세션 발급
#   infra/dev-host/dev-host.sh agent-manager <AI 계정 코드> <책임지는 사람의 계정 코드>   AI 팀원 계정을 책임지는 사람 지정
#
# 서버마다 다른 값(도메인, 포트, Keycloak 위치)은 저장소에 두지 않고
# ~/.config/mandu-dev-host/site.env 에서 읽는다. 비밀값도 그 폴더에만 둔다.
#   MANDU_HOST, MANDU_API_PORT, MANDU_DB_PORT,
#   KEYCLOAK_UPSTREAM, KEYCLOAK_PATH, KEYCLOAK_REALM,
#   OIDC_CLIENT_ID, OIDC_CLIENT_SECRET_FILE, OIDC_CLIENT_SECRET_KEY,
#   GATEWAY_UNIT, GATEWAY_PREFIX, GATEWAY_LISTEN
set -euo pipefail
umask 077

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
CONFIG=${MANDU_DEV_HOST_CONFIG:-$HOME/.config/mandu-dev-host}
STATE=$HOME/.local/share/mandu-dev-host
UNITS=$HOME/.config/systemd/user
API_UNIT=mandu-dev-host-api.service
DROPIN=90-mandu-dev-host.conf

die() { echo "오류: $*" >&2; exit 1; }

load_site() {
  [ -f "$CONFIG/site.env" ] || die "$CONFIG/site.env 가 없습니다. 이 파일 맨 위의 항목을 채워 만드세요."
  set -a
  # shellcheck disable=SC1091
  . "$CONFIG/site.env"
  set +a
  for key in MANDU_HOST MANDU_API_PORT MANDU_DB_PORT KEYCLOAK_UPSTREAM KEYCLOAK_PATH KEYCLOAK_REALM \
             OIDC_CLIENT_ID OIDC_CLIENT_SECRET_FILE OIDC_CLIENT_SECRET_KEY GATEWAY_UNIT GATEWAY_PREFIX GATEWAY_LISTEN; do
    [ -n "${!key:-}" ] || die "site.env 에 $key 가 없습니다."
  done
}

# KEY=value 파일에서 값 하나를 읽는다. 값은 화면에 내보내지 않는다.
read_key() {
  local file=$1 key=$2 line
  line=$(grep -m1 -E "^${key}=" "$file" || true)
  [ -n "$line" ] || die "$(basename "$file") 에 $key 가 없습니다."
  line=${line#*=}
  line=${line%\"}; line=${line#\"}
  printf '%s' "$line"
}

# 저장소의 .nvmrc에 적힌 Node를 쓴다. nvm에 그 버전이 있으면 이 스크립트 안에서만 앞에 둔다.
use_project_node() {
  local want candidate
  want=$(tr -d '[:space:]' < "$REPO/.nvmrc")
  candidate=$(ls -d "${NVM_DIR:-$HOME/.nvm}"/versions/node/v"$want".*/bin 2>/dev/null | sort -V | tail -1 || true)
  if [ -n "$candidate" ]; then PATH="$candidate:$PATH"; fi
  case "$(node -v 2>/dev/null || true)" in
    "v$want".*) ;;
    *) die "Node $want 가 필요합니다. nvm install $want 로 설치하세요." ;;
  esac
}

compose() {
  docker compose --env-file "$CONFIG/compose.env" -f "$REPO/infra/dev-host/compose.yaml" "$@"
}

api_healthy() {
  curl -fsS -m 3 "http://127.0.0.1:${MANDU_API_PORT}/healthz" >/dev/null 2>&1
}

cmd_setup() {
  load_site
  use_project_node
  # 배포는 main에 병합한 것만 한다(AGENTS.md 8장). 병합하지 않은 브랜치가 개발 서버에 올라가지 않게 막는다.
  local branch
  branch=$(git -C "$REPO" rev-parse --abbrev-ref HEAD)
  if [ "$branch" != main ] && [ "${MANDU_DEPLOY_BRANCH:-}" != "$branch" ]; then
    die "지금 브랜치는 $branch 입니다. 배포는 main에서만 합니다. 꼭 필요하면 MANDU_DEPLOY_BRANCH=$branch 를 주고 다시 실행하세요."
  fi
  mkdir -p "$CONFIG" "$STATE" "$UNITS"
  chmod 700 "$CONFIG" "$STATE"

  if [ ! -f "$CONFIG/compose.env" ]; then
    {
      echo "MANDU_DB_PORT=${MANDU_DB_PORT}"
      echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
      echo "MANDU_MIGRATOR_PASSWORD=$(openssl rand -hex 24)"
      echo "MANDU_APP_PASSWORD=$(openssl rand -hex 24)"
    } > "$CONFIG/compose.env"
    echo "DB 비밀값을 새로 만들었습니다: $CONFIG/compose.env"
  fi

  echo "DB 시작"
  compose up --detach --wait

  echo "빌드"
  (cd "$REPO" && npm run build >/dev/null)

  mkdir -p "$STATE/files"
  chmod 700 "$STATE/files"
  # 화면 파일은 작업 폴더 밖으로 복사해 그 사본을 제공한다.
  # 작업 폴더의 빌드 결과를 그대로 제공하면, 개발 중에 다시 빌드할 때마다 파일 이름이 바뀌어 화면이 뜨지 않는다.
  rm -rf "$STATE/web.new"
  cp -r "$REPO/apps/web/dist" "$STATE/web.new"
  rm -rf "$STATE/web.old"
  if [ -d "$STATE/web" ]; then mv "$STATE/web" "$STATE/web.old"; fi
  mv "$STATE/web.new" "$STATE/web"

  echo "마이그레이션"
  (cd "$REPO" && PGHOST=127.0.0.1 PGPORT=$MANDU_DB_PORT PGDATABASE=mandu PGUSER=mandu_migrator \
    PGPASSWORD=$(read_key "$CONFIG/compose.env" MANDU_MIGRATOR_PASSWORD) node packages/db/dist/cli.js)

  # 세션 비밀값은 한 번 만들면 유지한다. 바꾸면 로그인한 세션이 모두 끝난다.
  local session_secret
  if [ -f "$CONFIG/api.env" ] && grep -q '^MANDU_SESSION_SECRET=' "$CONFIG/api.env"; then
    session_secret=$(read_key "$CONFIG/api.env" MANDU_SESSION_SECRET)
  else
    session_secret=$(openssl rand -hex 32)
  fi
  {
    echo "MANDU_API_HOST=127.0.0.1"
    echo "MANDU_API_PORT=${MANDU_API_PORT}"
    echo "MANDU_PUBLIC_URL=https://${MANDU_HOST}"
    echo "MANDU_OIDC_ISSUER=https://${MANDU_HOST}${KEYCLOAK_PATH}/realms/${KEYCLOAK_REALM}"
    echo "MANDU_OIDC_CLIENT_ID=${OIDC_CLIENT_ID}"
    echo "MANDU_OIDC_CLIENT_SECRET=$(read_key "$OIDC_CLIENT_SECRET_FILE" "$OIDC_CLIENT_SECRET_KEY")"
    echo "MANDU_SESSION_SECRET=${session_secret}"
    # 게이트웨이 뒤에서만 받으므로 전달된 사용자 주소를 믿는다.
    echo "MANDU_TRUST_PROXY=1"
    # 검수할 때 볼 API 문서(/api/docs). 로그인한 사람에게만 보인다.
    echo "MANDU_API_DOCS=1"
    # 업무에 붙이는 그림을 두는 비공개 폴더. 화면 파일과 떨어진 곳에 둔다.
    echo "MANDU_FILES_DIR=$STATE/files"
    # 빌드한 화면도 API가 함께 제공한다.
    echo "MANDU_WEB_DIR=$STATE/web"
    echo "PGHOST=127.0.0.1"
    echo "PGPORT=${MANDU_DB_PORT}"
    echo "PGDATABASE=mandu"
    echo "PGUSER=mandu_app"
    echo "PGPASSWORD=$(read_key "$CONFIG/compose.env" MANDU_APP_PASSWORD)"
  } > "$CONFIG/api.env.tmp"
  mv "$CONFIG/api.env.tmp" "$CONFIG/api.env"

  sed -e "s|@REPO@|$REPO|g" -e "s|@CONFIG@|$CONFIG|g" -e "s|@NODE@|$(command -v node)|g" \
    "$REPO/infra/dev-host/api.service.template" > "$UNITS/$API_UNIT"
  systemctl --user daemon-reload
  systemctl --user enable --quiet "$API_UNIT"
  systemctl --user restart "$API_UNIT"

  for _ in $(seq 1 30); do
    if api_healthy; then echo "API 동작 중: http://127.0.0.1:${MANDU_API_PORT}"; return; fi
    sleep 1
  done
  systemctl --user --no-pager --lines 15 status "$API_UNIT" || true
  die "API가 시작되지 않았습니다."
}

render_gateway() {
  sed -e "s|@LISTEN@|$GATEWAY_LISTEN|g" -e "s|@HOST@|$MANDU_HOST|g" -e "s|@KC_PATH@|$KEYCLOAK_PATH|g" \
      -e "s|@REALM@|$KEYCLOAK_REALM|g" -e "s|@KEYCLOAK@|$KEYCLOAK_UPSTREAM|g" \
      -e "s|@API@|127.0.0.1:$MANDU_API_PORT|g" \
    "$REPO/infra/dev-host/gateway.conf.template" > "$STATE/gateway.conf"
  /usr/sbin/nginx -t -q -e stderr -p "$GATEWAY_PREFIX" -c "$STATE/gateway.conf"
}

cmd_switch() {
  load_site
  api_healthy || die "API가 응답하지 않습니다. 먼저 setup 을 실행하세요."
  mkdir -p "$STATE"
  render_gateway

  mkdir -p "$UNITS/$GATEWAY_UNIT.d"
  cat > "$UNITS/$GATEWAY_UNIT.d/$DROPIN" <<EOF
# Mandu 개발 서버로 전환. 이 파일을 지우고 게이트웨이를 다시 시작하면 이전 설정으로 돌아간다.
[Service]
ExecStartPre=
ExecStartPre=/usr/sbin/nginx -t -q -e stderr -p $GATEWAY_PREFIX -c $STATE/gateway.conf
ExecStart=
ExecStart=/usr/sbin/nginx -e stderr -p $GATEWAY_PREFIX -c $STATE/gateway.conf -g "daemon off;"
ExecReload=
ExecReload=/usr/sbin/nginx -t -q -e stderr -p $GATEWAY_PREFIX -c $STATE/gateway.conf
ExecReload=/bin/kill -HUP \$MAINPID
EOF
  systemctl --user daemon-reload
  systemctl --user restart "$GATEWAY_UNIT"
  sleep 1
  if ! curl -fsS -m 5 -H "Host: $MANDU_HOST" "http://$GATEWAY_LISTEN/healthz" >/dev/null; then
    echo "전환 후 게이트웨이가 API에 닿지 않아 되돌립니다." >&2
    cmd_rollback
    exit 1
  fi
  echo "전환 완료: https://$MANDU_HOST → 127.0.0.1:$MANDU_API_PORT"
}

cmd_rollback() {
  load_site
  rm -f "$UNITS/$GATEWAY_UNIT.d/$DROPIN"
  systemctl --user daemon-reload
  systemctl --user restart "$GATEWAY_UNIT"
  echo "게이트웨이를 전환 전 설정으로 되돌렸습니다."
}

cmd_status() {
  load_site
  compose ps --format '{{.Name}}  {{.Status}}' 2>/dev/null || echo "DB: 시작 전"
  echo "API 서비스: $(systemctl --user is-active "$API_UNIT" 2>/dev/null || true)"
  if api_healthy; then echo "API 응답: 정상"; else echo "API 응답: 없음"; fi
  if [ -f "$UNITS/$GATEWAY_UNIT.d/$DROPIN" ]; then echo "게이트웨이: 이 API로 전환됨"; else echo "게이트웨이: 전환 전 설정"; fi
  echo "게이트웨이 서비스: $(systemctl --user is-active "$GATEWAY_UNIT" 2>/dev/null || true)"
}

# 설치 운영자용 명령을 마이그레이션 계정으로 실행한다.
admin() {
  load_site
  use_project_node
  [ -f "$REPO/packages/db/dist/cli.js" ] || die "먼저 setup 을 실행하세요."
  (cd "$REPO" && PGHOST=127.0.0.1 PGPORT=$MANDU_DB_PORT PGDATABASE=mandu PGUSER=mandu_migrator \
    PGPASSWORD=$(read_key "$CONFIG/compose.env" MANDU_MIGRATOR_PASSWORD) node packages/db/dist/cli.js "$@")
}

# AI 팀원 계정과 세션을 발급한다. 자세한 조건은 agent-session.mjs 의 설명을 본다.
cmd_agent_session() {
  load_site
  use_project_node
  local name=${1:-} label=${2:-${1:-}} manager=${3:-}
  [ -n "$name" ] || die "이름을 주세요. 예: agent-session claude Claude <책임지는 사람의 계정 코드>"
  (cd "$REPO" && PGHOST=127.0.0.1 PGPORT=$MANDU_DB_PORT PGDATABASE=mandu PGUSER=mandu_migrator \
    PGPASSWORD=$(read_key "$CONFIG/compose.env" MANDU_MIGRATOR_PASSWORD) \
    MANDU_SESSION_SECRET=$(read_key "$CONFIG/api.env" MANDU_SESSION_SECRET) \
    node infra/dev-host/agent-session.mjs "$name" "$label" "$MANDU_HOST" "$CONFIG/agent-$name.state.json" "$manager")
}

case "${1:-}" in
  setup) cmd_setup ;;
  agent-session) shift; cmd_agent_session "$@" ;;
  accounts) admin accounts ;;
  grant) shift; admin grant "$@" ;;
  agent-manager) shift; admin agent set-manager "$@" ;;
  switch) cmd_switch ;;
  rollback) cmd_rollback ;;
  status) cmd_status ;;
  *) sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
