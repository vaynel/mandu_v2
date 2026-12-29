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
#   infra/dev-host/dev-host.sh agent-create <이름> <표시 이름> <책임지는 사람의 계정 코드>   AI 팀원 계정만 만든다(세션과 토큰은 만들지 않는다). 계정 코드는 accounts 로 본다
#   infra/dev-host/dev-host.sh agent-session <이름> [표시 이름] [책임지는 사람의 계정 코드]   AI 팀원 계정을 만들고, 화면을 보는 데만 쓰는 8시간짜리 읽기 전용 세션 발급
#   infra/dev-host/dev-host.sh agent-manager <AI 계정 코드> <책임지는 사람의 계정 코드>   AI 팀원 계정을 책임지는 사람 지정
#   infra/dev-host/dev-host.sh agent-token issue <이름> [메모]    AI 팀원 토큰 발급(30일, 14일 동안 쓰지 않으면 끝남). 본인만 읽는 파일에만 쓴다
#   infra/dev-host/dev-host.sh agent-token list [이름]            발급한 토큰의 번호와 상태(값은 나오지 않는다)
#   infra/dev-host/dev-host.sh agent-token revoke <이름> [토큰 번호]   토큰 하나, 또는 그 계정의 토큰 전부를 회수
#   infra/dev-host/dev-host.sh agent-token check <이름>           토큰 파일로 워커 주소가 인증되는지 확인(API에 직접, 그리고 도메인을 거쳐)
#       이름은 agent-session 에 준 이름이나 AI 계정 코드. 토큰 파일은 ~/.config/mandu-dev-host/agent-<이름>.token
#       이 서버의 토큰은 그 계정의 dev-host 서버에 묶인다. 다시 발급해도 다른 서버의 토큰은 그대로다
#   infra/dev-host/dev-host.sh agent-device list [이름]           AI 팀원이 붙은 서버의 번호, 이름과 상태
#   infra/dev-host/dev-host.sh agent-device disconnect <이름> <서버 번호나 이름>   서버 하나를 끊는다(그 서버의 토큰만 끝난다)
#   infra/dev-host/dev-host.sh agent-enroll-code <이름> new <새 서버의 이름>        다른 서버를 붙이는 일회용 등록 코드(10분, 한 번)를 한 번만 보여 준다
#   infra/dev-host/dev-host.sh agent-enroll-code <이름> reattach <서버 번호나 이름>  붙어 있는 서버를 다시 붙이는 코드
#   infra/dev-host/dev-host.sh mcp <이름> [claude|codex|antigravity]     AI 도구에 MCP 업무 도구(mandu mcp)를 등록하는 명령을 보여 준다(실행하지 않는다)
#   infra/dev-host/dev-host.sh hooks <이름> [claude|codex|antigravity]   이 서버의 AI 도구에 작업 과정 기록(훅)을 설치하는 명령을 보여 준다(설치하지 않는다)
#
# MCP 업무 도구의 등록(Claude Code). AI 팀원은 이 도구로만 Mandu의 업무를 읽고 쓴다. DB 함수나 DB를 직접 다루지 않는다.
#   1. npm run build -w @mandu/worker             apps/worker/dist/cli.js 를 만든다
#   2. dev-host.sh agent-token issue <이름>        토큰 파일을 만든다(값은 화면에 나오지 않는다)
#   3. dev-host.sh mcp <이름>                      아래 모양의 명령을 이 서버의 경로로 채워 보여 준다. 저장소 폴더에서 실행한다
#        claude mcp add --scope local mandu \
#          -e MANDU_URL=https://<Mandu 주소> -e MANDU_TOKEN_FILE=<토큰 파일의 절대 경로> \
#          -- <node 의 절대 경로> <저장소>/apps/worker/dist/cli.js mcp
#   4. claude mcp list 로 연결을 확인한다. 도구는 mcp__mandu__mandu_whoami 처럼 보인다
#   설정 파일로 등록할 때의 모양(.mcp.json 이나 ~/.claude.json 의 mcpServers). 경로가 사람마다 달라 저장소에는 넣지 않는다:
#        { "mcpServers": { "mandu": { "command": "<node 의 절대 경로>", "args": ["<저장소>/apps/worker/dist/cli.js", "mcp"],
#            "env": { "MANDU_URL": "https://<Mandu 주소>", "MANDU_TOKEN_FILE": "<토큰 파일의 절대 경로>" } } } }
#   명령과 설정에는 토큰 파일의 경로만 적는다. 토큰의 값은 어디에도 적지 않는다(프로세스 목록과 설정 파일에 남는다).
#   mandu mcp 는 주소가 https 가 아니거나 토큰 파일의 권한이 600 이 아니면 시작하지 않는다.
#
# Codex 와 Antigravity 를 이 서버에 붙이는 순서. 도구마다 다른 AI 팀원 계정을 쓴다. 누가 한 일인지 구분되고, 자기 작업을 스스로 승인하지 못한다.
#   1. dev-host.sh accounts                                             책임지는 사람의 계정 코드를 본다
#   2. dev-host.sh agent-create codex Codex <책임지는 사람의 계정 코드>    계정을 만들고 계정 코드를 보여 준다
#   3. 화면에서 소유자나 팀장이 그 계정 코드로 프로젝트에 초대하고, 책임지는 사람이 받은 초대에서 수락한다
#   4. dev-host.sh agent-token issue codex                              토큰 파일을 만든다
#   5. dev-host.sh mcp codex codex  과  dev-host.sh hooks codex codex    나온 명령을 실행한다. 앞이 계정의 이름, 뒤가 도구다
#   6. Codex 는 훅을 신뢰해야 켜진다. codex 를 열어 /hooks 에서 확인한다
#
# 다른 서버를 붙이는 순서. 그 서버에는 저장소도 DB 계정도 필요 없고 Node(20.19 이상)만 있으면 된다.
#   1. (이 서버) dev-host.sh agent-enroll-code <이름> new <새 서버의 이름>     등록 코드가 한 번 나온다
#   2. (새 서버) mkdir -p ~/.local/share/mandu && curl -fsS https://<Mandu 주소>/cli/mandu.mjs -o ~/.local/share/mandu/mandu.mjs
#   3. (새 서버) node ~/.local/share/mandu/mandu.mjs enroll --url https://<Mandu 주소>   코드는 물어볼 때 붙여 넣는다(인수로 주지 않는다)
#      Codex 나 Antigravity 를 붙일 때는 enroll 에 --tool codex 나 --tool antigravity 를 더한다
#   4. (새 서버) 출력된 두 줄(업무 도구 등록, 작업 과정 기록)을 실행한다. 확인은 node ~/.local/share/mandu/mandu.mjs status --url https://<Mandu 주소>
#   끊을 때는 dev-host.sh agent-device disconnect <이름> <서버 이름>. 다음 요청부터 그 서버만 거절된다.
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

  # 빌드는 묶은 mandu 명령(apps/worker/dist/mandu.mjs)과 그 SHA-256 파일도 만든다.
  echo "빌드"
  (cd "$REPO" && npm run build >/dev/null)
  [ -f "$REPO/apps/worker/dist/mandu.mjs" ] && [ -f "$REPO/apps/worker/dist/mandu.mjs.sha256" ] || die "묶은 mandu 명령이 없습니다(apps/worker/dist/mandu.mjs)."

  mkdir -p "$STATE/files"
  chmod 700 "$STATE/files"
  # 화면 파일은 작업 폴더 밖으로 복사해 그 사본을 제공한다.
  # 작업 폴더의 빌드 결과를 그대로 제공하면, 개발 중에 다시 빌드할 때마다 파일 이름이 바뀌어 화면이 뜨지 않는다.
  rm -rf "$STATE/web.new"
  cp -r "$REPO/apps/web/dist" "$STATE/web.new"
  rm -rf "$STATE/web.old"
  if [ -d "$STATE/web" ]; then mv "$STATE/web" "$STATE/web.old"; fi
  mv "$STATE/web.new" "$STATE/web"
  # 묶은 mandu 명령도 같은 이유로 사본을 제공한다. 다른 서버가 https://<Mandu 주소>/cli/mandu.mjs 로 받는다.
  rm -rf "$STATE/cli.new"
  mkdir -p "$STATE/cli.new"
  cp "$REPO/apps/worker/dist/mandu.mjs" "$REPO/apps/worker/dist/mandu.mjs.sha256" "$STATE/cli.new/"
  (cd "$STATE/cli.new" && sha256sum --check --quiet mandu.mjs.sha256) || die "묶은 mandu 명령의 SHA-256이 맞지 않습니다."
  chmod 755 "$STATE/cli.new"
  chmod 644 "$STATE/cli.new/mandu.mjs" "$STATE/cli.new/mandu.mjs.sha256"
  rm -rf "$STATE/cli.old"
  if [ -d "$STATE/cli" ]; then mv "$STATE/cli" "$STATE/cli.old"; fi
  mv "$STATE/cli.new" "$STATE/cli"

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
    # 묶은 mandu 명령을 /cli/ 아래로 내려 준다.
    echo "MANDU_CLI_DIR=$STATE/cli"
    if [ -f "$CONFIG/github.json" ]; then
      printf 'MANDU_GITHUB_FILE=%s\n' "$CONFIG/github.json"
    fi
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

