#!/usr/bin/env bash
set -euo pipefail

# Install pinned external Agent Skills from GitHub into .agents/skills/
# Usage:
#   bash scripts/install-skills.sh              # install all missing skills
#   bash scripts/install-skills.sh --force      # reinstall all skills
#   bash scripts/install-skills.sh mcp-builder  # install specific skill(s)

root="$(cd "$(dirname "$0")/.." && pwd)"
dest="$root/.agents/skills"
mkdir -p "$dest"

python3 - "$dest" "$@" <<'PY'
import io, os, shutil, sys, tarfile, urllib.request
from pathlib import Path

SKILLS = [
    ("diagram-design", "cathrynlavery/diagram-design", "70eafe3b5ab4637a3a6fb6a18b5dc1d4f961c3bc", "skills/diagram-design"),
    ("supabase-postgres-best-practices", "supabase/agent-skills", "c9be0e931b7930f7d02126d04774d904c381e7d7", "skills/supabase-postgres-best-practices"),
    ("mcp-builder", "anthropics/skills", "c82f95bc9d46711013adb11f692bcd915f559ce0", "skills/mcp-builder"),
    ("frontend-design", "anthropics/skills", "c82f95bc9d46711013adb11f692bcd915f559ce0", "skills/frontend-design"),
    ("ui-ux-pro-max", "nextlevelbuilder/ui-ux-pro-max-skill", "1752d28c14474ef8e2240e8732898e0fe8de7c71", ".claude/skills/ui-ux-pro-max"),
    ("unslop", "heydamir/unslop", "7b01aa91a3f0074dadc00d6d4b3d098ab12dcbfd", "skills/unslop"),
    ("webapp-testing", "anthropics/skills", "c82f95bc9d46711013adb11f692bcd915f559ce0", "skills/webapp-testing"),
    ("react-best-practices", "vercel-labs/agent-skills", "18e8440f8e9eebe072fe1617bf19af957e942a97", "skills/react-best-practices"),
    ("web-design-guidelines", "vercel-labs/agent-skills", "18e8440f8e9eebe072fe1617bf19af957e942a97", "skills/web-design-guidelines"),
    ("security-best-practices", "openai/skills", "49f948faa9258a0c61caceaf225e179651397431", "skills/.curated/security-best-practices"),
    ("security-threat-model", "openai/skills", "49f948faa9258a0c61caceaf225e179651397431", "skills/.curated/security-threat-model"),
    ("security-audit", "cloudflare/security-audit-skill", "ff8913ca900023b4b50b7d0db54fb9c321d7d29f", "skills/security-audit"),
    ("differential-review", "trailofbits/skills", "c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5", "plugins/differential-review/skills/differential-review"),
    ("owasp-security", "agamm/claude-code-owasp", "1ae29cb22518560e3625d77f2ae64f61647d9201", ".claude/skills/owasp-security"),
]

dest = Path(sys.argv[1])
args = sys.argv[2:]
force = "--force" in args
requested = [a for a in args if a != "--force"]

by_name = {s[0]: s for s in SKILLS}
if requested:
    unknown = [n for n in requested if n not in by_name]
    if unknown:
        sys.exit(f"알 수 없는 스킬: {', '.join(unknown)}\n지원 목록: {', '.join(by_name)}")
    selected = [by_name[n] for n in requested]
else:
    selected = SKILLS

# Group downloads by (repo, sha) so each GitHub archive is fetched at most once
to_install = []
for item in selected:
    name = item[0]
    target = dest / name
    if not force and (target / "SKILL.md").is_file():
        print(f"[SKIP] {name} (이미 설치됨: {target})")
    else:
        to_install.append(item)

if not to_install:
    print("모든 대상 스킬이 이미 설치되어 있습니다.")
    sys.exit(0)

archive_cache = {}
headers = {"User-Agent": "mandu-skill-installer"}

for name, repo, sha, subpath in to_install:
    key = (repo, sha)
    if key not in archive_cache:
        url = f"https://codeload.github.com/{repo}/tar.gz/{sha}"
        print(f"[FETCH] {repo}@{sha[:12]} ...")
        req = urllib.request.Request(url, headers=headers)
        archive_cache[key] = urllib.request.urlopen(req, timeout=30).read()

    raw = archive_cache[key]
    target = dest / name
    tmp = dest / f".{name}.tmp"
    if tmp.exists():
        shutil.rmtree(tmp)
    tmp.mkdir(parents=True, exist_ok=True)

    extracted = 0
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tf:
        for member in tf.getmembers():
            parts = member.name.split("/", 1)
            if len(parts) < 2:
                continue
            rel_in_repo = parts[1]
            prefix = subpath.rstrip("/") + "/"
            if not rel_in_repo.startswith(prefix):
                continue
            rel = rel_in_repo[len(prefix):]
            if not rel or ".." in Path(rel).parts:
                continue
            out_path = tmp / rel
            if member.isdir():
                out_path.mkdir(parents=True, exist_ok=True)
            elif member.isfile():
                out_path.parent.mkdir(parents=True, exist_ok=True)
                src_f = tf.extractfile(member)
                if src_f is not None:
                    out_path.write_bytes(src_f.read())
                    if member.mode & 0o111:
                        out_path.chmod(out_path.stat().st_mode | 0o111)
                    extracted += 1

    if not (tmp / "SKILL.md").is_file():
        shutil.rmtree(tmp)
        sys.exit(f"[FAIL] {name}: {subpath}/SKILL.md 를 찾을 수 없습니다.")

    if target.exists():
        shutil.rmtree(target)
    tmp.rename(target)
    print(f"[OK] {name} ({extracted} files -> {target})")
PY
