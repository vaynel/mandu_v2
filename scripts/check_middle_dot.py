"""Fail when a tracked text file contains the middle dot (U+00B7)."""

import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIDDLE_DOT = "\u00b7"

# 이전 시안과 통합 PDF는 고치지 않는다.
SKIP_DIRS = ("design/",)
# 그림과 글꼴 같은 이진 파일, 자동으로 만들어지는 잠금 파일.
SKIP_SUFFIXES = (".pdf", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".woff", ".woff2", ".lock")
SKIP_NAMES = ("package-lock.json",)
# 이미 적용한 마이그레이션은 내용이 바뀌면 체크섬이 달라져 실행이 거절된다. 새 마이그레이션은 검사한다.
APPLIED_MIGRATIONS = (
    "packages/db/migrations/003_project_start.sql",
    "packages/db/migrations/004_tasks.sql",
    "packages/db/migrations/005_invitation_review_fixes.sql",
    "packages/db/migrations/008_task_review_fixes.sql",
    "packages/db/migrations/009_team_roles.sql",
    "packages/db/migrations/010_task_links.sql",
    "packages/db/migrations/012_task_result.sql",
)


def skipped(name):
    return (
        name.startswith(SKIP_DIRS)
        or name.lower().endswith(SKIP_SUFFIXES)
        or name.rsplit("/", 1)[-1] in SKIP_NAMES
        or name in APPLIED_MIGRATIONS
    )


def main():
    listed = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, check=True, capture_output=True).stdout
    found = []
    for name in sorted(filter(None, listed.decode("utf-8").split("\0"))):
        path = ROOT / name
        if skipped(name) or not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue  # 글이 아닌 파일
        for number, line in enumerate(text.splitlines(), 1):
            if MIDDLE_DOT in line:
                found.append(f"{name}:{number}: {line.strip()[:120]}")

    if found:
        print("가운뎃점이 남은 곳", *found, sep="\n")
        raise SystemExit("가운뎃점을 쉼표나 '와', '및' 같은 말로 풀어 쓰세요. (AGENTS.md 4.1)")
    print("가운뎃점이 없습니다.")


if __name__ == "__main__":
    main()