# AI 팀원 계정과, 화면을 보는 데만 쓰는 읽기 전용 세션을 발급한다. 자세한 조건은 agent-session.mjs 의 설명을 본다.
# 쓰기(업무 등록, 결과 적기, 그림 붙이기)는 이 세션으로 되지 않는다. agent-token 으로 발급한 토큰과 워커 주소로 한다.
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

# AI 팀원 토큰. AI 팀원은 이 토큰으로 워커 주소(/worker/v1)를 쓴다. 토큰은 서버에 묶이고, 이 명령의 토큰은 그 계정의 dev-host 서버에 묶인다.
#   - 다른 서버는 등록 코드로 붙인다(agent-enroll-code 와 그 서버의 mandu enroll). 이 명령은 Mandu 가 도는 이 서버와, 화면을 쓸 수 없을 때의 수단이다.
#   - 토큰은 운영자 명령(마이그레이션 계정)이 만든다. 명령의 인수나 환경 변수로 넘기지 않고 화면에도 내보내지 않는다.
#   - 본인만 읽는 파일($CONFIG/agent-<이름>.token, 0600)에만 쓴다. DB에는 지문만 남는다.
#   - 같은 OS 계정의 다른 프로세스는 이 파일을 읽을 수 있다(받아들인 가정. docs/14의 AI-2).
cmd_agent_token() {
  local action=${1:-} name=${2:-}
  case "$action" in
    issue|revoke|check) [[ "$name" =~ ^[a-z0-9][a-z0-9-]{0,35}$ ]] || die "이름이나 AI 계정 코드를 주세요. 예: agent-token $action claude" ;;
    list) [ -z "$name" ] || [[ "$name" =~ ^[a-z0-9][a-z0-9-]{0,35}$ ]] || die "이름이나 AI 계정 코드가 아닙니다." ;;
    *) die "사용법: agent-token issue <이름> [메모] | list [이름] | revoke <이름> [토큰 번호] | check <이름>" ;;
  esac
  local file="$CONFIG/agent-$name.token"
  case "$action" in
    issue)
      # 이 서버에는 계정마다 토큰 파일이 하나뿐이다. 새 토큰을 파일에 쓴 뒤 이 서버(dev-host)에서 전에 쓰던 토큰을 회수한다(--replace).
      # 같은 계정의 다른 서버에 붙은 토큰은 건드리지 않는다.
      if [ -n "${3:-}" ]; then admin agent token issue "$name" --out "$file" --replace --note "$3"; else admin agent token issue "$name" --out "$file" --replace; fi
      echo "MCP 설정의 MANDU_TOKEN_FILE 에 이 파일의 경로를 적으세요. 이 서버에서 전에 쓰던 토큰은 회수했습니다."
      echo "이미 등록한 MCP 는 다시 등록하지 않아도 됩니다(호출마다 이 파일을 다시 읽습니다). 처음이면: dev-host.sh mcp $name"
      ;;
    list) if [ -n "$name" ]; then admin agent token list "$name"; else admin agent token list; fi ;;
    revoke) if [ -n "${3:-}" ]; then admin agent token revoke "$name" "$3"; else admin agent token revoke "$name"; fi ;;
    check)
      load_site
      [ -f "$file" ] || die "$file 이 없습니다. 먼저 agent-token issue $name 을 실행하세요."
      [ "$(stat -c %a "$file")" = 600 ] || die "$file 의 권한이 600이 아닙니다."
      # 토큰을 명령의 인수로 넘기지 않는다(프로세스 목록에 보인다). 헤더를 표준 입력으로 준다.
      local header url code
      header="Authorization: Bearer $(tr -d '[:space:]' < "$file")"
      for url in "http://127.0.0.1:${MANDU_API_PORT}/worker/v1/me" "https://${MANDU_HOST}/worker/v1/me"; do
        code=$(printf '%s\n' "$header" | curl -sS -m 10 -o /dev/null -w '%{http_code}' -H @- "$url" || true)
        case "$code" in
          200) echo "인증됨(200): $url" ;;
          401) echo "거절됨(401): $url  토큰이 끝났거나 회수됐거나 서버가 끊겼거나, 앞단의 프록시가 Authorization 헤더를 넘기지 않습니다." ;;
          *) echo "응답 $code: $url" ;;
        esac
      done
      ;;
  esac
}

