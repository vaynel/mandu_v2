# 데이터 모델과 API 설계서

<!-- START doctoc -->
**목차**

1. [개요](#1-개요)
2. [프로젝트와 실행 기록](#2-프로젝트와-실행-기록)
3. [버전과 출처 추적](#3-버전과-출처-추적)
4. [웹과 워커 통신 규약](#4-웹과-워커-통신-규약)
5. [파일 저장과 전달](#5-파일-저장과-전달)
6. [검증 기준](#6-검증-기준)

<!-- END doctoc -->

## 1. 개요

- PostgreSQL에서 업무, 실행권, 검수와 출처를 연결하고 웹, 워커와 MCP가 같은 판단을 받기 위한 MVP 설계안
- 사용자에게 허용할 동작은 [역할별 권한](10-프로젝트와-업무-관리-기능-명세서.md#22-역할별-권한), 단계의 의미는 [실행 상태](06-AI-Orchestrator-설계서.md#32-상태-전환)를 기준으로 판단
- 아래 표는 핵심 열과 제약을 정리한 논리 모델. [공유 JSON 스키마](contracts/mandu-v1.schema.json)는 우선 구현할 요청과 응답의 검증 기준

## 2. 프로젝트와 실행 기록

### 2.1 식별과 접근 범위

- 내부 기본 키는 `bigint`, 외부 참조는 별도 UUID를 사용하고 권한은 서버에서 독립적으로 검사. 시각은 `timestamptz`, 일정은 `date`, 비용은 `numeric`으로 저장
- 프로젝트별 테이블은 `project_id` 필수. 상위의 프로젝트와 행 키를 묶어 고유하게 만들고 하위에서 같은 조합을 외래 키로 참조
- 외래 키와 업무 목록의 프로젝트, 상태, 순서, 미처리 알림의 수신자와 시각에 인덱스를 구성. 이력이 있는 상위 행의 연쇄 삭제는 제한
- [PostgreSQL 행 보안](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)을 강제하고 소유권과 우회 권한이 없는 앱 역할 사용. 트랜잭션마다 검증한 사용자와 프로젝트를 적용하고 누락 시 읽기와 쓰기 거부
- 운영 작업도 대상 프로젝트와 허용 동작을 지정. 연결 풀 재사용 시 이전 요청의 권한을 이어받지 않는지 검사

### 2.2 구성원과 업무

*표 1. 계정과 프로젝트의 관계*

| 테이블 | 핵심 열 | 제약과 사용 범위 |
| --- | --- | --- |
| users, projects | issuer, subject, disabled_at, kind, managed_by / owner_id, time_zone, state, version, access_version | 발급자와 계정 조합 유일. 정지한 계정은 로그인과 기존 세션을 모두 거절. `kind`는 사람(`human`)과 AI 팀원(`agent`)을 구분하고 `managed_by`는 AI 팀원을 책임지는 사람 계정. 책임지는 사람이 없거나 정지된 AI 계정도 거절. 소유자는 현재 프로젝트의 구성원 |
| project_deletions | project_id, version, prior_state, requested_by, requested_at, undone_by, undone_at | 프로젝트와 요청 당시 새 버전마다 한 행. 되돌리지 않은 요청은 프로젝트마다 한 건. 요청자와 되돌린 사람이 같아야 하며 일반 구성원에게 직접 조회 권한을 주지 않음 |
| memberships, invitations | user_id, role, state / target_user_id, invited_by, role, state, expires_at | 사용자별 한 행. 프로젝트와 대상마다 열린 초대는 하나이며 수락은 한 번만 허용. 구성원과 초대의 변경은 DB 함수로만 수행. [내 AI 팀원 바로 추가](10-프로젝트와-업무-관리-기능-명세서.md#21-첫-로그인과-초대)는 초대와 수락을 한 번에 처리하고 추가한 사람을 `invited_by`에 남김 |
| sessions, login_attempts | token_hash, user_id, expires_at, oidc_refresh, oidc_checked_at, oidc_check_id, oidc_started_at, deletion_project, reauthenticated_at / id_hash, state, nonce, deletion_project, reauth_user | 쿠키는 지문만, 사람의 갱신 토큰은 암호문만 저장. [로그인 상태 재확인](10-프로젝트와-업무-관리-기능-명세서.md#211-로그인-상태-재확인)은 세션별로 확인 번호와 시작 시각을 대조. 앱 계정은 전용 함수로만 접근하고 로그인 시도는 한 번만 사용 |
| agent_tokens | token_hash, user_id, device_id, expires_at, last_used_at, first_used_at, revoked_at, issued_by, note | AI 팀원 계정에만 발급(외래 키가 계정의 종류를 함께 참조)하고 서버 하나에 묶음. 원문 대신 SHA-256 지문만 저장. 30일 뒤 만료, 14일 미사용 시 종료, 서버마다 살아 있는 토큰은 둘까지. 쓰지 않은 토큰을 처음 쓰면 그 서버의 다른 토큰을 회수. 앱 계정은 지문으로 찾는 함수로만 접근 |
| agent_devices, agent_enrollments | user_id, name, reported_host, client_version, enrolled_by, last_seen_at, disconnected_at / code_hash, user_id, created_by, device_name, device_id, expires_at, used_at, canceled_at | AI 팀원이 붙은 서버와 일회용 등록 코드. 끊지 않은 서버끼리는 한 AI 안에서 이름이 유일하고 AI마다 5대까지. 코드는 지문만 저장하고 10분 뒤 만료, 한 번만 사용, AI마다 열린 코드 3개까지. 앱 계정에는 테이블 권한이 없고 함수로만 접근. 알려 준 호스트와 명령 버전은 서버가 스스로 말한 표시용 값 |
| assignments, notices | task_id, duty, user_id / event_id, recipient_id, read_at | 결정, 검수와 발행 역할의 대상 기록. 사건과 수신자 조합 유일 |
| tasks, task_revisions | parent_id, owner_id, status, version / task_id, revision, goal, criteria | 초안은 미배정 허용. 목표와 완료 조건은 업무별 불변 버전으로 보존 |
| steps, step_dependencies | task_id, state, step_version / step_id, prerequisite_id | 같은 업무의 서로 다른 단계만 연결. 저장 전 순환 검사 |
| task_reviewers | task_id, position, reviewer_id | 업무와 현재 리뷰 순번마다 한 명. 현재 단계에서 교체 가능. 단계 종료나 판단 자격 상실 시 해제 |
| task_steps | task_id, position, key, shape, stage, back_to | 사람이 기록하는 업무의 흐름도. 단계의 순서, 작업과 판단 구분, 칸반 열과 되돌아갈 단계를 저장. 실행 상태를 갖는 steps는 Orchestrator와 함께 도입 |
| decision_requests, decision_request_notes | task_id, requested_by, question, background, options, recommended, blocking, due_at, deferred_by, state, version, answer_option, answer_text, answer_comment, decided_by / request_id, kind, body, written_by | (구현) AI 팀원의 결정 요청과 오간 글. 요청한 계정은 AI, 답한 계정은 사람임을 외래 키가 확인. 기한은 절대 시각(`timestamptz`)으로 저장하고 올린 뒤 바뀌지 않음. 미루기와 복귀는 요청의 버전만 올리고, 설명 요청이나 종료 시 미룬 사람을 지움. 답할 권한은 그때의 `users.managed_by`로 판단. AI마다 업무당 열린 요청은 3건까지 |
| agent_decisions | task_id, decided_by, content, reason | (구현) AI가 스스로 정한 사항. 업무당 50건까지이며 고치지 않음 |
| documents, document_versions | kind, project_id, owner_id, title, body, version, retired, written_by, approved_by, requested_by, decision_request_id / document_id, version, change, reason, device_id | (구현) 작업 규칙, 결정 기록, 참고 문서와 공통 규칙. 공통 규칙만 프로젝트 대신 사람(`owner_id`)에 속함. 승인한 계정이 사람임을 외래 키가 확인하고, 승인한 사람이 없는 내용은 참고 문서만 허용. 버전을 올리지 않는 수정은 트리거가 거절하고 버전마다 내용을 보존 |
| document_requests | action, kind, project_id, owner_id, document_id, base_version, title, body, reason, requested_by, state, decided_by, decision_note | (구현) AI의 새 문서, 변경, 폐지 요청. 올린 계정은 AI, 결정한 계정은 사람임을 외래 키가 확인. 내용은 올린 뒤 바뀌지 않음. AI마다 프로젝트 하나에 열린 요청은 5건까지 |
| agent_work, task_progress | task_id, user_id, device_id, tool, session_key, resumed, state, signal_at, active_at, ended_at, end_reason / task_id, written_by, device_id, done, remaining, next, repository, branch, unpushed | (구현) AI의 세션이 업무 하나를 붙잡고 일한 구간과 AI가 남긴 진행 상황. 한 세션의 끝나지 않은 구간은 하나. [작업 과정의 저장](#428-작업-과정의-저장)이 기준 |
| decisions, decision_revisions | step_id, assignee_id / decision_id, revision, answer, actor_id | 실행 단계와 함께 도입. 답변 대상과 목표 버전 고정. 정정은 새 버전으로 추가 |
| persona_revisions | project_id, version, agent_id, actor_id, device_id, changed_at, persona, restricted, editors | 프로젝트 버전마다 AI 한 명의 역할 전체 또는 소유자가 저장한 지정 범위와 당시 명단을 보존 |

- `tasks`에는 시작일과 마감일, 우선순위, 열 내 정렬 순서, 검수, 문서 의무와 인수 이력 참조를 둠. 책임자는 `users`의 한 행이며 사람과 AI 팀원을 같은 열로 가리킴
- **이전 설계와 다른 점** — 이전에는 AI를 `personas`의 행으로 두고 책임자를 "사용자 또는 페르소나"로 정함. 구현은 AI 팀원을 `users`의 한 행(`kind = 'agent'`)으로 둠(2026-12-25 확정). 책임자, 만든 사람, 이력의 참조가 모두 `users`를 가리켜 표를 나누면 그 전부를 두 갈래로 고쳐야 하기 때문
- [페르소나 기록](../packages/db/migrations/055_agent_personas.sql)은 프로젝트와 AI로 찾은 최신 행이 현재 내용. 대상 AI가 있고 내용이 비어 있으면 지정 해제. 쓰기 전에 프로젝트를 잠그고 저장된 구성원 자격과 지정 권한, 프로젝트 버전과 보관 여부를 대조
- 소유자가 `projects.persona_restricted`와 `memberships.persona_editor`를 함께 변경. 이탈 시 지정 권한을 지우고 재가입해도 자동으로 되살리지 않음
- AI 계정에는 설치 관리 권한과 프로젝트 생성 권한을 줄 수 없고(`users`의 제약), 구성원 행의 역할은 팀원만 허용(`memberships`의 트리거)
- `task_dependencies`는 선행과 후속 업무를 같은 프로젝트에서 연결. `acceptances`에는 인수자, 대상 버전, 검수 결과와 문서 반영 또는 생략 사유를 기록

### 2.3 실행과 검수

![업무에 여러 단계가 속하고 단계마다 여러 실행 시도가 남는다. 실행 시도에 실행권과 산출물이 연결되며 각 산출물에는 검수 이력이 남는다.](diagrams/execution-model.png)

*그림 1. 업무부터 산출물 검수까지의 핵심 관계* [그림 크게 보기](diagrams/execution-model.png)

*표 2. 개발 서버와 실행 기록의 책임*

| 테이블 | 핵심 열 | 필수 제약 |
| --- | --- | --- |
| hosts, workers, project_workers | host_id, user_id, generation, certificate_ref, revoked_at | 서버와 사용자별 등록 분리. 프로젝트가 허용한 등록만 사용 |
| account_grants, usage_entries | user_id, provider, connection_version, scope / attempt_id, request_ref, amount | 동의와 사용량 별도 보존. 호출별 중복 합산 차단. 키 원문 제외 |
| attempts, checkpoints | step_id, worker_id, generation, session_ref / attempt_id, context_version, artifact_id | 재시도는 새 행. 저장 지점에 [인계 내용](02-AI-팀-기능-명세서.md#54-세션-전환-및-인계) 연결 |
| context_checks | check_id, step_id, step_version, session_ref, context_version, target_kind, target_ref, target_version, action, verdict, invalidated_at, used_by_operation_id | [맥락 판정](06-AI-Orchestrator-설계서.md#431-맥락-판정과-비용) 이력 보존. 통과한 건에만 고유한 검증 참조를 발급하고 사용한 요청과 연결 |
| termination_reports | attempt_id, generation, operation_id, status, observed_at, terminated_at, children_terminated, evidence, audit_event_id | 주체와 요청 번호로 중복 방지. 이전 관찰을 덮어쓰지 않고 후속 확인을 새 기록으로 추가 |
| leases | task_id, step_id, attempt_id, generation, state, expires_at | 유효한 단계별 실행권 한 개. 코드 쓰기 권한은 업무별 한 개 |
| artifacts, reviews | attempt_id, base_commit, object_id, version / artifact_id, reviewer_id, verdict | 검수에 참여 이력과 대상 버전 묶음 저장. 동일 버전 재검수도 이력으로 구분 |
| operations, external_effects | principal_id, operation_id, request_digest, result_ref / effect_key, state | 주체별 요청 번호 유일. 외부 변경은 실행 교체 후에도 같은 대상, 목적과 버전으로 대조 |
| audit_events, outbox | actor_id, action, result, occurred_at / event_id, sent_at | 감사 정정은 추가 기록. Redis 전달 실패 시 남은 이벤트만 재처리 |

- 업무 행을 잠그고 선행 조건, 중지, 세대와 만료를 확인한 뒤 발급. 유효 상태에 대한 부분 고유 인덱스로 중복 발급 차단
- 만료된 행은 명시적으로 만료 처리. 이전 작업의 종료가 불명확하면 별도 복구 대기를 유지해 새 실행권 발급 금지
- 결정 저장, 상태 전환, 필요한 pg-boss 예약과 알림 기록은 같은 트랜잭션에서 처리. Redis는 커밋 이후 상태 재조회만 유도

## 3. 버전과 출처 추적

### 3.1 변경과 무효화

- 모든 변경은 대상의 현재 버전과 요청의 예상 버전을 비교하고 성공 시에만 해당 버전을 증가
- 실행마다 목표, 완료 조건, 결정별 버전, 금지 사항, 설정, 필수 원문 문단과 선행 결과를 묶어 맥락 버전 발급
- 검수, 발행과 인수는 그 묶음과 산출물 버전에 연결. 접근 권한과 실행권은 과거 버전을 근거로 복구하지 않고 매번 현재 상태로 확인

*표 3. 변경에 따른 상태 전이와 차단 범위*

| 발생한 변경 | 전이 또는 처리 | 보존하는 기록 |
| --- | --- | --- |
| 카드 순서나 표시 이름 변경 | 화면 버전만 갱신 | 기존 맥락과 검수 |
| 목표, 적용 결정, 필수 근거 수정 | 관련 단계의 쓰기 보류, 새 맥락 발급과 재확인 | 무관한 단계와 기존 판단 |
| 중지나 권한 회수 | 예약 취소, 실행권 회수, 종료 확인 | 이미 보낸 외부 요청의 대조 기록 |
| 워커 교체 | 이전 세대 차단 후 복구 확인 | 기존 시도와 사용량 |
| 검수한 코드의 새 커밋 | 영향받는 검수를 다시 대기로 전환 | 이전 커밋의 결과와 발행본 |
| 검토 중 본문이나 그림 변경 | 이전 발행 승인을 새 버전에 적용하지 않음 | 기존 발행 묶음 |

### 3.2 원문에서 그림까지의 계보

![원문 버전의 문단을 인용 기록으로 Wiki 문단과 연결한다. 그림의 노드와 분기가 문단을 참조하며 같은 그림 버전에 여러 형식의 출력물이 속한다.](diagrams/source-model.png)

*그림 2. 원문 권한 회수가 영향을 미치는 문단과 그림* [그림 크게 보기](diagrams/source-model.png)

*표 4. 버전별 인용과 발행 기록*

| 테이블 | 핵심 열 | 연결 조건 |
| --- | --- | --- |
| document_versions, source_blocks | document_id, revision / version_id, block_key, content | 문서 버전 안에서 Plate 문단 키 유일. 분할이나 병합 후 과거 문단 보존 |
| wiki_versions, wiki_blocks | topic_id, revision / wiki_version_id, block_key | 변경안과 발행본을 구분. 각 문단에 고정된 버전 사용 |
| citations | source_block_id, wiki_block_id | 문단 간 다대다 관계. 양쪽 방향으로 조회하고 중복 연결 금지 |
| diagram_versions, diagram_elements | diagram_id, revision, layout / version_id, element_key, kind | 노드, 분기와 연결선별로 식별. 배치와 단계 연결을 구분 |
| element_sources | element_id, wiki_block_id | 그림 요소별 근거를 여러 건 연결. 직접 인용도 근거 문단을 통해 추적 |
| publications, renders | wiki_version_id, diagram_version_id / diagram_version_id, format, object_id | 본문과 그림을 함께 교체. 대체 텍스트와 미리보기도 같은 권한 적용 |
| objects, object_refs | storage_key, digest, size, state / object_id, resource_id | 업무, 원문과 그림의 접근 대상에 연결. 경로 자체는 권한이 아님 |

- `resources`는 프로젝트별 접근 대상의 공통 키를 제공. `resource_grants`로 열람 범위를 제한하고 원문, 업무와 출력물의 참조는 해당 프로젝트의 키로만 연결
- `task_sources`는 업무와 필수 원문 문단을 직접 연결. `context_revisions`는 단계별 목표와 설정, 그리고 결정, 원문, 선행 결과의 고정 버전을 참조

### 3.3 권한 회수와 재생성

1. 원문 권한 변경과 프로젝트 접근 버전 증가를 함께 저장. 이후 요청에서는 현재 권한과 연결된 모든 원문의 열람 가능 여부를 검사
2. 인용과 그림 요소를 역조회해 영향받는 문단, 그림, 검색 결과, 과거 발행본과 캐시를 차단. 계보가 불완전하면 해당 묶음 전체를 보류
3. 접근 검사와 별도로 색인을 정리하고 남은 근거로 새 변경안을 생성. 이전 링크를 새 근거로 몰래 바꾸지 않음
4. 접근 버전이 다시 바뀌었으면 발행을 중단. 재검증을 통과한 결과만 공개하고 이미 내려받은 사본은 회수할 수 없음을 안내

## 4. 웹과 워커 통신 규약

### 4.1 공통 형식

- [JSON Schema 2020-12](https://json-schema.org/draft/2020-12) 기반 [공유 계약](contracts/mandu-v1.schema.json)을 사용. 스키마의 요청, 성공과 오류는 Mandu 내부 메시지 형식
- 웹은 로그인 사용자, 워커 주소는 [서버별 AI 팀원 토큰](#424-ai-팀원-토큰과-워커-주소의-업무-경로)으로 주체를 확인(2026-12-25 확정, 1단계의 정식 방식). 요청 본문의 프로젝트와 세션은 조회 대상이며 권한 주장이 아님
- 새 서버는 [일회용 등록 코드](#425-서버-등록과-끊기)로 붙임. 키 소유 증명으로 올리는 조건은 [서버별 토큰과 원격 등록](08-Mandu-Worker-연동-설계서.md#131-서버별-토큰과-원격-등록)이 기준
- GET은 경로와 쿼리를, MCP는 도구 이름과 인수를 어댑터에서 공통 요청으로 변환. MCP 표준 초기화와 호출 형식은 그대로 유지
- 쓰기는 요청 번호와 예상 버전 필수. 생성 시 예상 버전 0, 나머지는 대상의 현 버전 사용. 단 `upload_complete`는 등록된 `uploadId`를 멱등 키로, `report_termination`은 `operationId`와 원래 실행 번호와 세대로 접수하는 예외를 적용
- 요청 재전송 시 현재 권한 검사 후 같은 내용이면 기존 결과를 반환. 번호만 같으면 충돌 처리하고 회수된 실행권은 재발급하지 않음
- 웹 API의 문서는 경로마다 적은 스키마에서 OpenAPI로 자동 생성. `MANDU_API_DOCS=1`일 때 `/api/docs`에서 Swagger 화면으로 제공하고 로그인한 사용자에게만 표시. 개발 서버에서만 켜고 검수에 사용

### 4.2 경로와 입력

*표 5. 우선 구현할 API와 업무 도구*

| 경로 또는 도구 | 동작 | 응답에서 확인할 값 |
| --- | --- | --- |
| GET /api/v1/projects/{project}/deletion | [삭제 요청 전 확인](10-프로젝트와-업무-관리-기능-명세서.md#241-삭제-요청-전-확인). 소유자만 조회. 진행 중과 리뷰 중인 업무를 `offset`건 건너뛰고 20건까지 표시 | `impact`에 이름, 상태, 버전, 구성원과 문서 수, 전체와 상태별 업무 수, 진행 중과 리뷰 중인 업무, 저장소 연결과 본인 확인 기한 |
| POST /api/v1/projects/{project}/deletion | 프로젝트 버전과 `params.name`을 대조하고 현재 세션의 본인 확인을 한 번 사용 | 성공하면 빈 객체. 같은 요청 번호로 재전송해도 다시 처리하지 않음 |
| GET /api/v1/me/project-deletions | 삭제를 요청한 소유자의 되돌리기 목록 | `projects`에 공개 번호, 이름, 버전, 이전 상태 `priorState`, 요청 시각 `requestedAt`, 기한 `undoUntil` |
| POST /api/v1/projects/{project}/deletion/undo | 별도 목록의 버전과 빈 `params`로 되돌리기 | 새 프로젝트 버전 `version` |
| POST /api/v1/projects/{project}/members/{account}/add-my-agent | 소유자와 팀장이 자신이 책임지는 AI를 팀원으로 바로 추가. 현재 프로젝트 버전을 보내며 역할은 받지 않음 | 프로젝트 참조와 새 버전 |
| GET, POST /api/v1/projects/{project}/github | 사람 소유자가 연결 가능 여부를 확인하고 프로젝트 버전과 `connect`로 연결 또는 해제 | 조회 시 가능 여부, 연결 여부와 승인된 저장소 이름, 변경 시 버전 |
| GET /api/v1/tasks/{task}/inspections, /worker/v1/tasks/{task}/inspections | 구성원이 `offset`건을 건너뛰고 최신순으로 5건까지 조회 | 지금의 조건과 버전, 기록과 통과 권한, 검수 당시 조건, 결과와 무효 사유 |
| GET /api/v1/tasks/{task}/pulls | 프로젝트 구성원이 업무의 PR 조회. 워커는 업무 조회 응답에 포함 | `pulls`의 편집 가능 여부, PR 번호, 이동 주소, 커밋 확인 시각과 현재 결과 |
| POST /api/v1/tasks/{task}/pulls, /worker/v1/tasks/{task}/pulls | 업무 버전, PR 번호 `number`와 연결 여부 `link`로 변경 | 업무 버전. 같은 연결을 반복하면 그대로 유지 |
| GET /api/v1/projects/{project}/tasks | 접근 가능한 업무 목록, 다음 페이지 커서 | 제목, 상태, 버전 |
| POST /api/v1/projects/{project}/tasks | 제목만으로 신규 업무 등록 | 새 업무 참조와 버전 |
| PATCH /api/v1/tasks/{task} | 카드 상태나 일정 변경. 웹과 워커 모두 리뷰로 넘길 때 `step: next`와 선택 항목 `reviewerId`(계정 UUID)를 함께 전송. 현재 리뷰에서는 `reviewerId`만 보내 교체하거나 `null`로 해제 | 상태, 버전, 현재 `reviewer`. 상세에는 권한에 따라 다음 리뷰 후보 `reviewerOptions`와 현재 리뷰 후보 `currentReviewerOptions`를 구분해 제공 |
| POST /api/v1/tasks/{task}/flow | 업무 버전과 순서대로 정렬한 `steps`. 각 단계는 `key`, `label`, `shape`, 돌아갈 작업 순번 `backTo`(작업은 `null`)로 구성 | [단계 편집](10-프로젝트와-업무-관리-기능-명세서.md#45-업무-흐름도) 결과를 업무 상세로 반환. 시작 후에는 `flowLocked`까지 고정하고 변경안을 수정 요청에 추가 |
| GET /api/v1/decisions, GET /api/v1/decisions/count | [내 결정함](10-프로젝트와-업무-관리-기능-명세서.md#441-지금-모이는-것)의 여섯 묶음, 위쪽 줄에 보일 개수 | 묶음마다 전체 건수와 100건까지, 처리할 것의 합. 결정 요청은 일반과 미룬 요청(`deferred`) 각각 기한순 |
| GET /api/v1/notifications, GET /api/v1/notifications/count | 로그인한 사람의 [읽지 않은 업무 알림](10-프로젝트와-업무-관리-기능-명세서.md#443-읽지-않은-업무-알림)을 현재 권한으로 조회. 목록의 `offset`은 건너뛸 건수 | 읽지 않은 건수. 목록에는 종류, 시각, 현재 제목이나 질문, 수정 요청의 항목 이름과 이동할 대상도 포함 |
| POST /api/v1/notifications/{notification}/read | 수신자가 볼 수 있는 알림에 읽은 기록 생성. 예상 버전은 0이고 반복해도 처음 읽은 시각을 유지 | 읽음 여부 |
| GET /api/v1/decision-requests/{decision} | (구현) 결정 요청 하나. 그 프로젝트의 구성원이 조회 | 질문, 배경, 선택지, 오간 글, 답변, 버전, 기한(`dueAt`), 내가 미뤘는지와 답할 수 있는지 |
| POST /api/v1/decision-requests/{decision}/defer | (구현) 지금 답할 사람이 `open`인 요청의 버전과 `deferred`를 보냄. 참이면 미루고 거짓이면 복귀 | 요청의 상태는 그대로 두고 표시가 달라질 때만 버전을 올림 |
| POST /api/v1/decision-requests/{decision}/answer, POST /api/v1/decision-requests/{decision}/clarify | (구현) 책임지는 사람의 결정(선택지의 순서나 직접 입력한 글 가운데 하나, 의견)과 추가 설명 요청. 읽은 요청의 버전을 대조. `record`(제목, 내용)를 주면 프로젝트 결정 기록에도 등록하며 소유자나 팀장이 아니면 답변까지 거절 | 서버가 확정한 요청의 상태와 답변 |
| GET /worker/v1/me, GET /worker/v1/projects | (구현) AI 팀원 계정과 책임지는 사람, 토큰이 묶인 서버, 참여한 프로젝트 | 계정 코드, 이름, 종류, 서버의 번호와 이름 |
| GET /worker/v1/device | (구현) 토큰이 묶인 서버와 토큰의 만료 | 서버의 번호와 이름, 만료 시각 |
| POST /worker/v1/device/token | (구현) 토큰의 교체 발급. 그 서버가 만든 다음 토큰의 지문만 전송 | 새 토큰의 만료 시각 |
| POST /worker/v1/enrollments | (구현) 일회용 등록 코드와 토큰 지문으로 서버 붙이기. 토큰 없이 코드로만 인증 | 서버의 번호와 이름, 계정과 책임지는 사람, 토큰의 만료 |
| GET /api/v1/agents | (구현) 내가 책임지는 AI 팀원, 그 서버와 열린 등록 코드 | 서버의 이름과 상태, 알려 준 호스트, 마지막 사용, 코드의 번호와 만료 |
| POST /api/v1/agents/{agent}/enrollments | (구현) 새 서버나 다시 붙일 서버의 등록 코드 만들기 | 코드의 번호와 만료. 원문은 처음 처리한 응답에만 한 번 |
| POST /api/v1/enrollments/{enrollment}/cancel, POST /api/v1/devices/{device}/disconnect | (구현) 쓰지 않은 코드 취소, 서버 끊기 | 빈 본문. 두 번 불러도 같은 결과 |
| GET /cli/mandu.mjs, GET /cli/mandu.mjs.sha256 | (구현) 묶은 `mandu` 명령과 그 SHA-256. 비밀이 없어 로그인 없이 제공 | 파일 내용, `sha256sum` 형식의 한 줄 |
| GET /worker/v1/projects/{project}/tasks | (구현) 업무 목록. 내가 맡은 것만 보기가 기본이고 상태와 제목으로 좁힘 | 카드, 전체 건수, 다음 쪽의 시작 |
| GET /api/v1/projects/{project}/personas | (구현) `agent`가 있으면 해당 AI의 내용과 해제 기록(`fields`가 `null`), 없으면 권한 설정과 구성원. [구성원별 조회 범위](10-프로젝트와-업무-관리-기능-명세서.md#22-역할별-권한) 적용. `before`보다 이른 버전부터 조회 | 편집 가능 여부, 프로젝트 버전과 이력 10건, 다음 쪽 확인용 한 건 |
| POST /api/v1/projects/{project}/personas, POST /worker/v1/projects/{project}/personas | (구현) `agent`와 [다섯 항목](02-AI-팀-기능-명세서.md#21-페르소나-구성)을 저장. 해제는 `agent`와 `clear: true`만 전달. 미지정 상태에서의 해제는 거절 | 새 프로젝트 버전 |
| POST /api/v1/projects/{project}/personas/permissions | (구현) 소유자가 `restricted`와 구성원 계정 목록 `editors`를 저장 | 새 프로젝트 버전 |
| GET /worker/v1/tasks/{task} | (구현) 업무 하나의 맥락(`task`)과 그 프로젝트의 내 페르소나, 규칙, 결정 기록, 참고 문서의 제목(`guidance`), 가장 최근의 진행 상황(`progress`)과 끝나지 않은 대화(`sessions`) | 규칙의 전체 내용과 승인한 사람, 목표, 완료 조건, 결과, 흐름과 지금 단계, 수정 요청, 최근 이력(AI 팀원의 변경에는 서버 이름), 버전, 할 수 있는 동작 |
| GET /worker/v1/waiting | (구현) 내 결정함에서 결정 요청과 문서 변경 요청을 뺀 세 묶음과 내가 기다리는 것 | 내 결정 요청의 기한과 상태, 온 답변, 넘긴 리뷰, 답이 온 요청과 남긴 글, 통과와 되돌림(마지막 판단 단계의 통과 포함, 마이그레이션 020) |
| GET /worker/v1/projects/{project}/members | (구현) 업무를 할당할 구성원의 목록. 구성원이 아니면 없는 프로젝트와 같은 거절 | 계정 id, 이름, 종류, 역할, 나인지 |
| POST /worker/v1/projects/{project}/tasks, PATCH /worker/v1/tasks/{task} | (구현) 업무 등록, 내 업무 수정과 시작, 결과 기록, 단계 넘기기, 남의 일반 리뷰의 통과와 되돌리기 | 서버가 확정한 상태와 버전 |
| POST /worker/v1/tasks/{task}/files | (구현) 작업 결과에 화면 그림 첨부 | 붙은 그림의 목록 |
| POST /worker/v1/tasks/{task}/change-requests, POST /worker/v1/change-requests/{request}/cancel, POST /worker/v1/change-requests/{request}/approve | (구현) 수정 요청 올리기, 거두기, 내 업무에 온 요청의 승인 | 요청의 상태와 반영된 업무 |
| POST /worker/v1/tasks/{task}/decision-requests, POST /worker/v1/decision-requests/{decision}/explain, POST /worker/v1/decision-requests/{decision}/withdraw | (구현) 결정 요청 올리기(선택 사항 `dueAt`은 초와 시차를 포함하고 요청 시각보다 늦으며 90일 이내인 시각, 범위를 벗어나면 `decision.due_invalid`로 거절), 추가 설명, 거두기. 답변하는 경로는 워커 주소에 없음 | 요청의 id와 업무의 맥락 |
| POST /worker/v1/tasks/{task}/agent-decisions | (구현) AI가 스스로 정한 내용과 사유 기록 | 기록의 id와 업무의 맥락 |
| GET, POST /api/v1/projects/{project}/documents | (구현) 프로젝트의 문서 목록, 소유자와 팀장의 등록 | 종류마다의 건수와 제목, 등록할 수 있는지, 작업 규칙의 합계와 한도 |
| GET, POST /api/v1/common-rules | (구현) 내 공통 규칙의 목록과 등록. 누구의 것인지는 로그인한 계정으로만 정함 | 제목, 합계와 한도 |
| GET, PATCH /api/v1/documents/{document}, GET /api/v1/documents/{document}/versions/{version} | (구현) 문서 하나의 내용과 변경 이력, 수정, 이전 버전의 내용 | 버전, 승인한 사람과 때, 바꿀 수 있는지 |
| POST /api/v1/documents/{document}/retire, POST /api/v1/documents/{document}/restore | (구현) 폐지와 이전 내용 복원. 읽은 문서의 버전을 대조 | 새 버전 |
| GET /api/v1/document-requests/{request}, POST /api/v1/document-requests/{request}/approve, POST /api/v1/document-requests/{request}/reject | (구현) AI의 변경 요청과 그때의 원문, 승인, 사유가 있는 반려 | 변경 전후의 내용, 원문이 바뀌었는지, 결정할 수 있는지 |
| GET, POST /worker/v1/projects/{project}/documents, GET, PATCH /worker/v1/documents/{document} | (구현) 문서 목록과 내용, 참고 문서의 등록과 수정 | 제목과 버전, 바로 고칠 수 있는지 |
| POST /worker/v1/projects/{project}/document-requests, POST /worker/v1/common-rules/requests, POST /worker/v1/documents/{document}/requests, POST /worker/v1/document-requests/{request}/withdraw | (구현) 새 문서, 공통 규칙, 변경과 폐지의 요청과 거두기. 승인과 반려 경로는 워커 주소에 없음 | 요청의 id |
| GET /api/v1/projects/{project}/dashboard | (구현) 대시보드의 요약(마이그레이션 030). 구성원이 조회하며 처리할 사항은 내 결정함과 같은 판단으로 고름 | 처리할 사항 3건과 전체 건수, 결정 요청에 기한이 있으면 `dueAt`, 상위 업무의 상태별 건수, 최근 완료와 결정 기록 3건씩, 주의할 업무 50건까지와 이유 |
| GET /api/v1/projects/{project}/agent-work | (구현) 프로젝트의 AI 작업 현황. 구성원이 조회 | 확인 필요가 먼저인 50건까지와 전체 건수, 업무 제목, 상태, 서버, 최근 진행 상황 |
| GET /api/v1/tasks/{task}/agent-work | (구현) 업무 하나의 AI 작업 상태, 진행 상황, 작업 기록 | 이어진 대화(없으면 마지막에 끝난 것), 기록 50건과 전체 건수 |
| POST /worker/v1/agent-signals | (구현) 훅의 신호(연결, 활동, 입력 대기, 종료). 요청 번호 없음 | 지금 이어진 업무의 식별자(없으면 null), 진행 상황을 요청할 때인지 |
| POST /worker/v1/active-work | (구현) 대화를 시작할 때 전달할 내 진행 중 업무 5건까지와 프로젝트가 분명할 때의 내 페르소나. 읽기지만 세션을 구분하는 값이 주소에 남지 않게 본문으로 받음 | 진행 상황, 이 대화가 하던 것인지, 다른 대화의 상태 |
| POST /worker/v1/tasks/{task}/progress | (구현) 진행 상황 기록. 예상 버전은 0 | 방금 남긴 진행 상황 |
| POST /worker/v1/hello | 지원 규약과 기능 교환 | 선택 버전, 허용 기능과 세대 |
| GET /worker/v1/changes, GET /worker/v1/state | 변경 대기 또는 전체 상태 확인 | 상태 버전, 배정, 중지와 맥락 변경 |
| POST /worker/v1/leases, POST /worker/v1/renewals | 실행권 획득 또는 갱신 | 실행권 참조, 유효 시간, 세대 |
| POST /worker/v1/events | 순번이 있는 진행과 결과 기록 | 연속 저장한 마지막 순번 |
| POST /worker/v1/terminations | 중지나 만료 후 종료 증빙 보고 | 독립 접수 여부, 재배정 가능 여부와 감사 참조 |
| POST /worker/v1/uploads | 자료 등록 후 별도 이진 전송 | 업로드 대상 참조와 크기 제한 |
| [MCP 업무 도구](08-Mandu-Worker-연동-설계서.md#31-제공할-기능) | (구현) 위의 워커 주소 업무 경로를 검수 기록과 조회를 포함한 도구 서른세 개로 제공. 업무 연결, 맥락 검증과 검증 참조를 쓰는 검수 제출은 예정 | 도구별 입력은 도구의 스키마로, 응답은 서버의 응답 스키마와 도구의 스키마로 검사 |

- 변경 대기 만료 시 변경이 없으면 204로 응답. 나머지 성공 응답은 동작과 결과를 묶고 조회 목록은 커서로 분할
- MCP 어댑터는 연결한 세션에서 대상을 확인하고 전송 전 요청 번호를 보존. 프로토콜 자체 오류와 업무 거부를 구분해 후자는 도구 오류 결과로 전달

#### 4.2.1 요청과 응답의 연결

- `changes`와 `state`의 `assigned`는 `attemptId`와 `attemptVersion`을 필수로 포함하며, `stopped`, `revoked`, `check_required`는 대상 `attemptId` 또는 `sessionId`를 지정. 워커는 단계 버전으로 `claim`, 실행권 버전으로 `renew`, 시도 버전과 순번으로 `event`를 호출
- `list_tasks`는 프로젝트명과 연결 가능한 단계 목록(`stepId`, `stepVersion`)을, `get_context`는 최신 `stepVersion`과 `contextVersion`을 반환. MCP 쓰기 도구는 `stepVersion`을 예상 버전으로 제출하고 응답 `version`으로 갱신 버전을 수령
- `upload` 등록 시 요청 번호, 예상 버전(직접 연결은 단계 버전, 자동 실행은 시도 버전), 지문을 고정. 이진 전송 `PUT /worker/v1/uploads/{uploadId}`(`upload_complete`)는 `uploadId`로 중복을 처리하고 `artifactId`와 `version`을 반환

#### 4.2.2 종료 증빙과 재배정

- `report_termination`은 인증된 원래 워커의 실행 번호와 세대를 대조해 독립 접수. 진행 순번 누락이나 중지 후 맥락 버전 변경으로 종료 증빙을 거절하지 않음
- `confirmed`는 실제 종료 시각(`terminatedAt`)과 하위 작업 종료 확인(`childrenTerminated=confirmed`)이 필수. `exit_code` 방식은 정수 `exitCode`를 기록하며, 코드가 0이 아니어도 종료 확인 가능. 작업 성공 여부는 별도로 판단
- `failed`와 `unknown`에는 마지막 관찰 시각(`observedAt`)만 기록하고 종료 시각은 보내지 않음. [종료 미확인 예시](contracts/report-termination.example.json)처럼 접수 후에도 재배정 보류
- `accepted`는 보고 접수 여부. 접수 거부 또는 종료 실패나 미확인 시 `reassignable=false`로 응답. 종료를 확인한 경우에도 [재배정과 이관 조건](06-AI-Orchestrator-설계서.md#442-재배정과-이관-조건)을 모두 충족해야 재배정 가능
- 같은 보고의 재전송은 같은 감사 참조를 반환. 새 관찰은 새 요청 번호로 제출하고 과거 응답만으로 재배정하지 않음

#### 4.2.3 맥락 검증과 검수 제출

1. [검수 전 점검](contracts/check-context.example.json)에서 `params.action=review`와 `target.kind=artifact`를 지정. `target.ref`는 산출물 UUID, `target.version`은 양의 정수로 제출
2. 서버는 현재 권한과 대상 원본을 대조하고 `pass`일 때만 `checkId`를 반환. 검증 기록에는 **점검 후 새 단계 버전**을 저장하고 응답의 `version`에 같은 값을 담음
3. [검수 제출](contracts/submit-review.example.json)에서 `params.checkId`와 같은 산출물의 `artifactId`와 `artifactVersion`을 전송. 직전 응답의 `version`을 `update.expectedVersion`으로 사용하고 새 요청 번호 발급
4. 서버가 [효력과 재사용 여부](06-AI-Orchestrator-설계서.md#432-검증-결과의-사용)를 확인한 뒤 검수 요청을 저장. 예시에서 단계 버전은 7에서 8로, 제출 후 9로 바뀌며 맥락 버전 4와 산출물 버전 3은 유지

#### 4.2.4 AI 팀원 토큰과 워커 주소의 업무 경로

- **구현 결과** — 워커 주소의 업무 경로는 `Authorization: Bearer` 헤더의 AI 팀원 토큰으로만 인증. 쿠키를 읽지 않고, `/api/v1`은 토큰을 받지 않아 두 길이 섞이지 않음
- 토큰은 `mandu_agt_` 뒤에 256비트 무작위 값이며 서버 하나에 묶임. 그 서버가 만들어 본인만 읽는 파일에 쓰고 DB에는 지문만 저장. 틀렸거나 끝났거나 회수했거나 서버를 끊은 토큰은 구분할 수 없는 같은 401
- 등록한 경로가 AI가 닿는 전부. 결정 요청의 답변, 반려, 삭제, 보류, 취소, 초대와 구성원의 변경에 관한 경로는 없음(구성원은 목록 조회만 가능). 허용 여부는 `/api/v1`과 같은 DB 함수가 판단하고 쓰기는 같은 요청 번호와 예상 버전을 사용
- 워커의 업무 상세 조회는 `canAddSubtask`로 [하위 업무 등록 가능 여부](10-프로젝트와-업무-관리-기능-명세서.md#311-하위-업무-등록)를 알림. `canEdit`과 별도로 판단하고 등록 시점에 다시 확인
- **이전 설계와 다른 점** — 이 경로는 공유 계약의 MCP 메시지(`stepId`, `sessionId`, `contextVersion`) 대신 `/api/v1`과 같은 쓰기 형식을 사용. 실행 단계와 세션이 아직 없어서이며, 실행권을 넣을 때 계약에 맞춤. 그때까지는 업무 버전의 대조가 오래된 맥락의 쓰기를 차단
- **구현 결과** — `mandu mcp`가 이 경로만 호출. 요청 번호는 도구가 호출마다 만들고 응답을 받지 못하면 같은 번호와 같은 본문으로 한 번만 재전송. 그림 첨부는 요청 번호가 없어 재전송하지 않음
- 키 소유 증명(2단계)으로 올릴 때 남는 것은 AI 계정과 권한, 서버 표, 이 경로와 처리기. 바뀌는 것은 주체 확인(토큰에서 요청 서명으로)뿐
- AI 팀원의 브라우저 세션은 읽기 전용. 요청이 들어온 길을 트랜잭션에 걸고(`mandu.channel`), AI 계정은 워커 주소가 아닌 길에서 읽기 전용 트랜잭션으로만 DB 함수를 호출 가능

#### 4.2.5 서버 등록과 끊기

- **코드 만들기** — 책임지는 사람이 세션으로 `POST /api/v1/agents/{agent}/enrollments`를 호출. 본문은 새 서버의 이름(`name`)이나 다시 붙일 서버(`deviceId`) 가운데 하나. 남이 책임지는 AI는 없는 AI와 같은 403이고 AI 팀원의 세션과 토큰으로는 만들 수 없음
- **코드 쓰기** — 새 서버가 `POST /worker/v1/enrollments`에 `{ code, tokenHash, host, clientVersion }`을 전송. 쿠키와 토큰을 읽지 않고 `Origin`이 있으면 403, 질의 값이나 정의하지 않은 칸은 400, 같은 주소는 분당 10회까지
- **확인** — 코드 행을 잠근 뒤 쓰지 않았는지, 취소되지 않았는지, 10분 안인지, AI와 책임지는 사람이 정지되지 않았는지, 책임지는 사람이 코드를 만든 사람 그대로인지 확인. 실패는 사유와 상관없이 같은 401
- **재전송** — 사용자 범위가 없어 요청 번호 대신 코드와 토큰 지문의 짝을 사용. 같은 짝이 다시 오면 같은 결과를 반환하고 다른 지문이면 401. 코드를 만든 요청의 기록(`mandu.operations`)에는 원문을 남기지 않음
- **끊기와 이력** — `POST /api/v1/devices/{device}/disconnect`가 그 서버의 토큰을 모두 회수하고 열린 코드를 취소. 워커 주소로 쓴 `task_changes`와 `operations`에는 인증이 찾은 서버(`device_id`)를 기록하고 요청이 보낸 값은 쓰지 않음
- **이력의 서버 이름** — 업무 상세(`mandu.task_detail`, 마이그레이션 023)는 이력의 항목마다 그 변경을 보낸 서버의 이름(`device`)을 반환. 같은 프로젝트의 구성원이 모두 보는 값이라 이름만 싣고 호스트, 명령의 버전, 서버 번호는 제외. 사람이 브라우저로 한 변경은 null
- **화면** — 위 네 경로를 [내 설정의 내 AI 팀원](10-프로젝트와-업무-관리-기능-명세서.md#222-내-ai-팀원의-서버)이 호출. 코드의 원문은 그 창이 떠 있는 동안에만 화면의 상태에 두고 주소와 브라우저 저장소에는 넣지 않음

#### 4.2.6 토큰의 교체 발급

- **요청** — 그 서버의 `mandu mcp`가 지금 토큰으로 `POST /worker/v1/device/token`을 호출. 본문은 다른 쓰기와 같은 형식이며 `params`에는 다음 토큰의 지문(`tokenHash`)만 포함. 토큰의 원문, 계정, 서버는 본문으로 받지 않음
- **확인** — `mandu.rotate_agent_token`(마이그레이션 022)이 서버 행을 잠근 뒤 서버가 끊기지 않았는지, 요청을 인증한 토큰이 아직 살아 있고 이미 쓴 토큰인지 다시 확인. 인증과 교체 사이에 끝난 토큰으로는 새 토큰을 얻지 못하고 없는 대상과 같은 403
- **저장** — 다음 토큰은 30일 만료, 처음 쓴 때를 비운 채 저장. 앞선 교체가 남긴 쓰지 않은 다음 토큰은 회수해 서버마다 살아 있는 토큰을 둘로 유지. 이미 쓰는 토큰이 둘이면(운영자 명령의 교체 중) 400과 `agent.token_limit`
- **수명의 끝** — 교체로 잇는 것은 사람이 그 서버에 마지막으로 토큰을 놓은 때에서 180일까지. 다음 토큰의 만료는 그 끝을 넘지 않고, 바꿔도 만료가 늘지 않으면(끝나기 열흘쯤 전부터) 400과 `agent.reattach_due`
- **옛 토큰의 종료** — 다음 토큰을 처음 쓴 요청이 그 서버의 다른 토큰을 모두 회수(021의 `find_agent_token`). 그 전에는 옛 토큰이 유효해, 응답을 잃거나 파일을 바꾸기 전에 멈춘 교체를 옛 토큰으로 재시도 가능
- **재전송** — 같은 요청 번호는 저장한 결과를 반환하고, 요청 번호가 달라도 같은 지문이면 같은 결과. 응답과 요청 번호 기록에는 만료 시각만 있고 원문과 지문은 없음
- **탈취의 탐지** — 훔친 쪽이 교체해 다음 토큰을 쓰면 진짜 서버가 401을 받고, 진짜 서버가 먼저 넘어가면 훔친 토큰이 종료. 어느 쪽이든 책임지는 사람이 화면에서 끊고 다시 붙임

#### 4.2.7 문서와 변경 요청의 저장

- **구현 결과** — 마이그레이션 026(표와 쓰기 함수)과 027(조회 함수). 앱 계정에는 표 권한이 없고 함수로만 접근. 읽기는 `mandu_private.can_read_document`, 바꾸기와 결정은 `mandu_private.can_manage_document` 한 곳에서 판단
- **잠금 순서** — 문서의 범위(프로젝트나 사람마다 하나인 자문 잠금), 문서 행, 변경 요청 행, AI 계정 행의 순서. 범위를 먼저 잠가 동시에 등록해도 합계 한도를 넘지 않음. 문서를 잠근 채 업무나 결정 요청을 잠그지 않음
- **답변과 함께 등록** — 결정 요청의 순서(업무, 결정 요청, AI 계정) 뒤에 결정 기록을 넣기만 함. 결정 기록에는 합계 한도가 없어 범위를 잠그지 않음. 한도를 넘거나 권한이 없으면 답변까지 한 트랜잭션에서 취소
- **버전 대조** — 수정, 폐지, 복원은 읽은 문서의 버전을 대조해 다르면 409. 변경 요청의 승인은 요청에 적힌 원문의 버전을 대조해 다르면 400과 `document.request_stale`
- **공통 규칙의 요청** — 올릴 때 책임지던 사람에게 묶이고, 책임지는 사람이 바뀌면 누구의 결정함과 개수에도 나오지 않으며 승인할 수 없음
- **개수** — 결정함의 목록과 개수는 같은 함수(`mandu_private.decisions_of`)를 사용. 열린 요청만 담은 부분 색인으로 찾음
- **결정 기록과 업무 삭제** — 업무를 삭제해도 등록한 결정 기록은 남고 결정 요청으로 가는 연결만 해제

#### 4.2.8 작업 과정의 저장

- **구현 결과** — 마이그레이션 028. 도구 종류(`claude-code`, `codex`, `antigravity`)는 029에서 추가하고 작업 기록의 시작, 이어받음, 종료에도 표시. 훅이 알린 값이라 판단에 쓰지 않음. 앱 계정에는 표 권한이 없고 함수로만 접근. 이을 수 있는지는 `mandu_private.agent_can_work` 한 곳에서 판단: 활성 프로젝트의 구성원이고, 책임자이고, 지금 단계가 작업 단계
- **구간** — 활동은 행을 더하지 않고 고침. 남는 기록은 시작, 이어받음, 진행 상황, 종료뿐. 한 세션은 한 번에 업무 하나에만 이어지고 다른 업무에 쓰면 앞의 구간을 종료
- **상태** — 작업 중, 입력 대기, 종료를 저장. 확인 필요는 작업 중인데 마지막 활동에서 30분이 지났는지로 조회할 때 계산
- **신호의 순서** — 보낸 쪽의 시각으로 같은 세션의 신호끼리만 비교하고, 이미 반영한 것보다 뒤의 신호만 반영. 화면의 시각은 서버의 시각. 시각은 UTC 형식만 받음. 1분보다 앞선 시각은 줄여 시계가 빠른 서버의 다음 신호가 막히지 않게 함
- **진행 상황** — 업무 이력(`task_changes`)에 넣지 않고 업무의 버전을 올리지 않음. 기록한 AI는 그 업무에서 작업한 것으로 세어(`agent_worked_on`) 책임자가 바뀐 뒤에도 그 업무의 리뷰를 통과시킬 수 없음
- **이어받기** — 053에서 진행 상황마다 저장소 별칭(`repository`, 140자까지), 원격 브랜치(`branch`, 200자까지), 올리지 않은 변경 여부(`unpushed`)를 선택으로 추가. 생략하면 모름으로 두고 앞 기록에서 복사하지 않음. 새 칸을 쓸 때 `GET /worker/v1/me`의 `progressHandoff`로 지원 여부 확인
- **브랜치** — [Git 브랜치 이름 규칙](https://git-scm.com/docs/git-check-ref-format)에 따라 앞말 제한 없이 여러 단계의 빗금, 마침표, 숫자, `#`과 한글 허용. 원격에 올렸는지는 기록한 사람이 확인
- **저장소 별칭** — 이름 또는 소유자/이름 형식. 영문, 한글, 숫자, 마침표, 밑줄, 붙임표 허용. 점 하나인 구간과 연속된 점은 거절
- **공통 검사** — 길이는 유니코드 코드 포인트로 계산. 주소, 절대 경로, 홈 경로, 상위 경로, 공백, 숨은 문자, 알려진 토큰 형태와 만두가 도구 결과에서 가리는 값은 거절. 일반 낱말이나 연속된 영문과 숫자만으로는 거절하지 않으므로 커밋 해시도 허용
- **대화 구분** — 업무 조회는 프로젝트 구성원에게 상태, 마지막 활동 시각, AI와 서버 표시 이름만 전달. `sameSource`는 토큰의 계정과 서버가 모두 같은지를 내부 번호로 대조한 값. 세션 번호는 보내지 않으며 시작 훅만 자기 세션을 구분
- **한도** — 끝나지 않은 구간은 계정마다 50개, 구간과 진행 상황은 업무마다 200건. 넘으면 오래된 것부터 정리하되 진행 상황은 쓴 계정마다 가장 최근 것을 남겨 작업한 근거를 유지. 훅의 요청 수는 계정마다 1분 120건(`MANDU_WORKER_SIGNAL_RATE_LIMIT_PER_MINUTE`)이며 도구의 한도와 따로 셈
- **잠금 순서** — 세션의 자문 잠금, 업무 행(여럿이면 번호 순서), 범위 행(AI 계정, 프로젝트, 구성원, 서버), 구간 행(번호 순서)의 순서. 다른 업무로 옮길 때는 떠나는 업무도 함께 잠가 두 대화가 서로의 업무로 옮겨도 교착이 생기지 않음
- **겹친 종료** — 구간을 열기 전에 범위 행을 잠그고 다시 확인. 서버 끊기, 구성원 제외, 보관, 정지와 겹쳐도 열린 구간이 남지 않음. 이 일을 하는 함수와 구간을 끝내는 트리거는 업무를 잠그지 않음
- **현황 조회** — 업무마다 끝나지 않은 구간과 마지막에 끝난 구간만 부분 색인으로 읽음. 업무 1,000건에 구간 200건씩인 시험 자료에서 1.9초가 24ms로 줄어듦(2026-12-27)

*표 6. 세션과 업무의 연결이 끝나는 때*

| 일어난 일 | 처리 |
| --- | --- |
| 대화가 끝남 | 종료. Antigravity는 알려 주지 않아 입력 대기로 유지. 같은 대화를 다시 열어 도구를 쓰면 이어받음. 10분 안이면 종료를 취소하고 새 기록을 남기지 않음 |
| 같은 대화가 다른 업무에 쓰기 | 앞의 업무는 종료. 10분 안에 돌아오면 위와 같음 |
| 리뷰로 넘김, 완료, 취소, 시작 취소, 책임자 변경 | 종료. 되돌아온 업무는 다시 쓰기를 해야 이어짐 |
| 다른 대화가 같은 업무에 쓰기 | 입력 대기나 확인 필요인 앞의 구간은 종료하고 이어받음으로 기록. 작업 중인 앞의 구간은 남겨 겹친 것을 표시 |
| 서버를 끊음, AI 계정 정지, 프로젝트에서 제외, 프로젝트 보관 | 종료 |

#### 4.2.9 GitHub 저장소 연결과 PR 조회

- 프로젝트당 한 저장소만 연결. 서버는 [사전 승인](#4210-github-app-설정-순서)과 현재 소유자를 대조하고 [설치 토큰](https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app)을 해당 저장소의 읽기로 한정. 저장소 이름과 번호, PR의 대상 저장소를 모두 확인
- `github_connections`에는 승인 내용을 대조할 지문과 매번 새로 발급한 연결 번호만 보관. `github_pulls`에는 업무별 PR 번호, 마지막 확인 시각과 최신 커밋 전체 40자 저장. 제목과 검사 결과는 서버 메모리에서만 보관
- `https://api.github.com`에만 요청. 인증용 토큰 발급은 POST, 나머지는 GET. 다른 주소로 이동하지 않고 요청당 5초와 응답당 2MiB로 제한
- 서버가 승인한 전체 이름과 PR 번호로 `https://github.com/{소유자}/{저장소}/pull/{번호}`를 조립. 응답의 주소는 사용하지 않음. 현재 구성원만 열람. 연결과 승인이 유효하지 않으면 `url`과 `current`에 null을 보내고 해제된 연결의 응답은 폐기
- 저장소 권한을 시작 직후와 1분마다 대조. 재시작 뒤 기존 연결은 첫 대조까지 이름과 주소를 숨기고, PR 상태는 다시 읽을 때까지 숨김. 설치 권한 회수는 같은 설치 전체에, 저장소 불일치는 해당 연결에 즉시 적용

#### 4.2.10 GitHub App 설정 순서

1. 저장소 관리자가 공유할 저장소, 만두 프로젝트와 사람 소유자를 대조해 해당 프로젝트의 모든 구성원과 AI 팀원에게 PR을 공개해도 되는지 승인. 운영자가 승인자를 별도로 확인하고, 승인 근거가 없으면 설정에서 제외
2. GitHub App의 저장소 권한에서 Metadata, Pull requests, Checks, Commit statuses 네 가지만 읽기로 선택. Webhook을 끄고 승인받은 저장소만 선택해 설치한 뒤 앱의 RSA 개인 키 발급
3. 운영자가 소스와 웹 공개 폴더 밖에 API 실행 계정 전용 폴더(0700)를 준비. 개인 키(2048비트 이상 PEM)와 JSON 설정을 각각 본인 전용 파일(0600, 64KiB 이하)로 보관. 두 경로 모두 링크를 거치지 않는 절대 경로 사용
4. JSON에 앱 번호 `appId`, 개인 키 경로 `keyFile`, 프로젝트별 승인 목록 `approvals` 지정. 항목마다 만두 프로젝트와 소유자의 공개 UUID인 `project`, `owner`, 같은 소유자 계정의 내부 번호 `ownerId`(십진 문자열), 설치 번호 `installation`, 저장소 번호 `repository`, 정확한 전체 이름 `name`(소유자/저장소)을 지정. 앱, 설치와 저장소 번호는 정수. 승인 항목에 위 여섯 필드 외의 값이 있으면 서버가 시작을 거절하므로 이전 설정의 추가 필드는 삭제
5. API 설정 `MANDU_GITHUB_FILE`에 JSON 경로를 지정하고 서버를 다시 시작. 소유자가 [프로젝트 설정에서 연결](10-프로젝트와-업무-관리-기능-명세서.md#421-업무의-github-pr). 경로를 지정하지 않으면 기능만 꺼지고, 지정한 파일이 잘못되면 서버 시작을 거절

- 개발 서버에서 `infra/dev-host/dev-host.sh setup`은 설정 폴더에 `github.json`이 있을 때만 그 경로를 `api.env`의 `MANDU_GITHUB_FILE`에 기록. 설정 파일을 만들거나 내용을 출력하지 않음
- 개인별 GitHub 권한은 실시간으로 대조하지 않음. 공유 승인을 철회하면 즉시 프로젝트 연결을 끊고 운영자가 승인 항목을 제거한 뒤 서버를 다시 시작. 설정을 남긴 채 재시작하면 미연결 상태의 소유자에게 사전 승인 이름이 다시 보임. 필요하면 GitHub에서 앱의 저장소 접근도 회수
- 소유자나 저장소가 바뀌면 기존 승인을 사용할 수 없음. 기존 연결을 끊고 새 대상에 대한 승인부터 다시 진행

#### 4.2.11 PR 확인 순서와 유효 시간

- 서버는 끝나지 않은 업무의 열린 PR과 초안을 1분마다 먼저 확인하고, 병합되거나 닫힌 PR과 완료되거나 취소된 업무의 PR은 15분마다 확인. 여러 업무가 같은 번호를 쓰면 가장 짧은 주기로 한 번만 조회
- 재시작 직후 PR 상태를 모를 때는 끝나지 않은 업무부터 확인. 다시 연 업무는 다음 회차에, 새 연결은 연결할 때 확인. 한 번에 최대 10건을 처리하고 인증이 끝난 뒤 40초간 새 조회를 시작. 남은 건은 다음 회차에 오래된 순으로 처리
- PR, 해당 커밋의 검사와 상태를 ETag로 조건부 조회. 확인 실패, 검사 목록 일부 누락(한 번에 100개까지), 유효 시간 경과 시 결과를 감춤. 확인 시각은 PR의 커밋을 읽어 저장한 때로, 후속 검사 조회가 실패해도 새 커밋은 반영. 유효 시간은 각 주기의 두 배인 2분과 30분
- 403과 429는 설치별로 2분부터 최대 1시간까지 대기를 두 배로 늘림. GitHub가 더 긴 시간을 지정하면 그때까지 대기. 동시에 받은 제한 중 가장 늦은 시각을 적용

#### 4.2.12 독립 검수의 저장과 확인

- 웹과 워커의 업무 PATCH에서 `inspection`은 PR 번호순의 `heads`(번호 `number`와 40자 커밋 `head`), 조건 순서의 `results`, 전체 판단 `verdict`와 의견 `opinion`으로 구성. 결과와 판단은 `pass` 또는 `changes`. 항목이 모두 통과한 경우에만 전체 통과 가능
- 기록, 판단 단계 통과와 최종 승인 직전에 승인된 저장소의 모든 PR을 새로 조회. PR을 읽은 뒤 이전 조회 시각과 연결이 그대로일 때만 커밋을 반영. 저장할 때 업무를 잠그고 권한, 버전, 연결과 커밋을 다시 대조
- `inspections`는 검수 계정, 단계, 시각, 연결 세대와 대상 커밋, 판단과 의견, 조건별 결과를 보존. `task_revisions`로 당시 목표와 조건을 찾고 `inspection_invalidations`에 무효 사유와 시각을 한 번만 추가. 연결을 바꾸면 이전 연결의 커밋을 숨김
- 조회의 `criteria`는 검수할 항목, `reference`는 참고할 확인 방법. 과거 검수는 당시 줄 구분과 결과를 유지. `step`이 `next`면 검수와 단계 이동이 함께 성공하거나 함께 취소됨
- 웹에서만 [단독 진행](10-프로젝트와-업무-관리-기능-명세서.md#423-작업-참여와-단독-진행) 가능 여부를 `canSolo`로 안내. `solo`에 `heads`와 `reason`을 담아 보내면 최신 커밋과 권한을 대조하고 판단을 `solo`로 기록. GitHub 확인 실패 때만 `exceptionReason`을 받아 `exception`으로 기록. 두 경우 모두 검수 결과는 비어 있음

#### 4.2.13 독립 검수의 참여 이력

- `task_workers`에 진행 중과 리뷰 중의 책임자, 최초 결과 작성자와 작업 단계를 전진시킨 계정을 보존. 결과, 그림, PR 변경과 진행 기록도 계정별로 대조
- 기존 자료는 당시 단계와 책임자 변경 이력으로 참여를 확인. 세션만 있는 행은 `confirmed`를 끄고, 당시 책임자만 열 수 있던 작업 구간은 시작 시점의 상태와 재배정 또는 유지된 계정으로 대조. 표시 이름만 남은 옛 책임자는 계정으로 추정하지 않음
- 검수의 참여 판정과 리뷰 단계 통과 권한은 별도로 판단. 세션 연결과 관리 이력은 독립 검수의 참여 근거에서 제외

#### 4.2.14 모의 실행의 요청과 저장

- `/api/v1/projects/{project}/mock`은 소유자가 설정을 조회(GET)하고 예상 프로젝트 버전과 함께 저장(POST). `/api/v1/tasks/{task}/mock`은 구성원이 상태와 최근 이력을 조회(GET)하고 사람이 허용, 중지, 종료 확인을 요청(POST)
- `GET /worker/v1/mock/changes`는 정해진 종류와 업무 번호, 실행 번호, 세대만 반환. `runId`를 보내면 중지를 확인. 변경이 없으면 204. `wait=1`은 최대 20초 동안 1초 간격으로 인증과 상태를 다시 확인. 대기 중 DB 연결을 반환하고 서버별로 배정과 중지를 한 건씩 분리
- `POST /worker/v1/mock/leases`는 업무와 실행 번호, 예상 세대와 데몬이 만든 식별자를 대조. `claim`으로 발급하고 `start`를 한 번 확인한 뒤 `renew`로 갱신. 같은 요청을 다시 보내도 실행 시간을 더 주지 않음
- `completed`와 `failed`는 유효한 실행에만 적용. 중지나 만료 뒤 같은 서버의 종료 증빙(`terminated`)은 받되 미확인(`unknown`)이면 재배정을 차단. 명령, 경로, 원본 출력과 업무 결과는 받지 않음
- [모의 실행 저장 규칙](../packages/db/migrations/048_mock_runs.sql)은 업무와 서버마다 미종료 실행을 하나로 제한. 상태와 사유를 별도 이력에 저장. 발급 시 프로젝트에 잠금을 걸고 [한도](06-AI-Orchestrator-설계서.md#341-모의-실행의-한도)를 확인

#### 4.2.15 프로젝트 삭제 요청과 본인 확인

- `impact`의 `members`, `documents`, `tasks`, `active`, `review`는 전체 건수. `unconfirmedRuns`는 기기에서 종료를 확인하지 않은 모의 실행 수. `ongoing`은 업무별 공개 번호, 제목과 상태. `repository.connected`와 별도로 공유를 확인하지 못한 저장소의 `name`은 null
- `/auth/login`에 `reauthProject`(프로젝트 UUID)와 `returnTo`(서비스 안의 복귀 경로)를 전달. 서버가 로그인 시도에 계정과 대상을 저장하고 Keycloak에 `prompt=login`, `max_age=0`을 요청
- 같은 계정의 서명된 ID 토큰에서 로그인 시작 이후의 `auth_time`을 확인해 새 세션에만 기록. `impact.reauthUntil`이 null이면 다시 로그인. 자동 갱신으로 기한이 늘어나지 않음
- 삭제 요청 시 이름 불일치는 `project.name_mismatch`, 본인 확인 누락과 만료는 `project.reauth_required`로 400 응답. 버전 불일치는 409, 권한이 없거나 되돌리기 기한이 끝나면 403
- [저장과 차단](../packages/db/migrations/054_project_deletion.sql)은 프로젝트를 잠그고 상태와 두 버전(`version`, `access_version`), 요청 이력을 함께 변경. `deletion_pending`은 행 보안과 `role_of`에서 차단하고 활성 프로젝트 집계에서 제외. [되돌리기](10-프로젝트와-업무-관리-기능-명세서.md#242-접근-차단과-되돌리기)는 720시간이 되기 전까지 요청자와 현재 소유자를 대조

### 4.3 호환성과 크기 제한

- 워커가 지원하는 주, 부 버전 목록과 기능을 보내면 서버가 공통 버전 중 가장 높은 버전을 선택. 서버 정책상 필수인 기능이 없으면 해당 배정을 거부
- 필드 제거나 의미 변경은 주 버전, 선택 기능 추가는 부 버전으로 올림. 협상한 형식만 전송하고 새 기능을 이전 워커에 강제로 보내지 않음
- 공통 버전이 없으면 업무 본문을 보내지 않고 호환 버전과 갱신 방법을 안내. 롤백 시에도 다시 협상
- 초기 상한은 디코딩한 UTF-8 기준 제어 JSON 256 KiB, 활동 기록 한 건 16 KiB, 별도 파일 한 개 50 MiB로 제안. 훅은 원문을 제외하고 목록은 페이지당 50건까지
- 큰 맥락은 선택 자료부터 분리. [필수 근거](03-LLM-Wiki-기능-명세서.md#53-업무-맥락의-조립)가 한도 안에 들어오지 않으면 누락을 표시하고 변경 보류

### 4.4 오류와 재시도

*표 7. 웹, 워커, MCP 공통 오류 처리*

| HTTP | 업무 오류 코드 | 호출자 행동 |
| --- | --- | --- |
| 400, 413 | invalid_request, too_large | 형식이나 크기를 조정. 같은 본문 반복 금지 |
| 401, 403 | unauthenticated, forbidden | 인증을 복구하거나 현재 접근을 중지. 비공개 대상 정보 제외 |
| 409 | version_conflict, operation_conflict | 최신 상태 대조. 다른 변경은 새 요청으로 제출 |
| 409 | context_version_changed, context_check_required | 근거 재조회와 맥락 검증 전 쓰기 금지 |
| 409 | stopped, lease_lost | 추가 실행 차단 후 중지 또는 복구 확인 |
| 422 | incompatible_version, evidence_missing | 호환 버전 또는 필수 자료 확보 |
| 429, 503 | rate_limited, unavailable | 서버가 지정한 시간 이후 분산 재시도. 기존 요청 번호 유지 |

## 5. 파일 저장과 전달

- [비공개 객체 저장소](04-개발-도구-조사서.md#29-첨부와-산출물-저장소)에 변경분, 첨부, 테스트 자료와 그림 출력물을 버전별로 저장. DB에는 내용 지문, 크기, 형식과 접근 대상을 기록
- 업로드는 붙일 수 있는 사람인지 먼저 확인하고, 통과한 뒤에 허용 형식, 실제 크기, 지문과 대상 버전을 검증해 저장소에 기록. DB에 기록할 때 권한을 다시 확인하고, 기록에 실패하면 저장소에 쓴 내용을 삭제
- 다운로드는 인증된 API가 매번 원문까지 권한을 확인한 뒤 스트리밍. 범위 요청과 재시도에도 동일하게 적용하고 장기 서명 URL과 공개 버킷은 사용하지 않음
- 제한 자료는 `Cache-Control: private, no-store` 적용. HTML, SVG는 첨부로 내려받고 형식 추측을 금지. 미리보기에는 내용의 앞머리로 형식을 검증한 PNG, JPEG, WebP만 사용
- 업무의 화면 그림은 요청이 말한 형식과 실제 내용이 같을 때만 수락. 서버가 만든 열쇠로 비공개 폴더에 저장하고, 내려 줄 때마다 구성원인지 확인한 뒤 `sandbox` 보안 정책과 함께 전달
- 업무를 지우거나 그림을 떼면 DB의 변경이 확정된 뒤 저장소의 내용도 삭제. 지우지 못한 내용은 저장소의 열쇠와 함께 경고로 기록
- 복원과 파기는 [백업과 보존 기준](05-버전-관리와-복구-계획.md#4-백업과-보존)에 따라 DB가 참조하는 객체와 실제 파일을 대조

## 6. 검증 기준

- `uv run scripts/check_contracts.py`로 공유 스키마와 연결 예시를 검사. Python 3과 `jsonschema[format]` 4.x가 설치된 환경에서는 `python3 scripts/check_contracts.py`도 사용 가능
- `npm test`로 스키마에서 생성한 TypeScript 검증기(`packages/contracts`)를 같은 예시와 변형 목록으로 검사하고 Python 판정과 대조
- 스키마를 고치면 `npm run generate`로 타입과 동작 목록을 다시 만들어 함께 커밋. CI는 보관한 생성물이 스키마와 다르면 실패
- 아래 권한, 동시성과 복구 조건은 서버 구현 후 실제 저장 결과와 함께 검증

*표 8. 구현 단계의 필수 실패 시험*

| 상황 | 통과 기준 |
| --- | --- |
| 프로젝트 삭제 요청 후 이전 쓰기 요청을 재전송하고 GitHub 정기 조회를 실행 | 이전 결과 본문이 보이지 않고 새 외부 조회와 뒤늦은 결과 저장이 차단됨 |
| 삭제 요청과 소유권 이전 수락을 동시에 전송 | 한쪽만 성공하고 이전 소유자와 후임이 동시에 권한을 가질 수 없음 |
| 같은 DB 연결을 다른 사용자에게 반환하거나 다른 프로젝트의 문단 키를 참조 | 이전 자료 조회와 교차 연결이 모두 거부됨 |
| 두 워커가 동시에 같은 단계의 권한을 요청 | 한 시도만 성공하고 이전 세대의 갱신은 실패 |
| 원문 권한 회수 직후 이전 미리보기 주소와 부분 요청 사용 | 색인 정리 전부터 응답 본문과 대체 텍스트가 노출되지 않음 |
| 같은 요청 번호로 같은 내용과 다른 내용을 각각 전송 | 기존 결과 한 건 유지, 다른 내용은 충돌 |
| 세션 쿠키만으로 워커 주소를 요청하거나 AI 팀원 토큰으로 `/api/v1`을 요청 | 둘 다 401. 끝났거나 회수한 토큰도 같은 응답 |
| AI 팀원의 브라우저 세션으로 쓰기를 요청 | 400과 `session.read_only`. 저장된 값이 그대로이고 읽기는 계속 가능 |
| 쓴 등록 코드를 다른 토큰 지문으로 다시 사용하거나 같은 코드로 두 건을 동시에 전송 | 한 건만 성공하고 나머지는 401. 서버와 토큰이 늘지 않음. 같은 지문의 재전송은 같은 서버를 반환 |
| 남이 책임지는 AI에 등록 코드를 만들거나, 코드를 만든 뒤 책임지는 사람을 변경 | 만들기는 없는 AI와 같은 403. 바뀐 뒤의 코드는 401 |
| 서버 하나를 끊은 뒤 그 서버와 다른 서버의 토큰으로 요청 | 끊은 서버는 401, 다른 서버는 200. 쓰지 않은 다음 토큰도 401 |
| 교체 발급의 응답을 잃은 뒤 옛 토큰으로 같은 요청과 새 요청을 각각 전송 | 같은 요청은 같은 결과이고 토큰이 늘지 않음. 새 요청은 앞의 쓰지 않은 다음 토큰을 회수하고 옛 토큰은 계속 200 |
| 한 서버에서 교체 두 건을 동시에 전송한 뒤 다음 토큰을 처음 사용 | 쓰지 않은 다음 토큰은 하나만 남고, 그 토큰을 쓴 순간 옛 토큰은 401 |
| 서버를 끊거나 다음 토큰으로 넘어간 뒤 옛 토큰으로 교체 요청 | 401. 끝난 토큰의 지문을 DB 함수에 직접 넘겨도 거절 |
| AI 팀원이 워커 주소로 바꾼 업무의 상세를 구성원과 AI가 각각 조회 | 이력의 그 항목에 서버 이름만 있고 호스트와 서버 번호는 없음. 사람이 바꾼 항목은 null |
| 책임지는 사람이 결정 요청에 두 번 답하거나, 읽은 뒤 설명이 붙은 요청에 예전 버전으로 답함 | 두 번째는 400과 `decision.closed`, 예전 버전은 409. 처음 답변이 그대로 |
| 현재 답변자가 미룬 뒤 이전 버전으로 답변하거나 다른 구성원이 미루기를 요청 | 이전 버전은 409, 다른 구성원은 403. 미룬 표시와 답변 대기 상태 유지 |
| 작업이 멈춘 결정 요청이 있는 업무를 AI나 팀장이 리뷰로 넘김 | 400과 `task.decision_pending`. 답변 뒤에는 넘어감 |
| 요청한 뒤 원문이 바뀐 문서 변경 요청을 승인 | 400과 `document.request_stale`. 문서의 버전과 내용이 그대로이고 요청은 열려 있음 |
| 합계 한도 근처에서 작업 규칙 두 건을 동시에 등록 | 한 건만 저장되고 다른 건은 400과 `document.rules_too_long` |
| 팀원인 책임자가 결정 요청에 답하며 결정 기록 등록을 함께 전송 | 403. 답변도 저장되지 않고 요청이 그대로 열려 있음 |
| 021 적용 전에 발급한 토큰으로 021 적용 뒤에 요청 | 같은 토큰이 `dev-host` 서버로 그대로 인증 |
| 구형 워커에 필수 기능이 없거나 입력이 상한을 초과 | 실행 전에 거부하고 이유와 조치 표시 |
| 업로드 완료 직전 문서가 수정되거나 저장소 장애 발생 | 기존 본문, 그림과 권한을 유지하고 미완성 묶음을 공개하지 않음 |
| 종료가 미확인인 동안 진행 기록 일부가 유실되고 이후 하위 작업 종료 확인 | 두 보고를 독립 접수. 첫 보고로는 재배정하지 않고 후속 증빙과 외부 결과를 대조 |
| 다른 세션, 산출물 또는 압축 전의 검증 참조로 검수 제출 | 기존 검증으로 접수하지 않고 권한이 있는 사용자에게 재점검 안내 |
| 같은 검증 참조를 두 요청이 동시에 사용한 뒤 성공 응답 유실 | 한 요청만 저장. 성공한 요청 번호의 동일한 재전송에만 기존 접수 결과 반환 |
