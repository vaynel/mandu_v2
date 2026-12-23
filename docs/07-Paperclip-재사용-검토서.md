# Paperclip 재사용 검토서

<!-- START doctoc -->
**목차**

1. [검토 결론](#1-검토-결론)
2. [AI 팀 관리 기능](#2-ai-팀-관리-기능)
3. [실행 도구와 코드 재사용](#3-실행-도구와-코드-재사용)
4. [LLM Wiki와 다이어그램](#4-llm-wiki와-다이어그램)
5. [도입 순서와 검증](#5-도입-순서와-검증)

<!-- END doctoc -->

## 1. 검토 결론

- **MVP 결정** — [Mandu 워커를 직접 개발](#34-원격-워커-선정-결과)하고 프로젝트별 개발 서버에 설치. AI 사용료는 사용자 본인이 부담
- **독립 실행 범위** — [Native Runner 실행 파일](#33-native-runner의-독립-실행-범위)은 확보 가능. 새 업무를 받는 상주 프로그램과 중앙 연동은 별도 개발
- **재사용할 자료** — 승인, 이벤트 재전송과 중복 실행 방지 시험, Wiki 점검표. 명령줄 출력 해석 함수는 해당 경로를 쓸 때만 검토
- **검증 상태** — 공개 소스와 npm 배포본 분석 완료. 운영 서버 연동, 계정 격리와 장애 복구 시험은 구현 후 수행

*표 1. Paperclip 도입 방식별 효과와 선택 기준*

| 방식 | 줄일 수 있는 개발 작업 | 추가로 책임질 부분 | 결정 |
| --- | --- | --- | --- |
| Paperclip 전체 운영 | 조직도, 업무 배정, 승인함, 비용 집계 | 계정, 업무, 승인 동기화와 중복 실행 방지 | 보류 |
| Native Runner 연동 | 프로세스 감독, 이벤트 재전송, 도구별 실행 | Rust 실행 파일 배포, 통신 규약 호환과 권한 연동 | 보류 |
| 개별 어댑터 패키지 사용 | 명령줄 출력 해석과 일부 오류 구분 | 명령줄 버전 호환, 공통 의존성, 실행 환경 격리 | 조건부 |
| Mandu 워커 개발 | 승인과 복구 예외 사례 발굴과 Wiki 점검 기준 작성 | 워커 등록, 원격 통신, 세 도구별 취소, 복구와 사용량 변환 | **선정** |

## 2. AI 팀 관리 기능

### 2.1 배정과 사람의 결정

- Paperclip 서버를 운영하면 아래 기능을 API로 호출할 수 있으나, 서버 내부 구현은 Paperclip의 사용자, 업무와 실행 기록을 함께 조회
- Mandu에서는 사람이 칸반에서 보는 업무와 AI가 실행하는 단계를 구분. 한 업무의 일부 단계만 결정 대기 상태가 될 수 있음

*표 2. Paperclip 관리 기능과 Mandu의 개발 범위*

| 기능 | Paperclip에서 확인한 구현 | Mandu가 직접 개발할 부분 |
| --- | --- | --- |
| 페르소나 | [에이전트의 역할, 보고 관계, 도구 설정](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/db/src/schema/agents.ts#L17-L40), [프로젝트 접근 관리](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/server/src/services/agent-project-access.ts#L11-L32) | Keycloak 사용자와 프로젝트 역할 연결, 페르소나 버전별 위임 범위와 권한 회수 |
| 배정 | [업무를 맡을 때 기존 실행과 충돌 검사](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/server/src/services/issues.ts#L12833-L12882) | 일정과 칸반에 연결된 단계별 선행 조건 검사, 병렬 작업과 같은 산출물의 쓰기 충돌 방지 |
| 승인 | [승인 결과에 따라 요청한 에이전트에 실행 요청 전달](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/server/src/routes/approvals.ts#L461-L525) | 결정 담당자와 대상 버전 확인, 관련 단계만 재개하고 중지 상태 유지 |
| 검수 | [필수 검수가 있는 업무의 완료 상태 생성 차단](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/server/src/services/issues.ts#L10615-L10617) | 작성자와 검수자 분리, 산출물이 바뀌면 이전 검수의 효력을 다시 판단 |
| 운영 화면 | [에이전트 일시 정지와 재개](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/server/src/routes/agents.ts#L6115-L6160), [실행 취소와 조회](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/server/src/routes/agents.ts#L7456-L7509) | 같은 업무에서 중지 사유, 대기 중인 결정, 남은 한도와 인계 근거를 함께 표시 |

### 2.2 중복 실행이 생기는 경우

- **상황** — 로그인 정책에 대한 사람의 답변을 기다리던 개발 단계에 승인 도착
- **위험** — 승인을 Paperclip에도 반영하면 요청한 에이전트에 실행 요청이 갈 수 있음. Mandu도 pg-boss로 예약하면 같은 변경을 두 번 시도할 수 있음
- **처리** — [Mandu의 재개 조건](06-AI-Orchestrator-설계서.md#33-결정과-중지의-우선순위)에 따라 한 곳에서만 예약. 외부 도구에는 허용된 실행 요청만 전달
- **재검토 조건** — Paperclip 서버를 도입하려면 배정, 승인과 재시도가 Mandu의 중지나 권한 회수를 우회하지 않음을 먼저 입증

### 2.3 사용 한도와 세션 복구

*표 3. 장애와 한도 초과에 대비해 참고할 구현*

| 상황 | Paperclip에서 가져올 설계 | Mandu에서 추가로 판단할 사항 |
| --- | --- | --- |
| 여러 단계가 동시에 시작 | [조직, 프로젝트, 에이전트별 한도 검사](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/server/src/services/budgets.ts#L223-L232)와 [예약 금액과 강제 중지 정책](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/db/src/schema/budget_policies.ts#L8-L21) | 업무별 잔여 비용과 실행 시간, 재시도, 재작업, 인계 횟수를 도구 변경 후에도 누적 |
| 취소한 작업이 계속 실행 | [실행권 만료, 로컬 프로세스와 원격 종료 증빙 확인](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/server/src/services/agent-execution-stop.ts#L15-L65) | 기존 작업의 쓰기를 먼저 차단하고 외부 변경 결과가 불명확하면 재전송 보류 |
| 연결이 끊긴 뒤 재접속 | [업무, 에이전트, 도구별 세션과 마지막 실행 기록](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/db/src/schema/agent_task_sessions.ts#L16-L42) | 같은 도구에서 이어 갈 수 있는지 확인하고, 목표, 결정, 산출물을 원문과 대조 |
| 세션은 열리지만 결정 누락 | [새 세션에 인계 자료를 전달하는 호출 지점](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/adapter-utils/src/types.ts#L250-L265) | [맥락 유지 평가](02-AI-팀-기능-명세서.md#52-맥락-유지-평가)로 손실을 판정하고 새 담당자가 근거를 확인한 뒤 쓰기 허용 |

## 3. 실행 도구와 코드 재사용

### 3.1 도구별 연결 경로

- [기본 연결 방식](04-개발-도구-조사서.md#51-도구별-연결-방식)은 도구가 제공하는 승인, 취소와 세션 이벤트를 Mandu의 공통 기록으로 변환
- 그림의 도구는 배정된 개발 서버에서 실행. 하단은 구현할 때 대조할 자료이며 기본 실행 단계에 포함되지 않음

![사용자가 실행한 Codex, Claude Code, Antigravity에 MCP로 Mandu 업무를 연결한다. 별도 명령줄 경로에만 Codex와 Claude Code 파서를 검토하고 Antigravity는 Runner 설정을 참고한다.](diagrams/paperclip.png)

*그림 1. 도구별 기본 연결 경로와 Paperclip의 재사용 후보* [그림 크게 보기](diagrams/paperclip.png)

*표 4. 실제로 가져올 수 있는 함수와 적용 조건*

| 대상 | 재사용 후보 | 적용 범위와 제약 |
| --- | --- | --- |
| Codex | [parseCodexJsonl과 오류 판별 함수](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/adapters/codex-local/src/server/index.ts#L54) | 명령줄 JSONL 기록에서 세션 오류, 일시 장애와 한도 초과 구분. App Server의 실시간 승인과 취소는 별도 처리 |
| Claude Code | [parseClaudeStreamJson과 오류 판별 함수](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/adapters/claude-local/src/server/index.ts#L14-L21) | 명령줄 스트림에서 최대 턴 도달, 거부, 한도와 세션 오류 구분. 공식 CLI의 MCP 연결과 BYOK용 SDK에는 직접 적용하지 않음 |
| Antigravity | [Runner의 ACPX 실행 설정](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/acpx-profiles.json#L7-L15) | 검토한 릴리스에서 전용 독립 어댑터는 확인하지 못함. [agy acp](https://antigravity.google/docs/cli/acp/)로 권한 요청, 취소, 세션 재개를 직접 연결 |

### 3.2 어댑터 패키지 사용 조건

- [Codex 패키지](https://registry.npmjs.org/@paperclipai%2Fadapter-codex-local/2026.1214.0)와 [Claude Code 패키지](https://registry.npmjs.org/@paperclipai%2Fadapter-claude-local/2026.1214.0)의 `/server` 진입점에 해석 함수와 실행 함수가 함께 포함됨
- 두 배포본은 Node.js 24.11.0 이상과 공통 패키지를 요구. [Codex 파서](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/adapters/codex-local/src/server/parse.ts#L1-L5)와 [Claude Code 파서](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/adapters/claude-local/src/server/parse.ts#L1-L8)만 발췌해도 공통 변환 함수가 필요
- 실행 함수는 [Codex 환경 변수](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/adapters/codex-local/src/server/execute.ts#L830-L840)와 [Claude Code 기본 지시문](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/adapters/claude-local/src/server/execute.ts#L436-L448)에 Paperclip 설정을 사용
- 따라서 명령줄 경로가 필요해지면 출력 해석부터 분리 검증. 계정 선택, 자격 증명 주입, 기본 지시문과 프로세스 실행은 일괄 도입하지 않음

### 3.3 Native Runner의 독립 실행 범위

- **독립 실행은 조건부로 가능** — Paperclip의 웹 화면과 운영 DB 없이 Rust 실행기를 사용할 수 있도록 [의존성을 분리](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/docs/architecture.md#L99-L109)한 구조
- **Mandu에 바로 등록할 수 있는 상주 워커는 미확인** — 원격 실행기는 시작할 때 이미 배정된 작업의 정보가 필요함. 작업을 기다리고 실행기를 시작할 주체가 별도로 필요
- **판단 근거** — 공개 소스와 실제 배포 파일을 대조한 결과. Mandu에서 독립 실행에 성공했다는 의미는 아님

#### 3.3.1 실행 파일의 확보와 배포

- [독립 npm 항목](https://registry.npmjs.org/@paperclipai%2Fpaperclip-runner/0.0.0)은 이름 예약용. 검토한 [소스 패키지 설정](https://github.com/paperclipai/paperclip/blob/f5ed6c430eaae358e0312eaaebfc5c9ea036c9d7/packages/paperclip-runner/package.json#L1-L9)에도 비공개 배포 표시가 있음
- [서버 배포본 2026.1214.0](https://registry.npmjs.org/@paperclipai%2Fserver/2026.1214.0)과 [2026.1221.0](https://registry.npmjs.org/@paperclipai%2Fserver/2026.1221.0)의 내부 경로 `dist/vendor/paperclip-runner/bin/`에서 Linux와 macOS용 x64, ARM64 실행 파일을 확인
- 두 배포본의 무결성과 플랫폼별 실행 파일 8개의 SHA-256이 각 배포 목록과 일치. Linux x64의 2026.1214.0 파일에서 [glibc 2.39 의존성](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/README.md#L380-L393)도 확인
- 별도 배포 시 Mandu가 내부 경로 변경, 실행 파일 출처 검증, AI 도구별 보조 프로그램과 [버전 호환](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/docs/protocol-compatibility.md#L18-L26)을 관리해야 함

#### 3.3.2 실행 전후에 필요한 기능

*표 5. 독립 실행기가 제공하는 기능과 Mandu에 남는 작업*

| 시점 | Paperclip에서 확인한 동작 | Mandu에서 필요한 개발 |
| --- | --- | --- |
| 업무 배정 전 | [SSH 경로](https://github.com/paperclipai/paperclip/blob/f5ed6c430eaae358e0312eaaebfc5c9ea036c9d7/packages/paperclip-runner/README.md#L24-L47)에서는 실행 환경을 먼저 준비한 뒤 시작된 Runner가 중앙 서버로 연결 | 개발 서버 등록, 대기 연결, 사용자별 워커 선택과 원격 기동 |
| 프로세스 시작 | [시작 코드](https://github.com/paperclipai/paperclip/blob/f5ed6c430eaae358e0312eaaebfc5c9ea036c9d7/packages/paperclip-runner/runner/crates/runner-core/src/bin/paperclip-runnerd.rs#L485-L528)가 일회용 인증 정보, 실행 번호, 환경 사용권, 세션, 상태 폴더와 버전을 요구 | 작업별 실행권 발급과 폐기, 시작 요청 중복 방지, 종료 확인 |
| 모델 호출 | [실행 준비 코드의 역할 분담](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/doc/runner-launch-preparation.md#L1-L11)에 따라 중앙에서 모델, 도구와 권한을 정하고 실행 환경에서 경로를 준비 | 사용자에게 허용된 계정만 선택하고 도구별 인증과 실행 환경을 격리 |
| 실행 기록 | [ControlPlanePort](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/src/contracts/control-plane-port.ts#L89-L128)가 시작, 이벤트 저장, 재조회와 완료 처리를 정의 | Mandu의 PostgreSQL 기록과 연결. 인계에 필요한 세션 저장, 복원과 검수 효력도 처리 |
| 연결 복구 | [복구 예제](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/docs/durable-recovery.md#L1-L13)는 로컬 모의 서버에서 연결을 검증. [전송 대기 기록](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/docs/architecture.md#L192-L214)으로 재전송 지원 | 운영 WSS 연결과 Paperclip 통신 규약(PRP) 연동, 만료된 권한과 이미 반영한 변경 대조 |

- [독립 예제의 검증 범위](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/docs/standalone-thin-paperclip-adapter.md#L42-L55)는 이벤트 순서, 중복 처리와 완료 기록 등으로 한정
- 조직 인증, 예산, 승인, 감사와 작업 공간을 Mandu에서 처리해야 함. [운영용 기록 구현](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/server/src/services/native-runtime/paperclip-control-plane-port.ts#L412-L439)은 Paperclip 서버에 위치

### 3.4 원격 워커 선정 결과

- **MVP는 Mandu 워커를 직접 개발**하고 개발 서버에 사용자별로 격리해 설치. [도구별 공식 인터페이스](04-개발-도구-조사서.md#51-도구별-연결-방식)로 사용자가 직접 연 세션을 연결하고 허용된 자동 실행만 별도로 시작
- 결정적인 기준은 사용자가 자기 계정으로 실행할 수 있는지와 중앙에서 개발 서버로 접속하지 않아도 새 업무를 시작할 수 있는지임
- 두 방식 모두 모델 사용료와 자체 서버 운영비가 발생할 수 있음. Paperclip의 [MIT 라이선스](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/LICENSE#L1-L21) 사용료는 선택을 가르는 요인이 아님

*표 6. 같은 운영 조건에서 비교한 두 구현 방식*

| 판단 기준 | Paperclip Native Runner 연동 | Mandu 워커 직접 개발 |
| --- | --- | --- |
| 개발 서버가 먼저 연결 | 실행 전 상주 프로그램을 추가하거나 원격 기동 경로 마련 | 등록과 작업 대기를 한 프로세스에서 처리 |
| 사용자별 AI 비용 | [도구별 인증 격리 구현](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/src/drivers/acpx/antigravity-credentials.ts#L21-L37)을 활용할 수 있으나 Mandu 사용자와의 연결은 별도 개발 | 공식 도구의 기존 로그인 우선. 별도 동의 없이 개인 API 키로 전환 금지 |
| 세 도구 연결 | 지원되는 드라이버와 이벤트 변환을 재사용. 배포 조합과 버전 제약 확인 필요 | 도구별 시작, 중지, 권한 요청과 사용량 변환을 각각 구현 |
| 장애 복구 | 이벤트 재전송, 프로세스 감독과 복구 시험 자료가 강점 | 수신 확인, 중복 방지, 재연결과 하위 프로세스 종료를 직접 검증해야 함 |
| 배포와 유지보수 | 상주 프로그램, Runner, PRP와 도구별 보조 프로그램의 호환성 관리 | 워커와 Mandu API의 호환성, 도구별 버전 변경을 관리 |
| 사용자 부담 | 본인 AI 계정과 실행 환경 필요 | 본인 AI 계정과 실행 환경 필요 |

#### 3.4.1 첫 버전의 구현 범위

- **직접 개발** — TypeScript 워커에 MCP 업무 연결, 등록과 배정 수신, 실행권 갱신, 도구 실행과 종료, 진행 기록 재전송과 결과 회수를 구현
- **기존 기술 활용** — 서버는 PostgreSQL과 pg-boss로 예약을 관리하고 개발 서버는 [사용자별 인증과 실행 권한](06-AI-Orchestrator-설계서.md#35-사용자별-ai-계정과-비용)을 확인
- **Paperclip에서 재사용** — [원격 기동 응답 유실 시험](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/server/src/services/native-runtime/remote-runner-lost-launch-ack.test.ts#L47-L107)과 [검증 자료](#51-연동-검증-시나리오)를 Mandu의 인수 시험에 적용
- **재검토 조건** — 여러 도구의 복구와 프로세스 감독 유지비가 커지면 Mandu 워커 내부의 실행 부분만 교체해 비교. 같은 장애와 과금 시험을 통과하고 유지할 코드가 줄 때 도입

## 4. LLM Wiki와 다이어그램

### 4.1 재사용할 점검 기준

- [LLM Wiki 플러그인](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/plugins/plugin-llm-wiki/README.md#L11-L24)은 로컬 파일과 플러그인 DB를 함께 사용하는 알파 단계 구성. Paperclip 이벤트 자동 수집은 기본적으로 꺼져 있으며 활성화하면 기본 공간으로 수집
- [Wiki 점검표](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/plugins/plugin-llm-wiki/skills/wiki-lint/SKILL.md#L15-L26)의 모순, 오래된 주장, 고립 문서, 개념 설명 누락, 깨진 링크, 취약한 출처, 색인 불일치를 검수 항목으로 활용
- [역링크 추출 함수](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/plugins/plugin-llm-wiki/src/wiki/core.ts#L1662-L1676)는 특정 파일 경로를 가정하고 절 위치를 제거. Mandu는 한글 문서 제목과 원문 절까지 보존
- [덮어쓰기 전 버전 확인](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/plugins/plugin-llm-wiki/src/wiki/core.ts#L1759-L1763)을 참고해 사람이 수정한 문서 위에 오래된 AI 초안이 발행되는 상황을 차단

### 4.2 Mandu의 발행 책임

*표 7. Wiki 갱신 단계별 개발 범위*

| 단계 | Paperclip에서 참고할 부분 | Mandu가 직접 개발할 부분 |
| --- | --- | --- |
| 원문 수집 | 원본과 가공 문서 분리, 출처 기록 | 프로젝트 경계와 독자별 권한을 원문, 검색과 답변에 적용 |
| 변경안 작성 | 변경 제안과 역링크 색인 | 사람이 읽는 제목, 결론, 결정 이유와 다음 행동을 원문 절에 연결 |
| 다이어그램 반영 | [첨부물과 작업 결과는 메타데이터만 수집](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/plugins/plugin-llm-wiki/README.md#L26-L34) | 업무 그림의 원본, 미리보기, 설명과 검수 버전을 함께 추적 |
| 발행과 철회 | 변경 이력과 충돌 검사 | [발행 조건](03-LLM-Wiki-기능-명세서.md#43-발행-조건)에 따라 본문과 그림의 버전을 맞추고 출처 권한 변경 시 노출 재평가 |

## 5. 도입 순서와 검증

### 5.1 연동 검증 시나리오

- 아래 항목은 구현 후 확인할 인수 조건. 공개 소스와 배포물 조사만 수행했으며 실제 연동 결과는 미확인
- 첫 단계에서 [Codex 승인 예제](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/protocol/fixtures/codex-driver/driver-conformance.json#L1-L25)와 [ACPX 질문 예제](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/protocol/fixtures/questions/acpx.json#L1-L25)를 Mandu 시험 입력으로 변환
- [중복 이벤트 입력](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/protocol/fixtures/replay/duplicate-event.json#L1-L30)과 [기대 결과](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/protocol/fixtures/replay/golden/duplicate-event.summary.json#L1-L11)를 짝지어 재전송을 시험하고 [예산 초과로 중지된 기록](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/packages/paperclip-runner/protocol/fixtures/replay/budget-cost-stop-reason.json#L1-L55)으로 중지 사유와 사용량 보존을 확인
- 다음 단계에서 세 도구의 고정 버전으로 같은 상황을 재현. 예제의 승인 응답은 통신 형식 검증에만 사용하고 실제 허용 여부는 프로젝트 정책으로 결정

*표 8. 도입 전에 확인할 상황과 기대 결과*

| 재현할 상황 | 통과 기준 |
| --- | --- |
| 공용 서버에서 두 사용자가 동시에 같은 도구를 실행 | 각 요청이 본인 인증으로만 처리되고 서로의 키, 세션과 사용량에 접근할 수 없음 |
| 자동 Wiki 갱신이나 재시도 전에 사용자 인증 만료 | 공용 키나 다른 사람의 계정으로 전환하지 않고 해당 호출을 보류 |
| 개발 서버가 먼저 연결한 뒤 실행 시작 응답이 유실됨 | 중앙에서 개발 서버로 새 연결을 열지 않고 같은 실행을 조회하며 중복 프로세스를 만들지 않음 |
| 개발 서버와 통신이 끊긴 상태에서 중지 후 재연결 | 이전 작업의 종료를 확인하기 전까지 다른 서버에 재배정하지 않고 이전 실행의 쓰기를 차단 |
| 같은 승인 두 번 전달, 중지 후 늦은 승인 전달 | 실행 가능한 단계만 한 번 예약. 중지된 단계는 실행하지 않음 |
| 실행 중 권한 회수 후 이전 작업이 뒤늦게 쓰기 요청 | PR 생성과 Wiki 발행 차단. 기존 작업의 종료 여부를 화면에서 확인 가능 |
| Codex에서 확정한 금지 사항을 새 Claude Code 세션이 누락 | 쓰기를 보류하고 누락된 원문을 표시. 재확인 후에도 불일치하면 사람에게 전달 |
| Antigravity로 인계한 직후 이전 도구의 사용량이 재전송됨 | 같은 사용량을 한 번만 합산하고 이전 도구의 비용과 재시도 기록 보존 |
| 명령줄 도구 업데이트 후 알 수 없는 출력 수신 | 성공이나 비용 0으로 기록하지 않고 해당 경로의 자동 처리 보류 |
| Wiki 검수 후 원문 접근권 또는 그림 버전 변경 | 이전 승인으로 발행하지 않고 재검토 대상과 변경 사유 표시 |

### 5.2 검토 버전과 유지보수

- 2026년 12월 22일 기준 [Paperclip 릴리스 v2026.1214.0](https://github.com/paperclipai/paperclip/releases/tag/v2026.1214.0) 소스와 같은 번호의 npm 어댑터 배포본을 대조. 배포본의 공개 함수와 의존성까지 확인
- 코드나 시험 자료를 복사하면 [MIT 라이선스](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/LICENSE#L1-L21)의 저작권과 허가 고지, 원본 경로, 기준 버전을 함께 보관. 실행 도구별 이용 조건은 별도 확인
- 실제 도입 시 [AI 실행 구성의 버전 관리](05-버전-관리와-복구-계획.md#23-ai-실행-구성의-버전-관리)에 따라 실행 도구와 어댑터 조합을 고정하고 교체 전 같은 시험을 반복