# AI 팀원이 붙은 서버를 보고 끊는다. 끊으면 그 서버의 토큰만 끝나고 다른 서버는 그대로다.
cmd_agent_device() {
  local action=${1:-} name=${2:-}
  case "$action" in
    list)
      [ -z "$name" ] || [[ "$name" =~ ^[a-z0-9][a-z0-9-]{0,35}$ ]] || die "이름이나 AI 계정 코드가 아닙니다."
      if [ -n "$name" ]; then admin agent device list "$name"; else admin agent device list; fi
      ;;
    disconnect)
      [[ "$name" =~ ^[a-z0-9][a-z0-9-]{0,35}$ ]] || die "이름이나 AI 계정 코드를 주세요. 예: agent-device disconnect claude dev3"
      [ -n "${3:-}" ] || die "끊을 서버의 번호나 이름을 주세요. 목록은 agent-device list $name"
      admin agent device disconnect "$name" "$3"
      ;;
    *) die "사용법: agent-device list [이름] | disconnect <이름> <서버 번호나 이름>" ;;
  esac
}

# 다른 서버를 붙이는 일회용 등록 코드를 만든다(10분, 한 번). 화면이 생기기 전의 수단이다.
#   - 코드는 이 명령이 만들어 한 번만 보여 준다. 명령의 인수나 환경 변수로 넘기지 않는다. DB에는 지문만 남는다.
#   - 붙일 서버의 mandu enroll 이 물어볼 때 붙여 넣는다. 화면 기록에 남기지 않는다.
cmd_agent_enroll_code() {
  local name=${1:-} mode=${2:-} target=${3:-}
  [[ "$name" =~ ^[a-z0-9][a-z0-9-]{0,35}$ ]] || die "이름이나 AI 계정 코드를 주세요. 예: agent-enroll-code claude new dev3"
  [ -n "$target" ] || die "사용법: agent-enroll-code <이름> new <새 서버의 이름> | reattach <서버 번호나 이름>"
  load_site
  case "$mode" in
    new) admin agent enroll-code "$name" --name "$target" ;;
    reattach) admin agent enroll-code "$name" --device "$target" ;;
    *) die "사용법: agent-enroll-code <이름> new <새 서버의 이름> | reattach <서버 번호나 이름>" ;;
  esac
  echo
  echo "붙일 서버에서(Node 20.19 이상):"
  echo "  mkdir -p ~/.local/share/mandu && curl -fsS https://${MANDU_HOST}/cli/mandu.mjs -o ~/.local/share/mandu/mandu.mjs"
  echo "  node ~/.local/share/mandu/mandu.mjs enroll --url https://${MANDU_HOST}"
  echo "Codex 나 Antigravity 에서 쓸 AI 팀원이면 끝에 --tool codex 나 --tool antigravity 를 더하세요."
}

