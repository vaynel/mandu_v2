#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
skills="$root/.agents/skills"
installer="${CODEX_HOME:-$HOME/.codex}/skills/.system/skill-installer/scripts/install-skill-from-github.py"
if [[ -f "$skills/diagram-design/SKILL.md" ]]; then
  printf 'diagram-design 설치 경로: %s\n' "$skills/diagram-design"
  exit 0
fi

python3 "$installer" --repo cathrynlavery/diagram-design \
  --ref 70eafe3b5ab4637a3a6fb6a18b5dc1d4f961c3bc \
  --path skills/diagram-design --dest "$skills"
