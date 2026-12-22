"""Update the top-level Markdown contents using DocToc's GitHub mode."""

import argparse
import re
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]


def format_toc(match):
    # Keep Korean anchors readable and use the chapter number as the list marker.
    block = re.sub(r"\]\(#[^)]+\)", lambda link: unquote(link[0]), match[0])
    return re.sub(r"^- \[(\d+)\. ", r"\1. [", block, flags=re.M)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="report stale contents without writing")
    args = parser.parse_args()
    files = [ROOT / "README.md", ROOT / "AGENTS.md", *sorted((ROOT / "docs").rglob("*.md"))]
    stale = []
    with tempfile.TemporaryDirectory() as tmp:
        # Work on copies so a failed run or a CI check never edits the originals.
        copies = {}
        for i, path in enumerate(files):
            copy = Path(tmp) / f"{i}.md"
            copy.write_bytes(path.read_bytes())
            copies[path] = copy

        subprocess.run([
            "npx", "--yes", "--ignore-scripts", "doctoc@2.5.0", "--github",
            "--minlevel", "2", "--maxlevel", "2", "--title", "**목차**",
            "--toc-pragma-style", "compact", "--toc-location", "before",
            "--loglevel", "warn", tmp,
        ], check=True)

        for path, copy in copies.items():
            updated = re.sub(
                r"<!-- START doctoc -->.*?<!-- END doctoc -->",
                format_toc,
                copy.read_text(encoding="utf-8"), count=1, flags=re.S,
            )
            if updated != path.read_text(encoding="utf-8"):
                stale.append(str(path.relative_to(ROOT)))
                if not args.check:
                    path.write_text(updated, encoding="utf-8")

    if stale:
        print("목차 갱신 대상", *stale, sep="\n")
        if args.check:
            raise SystemExit("python3 scripts/toc.py 명령으로 목차를 갱신하세요.")
    else:
        print("모든 목차가 본문 제목과 일치합니다.")


if __name__ == "__main__":
    main()