# 도구의 이름을 확인한다. 주지 않으면 Claude Code 다.
tool_of() {
  case "${1:-claude}" in
    claude|codex|antigravity) printf '%s' "${1:-claude}" ;;
    *) die "도구는 claude, codex, antigravity 가운데 하나입니다." ;;
  esac
}

# MCP 업무 도구(mandu mcp)를 AI 도구에 등록하는 명령을 보여 준다. 등록을 대신 하지 않고, 토큰 파일을 읽지도 않는다.
# 명령에는 토큰 파일의 경로만 들어간다. node 는 저장소의 .nvmrc 에 맞는 것의 절대 경로를 적는다(AI 도구가 띄울 때의 PATH 와 무관하게).
# Codex 와 Antigravity 는 mandu mcp install 이 도구의 정식 자리에 등록한다. 저장소를 다시 빌드해도 끊기지 않게 setup 이 복사해 둔 사본을 부른다.
cmd_mcp() {
  local name=${1:-} tool
  tool=$(tool_of "${2:-}")
  [[ "$name" =~ ^[a-z0-9][a-z0-9-]{0,35}$ ]] || die "이름이나 AI 계정 코드를 주세요. 예: mcp claude"
  load_site
  use_project_node
  if [ "$tool" != claude ]; then
    show_install mcp "$name" "$tool"
    return
  fi
  local file="$CONFIG/agent-$name.token" cli="$REPO/apps/worker/dist/cli.js"
  [ -f "$file" ] || echo "아직 $file 이 없습니다. 먼저 agent-token issue $name 을 실행하세요." >&2
  [ -f "$cli" ] || echo "아직 $cli 이 없습니다. 저장소에서 npm run build -w @mandu/worker 를 실행하세요." >&2
  echo "저장소 폴더($REPO)에서 아래 명령을 실행하세요:"
  echo
  # 경로에 공백이 있어도 붙여 넣은 명령이 깨지지 않게 따옴표를 붙여 적는다.
  printf 'claude mcp add --scope local mandu -e MANDU_URL=https://%s -e MANDU_TOKEN_FILE=%q -- %q %q mcp\n' "$MANDU_HOST" "$file" "$(command -v node)" "$cli"
  echo
  echo "확인: claude mcp list   지우기: claude mcp remove mandu"
}

