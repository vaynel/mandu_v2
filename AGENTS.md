# 개발 및 문서 작성 규칙

<!-- START doctoc -->
**목차**

1. [적용 범위](#1-적용-범위)
2. [문서 체계](#2-문서-체계)
3. [제목과 목차](#3-제목과-목차)
4. [본문 작성](#4-본문-작성)
5. [표와 다이어그램](#5-표와-다이어그램)
6. [완료 전 검증](#6-완료-전-검증)
7. [개발 스킬 관리](#7-개발-스킬-관리)
8. [병합과 배포](#8-병합과-배포)

<!-- END doctoc -->

## 1. 적용 범위

- Mandu 개발 중 사람이 작성하거나 AI가 생성하거나 수정하는 프로젝트 문서와 모든 다이어그램에 적용한다.
- 기존 문서를 수정할 때도 아래 위계와 표기 방식을 유지한다.
- 기획 문서는 Markdown 원본을 기준으로 관리하며 통합 PDF를 생성하거나 갱신하지 않는다.
- 인용한 원문과 외부에서 설치한 스킬은 원래 형식을 보존한다.

## 2. 문서 체계

### 2.1 문서별 책임

- 문서마다 독자가 확인할 질문과 목적을 하나로 정한다.
- 상위 문서는 범위와 연결 관계를 설명하고 하위 문서는 상세 동작을 정의한다.
- 같은 규칙은 한 문서에서만 정의한다. 다른 곳에서는 필요한 요약과 해당 절의 링크를 제공한다.

*표 1. 문서 위계와 기준 문서*

| 위계 | 문서 | 작성 범위 |
| --- | --- | --- |
| 최상위 | [Mandu](README.md) | 제품 소개, 문서 탐색, 설계 참고 자료 |
| 상위 | [제품 요구사항 정의서](docs/01-제품-요구사항-정의서.md) | 제품 목표, 기능 범위, 비기능 요구사항과 통합 완료 기준 |
| 하위 | [AI 팀 기능 명세서](docs/02-AI-팀-기능-명세서.md) | 역할, 실행, 의사결정, 맥락 관리와 인계 조건 |
| 하위 | [LLM Wiki 기능 명세서](docs/03-LLM-Wiki-기능-명세서.md) | 문서 관리, 지식 갱신, 검색, 출처와 접근 권한 |
| 기술 조사 | [개발 도구 조사서](docs/04-개발-도구-조사서.md) | 오픈소스 선정 근거와 확인한 범위 |
| 운영 계획 | [버전 관리와 복구 계획](docs/05-버전-관리와-복구-계획.md) | 배포, 백업과 이전 버전 복구 |
| 시스템 설계 | [AI Orchestrator 설계서](docs/06-AI-Orchestrator-설계서.md) | 실행 상태, 권한 집행과 도구 연동 |
| 기술 조사 | [Paperclip 재사용 검토서](docs/07-Paperclip-재사용-검토서.md) | AI 팀과 Wiki에서 재사용할 기능, 직접 개발할 부분과 검증 조건 |
| 시스템 설계 | [Mandu Worker 연동 설계서](docs/08-Mandu-Worker-연동-설계서.md) | 개발 서버 연결, MCP 업무 도구, Hooks 활동 기록과 재접속 |
| 시스템 설계 | [데이터 모델과 API 설계서](docs/09-데이터-모델과-API-설계서.md) | 실행권과 버전, 출처 계보, 웹, 워커, MCP 통신 규약 |
| 기능 명세 | [프로젝트와 업무 관리 기능 명세서](docs/10-프로젝트와-업무-관리-기능-명세서.md) | 구성원 권한, 칸반, 일정, 알림과 핵심 화면 |
| 개발 계획 | [MVP 개발 계획](docs/11-MVP-개발-계획.md) | 구현 순서, 작업별 선행 조건과 검증 계획 |
| 화면 설계 | [디자인 가이드](docs/12-디자인-가이드.md) | 색, 여백, 글자의 값과 화면 요소의 모양, 자동 검사 |
| 학습 자료 | [시큐어코딩 학습 문서](docs/13-시큐어코딩-학습-문서.md) | 웹 서비스의 흔한 약점, Mandu의 해당 코드와 지금의 방어, 실제 리뷰 사례 |
| 보안 기준 | [시큐어코딩 기준](docs/14-시큐어코딩-기준.md) | 코드를 짜고 리뷰할 때 지킬 규칙, 확인 방법, 변경 절차와 지키지 않고 있는 것 |
| 공통 | 개발 및 문서 작성 규칙 | 저장소 전반의 작성 및 검증 방법 |

### 2.2 문서별 구성

- 제품 요구사항 정의서는 제품 개요, 제품 구성, 기능 요구사항, 비기능 요구사항, MVP 개발 범위, 완료 기준 순으로 작성한다.
- 기능 명세서는 개요로 시작하고 기능별 동작, 판단 조건과 예외를 설명한 뒤 검증 기준으로 마친다.
- 새 명세서를 추가하면 README의 문서 안내와 제품 요구사항 정의서의 관련 기능에서 연결한다.
- 사용 예시는 필요한 문서 한 곳의 별도 절이나 부록에 둔다. 예시의 수치와 선택을 제품 공통 정책으로 확대하지 않는다.

### 2.3 문서 파일명

- `docs/`의 Markdown 파일명은 읽는 순서 두 자리와 문서 제목을 하이픈으로 연결한다.
- 예를 들어 제품 요구사항 정의서는 `01-제품-요구사항-정의서.md`로 저장한다.
- 저장소의 진입점인 `README.md`와 개발 지침인 `AGENTS.md`는 기존 이름을 유지한다.
- 파일명을 바꾸면 문서 간 상대 링크와 목차를 함께 확인한다.

## 3. 제목과 목차

### 3.1 제목 위계

- 문서 제목과 소제목은 대상과 범위가 드러나는 짧은 명사형으로 쓴다.
- 장은 1부터 순서대로 번호를 매긴다. 하위 번호는 상위 번호를 이어받고 새 장이나 절에서 1부터 다시 시작한다.
- 제목 단계를 건너뛰지 않는다. 표와 그림의 설명은 제목으로 등록하지 않는다.

*표 2. Markdown 제목 단계와 번호 표기*

| 단계 | 표기 예시 | 용도 |
| --- | --- | --- |
| H1 | `# AI 팀 기능 명세서` | 문서 전체 제목, 번호 없이 한 번만 사용 |
| H2 | `## 5. 컨텍스트 관리` | 목차에 표시할 주요 장 |
| H3 | `### 5.1 컨텍스트 사용량` | 기능 단위의 세부 절 |
| H4 | `#### 5.1.1 잔여량 계산` | 한 절을 더 나눌 필요가 있을 때만 사용 |

### 3.2 목차 관리

- 제목 바로 아래에 주요 장으로 이동하는 번호 목차를 둔다. 세부 절은 GitHub의 **Outline**에서 확인한다.
- 목차는 본문의 H2에서 자동 생성한다. 먼저 본문 번호와 제목을 고치고 저장소 루트에서 `python3 scripts/toc.py`를 실행한다.
- 이 명령은 Python 3와 Node.js의 npx를 사용한다. 첫 실행 시 [DocToc](https://github.com/thlorenz/doctoc)을 내려받는다.
- 장이나 절의 번호와 제목을 바꾸면 다른 문서의 링크와 README의 문서명도 확인한다.

## 4. 본문 작성

### 4.1 문장과 줄바꿈

- 한국어 개조식으로 한 항목에 한 가지 내용만 쓴다.
- 각 장이나 절의 본문은 가급적 3~5줄 이내로 정리한다. 표와 다이어그램은 줄 수에서 제외한다.
- 의미 단위로 줄을 바꾸고 제목, 목록, 표, 그림 사이에 빈 줄을 둔다.
- 내용이 길어지면 소제목을 나누고, 비교하기 쉬운 정보는 표로 정리한다.
- 문서와 화면의 글에 가운뎃점을 쓰지 않는다. 쉼표나 "와", "및" 같은 말로 풀어 쓴다.

### 4.2 요구사항과 검증 기준

- 누가 어떤 조건에서 무엇을 하는지 명시한다. 제안과 확정 사항, 구현 결과를 구분한다.
- 사람이 결정할 일과 AI에 위임한 범위를 구분하고 중단 및 재개 조건을 적는다.
- 검증 항목마다 재현할 상황과 관찰 가능한 기대 결과를 짝지어 작성한다.

### 4.3 사람이 읽는 Wiki

- 본문만 읽어도 결론, 적용 대상, 이유와 다음 행동을 알 수 있게 쓴다.
- 확정된 결정, 테스트 결과와 실제 적용 여부를 구분하고 미확인 사항을 명시한다.
- 내부 식별자나 주소를 링크 이름으로 쓰지 않는다. 관련 문장 옆에 원문 제목이나 소제목을 붙인다.
- 독자에게 보여 줄 내용은 [LLM Wiki의 본문 구성](docs/03-LLM-Wiki-기능-명세서.md#32-본문-구성)을 따른다.

## 5. 표와 다이어그램

### 5.1 번호와 설명

- 표와 그림은 문서마다 각각 1번부터 등장 순서대로 번호를 매긴다.
- 표 위에 `*표 1. 페르소나 설정 항목*`, 그림 아래에 `*그림 1. 업무 인계 과정*` 형식으로 설명을 붙인다.
- 제목만으로 무엇을 비교하거나 어떤 흐름을 보여 주는지 알 수 있게 쓴다.
- 그림에는 순서, 주요 분기와 결과를 설명하는 대체 텍스트를 제공한다.

### 5.2 다이어그램 제작

- 업무 순서, 역할 간 인계, 조건 분기, 구조와 데이터 흐름을 그림으로 보는 편이 명확할 때 다이어그램을 넣는다.
- 모든 다이어그램의 작성과 수정에는 [diagram-design](https://github.com/cathrynlavery/diagram-design) 스킬을 사용한다. Mermaid나 문자 그림으로 대체하지 않는다.
- 스킬이 없으면 저장소 루트에서 `bash scripts/install-diagram-design.sh`를 실행한다.
- `.agents/skills/diagram-design/SKILL.md`와 해당 유형의 지침을 읽고, 밝은 배경과 주황색 강조가 있는 기본 스타일을 적용한다.
- HTML 원본과 SVG, 본문용 PNG를 `docs/diagrams/`에 확장자만 다르게 저장한다. Markdown 본문에는 PNG를 상대 경로로 삽입하고 그림 설명 옆에 크게 보기 링크를 둔다.

## 6. 완료 전 검증

### 6.1 문서 검증

- `python3 scripts/toc.py --check`로 README, AGENTS와 docs 아래 Markdown의 목차를 검사한다. GitHub의 푸시와 풀 리퀘스트에서도 같은 검사를 실행한다.
- `python3 scripts/check_middle_dot.py`로 저장소의 글 파일에 가운뎃점이 남았는지 검사한다. GitHub의 푸시와 풀 리퀘스트에서도 같은 검사를 실행한다.
- 장과 절의 번호, 표와 그림의 번호, 목차와 문서 간 링크가 실제 대상과 일치하는지 확인한다.
- 렌더링한 문서에서 줄바꿈, 표, 그림과 설명의 위치를 확인한다.

### 6.2 다이어그램 검증

- 스킬 폴더에서 `scripts/self_check.py`와 `scripts/verify_geometry.py`로 HTML 원본을 검사한다.
- 원본을 변경할 때마다 `scripts/export_svg.py --system-fonts`로 SVG를, `scripts/export_png.py`로 본문용 PNG를 2배 해상도로 다시 만든다.
- 렌더링한 그림에서 한글 잘림, 라벨 겹침, 화살표 방향과 본문 일치 여부를 확인한다.

### 6.3 화면 검증

- `apps/web`의 화면을 만들거나 고치기 전에 [디자인 가이드](docs/12-디자인-가이드.md)를 읽는다. 값이나 요소가 모자라면 화면에서 임시로 만들지 않고 가이드에 먼저 등록한다
- `npm run lint:design`으로 값, 요소와 대비를 검사한다. 검사를 끄는 주석이나 예외로 통과시키지 않는다
- 값 파일을 고쳤으면 `npm run design`으로 가이드의 표와 견본 화면의 목록을 다시 만든다

## 7. 개발 스킬 관리

### 7.1 스킬 설치와 버전 고정

- 외부에서 가져오는 개발과 문서 스킬은 저장소 루트에서 `bash scripts/install-skills.sh`를 실행해 `.agents/skills/`에 설치한다.
- 설치 스크립트는 모든 스킬을 검토한 Git 커밋 해시에 고정하며, `.agents/skills/`는 `.gitignore`로 제외해 외부 원문을 저장소에 중복 보관하지 않는다.
- 필요한 스킬이 로컬에 없으면 해당 영역 작업을 시작하기 전에 먼저 설치하고, 설치된 스킬 파일의 원문은 임의로 수정하지 않는다.

### 7.2 작업별 필수 참고 스킬

- AI는 아래 표의 작업 영역에 해당하는 코드를 작성, 수정하거나 검수하기 전에 반드시 해당 스킬의 `.agents/skills/<스킬명>/SKILL.md`를 먼저 읽고 기준을 적용한다.
- 기존 `scripts/install-diagram-design.sh`는 `diagram-design` 단독 설치용으로 유지하며, 전체 개발 스킬 일괄 설치에는 `scripts/install-skills.sh`를 사용한다.

*표 3. Mandu 개발과 문서 작업에 필수로 참고할 Git 스킬*

| 스킬명 | GitHub 저장소와 고정 커밋 | 경로 | 필수 참고 시점 |
| --- | --- | --- | --- |
| `diagram-design` | [cathrynlavery/diagram-design](https://github.com/cathrynlavery/diagram-design) (`70eafe3b5ab4`) | `skills/diagram-design` | 문서, 업무, Wiki 다이어그램의 작성, 수정과 검증 |
| `supabase-postgres-best-practices` | [supabase/agent-skills](https://github.com/supabase/agent-skills) (`c9be0e931b79`) | `skills/supabase-postgres-best-practices` | `packages/db` 스키마, 마이그레이션, 인덱스, RLS 행 보안, 락과 쿼리 작성 |
| `mcp-builder` | [anthropics/skills](https://github.com/anthropics/skills) (`c82f95bc9d46`) | `skills/mcp-builder` | `apps/worker`의 `mandu mcp` 도구 구현, 스키마 검증과 오류 응답 설계 |
| `react-best-practices` | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) (`18e8440f8e9e`) | `skills/react-best-practices` | `apps/web`의 React 컴포넌트 구조, 상태, 데이터 조회와 렌더링 최적화 |
| `frontend-design` | [anthropics/skills](https://github.com/anthropics/skills) (`c82f95bc9d46`) | `skills/frontend-design` | 칸반, 업무 상세, 결정함, Wiki 비교 등 핵심 화면 레이아웃과 시각 구현 |
| `ui-ux-pro-max` | [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) (`1752d28c1447`) | `.claude/skills/ui-ux-pro-max` | `apps/web`의 UI/UX 디자인 시스템, 정보 구조, 색상, 타이포그래피와 상호작용 설계 |
| `unslop` | [heydamir/unslop](https://github.com/heydamir/unslop) (`7b01aa91a3f0`) | `skills/unslop` | `apps/web` 구현하거나 다듬을 때 AI 생성 티가 나는 상투적 UI 제거, 간격, 위계, 디테일 마감 |
| `web-design-guidelines` | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) (`18e8440f8e9e`) | `skills/web-design-guidelines` | `apps/web` 구현 후 접근성, 키보드 이동, 포커스 상태와 UX 점검 |
| `webapp-testing` | [anthropics/skills](https://github.com/anthropics/skills) (`c82f95bc9d46`) | `skills/webapp-testing` | `tests/acceptance`의 Playwright 기반 로컬 웹 앱 동작과 인수 시나리오 검증 |
| `security-best-practices` | [openai/skills](https://github.com/openai/skills) (`49f948faa925`) | `skills/.curated/security-best-practices` | `apps/api`, `apps/web`, `apps/worker`의 인증, 권한, 파일 스트리밍과 입력 검증 리뷰 |
| `security-threat-model` | [openai/skills](https://github.com/openai/skills) (`49f948faa925`) | `skills/.curated/security-threat-model` | Keycloak, RLS, mTLS 워커, OpenBao, AI 도구 간 신뢰 경계와 공격 경로 위협 모델링 |
| `security-audit` | [cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill) (`ff8913ca9000`) | `skills/security-audit` | 마일스톤 완료 시 `apps/api`, `apps/worker`, `apps/renderer` 코드베이스 종합 보안 감사 |
| `differential-review` | [trailofbits/skills](https://github.com/trailofbits/skills) (`c8b882174a4a`) | `plugins/differential-review/skills/differential-review` | 인증, 권한, 실행권과 파일 서빙 변경 PR의 보안 회귀 집중 리뷰 |
| `owasp-security` | [agamm/claude-code-owasp](https://github.com/agamm/claude-code-owasp) (`1ae29cb22518`) | `.claude/skills/owasp-security` | OWASP Top 10:2025, ASVS 5.0 및 LLM과 에이전트의 프롬프트 인젝션, 권한 우회 점검 |

### 7.3 적용 우선순위

- 외부 스킬의 지침이 Mandu의 [설계 문서](README.md#2-문서-안내), 보안과 권한 정책 또는 본 규칙과 충돌하면 **Mandu 문서와 본 규칙을 우선**한다.
- Mandu는 React + Vite, Fastify, 자체 호스팅 PostgreSQL을 사용하므로 Next.js나 호스팅 전용 기능처럼 스택이 다른 항목은 제외하고 공통 원칙만 적용한다.
- 스킬 커밋을 올릴 때는 변경 내용을 확인한 뒤 `scripts/install-skills.sh`와 표 3의 커밋 해시를 함께 갱신한다.

## 8. 병합과 배포

### 8.1 검수 완료 기준

- AI가 올린 PR은 아래를 모두 만족하면 검수가 끝난 것으로 본다.
- 로컬에서 `npm run typecheck`, `npm test`, `npm run test:acceptance`가 통과하고 GitHub의 CI가 모두 통과
- 화면을 바꿨으면 바뀐 화면을 렌더링해 확인. 인증, 권한, 실행권과 파일 서빙을 바꿨으면 [표 3](#72-작업별-필수-참고-스킬)의 보안 스킬로 점검한 결과를 반영([시큐어코딩 기준의 변경할 때의 절차](docs/14-시큐어코딩-기준.md#3-변경할-때의-절차))
- 시험이 실패하거나 확인하지 못한 항목이 있으면 검수 완료가 아니며, 그 내용을 사용자에게 보고

### 8.2 병합과 배포 순서

- 검수가 끝난 PR은 AI가 사용자에게 다시 묻지 않고 `main`에 병합하고 개발 서버(dev2)에 배포한다.
- 배포는 `main`에 병합한 뒤 `main`에서만 한다. 병합하지 않은 브랜치는 배포하지 않으며 `infra/dev-host/dev-host.sh setup`도 다른 브랜치에서는 거절
- 다른 PR 위에 쌓은 PR은 아래 PR을 먼저 병합하고 대상 브랜치가 `main`인지 확인한 뒤 병합
- 배포한 뒤 API 상태와 화면 파일 응답을 확인하고, 병합하고 배포한 내용과 확인하지 못한 것을 사용자에게 보고
- 되돌리기 어려운 작업(데이터 삭제, 운영 설정이나 비밀값 변경, 강제 푸시)은 이 규칙에 포함하지 않으며 먼저 사용자에게 확인

### 8.3 업무 기록

- 하는 일은 개발 서버의 "만두 개발" 프로젝트에 업무로 등록하고, 시작, 리뷰, 완료에 맞춰 단계를 옮긴다.
- 사용자가 정한 우선순위와 순서를 업무에 반영하고, 새로 정해진 일은 등록한 뒤 시작
- AI는 [`mandu mcp`의 도구](docs/08-Mandu-Worker-연동-설계서.md#3-mcp-업무-도구)로 등록하고 옮긴다. DB 함수나 DB를 직접 다루지 않으며, 도구가 거절하면 우회하지 않고 사용자에게 보고


### 8.4 작업 결과 작성

- 업무의 작업 결과는 승인할 사람이 읽고 판단하는 글이다. [표 4](#84-작업-결과-작성)의 제목을 순서대로 쓰고 해당 내용이 없는 제목은 뺀다.
- 개발 용어와 비유 대신 업무 용어로 짧게 쓴다. 명령 이름, 마이그레이션 번호, 시험 건수와 리뷰 등급은 PR에만 적는다.
- 업무를 번호로만 부르지 말고 무엇을 하는 업무인지로 적는다.
- 문제는 사용자에게 생기는 일과 대처 방법으로 쓴다. 확인하지 못한 것을 확인한 것처럼 쓰지 않는다.

*표 4. 작업 결과의 제목과 내용*

| 제목 | 내용 |
| --- | --- |
| 요약 | 이 업무로 달라진 것 한 문장 |
| 주요 변경 사항 | 사용자가 쓸 수 있게 되거나 바뀐 기능 |
| 유의 사항 | 사용할 때 알아야 할 조건, 기한과 제한 |
| 검토 요청 | 승인 전에 확인할 항목과 정상일 때의 모습 |
| 미확인 사항 | 확인하지 못했거나 시험 환경에서만 확인한 것 |
| 알려진 문제 | 남아 있는 문제와 대처 방법 |
| 참고 | PR 등 상세 기록의 위치 |
