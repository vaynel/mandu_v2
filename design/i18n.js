/* Mandu 시안 — 한국어·영어 전환.
   화면은 한국어로 만들고, 영어를 고르면 메뉴·버튼·상태 같은 화면 문구를 사전으로 바꿔 보여 준다.
   사람이 쓴 것(업무 제목, 문서 본문, 사람과 AI 팀원 이름)은 번역하지 않는다. */
(() => {
  'use strict';

  const EXACT = {
    // 틀과 메뉴
    '프로젝트': 'Projects', '대시보드': 'Dashboard', '업무': 'Tasks', '팀': 'Team', '설정': 'Settings',
    '내 결정함': 'My decisions', '결정함': 'Decisions', '알림': 'Notifications', '내 알림': 'My notifications',
    '업무, 문서, 단계 검색': 'Search tasks, docs, steps', '본문으로 건너뛰기': 'Skip to content', '프로젝트 메뉴': 'Project menu',
    '모든 프로젝트와 초대': 'All projects and invitations', '주문 서비스의 개발 서버': 'Dev servers for 주문 서비스',
    '연결됨': 'Connected', '시안 처음 상태로': 'Reset mockup', '위치': 'Location', '읽지 않음 4': '4 unread',
    'Mandu 업무 화면으로 이동': 'Go to Mandu tasks', '알림, 읽지 않은 알림 4건': 'Notifications, 4 unread',
    '응답 없음 4분': 'No response 4m', '언어': 'Language',

    // 업무 공통
    '할 일': 'To do', '진행 중': 'In progress', '리뷰 중': 'In review', '완료': 'Done',
    '목록': 'List', '칸반': 'Board', '달력': 'Calendar', '보기 전환': 'Switch view', '업무 등록': 'New task',
    '담당자': 'Assignee', '담당': 'Assignee', '우선순위': 'Priority', '마감': 'Due', '전체': 'All',
    '사람 확인 대기': 'Waiting on people', '보기를 바꿔도 필터는 유지됩니다': 'Filters stay when you switch views',
    '긴급': 'Urgent', '높음': 'High', '보통': 'Medium', '낮음': 'Low', '미배정': 'Unassigned',
    '마감 미정': 'No due date', '오늘 마감': 'Due today', '오늘': 'Today', '내일': 'tomorrow', '코드 리뷰 필수': 'Code review required',
    '시작 전': 'Not started', '작업 중': 'Working', '대기 중': 'Idle', '대기': 'Waiting', '중단됨': 'Stopped', '멈춤': 'Stopped',
    '내 답변 대기': 'Waiting for my answer', '내 문서 리뷰 대기': 'Waiting for my doc review', '내 확인 대기': 'Waiting for me',
    '내 리뷰 대기': 'Waiting for my review', 'AI 코드 리뷰 진행 중': 'AI code review running', '서버 연결 끊김': 'Server disconnected',
    '담당자 미정': 'no assignee', '요건 정리 필요': 'needs requirements', '요건 확정 필요': 'needs sign-off', '상태 바꾸기': 'Change status',
    '단계': 'Step', '진행 상황': 'Progress', '제목': 'Title',
    '이전 달': 'Previous month', '다음 달': 'Next month', '1월 이후': 'After January', '마감일이 지남': 'Past due',
    '사람의 답변이나 리뷰를 기다림': 'Waiting for a person to answer or review', '진행 중이거나 시작 전': 'In progress or not started',
    '마감일 기준, 프로젝트 시간대 Asia/Seoul': 'By due date, project time zone Asia/Seoul',
    '월': 'Mon', '화': 'Tue', '수': 'Wed', '목': 'Thu', '금': 'Fri', '토': 'Sat', '일': 'Sun',

    // 단계 이름(기본 흐름)
    '요건 확정': 'Requirements', '기획': 'Planning', '개발': 'Development', '코드 리뷰': 'Code review', '문서화': 'Docs',
    '문서 리뷰': 'Doc review', '최종 승인': 'Final approval', '정책 확인': 'Policy check', '사전 조사': 'Groundwork',
    '요건 정리': 'Requirements', '작성': 'Draft', '리뷰': 'Review', '공유': 'Share', '초안': 'Draft', '문구 확정': 'Final copy', '조사': 'Research', '정리': 'Summary',
    '통과': 'pass', '승인': 'approve', '수정 요청': 'changes requested', '반려': 'reject', '다음': 'next',
    '예정:': 'Upcoming:', '현재:': 'Now:', '완료:': 'Done:', '(판단 단계)': '(decision step)', '(사람)': '(person)',

    // 업무 상세
    '업무 흐름': 'Workflow', '작업': 'Work', '판단(리뷰, 승인)': 'Decision (review, approval)', '시작 전, 수정 요청·반려 시 돌아가는 단계': 'Not started, where it returns on rejection',
    '업무 흐름 그림, 좁은 화면에서는 가로로 넘겨 봅니다': 'Workflow diagram, scroll sideways on narrow screens', '업무 흐름 그림': 'Workflow diagram',
    '작업 단계': 'Work step', '판단 단계': 'Decision step', '끝': 'End', '상태': 'Status', '요청': 'Requested by',
    '이 단계에서 하는 일': 'What this step does', '결과에 따라': 'Depending on the result', '근거': 'Evidence',
    '답변하러 가기': 'Go answer', '변경안 리뷰하러 가기': 'Go review the change', '작업 중지': 'Stop work', '흐름 편집': 'Edit workflow', '완료 처리': 'Mark done',
    '목표': 'Goal', '완료 조건': 'Done criteria', '작업 정보': 'Details', '활동': 'Activity', '편집': 'Edit', '닫기': 'Close', '저장': 'Save', '+ 추가': '+ Add', '조건 추가': 'Add criterion',
    '리뷰어': 'Reviewer', '실행 방식': 'Run mode', 'AI 자동 실행': 'AI automatic', '직접 연결 (SSH·IDE)': 'Direct session (SSH, IDE)',
    '서버': 'Server', '브랜치': 'Branch', '컨텍스트': 'Context', '세션 인계': 'Session handoff', '필수': 'Required', '실측': 'measured',
    '코드 리뷰, 문서화': 'Code review, docs', '없음 (일반 업무)': 'None (simple task)', '없음': 'None',
    '일반 업무는 진행 중에서 바로 완료할 수 있습니다': 'Simple tasks can be marked done straight from In progress',
    '메모와 기록': 'Notes', '메모': 'Note', '틀린 점, 수정 요청': 'Mistake, fix request', '하지 않을 것': 'Do not do', '기록 남기기': 'Add note', '기록 종류': 'Note type',
    '메모 또는 틀린 점 입력': 'Enter a note or a mistake', '틀린 내용, 수정할 점, 피해야 할 접근이나 메모를 적어 주세요…': 'Write a mistake, a fix, an approach to avoid, or a note…',
    '리뷰 결과 남기기': 'Leave a review', '수정 요청 (반려)': 'Request changes', '리뷰 통과': 'Pass review', '리뷰 의견': 'Review comment',
    '중지 확정': 'Confirm stop', '취소': 'Cancel', '자동 실행 작업 중지': 'Stop automatic work', '직접 연결 세션 중지': 'Stop direct session',
    '확인 후 시작': 'starts after sign-off', '답변할 사람': 'Who answers', '요청일': 'Requested', '기한': 'Due',
    '내 확인을 기다리고 있습니다. 답변하기 전에는 다음 단계가 시작되지 않고, 기한이 지나도 자동으로 승인되지 않습니다.': 'This is waiting for you. The next step will not start until you answer, and nothing is approved automatically when the due date passes.',
    '목표와 완료 조건을 사람이 확정합니다.': 'A person signs off on the goal and the done criteria.',
    '별도 브랜치에서 코드를 고치고 테스트를 돌립니다.': 'Changes code on a separate branch and runs the tests.',
    '변경안과 근거를 확인하고 게시를 승인합니다.': 'Checks the change and its evidence, then approves publishing.',

    // 내 결정함
    '전체 프로젝트': 'All projects', '확인 대기': 'Waiting', '보류': 'On hold', '확정됨': 'Answered', '요청 목록': 'Requests',
    '범위·일정 변경': 'Scope or schedule change', '한도 추가': 'Limit increase',
    '멈춰 있는 것': 'What is stopped', '선택지 비교': 'Compare options', 'AI 추천과 이유': 'AI recommendation', '답변': 'Answer', 'AI 추천': 'AI pick',
    '비교 항목': 'Compared on', '영향받는 사람': 'People affected', '일정': 'Schedule', '작업량': 'Effort', '위험': 'Risk', '되돌리기': 'Undo', '참고': 'Note',
    '답변 방식': 'Answer mode', '직접 답변 작성': 'Write my own answer', '적용 범위': 'Applies to', '사유 또는 조건': 'Reason or condition',
    '이 업무에만 적용': 'This task only', '앞으로의 규칙으로 Wiki에 기록': 'Record in Wiki as a rule', '이번 한 번만': 'This time only',
    '이 업무의 한도로 계속 적용': 'Keep as this task\'s limit', '이 버전에만 적용': 'This version only',
    '답변 확정': 'Confirm answer', '수정된 답변 확정': 'Confirm revised answer', '추가 조사 요청': 'Ask for more research', '답변 수정': 'Revise answer',
    '이전 결정 기록': 'Earlier answers', '변경 내용 보기': 'See the change',
    '알림을 확인하거나 기한이 지나도 승인으로 처리하지 않습니다': 'Reading a notification or passing the due date never counts as approval',
    '참여 중인 프로젝트의 답변·리뷰·승인 요청을 한곳에서 처리합니다': 'Answers, reviews and approvals from all your projects in one place',
    '선택. 추가 조사를 요청할 때는 틀린 전제나 확인할 내용을 적습니다': 'Optional. When asking for more research, say what is wrong or what to check',

    // 팀
    '팀원': 'Member', '팀원 구분': 'Member type', '팀원 목록': 'Members', '사람': 'People', '지금 하는 일': 'Doing now', '작업 환경': 'Environment', '맡은 업무': 'Tasks',
    'AI 팀원 설정': 'AI teammate settings', '팀원 초대': 'Invite', '나': 'me', '소유자': 'Owner', '팀장': 'Team lead', '구성원': 'Member', ,
    '웹': 'Web', '개발 서버': 'Dev servers', '기본': 'Default', '연결 끊김': 'Disconnected', '리뷰 대기': 'Awaiting review', '배정된 단계 없음': 'No step assigned',
    '오늘 AI 사용량': 'AI usage today', '업무에 걸린 시간': 'Time on tasks', '토큰': 'Tokens', '재시도': 'Retries',
    '비용은 각자 연결한 계정의 제공사 내역에서 확인합니다': 'Check cost in the provider account each person connected',

    // 대시보드
    '기간': 'Period', '프로젝트 설정': 'Project settings', '막힌 업무': 'Stuck tasks', '지연': 'Late', '이번 주 완료': 'Done this week',
    '시간이 어디에 쓰였나': 'Where the time went', '하루 기준, 최근 14일': 'Per day, last 14 days', 'AI 작업': 'AI work', '사람 작업': 'People work',
    '단계별 평균 소요': 'Average time per step', '단위: 일': 'days', '작업과 AI 리뷰': 'Work and AI review', '사람 확인': 'People sign-off',
    '표로 보기': 'View as table', '날짜': 'Date', '합계': 'Total', '시간': 'hours', '주의할 업무': 'Needs attention', '막힘, 지연, 마감 임박': 'Stuck, late, due soon',
    '팀원별 진행 중 업무': 'Open tasks per member', '지난주보다 1건 적음': '1 fewer than last week', '지난주보다 1건 많음': '1 more than last week',
    '7일': '7 days', '14일': '14 days', '30일': '30 days',

    // Wiki와 검색
    'Wiki 홈': 'Wiki home', '모든 문서': 'All docs', '문서 검색': 'Search docs', '새 문서': 'New doc', 'Wiki 문서 트리': 'Wiki tree',
    '이력': 'History', '이 문서에서': 'On this page', '관련 업무': 'Related tasks', '같은 폴더': 'Same folder', '결론': 'Conclusion', '결정 이유': 'Why',
    '현재 상태': 'Current state', '문의가 왔을 때': 'When someone asks', '적용 순서': 'How it applies', '변경안 보기': 'See change', '폴더': 'Folder', '수정일': 'Updated', '버전': 'Version', '연결된 업무': 'Linked tasks',
    '리뷰 대기 중인 변경안 있음': 'Has a change awaiting review', '변경안 리뷰 대기': 'Change awaiting review', '프로젝트 개요도': 'Project map', '고객이 거치는 순서': 'In the order customers go through',
    '최근 바뀐 문서': 'Recently changed', '문서 점검': 'Doc check', '끊어진 링크 없음': 'No broken links', '이 문서에서 만든 업무': 'Tasks made from this doc',
    '이 문서를 인용한 문서': 'Docs that cite this', '이 문단으로 업무 만들기': 'Make a task from this paragraph',
    '현재 v3': 'Current v3', '변경안 v4': 'Change v4', '비교할 버전': 'Version to compare', '삭제': 'Delete', '추가': 'Add', '문서 리뷰 대기': 'Awaiting doc review', '삭제:': 'Removed:', '추가:': 'Added:',
    '선택한 문장의 근거': 'Evidence for the selected sentence', '게시 전 체크': 'Before publishing', '코드 리뷰 통과': 'Code review passed',
    '승인하고 v4 게시': 'Approve and publish v4', '문장 직접 고치기': 'Edit sentences', '편집 닫기': 'Close editing', '배포 기록 없음': 'No deploy record',
    '검색어': 'Search term', '그림': 'Diagram', '주문 서비스 안에서, 내가 볼 수 있는 자료만 찾습니다': 'Searches only what you can see inside 주문 서비스',
    '일치하는 결과가 없습니다. 검색어나 필터를 바꿔 보세요.': 'No results. Try another term or filter.',

    // 설정
    '일반': 'General', '역할': 'Roles', 'AI 팀원': 'AI teammates', 'AI 계정': 'AI accounts', '설정 화면': 'Settings pages',
    '이름': 'Name', '표시 언어': 'Display language', '기준 시간대': 'Time zone', '목표일': 'Target date', '저장소': 'Repository', '기준 브랜치': 'Base branch',
    '기본 흐름': 'Default workflows', '코드가 바뀌는 업무': 'Tasks that change code', '일반 업무': 'Simple tasks', '변경 사항 저장': 'Save changes',
    '보관': 'Archive', '프로젝트 보관': 'Archive project', '보관하기': 'Archive', '프로젝트 삭제': 'Delete project', '삭제 요청': 'Request deletion', '프로젝트마다 하나': 'One per project',
    '메뉴와 버튼의 언어입니다. 사람이 쓴 업무 제목과 문서 내용은 번역하지 않습니다': 'Language for menus and buttons. Task titles and document text written by people are not translated',
    '마감일과 지연은 이 시간대의 날짜로 계산합니다': 'Due dates and lateness use dates in this time zone',
    '맡은 확인': 'Sign-off duties', '참여일': 'Joined', '관리': 'Manage', '보낸 초대': 'Sent invitations', '제외': 'Remove', '정책 답변': 'Policy answers',
    '한 번만 쓸 수 있고 기한이 지나면 만료됩니다': 'Single use, expires after the deadline',
    '역할별로 할 수 있는 일': 'What each role can do', '할 수 있는 일': 'Action', '업무와 문서 보기': 'View tasks and docs', '맡은 범위': 'own scope', '불가': 'no', '지정 시': 'if assigned', '요청만': 'request only', '팀원만': 'members only', '가능': 'yes',
    '업무 만들기, 고치기, AI에 맡기기': 'Create, edit and delegate tasks', '답변, 리뷰, 문서 게시 승인': 'Answer, review, approve publishing', '구성원 초대와 역할 변경': 'Invite members, change roles', '저장소, 서버, AI 한도 변경': 'Change repo, servers, AI limits',
    'AI 팀원 목록': 'AI teammates', 'AI 팀원 추가': 'Add AI teammate', '하는 일': 'Job', '실행 도구': 'Tool', '맡는 단계': 'Steps it takes', '할 수 있는 것': 'Permissions', '권한': 'Access',
    '사람에게 묻는 경우': 'When it asks a person', '한도': 'Limits', '업무당 시간': 'Time per task', '업무당 토큰': 'Tokens per task', '결과를 넘길 곳': 'Hands off to',
    '새 버전으로 저장': 'Save as new version', '이전 버전과 비교': 'Compare with previous', '이 팀원 끄기': 'Turn off this teammate', '별도 브랜치에서만': 'separate branch only', 'PR 올리기': 'Open PRs',
    '설치된 도구': 'Installed tools', '실행 중': 'Running', '새 작업': 'New work', '받기': 'Accept', '서버 연결': 'Connect server', '기본 서버': 'Default server', '종료 여부 미확인': 'not confirmed stopped', '4초 전 응답': 'responded 4s ago',
    '내 AI 계정': 'My AI accounts', '사용 방식': 'How to pay', '기존 로그인 사용': 'Use existing login', '내 API 키 사용': 'Use my API key', '도구별 상태': 'Per tool', '로그인됨': 'Signed in', '로그인 필요': 'Sign-in needed',
    '내 계정으로 허용': 'Allowed on my account', '하루 한도': 'Daily limit', '내 계정은 나만 연결하고 끊을 수 있습니다': 'Only you can connect or disconnect your account',

    // 흐름 편집, 업무 등록
    '단계 설정': 'Step settings', '단계 이름': 'Step name', '모양': 'Shape', '판단': 'Decision', '결과와 다음 단계': 'Results and next steps', '결과 이름': 'Result name', '다음 단계': 'Next step',
    '결과 추가': 'Add result', '이 단계 삭제': 'Delete this step', '편집 도구': 'Editing tools', '연결': 'Connect', '자동 정렬': 'Auto layout', '흐름 그림': 'Workflow diagram',
    '변경안으로 올리기': 'Submit as a change', 'AI에게 다시 맡기기': 'Hand back to AI', '초안 다시 받기': 'Get a new draft', '초안에서 시작': 'started from a draft',
    '시작일': 'Start date', '마감일': 'Due date', '흐름': 'Workflow', '등록': 'Create', '근거 문서': 'Source docs', '칸반에 이렇게 보입니다': 'How it looks on the board',
    '등록한 뒤에도 고칠 수 있습니다': 'You can change it after creating', '제목만 있어도 등록됩니다. 나머지는 시작하기 전에 채우면 됩니다': 'A title is enough. Fill in the rest before work starts',
    'AI에게 초안 맡기기': 'Let AI draft it', 'Wiki에서 고르기': 'Pick from Wiki', '조건 추가…': 'Add a criterion…',

    // 로그인, 프로젝트
    '조직 계정으로 로그인': 'Sign in with your organization account', '참여 중': 'Joined', '받은 초대': 'Invitations', '새 프로젝트': 'New project', '수락': 'Accept', '거절': 'Decline',
    '업무마다 흐름이 보이고, 사람이 정할 일만 따로 모입니다': 'Every task shows its workflow, and what people must decide is gathered in one place',
    '로그인은 조직의 계정 서비스에서 진행합니다. Mandu는 비밀번호를 받지 않습니다': 'Sign-in happens at your organization\'s account service. Mandu never takes a password',
  };

  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DOW = { 일: 'Sun', 월: 'Mon', 화: 'Tue', 수: 'Wed', 목: 'Thu', 금: 'Fri', 토: 'Sat' };
  const day = (m, d) => `${MON[m - 1]} ${d}`;

  // 숫자나 이름이 끼어 있는 문구. 문자열 전체가 맞을 때만 바꾼다. t는 안쪽 조각을 다시 번역한다
  const RULES = [
    [/^(\d+)월 (\d+)일$/, (m, a, b) => day(a, b)],
    [/^(\d+)월 (\d+)일 (게시|완료|마감)$/, (m, a, b, w) => `${{ 게시: 'published', 완료: 'done', 마감: 'due' }[w]} ${day(a, b)}`],
    [/^기한 (\d+)월 (\d+)일$/, (m, a, b) => `Due ${day(a, b)}`],
    [/^(\d+)년 (\d+)월$/, (m, y, a) => `${MON[a - 1]} ${y}`],
    [/^(\d+)\/(\d+) \((.)\)$/, (m, a, b, w) => `${a}/${b} (${DOW[w]})`],
    [/^오늘 (\d+:\d+)$/, 'Today $1'], [/^오늘 (\d+)시 (\d+)분 (요청|시작)$/, 'Today $1:$2'],
    [/^(\d+)건$/, '$1'], [/^(\d+)개$/, '$1'], [/^(\d+)명$/, '$1'],
    [/^(\d+)일째$/, '$1d'], [/^(\d+)시간째$/, '$1h'], [/^(\d+)분째$/, '$1m'],
    [/^(\d+)분 전$/, '$1m ago'], [/^(\d+)시간 전$/, '$1h ago'], [/^(\d+)일 전$/, '$1d ago'], [/^(\d+)분 전 업데이트$/, 'updated $1m ago'],
    [/^(\d+)일 남음$/, '$1 days left'], [/^(\d+)일 초과$/, '$1 day over'], [/^(\d+)일 지연$/, '$1d late'], [/^보류 중$/, 'on hold'],
    [/^대기 (.+)$/, (m, a, t) => `waiting ${t(a)}`], [/^진행 중 (\d+)분$/, 'running $1m'], [/^연결 끊김 (.+)$/, (m, a, t) => `disconnected ${t(a)}`],
    [/^([^,:]+) 작업 중$/, '$1 working'], [/^([^,:]+) 답변 대기$/, 'Waiting for $1 to answer'], [/^([^,:]+) 문서 리뷰 대기$/, 'Waiting for $1 to review the doc'],
    [/^([^,:]+) 리뷰 대기$/, 'Waiting for $1 to review'], [/^([^,:]+) 완료$/, 'Done by $1'], [/^([^,:]+) 승인$/, 'Approved by $1'],
    [/^(.+)의 확인을 기다리고 있습니다\.$/, 'Waiting for $1.'],
    [/^(.+)\(으\)로 돌아감$/, (m, a, t) => `back to ${t(a)}`], [/^(.+)\(으\)로 진행$/, (m, a, t) => `on to ${t(a)}`],
    [/^멈춘 단계: (.+)$/, (m, a, t) => `Stopped at: ${t(a)}`], [/^내 확인 (\d+)건$/, '$1 waiting for me'], [/^확인 대기 (\d+)건$/, '$1 waiting'], [/^리뷰 요청 (\d+)건$/, '$1 review request'],
    [/^설정 v(\d+)$/, 'Config v$1'], [/^컨텍스트 (\d+)%( 추정)?$/, (m, a, e) => `Context ${a}%${e ? ' est.' : ''}`], [/^(\d+)% 사용$/, '$1% used'], [/^컨텍스트 (\d+)% 사용$/, 'Context $1% used'], [/^컨텍스트 확인 불가$/, 'Context unknown'],
    [/^(\d+)건, 다음 AI 세션에도 전달됩니다$/, '$1, passed on to the next AI session'],
    [/^선택한 안으로 답변: (.+)$/, 'Answer with: $1'], [/^답변 확정됨 \(v(\d+)\): (.+)$/, 'Answered (v$1): $2'],
    [/^(.+) 단계가 (.+) 대기 중입니다$/, (m, a, b, t) => `${t(a)} has been waiting ${t(b)}`],
    [/^(.+) 단계입니다\. 담당자가 직접 진행합니다\.$/, (m, a, t) => `${t(a)} step. The assignee does it directly.`],
    [/^(.+) \| Mandu 시안$/, (m, a, t) => `${t(a)} | Mandu mockup`],
    [/^(.+)[은는] 이번 시안에 포함되지 않았습니다$/, (m, a, t) => `${t(a)}: not part of this mockup`],
    [/^(.+)[은는] 이번 시안에서 동작하지 않습니다$/, (m, a, t) => `${t(a)}: not working in this mockup`],
    [/^이번 시안에는 (.+)만 담겨 있습니다$/, 'This mockup only includes $1'],
    [/^(.+) 화면은 이번 시안에 포함되지 않았습니다$/, (m, a, t) => `${t(a)}: not part of this mockup`],
  ];

  const HAN = /[가-힣]/;
  const one = s => {
    if (Object.prototype.hasOwnProperty.call(EXACT, s)) return EXACT[s];
    for (const [re, to] of RULES) {
      if (!re.test(s)) continue;
      return typeof to === 'string' ? s.replace(re, to) : s.replace(re, (...m) => to(...m.slice(0, -2), piece));
    }
    return undefined;
  };
  // 쉼표나 쌍점으로 이어진 문구는 조각마다 번역한다. 사전에 없는 조각(사람이 쓴 내용)은 그대로 둔다
  const piece = s => {
    const direct = one(s);
    if (direct !== undefined) return direct;
    for (const sep of [', ', ': ', ' / ']) {
      if (!s.includes(sep)) continue;
      const parts = s.split(sep);
      const out = parts.map(p => { const v = one(p.trim()); return v === undefined ? p : v; });
      if (out.some((v, i) => v !== parts[i])) return out.join(sep);
    }
    return s;
  };
  const tr = raw => {
    if (!raw || !HAN.test(raw)) return raw;
    const core = raw.trim().replace(/\s+/g, ' ');
    const out = piece(core);
    return out === core ? raw : raw.replace(raw.trim(), out);
  };

  let lang = 'ko';
  try { lang = localStorage.getItem('mandu-lang') || 'ko'; } catch (e) { /* 저장소를 못 쓰면 한국어 */ }
  const setLang = v => {
    try { localStorage.setItem('mandu-lang', v); } catch (e) { /* 저장소 없음 */ }
    location.reload();
  };

  const ATTRS = ['title', 'aria-label', 'placeholder', 'data-toast'];
  const translate = root => {
    if (root.nodeType === 3) { const v = tr(root.nodeValue); if (v !== root.nodeValue) root.nodeValue = v; return; }
    if (root.nodeType !== 1 || root.closest('script, style, [translate="no"]')) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    texts.forEach(n => {
      const el = n.parentElement;
      if (el.closest('script, style, [translate="no"]')) return;
      // 같은 말이 자리에 따라 다르게 번역되는 경우
      const v = el.closest('.subnav') && n.nodeValue.trim() === '구성원' ? 'Members' : tr(n.nodeValue);
      if (v !== n.nodeValue) n.nodeValue = v;
    });
    [root, ...root.querySelectorAll('[title], [aria-label], [placeholder], [data-toast], [data-tip]')].forEach(el => {
      ATTRS.forEach(a => { const v = el.getAttribute && el.getAttribute(a); if (v) { const o = tr(v); if (o !== v) el.setAttribute(a, o); } });
      const tip = el.getAttribute && el.getAttribute('data-tip');
      if (tip) { const o = tip.split('|').map(tr).join('|'); if (o !== tip) el.setAttribute('data-tip', o); }
    });
  };

  const syncControls = () => {
    document.querySelectorAll('[data-lang]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));
    document.querySelectorAll('select[name="lang"]').forEach(s => { s.value = lang === 'en' ? 'English' : '한국어'; });
  };

  document.addEventListener('click', e => {
    const b = e.target.closest('[data-lang]');
    if (b && b.dataset.lang !== lang) setLang(b.dataset.lang);
  });
  document.addEventListener('change', e => {
    if (e.target.name === 'lang') setLang(e.target.value === 'English' ? 'en' : 'ko');
  });

  syncControls();
  if (lang !== 'en') {
    new MutationObserver(syncControls).observe(document.body, { childList: true, subtree: true });
    return;
  }

  document.documentElement.lang = 'en';
  document.title = tr(document.title);
  translate(document.body);
  new MutationObserver(list => {
    list.forEach(m => {
      if (m.type === 'characterData') translate(m.target);
      m.addedNodes.forEach(translate);
    });
    syncControls();
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
})();