# 작업 과정 기록(mandu hook)을 AI 도구의 사용자 설정에 더하는 명령을 보여 준다. 설정을 대신 바꾸지 않고, 토큰 파일을 읽지도 않는다.
# 훅은 도구를 쓸 때마다 불리므로 저장소의 빌드 결과가 아니라 setup 이 복사해 둔 사본을 부른다. 개발 중에 다시 빌드해도 끊기지 않는다.
# 이 서버의 토큰 파일은 mandu enroll 의 기본 자리가 아니라서 경로를 함께 적는다. 훅의 명령에도 이 경로가 들어간다(값은 들어가지 않는다).
cmd_hooks() {
  local name=${1:-} tool
  tool=$(tool_of "${2:-}")
  [[ "$name" =~ ^[a-z0-9][a-z0-9-]{0,35}$ ]] || die "이름이나 AI 계정 코드를 주세요. 예: hooks claude"
  load_site
  use_project_node
  show_install hooks "$name" "$tool"
}

# 사본의 mandu.mjs 로 설치하고 되돌리는 명령을 적는다. $1 은 mcp 나 hooks.
show_install() {
  local what=$1 name=$2 tool=$3 option=
  local file="$CONFIG/agent-$name.token" cli="$STATE/cli/mandu.mjs"
  [ "$tool" = claude ] || option=" --tool $tool"
  [ -f "$file" ] || echo "아직 $file 이 없습니다. 먼저 agent-token issue $name 을 실행하세요." >&2
  [ -f "$cli" ] || echo "아직 $cli 이 없습니다. 먼저 setup 을 실행하세요." >&2
  echo "아래 명령을 실행하세요. 바뀔 설정을 먼저 보이고 확인을 받습니다:"
  echo
  printf '%q %q %s install%s --url https://%s --token-file %q\n' "$(command -v node)" "$cli" "$what" "$option" "$MANDU_HOST" "$file"
  echo
  echo "되돌리기:"
  printf '%q %q %s remove%s\n' "$(command -v node)" "$cli" "$what" "$option"
  if [ "$tool" = codex ] && [ "$what" = hooks ]; then
    echo
    echo "설치한 뒤 codex 를 열어 훅 확인 화면이나 /hooks 에서 신뢰해야 켜집니다."
  fi
}

case "${1:-}" in
  setup) cmd_setup ;;
  mcp) shift; cmd_mcp "$@" ;;
  hooks) shift; cmd_hooks "$@" ;;
  agent-create) shift; admin agent create "$@" ;;
  agent-session) shift; cmd_agent_session "$@" ;;
  agent-token) shift; cmd_agent_token "$@" ;;
  agent-device) shift; cmd_agent_device "$@" ;;
  agent-enroll-code) shift; cmd_agent_enroll_code "$@" ;;
  accounts) admin accounts ;;
  grant) shift; admin grant "$@" ;;
  agent-manager) shift; admin agent set-manager "$@" ;;
  switch) cmd_switch ;;
  rollback) cmd_rollback ;;
  status) cmd_status ;;
  *) sed -n '2,55p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
