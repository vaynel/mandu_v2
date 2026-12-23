/* Mandu 시안 — 화면 내용과 동작. 데이터는 모두 예시이며 서버와 통신하지 않는다.
   화면별 HTML은 node design/build.mjs 가 이 파일의 뷰 함수로 미리 만든다. */
(() => {
  'use strict';

  const TODAY = '2026-12-22';
  const ME = 'yuna';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const ic = (n, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${window.ICONS[n] || ''}</svg>`;
  const dia = '<i class="dia" aria-hidden="true"></i>';
  const dot = '<span class="dot" aria-hidden="true"></span>';

  const dayFmt = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric' });
  const date = iso => dayFmt.format(new Date(iso + 'T00:00:00'));
  const daysLate = iso => Math.round((new Date(TODAY) - new Date(iso)) / 864e5);

  /* ---------- 예시 데이터 ---------- */

  const PEOPLE = {
    yuna: { name: '서윤아', glyph: '윤', role: '소유자' },
    dohyun: { name: '박도현', glyph: '도', role: '팀장' },
    haram: { name: '이하람', glyph: '하', role: '팀원' },
  };
  const PERSONAS = {
    plan: { name: '기획 담당', glyph: '기', tool: 'Claude Code' },
    dev: { name: '개발 담당', glyph: '개', tool: 'Codex' },
    review: { name: '리뷰 담당', glyph: '리', tool: 'Claude Code' },
    docs: { name: '문서 담당', glyph: '문', tool: 'Antigravity' },
    qa: { name: 'QA 담당', glyph: 'Q', tool: 'Codex' },
  };
  const nameOf = id => id ? (PERSONAS[id] || PEOPLE[id]).name : '미배정';

  const who = id => {
    if (!id) return `<span class="who"><span class="av av--none" aria-hidden="true"></span><span>미배정</span></span>`;
    const ai = PERSONAS[id];
    const p = ai || PEOPLE[id];
    return `<span class="who"><span class="av ${ai ? 'av--ai' : ''}" data-w="${id}" aria-hidden="true">${p.glyph}</span><span>${p.name}</span></span>`;
  };

  const COLS = [
    { id: 'todo', name: '할 일' },
    { id: 'doing', name: '진행 중' },
    { id: 'review', name: '리뷰 중' },
    { id: 'done', name: '완료' },
  ];

  /* 업무 흐름(플로차트) 틀. 업무마다 하나씩 갖고, 칸반 카드의 단계 줄도 여기서 뽑는다.
     노드: id, 이름, 모양(step 작업 | gate 판단 | end 끝), 담당 역할, 하는 일, 열, 행(1이면 병렬 가지) */
  const n = (id, label, shape, role, desc, col, row = 0) => ({ id, label, shape, role, desc, col, row });

  const DEV_DESC = {
    req: '목표와 완료 조건을 사람이 확정합니다.',
    plan: '작업 단계와 순서를 정리하고, 사람이 정해야 할 것을 골라냅니다.',
    dev: '별도 브랜치에서 코드를 고치고 테스트를 돌립니다.',
    review: '개발에 참여하지 않은 리뷰어가 완료 조건을 하나씩 확인합니다.',
    doc: '리뷰를 통과한 내용으로 Wiki 변경안(본문과 그림)을 만듭니다.',
    docreview: '변경안과 근거를 확인하고 게시를 승인합니다.',
    approve: '리뷰 결과와 문서 반영을 확인하고 업무를 닫습니다. 머지와 배포는 따로 진행합니다.',
  };

  const FLOW_DEV = {
    nodes: [
      n('req', '요건 확정', 'step', 'owner', DEV_DESC.req, 0),
      n('plan', '기획', 'step', 'plan', DEV_DESC.plan, 1),
      n('dev', '개발', 'step', 'worker', DEV_DESC.dev, 2),
      n('review', '코드 리뷰', 'gate', 'reviewer', DEV_DESC.review, 3),
      n('doc', '문서화', 'step', 'docs', DEV_DESC.doc, 4),
      n('docreview', '문서 리뷰', 'gate', 'owner', DEV_DESC.docreview, 5),
      n('approve', '최종 승인', 'gate', 'owner', DEV_DESC.approve, 6),
      n('end', '완료', 'end', null, '업무가 끝났습니다.', 7),
    ],
    edges: [['req', 'plan'], ['plan', 'dev'], ['dev', 'review'], ['review', 'doc', '통과'], ['doc', 'docreview'], ['docreview', 'approve', '승인'], ['approve', 'end', '승인']],
    loops: [['review', 'dev', '수정 요청'], ['docreview', 'doc', '수정 요청'], ['approve', 'dev', '반려']],
  };

  // 정책 질문이 끼어든 개발 업무: 답변을 기다리는 동안 사전 조사는 병렬로 진행
  const FLOW_INVITE = {
    nodes: [
      n('req', '요건 확정', 'step', 'owner', DEV_DESC.req, 0),
      n('plan', '기획', 'step', 'plan', DEV_DESC.plan, 1),
      n('policy', '정책 확인', 'gate', 'owner', '이미 보낸 초대의 처리 기준을 사람이 정합니다.', 2),
      n('survey', '사전 조사', 'step', 'worker', '만료와 재사용을 다루는 기존 테스트를 확인합니다. 정책 답변과 무관해서 먼저 진행합니다.', 2, 1),
      n('dev', '개발', 'step', 'worker', DEV_DESC.dev, 3),
      n('review', '코드 리뷰', 'gate', 'reviewer', DEV_DESC.review, 4),
      n('doc', '문서화', 'step', 'docs', DEV_DESC.doc, 5),
      n('docreview', '문서 리뷰', 'gate', 'owner', DEV_DESC.docreview, 6),
      n('approve', '최종 승인', 'gate', 'owner', DEV_DESC.approve, 7),
      n('end', '완료', 'end', null, '업무가 끝났습니다.', 8),
    ],
    edges: [['req', 'plan'], ['plan', 'policy'], ['plan', 'survey'], ['policy', 'dev'], ['survey', 'dev'], ['dev', 'review'], ['review', 'doc', '통과'], ['doc', 'docreview'], ['docreview', 'approve', '승인'], ['approve', 'end', '승인']],
    loops: [['review', 'dev', '수정 요청'], ['docreview', 'doc', '수정 요청'], ['approve', 'dev', '반려']],
  };

  // 코드 변경이 없는 일반 업무 (리뷰 게이트 없이 진행 중 → 완료로 바로 마감 가능)
  const flowSimple = (a, b, c) => ({
    nodes: [
      n('s1', a, 'step', 'worker', `${a} 단계입니다. 담당자가 직접 진행합니다.`, 0),
      n('s2', b, 'step', 'worker', `${b} 단계입니다. 담당자가 직접 진행합니다.`, 1),
      n('s3', c, 'step', 'worker', `${c} 단계입니다. 결과를 팀에 알리고 마무리합니다.`, 2),
      n('end', '완료', 'end', null, '업무가 끝났습니다.', 3),
    ],
    edges: [['s1', 's2'], ['s2', 's3'], ['s3', 'end']],
    loops: [],
  });

  // at: 지금 있는 단계. 진행 상황 kind: idle 시작 전 | run 진행 중 | turn 사람 확인 대기 | stop 중단 | done 완료
  const TASKS = [
    { id: 'address', col: 'todo', title: '배송지 변경 실패 응답 문구 통일', by: 'haram', pri: '보통', due: '2026-12-30',
      goal: '배송지 변경이 실패했을 때 사용자에게 보이는 문구를 한 가지 형식으로 맞춥니다.',
      criteria: [
        { text: '앱과 웹의 실패 안내 문구를 같은 형식으로 맞춘다', state: 'open', note: '작성 전' },
        { text: '고객센터 안내 문서에도 바뀐 문구를 반영한다', state: 'open', note: '작성 전' },
      ],
      notes: [],
      flow: flowSimple('요건 정리', '작성', '공유'), at: 's1', state: { kind: 'idle', text: '시작 전', age: '요건 정리 필요' } },
    { id: 'cancel-stats', col: 'todo', title: '주문 취소 사유 통계 화면', by: 'dev', pri: '높음', due: '2027-01-08', gated: true, runMode: 'auto',
      goal: '주문 취소 사유를 기간별로 볼 수 있는 통계 화면을 만듭니다.',
      criteria: [{ text: '취소 사유별 건수와 비중을 기간별로 조회한다', state: 'open', note: '요건 확정 전' }],
      notes: [],
      flow: FLOW_DEV, at: 'req', state: { kind: 'idle', text: '시작 전', age: '요건 확정 필요' } },
    { id: 'retry', col: 'todo', title: '결제 실패 재시도 횟수 조사', by: null, pri: '낮음', due: null,
      goal: '결제가 실패했을 때 재시도하는 횟수가 적절한지 조사합니다.',
      criteria: [{ text: '최근 30일 결제 실패 사유별 재시도 성공률을 정리한다', state: 'open', note: '담당자 미정' }],
      notes: [],
      flow: flowSimple('조사', '정리', '공유'), at: 's1', state: { kind: 'idle', text: '시작 전', age: '담당자 미정' } },

    { id: 'invite', col: 'doing', title: '초대 링크 만료 시간 단축', by: 'dev', pri: '높음', due: '2026-12-26', gated: true, runMode: 'auto',
      goal: '새로 발급하는 초대 링크의 만료 시간을 7일에서 24시간으로 줄입니다.',
      criteria: [
        { text: '새 링크는 발급 24시간 뒤 수락이 거절된다', state: 'open', note: '개발 전' },
        { text: '정책 적용 전에 발급한 링크의 처리 기준을 테스트로 확인한다', state: 'turn', note: '기준이 아직 정해지지 않음' },
        { text: '만료된 링크의 재사용이 거절된다', state: 'open', note: '기존 테스트 2건 확인 중' },
      ],
      handoff: '12월 21일, 컨텍스트 82%에 도달해 새 세션으로 인계 (사전 조사 이어받음)',
      notes: [
        { by: 'yuna', kind: 'avoid', time: '12월 19일', text: '기존 미수락 초대의 만료 시각을 DB에서 일괄 수정하는 방식은 쓰지 않습니다. 발급 시각 기준 분기로 처리합니다.' },
      ],
      flow: FLOW_INVITE, at: 'policy', also: ['survey'], alsoNote: '진행 중 38분',
      question: '이미 보낸 초대 링크도 24시간으로 줄일까요?',
      turnLink: ['답변하러 가기', '#/decisions'],
      state: { kind: 'turn', who: 'yuna', text: '서윤아 답변 대기', mine: '내 답변 대기', age: '2일째' } },
    { id: 'cursor', col: 'doing', title: '주문 목록 커서 페이지네이션 전환', by: 'dohyun', pri: '보통', due: '2026-12-24', gated: true, runMode: 'direct',
      goal: '주문 목록을 페이지 번호 방식에서 커서 방식으로 바꿔 긴 목록의 조회 속도를 높입니다.',
      criteria: [
        { text: '10만 건 이상 목록에서 다음 페이지 조회가 200ms 이내로 응답한다', state: 'open', note: '개발 중' },
        { text: '중간에 주문이 추가돼도 같은 주문이 중복 노출되지 않는다', state: 'open', note: '개발 중' },
      ],
      notes: [],
      flow: FLOW_DEV, at: 'dev', state: { kind: 'run', text: '박도현 작업 중', age: '12분 전 업데이트' } },
    { id: 'stock', col: 'doing', title: '재고 차감 동시성 테스트 보강', by: 'qa', pri: '긴급', due: '2026-12-23', gated: true, runMode: 'auto',
      goal: '동시에 주문이 들어올 때 재고가 음수가 되지 않는지 확인하는 테스트를 추가합니다.',
      criteria: [{ text: '동시 50건 주문 테스트에서 음수 재고가 발생하지 않는다', state: 'open', note: '서버 재연결 대기' }],
      notes: [],
      flow: FLOW_DEV, at: 'dev', state: { kind: 'stop', text: '서버 연결 끊김', age: '4분째' } },
    { id: 'notice', col: 'doing', title: '정산 주기 변경 안내 문구 확정', by: 'dohyun', pri: '보통', due: '2026-12-22',
      goal: '정산 주기가 바뀐다는 안내 문구를 확정해 판매자에게 알립니다.',
      criteria: [{ text: '판매자 공지와 메일 본문의 시행일 표기를 일치시킨다', state: 'open', note: '문구 작성 중' }],
      notes: [],
      flow: flowSimple('초안', '문구 확정', '공유'), at: 's2', state: { kind: 'run', text: '박도현 작업 중', age: '1일째' } },

    { id: 'coupon', col: 'review', title: '쿠폰 중복 적용 차단', by: 'dev', pri: '높음', due: '2026-12-21', gated: true, runMode: 'auto',
      goal: '한 주문에 같은 쿠폰이 두 번 적용되지 않도록 막습니다.',
      criteria: [{ text: '동일 쿠폰 코드 중복 제출 시 두 번째 요청을 거절한다', state: 'open', note: 'AI 코드 리뷰 중' }],
      notes: [],
      flow: FLOW_DEV, at: 'review', state: { kind: 'run', text: 'AI 코드 리뷰 진행 중', age: '12분째' } },
    { id: 'tracking', col: 'review', title: '주문 상세에 배송 추적 번호 추가', by: 'dev', pri: '보통', due: '2026-12-24', gated: true, runMode: 'auto', reviewer: 'dohyun',
      goal: '주문 상세 화면에서 배송 추적 번호를 바로 볼 수 있게 합니다.',
      criteria: [
        { text: '출고 완료 주문 상세에 택배사와 송장 번호가 표시된다', state: 'ok', note: '테스트 통과' },
        { text: '미출고 주문에서는 추적 번호 영역을 숨긴다', state: 'open', note: '리뷰 확인 대기' },
      ],
      notes: [
        { by: 'dev', kind: 'memo', time: '오늘 09:10', text: 'PR #142 올렸습니다. 부분 출고 주문은 첫 번째 송장 기준으로 먼저 노출했습니다.' },
      ],
      flow: FLOW_DEV, at: 'review', state: { kind: 'turn', who: 'dohyun', text: '박도현 리뷰 대기', age: '5시간째' } },
    { id: 'shipping', col: 'review', title: '회원 등급별 무료 배송 기준 변경', by: 'dev', pri: '보통', due: '2026-12-24', gated: true, runMode: 'auto',
      goal: '준회원도 5만 원 이상 주문하면 무료 배송을 받도록 기준을 바꿉니다.',
      criteria: [
        { text: '정회원 3만 원, 준회원 5만 원 기준을 테스트 4건으로 검증한다', state: 'ok', note: '코드 리뷰 통과' },
        { text: 'Wiki ‘무료 배송 기준’ 변경안 v4를 리뷰하고 게시한다', state: 'turn', note: '내 문서 리뷰 대기' },
      ],
      notes: [],
      flow: FLOW_DEV, at: 'docreview', question: '무료 배송 기준 변경안 v4를 게시할까요?',
      turnLink: ['변경안 리뷰하러 가기', '#/wiki/review'],
      state: { kind: 'turn', who: 'yuna', text: '서윤아 문서 리뷰 대기', mine: '내 문서 리뷰 대기', age: '3시간째' } },

    { id: 'recheck', col: 'done', title: '초대 수락 시 권한 재검사', by: 'dev', pri: '높음', due: '2026-12-19', gated: true, doneOn: '2026-12-19',
      goal: '초대를 수락하는 시점에 초대한 사람의 권한이 아직 유효한지 다시 확인합니다.',
      criteria: [{ text: '권한 회수된 초대자의 링크 수락 시 요청을 거절한다', state: 'ok', note: '검증 완료' }],
      notes: [],
      flow: FLOW_DEV, at: 'approve', state: { kind: 'done', text: '서윤아 승인', age: '12월 19일' } },
    { id: 'orderno', col: 'done', title: '주문 번호 형식 통일', by: 'haram', pri: '보통', due: '2026-12-18', doneOn: '2026-12-17',
      goal: '화면과 메일에서 주문 번호를 같은 형식으로 보여 줍니다.',
      criteria: [{ text: '화면·메일·알림톡의 주문 번호 형식을 통일한다', state: 'ok', note: '완료' }],
      notes: [],
      flow: flowSimple('요건 정리', '작성', '공유'), at: 's3', state: { kind: 'done', text: '이하람 완료', age: '12월 17일' } },
    { id: 'cart', col: 'done', title: '장바구니 만료 알림 문구', by: 'dohyun', pri: '낮음', due: '2026-12-16', doneOn: '2026-12-16',
      goal: '장바구니에 담은 상품이 곧 만료된다는 알림 문구를 정합니다.',
      criteria: [{ text: '만료 24시간 전 알림 문구를 확정한다', state: 'ok', note: '완료' }],
      notes: [],
      flow: flowSimple('초안', '문구 확정', '공유'), at: 's3', state: { kind: 'done', text: '박도현 완료', age: '12월 16일' } },
  ];

  const isTurn = t => t.state.kind === 'turn';
  const isMine = t => isTurn(t) && t.state.who === ME;
  const isLate = t => t.col !== 'done' && t.due && daysLate(t.due) > 0;
  const taskHref = t => `#/task/${t.id}`;
  const NO_TASK = '이 업무는 예시 목록에 없습니다';
  const stateText = t => isMine(t) ? t.state.mine : t.state.text;

  const roleWho = (t, role) => ({ owner: t.owner || 'yuna', worker: t.by, reviewer: t.reviewer || (t.gated ? 'review' : 'yuna'), plan: 'plan', docs: 'docs' })[role];
  const mainNodes = f => f.nodes.filter(x => !x.row && x.shape !== 'end');

  // 노드별 상태: done | run | turn | stop | blocked | next
  const nodeStates = t => {
    const main = mainNodes(t.flow);
    const at = main.findIndex(x => x.id === t.at);
    const out = {};
    t.flow.nodes.forEach(x => {
      const i = main.indexOf(x);
      if (t.col === 'done') out[x.id] = 'done';
      else if (x.id === t.at) out[x.id] = t.state.kind === 'idle' ? 'next' : t.state.kind;
      else if ((t.also || []).includes(x.id)) out[x.id] = 'run';
      else if (i >= 0 && i < at) out[x.id] = 'done';
      else out[x.id] = i === at + 1 && isTurn(t) ? 'blocked' : 'next';
    });
    return out;
  };

  // 칸반 카드에 보이는 세 단계(이전·현재·다음)는 플로차트에서 잘라 온다
  const trackOf = t => {
    const main = mainNodes(t.flow);
    const st = nodeStates(t);
    const at = t.col === 'done' ? main.length - 2 : main.findIndex(x => x.id === t.at);
    const start = Math.max(0, Math.min(at - 1, main.length - 3));
    return main.slice(start, start + 3).map(x => ({ label: x.label, gate: x.shape === 'gate', state: st[x.id] }));
  };

  /* ---------- 공통 조각 ---------- */

  const track = t => `<ol class="track" aria-label="단계">${trackOf(t).map(s => {
    const pos = s.state === 'done' ? 'done' : ['run', 'turn', 'stop'].includes(s.state) ? 'now' : 'next';
    const word = { done: '완료', now: '현재', next: '예정' }[pos];
    return `<li class="is-${pos} ${s.gate ? 'is-gate' : ''} ${pos === 'now' ? 'is-' + s.state : ''}"><span class="sr">${word}: </span>${s.label}${s.gate ? '<span class="sr"> (판단 단계)</span>' : ''}</li>`;
  }).join('')}</ol>`;

  const stateMark = kind => ({
    turn: dia,
    stop: ic('unplug'),
    done: ic('check'),
    idle: '<span class="dot dot--hollow" aria-hidden="true"></span>',
    run: '<span class="dot dot--ink" aria-hidden="true"></span>',
  })[kind];

  const stateLine = t => `<p class="card__state card__state--${t.state.kind} ${isMine(t) ? 'is-mine' : ''}">${stateMark(t.state.kind)}<span>${stateText(t)}</span><em>${t.state.age}</em></p>`;

  const dueLabel = (t, short) => {
    if (!t.due) return '<span>마감 미정</span>';
    if (isLate(t)) return short ? `<span class="is-late" title="마감 ${date(t.due)}">${daysLate(t.due)}일 지연</span>` : `<span class="is-late">${date(t.due)}, ${daysLate(t.due)}일 지연</span>`;
    if (t.due === TODAY && t.col !== 'done') return `<span class="pri--high">오늘 마감</span>`;
    return `<span>${date(t.due)}</span>`;
  };

  const priLabel = t => `<span class="pri pri--${{ 긴급: 'urgent', 높음: 'high' }[t.pri] || 'normal'}">${t.pri}</span>`;

  const card = t => `<article class="card" data-task="${t.id}">
      <h3 class="card__title"><a href="${taskHref(t)}">${t.title}</a></h3>
      <button class="card__menu" type="button" data-menu="${t.id}" aria-haspopup="menu" aria-expanded="false" aria-label="${t.title} 상태 바꾸기">${ic('ellipsis')}</button>
      ${track(t)}
      ${stateLine(t)}
      <div class="card__foot">
        ${who(t.by)}
        <span class="card__meta">
          ${priLabel(t)}
          ${t.gated ? `<span title="코드 리뷰 필수">${ic('shield-check')}<span class="sr">코드 리뷰 필수</span></span>` : ''}
          ${dueLabel(t, true)}
        </span>
      </div>
    </article>`;

  const tasksHead = (view, q) => {
    const turnOn = q.get('turn') === '1';
    const turnCount = TASKS.filter(isTurn).length;
    const href = v => `#/tasks/${v}${turnOn ? '?turn=1' : ''}`;
    const soon = '필터 선택은 이번 시안에 포함되지 않았습니다';
    return `
    <div class="pagehead">
      <h1>업무</h1>
      <nav class="seg" aria-label="보기 전환">
        <a href="${href('list')}" ${view === 'list' ? 'aria-current="page"' : ''}>${ic('list')}목록</a>
        <a href="${href('board')}" ${view === 'board' ? 'aria-current="page"' : ''}>${ic('columns-3')}칸반</a>
        <a href="${href('calendar')}" ${view === 'calendar' ? 'aria-current="page"' : ''}>${ic('calendar')}달력</a>
      </nav>
      <div class="pagehead__actions">
        <a class="btn btn--primary" href="#/tasks/new">${ic('plus')}업무 등록</a>
      </div>
    </div>
    <div class="toolbar">
      <button class="filter" type="button" data-toast="${soon}">담당자 <b>전체</b>${ic('chevron-down')}</button>
      <button class="filter" type="button" data-toast="${soon}">우선순위 <b>전체</b>${ic('chevron-down')}</button>
      <button class="filter" type="button" data-toast="${soon}">마감 <b>전체</b>${ic('chevron-down')}</button>
      <span class="toolbar__sep" aria-hidden="true"></span>
      <a class="filter" role="button" aria-pressed="${turnOn}" href="#/tasks/${view}${turnOn ? '' : '?turn=1'}">${dia}사람 확인 대기 <b>${turnCount}</b></a>
      <span class="toolbar__note">보기를 바꿔도 필터는 유지됩니다</span>
    </div>`;
  };

  const visible = q => q.get('turn') === '1' ? TASKS.filter(isTurn) : TASKS;

  /* ---------- 업무: 칸반 ---------- */

  const viewBoard = q => {
    const list = visible(q);
    return `<div class="page">${tasksHead('board', q)}
      <div class="board">${COLS.map(c => {
        const items = list.filter(t => t.col === c.id);
        return `<section class="col" aria-labelledby="col-${c.id}">
          <header class="col__head">
            <i class="stdot stdot--${c.id}" aria-hidden="true"></i><h2 id="col-${c.id}">${c.name}</h2><span class="count">${items.length}</span>
            ${c.id === 'todo' ? `<a class="col__add" href="#/tasks/new" aria-label="할 일에 업무 등록">${ic('plus')}</a>` : ''}
          </header>
          <div class="col__cards">${items.map(card).join('') || `<p class="col__empty">사람의 확인을 기다리는 업무가 없습니다</p>`}</div>
        </section>`;
      }).join('')}</div>
    </div>`;
  };

  /* ---------- 업무: 목록 ---------- */

  const stepCell = t => {
    const main = mainNodes(t.flow);
    const v = t.col === 'done' ? main[main.length - 1] : main.find(x => x.id === t.at);
    const mark = v.shape === 'gate'
      ? `<i class="dia" ${isTurn(t) ? '' : 'style="background:var(--text-2)"'} aria-hidden="true"></i>`
      : `<span class="dot ${t.state.kind === 'idle' ? 'dot--hollow' : 'dot--ink'}" aria-hidden="true"></span>`;
    return `<span class="stepcell stepcell--${t.state.kind}">${mark}${v.label}</span>`;
  };

  const viewList = q => {
    const list = visible(q);
    return `<div class="page">${tasksHead('list', q)}
      <div class="panel tablewrap"><table class="table">
        <thead><tr><th scope="col">업무</th><th scope="col">단계</th><th scope="col">진행 상황</th><th scope="col">담당</th><th scope="col">우선순위</th><th scope="col">마감</th></tr></thead>
        <tbody>${COLS.map(c => {
          const items = list.filter(t => t.col === c.id);
          if (!items.length) return '';
          return `<tr class="group"><td colspan="6"><i class="stdot stdot--${c.id}" aria-hidden="true"></i>${c.name} <span class="count">${items.length}</span></td></tr>` + items.map(t => {
            return `<tr>
              <td><a class="table__title" href="${taskHref(t)}">${t.title}</a></td>
              <td>${stepCell(t)}</td>
              <td><span class="statecell statecell--${t.state.kind}">${stateText(t)}</span> <span class="count">${t.state.age}</span></td>
              <td>${who(t.by)}</td>
              <td>${priLabel(t)}</td>
              <td>${dueLabel(t)}</td>
            </tr>`;
          }).join('');
        }).join('')}</tbody>
      </table></div>
    </div>`;
  };

  /* ---------- 업무: 달력 ---------- */

  const viewCalendar = q => {
    const list = visible(q);
    const days = [];
    const start = new Date('2026-11-29T00:00:00');
    for (let i = 0; i < 35; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      days.push({ iso, n: d.getDate(), out: d.getMonth() !== 11 });
    }
    const item = t => {
      const cls = t.col === 'done' ? 'is-done' : isLate(t) ? 'is-late' : isTurn(t) ? 'is-turn' : '';
      const mark = t.col === 'done' ? '' : isTurn(t) ? dia : dot;
      return `<a class="cal__item ${cls}" href="${taskHref(t)}" title="${t.title}">${mark}<span>${t.title}</span></a>`;
    };
    const undated = list.filter(t => !t.due);
    const later = list.filter(t => t.due && t.due > '2027-01-02');
    return `<div class="page">${tasksHead('calendar', q)}
      <div class="cal">
        <div>
          <div class="pagehead" style="min-height:32px;margin-bottom:12px">
            <h2 style="font-size:16px;font-weight:600">2026년 12월</h2>
            <button class="btn btn--quiet" type="button" aria-label="이전 달" data-toast="이번 시안에는 12월만 담겨 있습니다">${ic('chevron-left')}</button>
            <button class="btn btn--quiet" type="button" aria-label="다음 달" data-toast="이번 시안에는 12월만 담겨 있습니다" style="margin-left:-12px">${ic('chevron-right')}</button>
            <span class="toolbar__note">마감일 기준, 프로젝트 시간대 Asia/Seoul</span>
          </div>
          <div class="cal__grid">
            ${['일', '월', '화', '수', '목', '금', '토'].map(d => `<div class="cal__dow">${d}</div>`).join('')}
            ${days.map(d => `<div class="cal__day ${d.out ? 'is-out' : ''} ${d.iso === TODAY ? 'is-today' : ''}">
              <span class="cal__date">${d.n}${d.iso === TODAY ? '<span class="sr"> 오늘</span>' : ''}</span>
              ${list.filter(t => (t.col === 'done' ? t.doneOn : t.due) === d.iso).map(item).join('')}
            </div>`).join('')}
          </div>
        </div>
        <aside>
          <section class="panel">
            <header class="panel__head"><h2>마감 미정</h2><span class="panel__note">${undated.length}건</span></header>
            <ul class="cal__side">${undated.map(t => `<li>${who(t.by)}<span style="margin-left:4px">${t.title}</span></li>`).join('') || '<li style="color:var(--text-3)">모든 업무에 마감일이 있습니다</li>'}</ul>
          </section>
          ${later.length ? `<section class="panel" style="margin-top:16px">
            <header class="panel__head"><h2>1월 이후</h2><span class="panel__note">${later.length}건</span></header>
            <ul class="cal__side">${later.map(t => `<li><span class="count">${date(t.due)}</span><span>${t.title}</span></li>`).join('')}</ul>
          </section>` : ''}
          <section class="panel" style="margin-top:16px">
            <div class="cal__legend">
              <span>${dia}사람의 답변이나 리뷰를 기다림</span>
              <span><span class="dot" style="background:var(--stop)"></span>마감일이 지남</span>
              <span>${dot}진행 중이거나 시작 전</span>
            </div>
          </section>
        </aside>
      </div>
    </div>`;
  };

  /* ---------- 업무 상세: 업무마다 플로차트 ---------- */

  const FG = { w: 992, x0: 56, step: [34, 17], gate: [44, 24], end: [26, 15] };
  const STATE_WORD = { done: '완료', turn: '사람 확인 대기', run: '진행 중', stop: '중단됨', blocked: '대기', next: '시작 전' };

  const flowGeo = t => {
    const f = t.flow;
    const cols = Math.max(...f.nodes.map(x => x.col));
    const dx = Math.min(148, (FG.w - 2 * FG.x0) / cols);
    const y0 = 104;
    const hasRow = f.nodes.some(x => x.row);
    return { dx, x: v => FG.x0 + v.col * dx, y: v => y0 + (v.row ? 100 : 0), h: y0 + (hasRow ? 100 : 0) + 72 };
  };

  const nodeNote = (t, v, st) => {
    if (v.id === t.at && st === 'turn') return `대기 ${t.state.age}`;
    if (v.id === t.at && st === 'stop') return `연결 끊김 ${t.state.age}`;
    if (v.id === t.at && st === 'run') return t.state.age;
    if ((t.also || []).includes(v.id)) return t.alsoNote;
    if (st === 'blocked') return '확인 후 시작';
    return '';
  };

  const flowAlt = t => {
    const st = nodeStates(t);
    const parts = t.flow.nodes.filter(v => v.shape !== 'end').map(v => `${v.label}(${STATE_WORD[st[v.id]]})`);
    const loops = t.flow.loops.map(([a, b, l]) => `${t.flow.nodes.find(v => v.id === a).label}에서 ${l} 시 ${t.flow.nodes.find(v => v.id === b).label}(으)로 돌아간다`);
    return `${t.title} 업무 흐름. ${parts.join(', ')} 순서다. ${loops.join('. ')}.`;
  };

  const flowSvg = (t, sel) => {
    const f = t.flow, g = flowGeo(t), st = nodeStates(t);
    const byId = Object.fromEntries(f.nodes.map(v => [v.id, v]));
    const hw = v => FG[v.shape][0], hh = v => FG[v.shape][1];
    const reached = v => st[v.id] !== 'next' && st[v.id] !== 'blocked';

    const edge = ([a, b, label]) => {
      const A = byId[a], B = byId[b];
      const x1 = g.x(A) + hw(A), y1 = g.y(A), x2 = g.x(B) - hw(B) - 3, y2 = g.y(B);
      const cls = st[A.id] === 'done' && reached(B) ? 'done' : 'next';
      let d;
      if (y1 === y2) d = `M${x1} ${y1}H${x2}`;
      else {
        const xm = y2 > y1 ? g.x(A) + g.dx / 2 : g.x(B) - g.dx / 2, r = 10, s = y2 > y1 ? 1 : -1;
        d = `M${x1} ${y1}H${xm - r}Q${xm} ${y1} ${xm} ${y1 + s * r}V${y2 - s * r}Q${xm} ${y2} ${xm + r} ${y2}H${x2}`;
      }
      const lab = label && y1 === y2 ? `<text class="fc-elabel" x="${(x1 + x2 + 3) / 2}" y="${y1 - 8}">${label}</text>` : '';
      return `<path class="fc-edge fc-edge--${cls}" d="${d}" marker-end="url(#ah-${cls})"/>${lab}`;
    };

    const loop = ([a, b, label]) => {
      const A = byId[a], B = byId[b];
      const far = A.col - B.col > 1;
      const xf = g.x(A), xt = g.x(B) + (far ? -14 : 14), y = g.y(A), yl = y - (far ? 70 : 48), r = 8;
      const d = `M${xf} ${y - hh(A)}V${yl + r}Q${xf} ${yl} ${xf - r} ${yl}H${xt + r}Q${xt} ${yl} ${xt} ${yl + r}V${g.y(B) - hh(B) - 4}`;
      return `<path class="fc-loop" d="${d}" marker-end="url(#ah-next)"/><text class="fc-elabel" x="${(xf + xt) / 2}" y="${yl - 6}">${label}</text>`;
    };

    const node = v => {
      const x = g.x(v), y = g.y(v), w = hw(v), h = hh(v), s = st[v.id];
      const shape = v.shape === 'gate'
        ? `<path class="fc-shape" d="M${x - w} ${y}L${x} ${y - h}L${x + w} ${y}L${x} ${y + h}Z"/>`
        : `<rect class="fc-shape" x="${x - w}" y="${y - h}" width="${w * 2}" height="${h * 2}" rx="${v.shape === 'end' ? h : 8}"/>`;
      const note = nodeNote(t, v, s);
      return `<g class="fc-node fc-node--${s}" tabindex="0" role="button" aria-pressed="${v.id === sel}" data-step="${v.id}" aria-label="${v.label}, ${v.role ? nameOf(roleWho(t, v.role)) + ', ' : ''}${STATE_WORD[s]}">
        <rect class="fc-ring" x="${x - w - 6}" y="${y - h - 6}" width="${w * 2 + 12}" height="${h * 2 + 12}" rx="12"/>
        ${shape}
        <text class="fc-text" x="${x}" y="${y + 4}">${v.label}</text>
        ${v.role ? `<text class="fc-who" x="${x}" y="${y + h + 20}">${nameOf(roleWho(t, v.role))}</text>` : ''}
        ${note ? `<text class="fc-note" x="${x}" y="${y + h + 36}">${note}</text>` : ''}
      </g>`;
    };

    return `<svg class="flow__svg" viewBox="0 0 ${FG.w} ${g.h}" role="group" aria-label="${flowAlt(t)}">
      <defs>
        <marker id="ah-done" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#3f3f46"/></marker>
        <marker id="ah-next" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#a0a0aa"/></marker>
      </defs>
      ${f.loops.map(loop).join('')}
      ${f.edges.map(edge).join('')}
      ${f.nodes.map(node).join('')}
    </svg>`;
  };

  const stepList = (t, sel) => {
    const st = nodeStates(t);
    return `<ol class="steplist">${t.flow.nodes.filter(v => v.shape !== 'end').map(v => `<li><button type="button" class="is-${st[v.id]}" data-step="${v.id}" aria-pressed="${v.id === sel}">
      ${v.shape === 'gate' ? dia : dot}
      <span>${v.label} <small>${nameOf(roleWho(t, v.role))}</small></span>
      <small>${nodeNote(t, v, st[v.id]) || STATE_WORD[st[v.id]]}</small>
    </button></li>`).join('')}</ol>`;
  };

  const SRC_SOON = '원문 보기는 이번 시안에 포함되지 않았습니다';
  const inviteSources = href => `
    <a class="source" href="${href}" data-toast="${SRC_SOON}">
      <div class="source__title">${ic('file-text')}초대 정책 회의록 <span>기존 사용자 보호</span></div>
      <blockquote>이미 보낸 초대까지 단축하면 일부 사용자는 초대를 다시 받아야 한다.</blockquote>
    </a>
    <a class="source" href="${href}" data-toast="${SRC_SOON}">
      <div class="source__title">${ic('file-text')}초대 내역 집계 <span>아직 수락하지 않은 초대</span></div>
      <blockquote>미수락 초대 41건 중 33건은 발급한 지 24시간이 지났다.</blockquote>
    </a>`;

  const NOTE_KINDS = {
    memo: { label: '메모', cls: '' },
    issue: { label: '틀린 점, 수정 요청', cls: 'note-item--issue' },
    avoid: { label: '하지 않을 것', cls: 'note-item--avoid' },
  };
  const uiState = {
    stopConfirmTask: null,
    goalEditTask: null,
    critAddTask: null,
    noteKind: 'memo',
    wikiEdit: false,
    wikiReviseOpen: false,
    wikiDraftEdit: false,
    minutesEdit: false,
    searchQuery: '무료 배송',
  };

  const stepDetail = (t, id) => {
    const f = t.flow, st = nodeStates(t);
    const v = f.nodes.find(x => x.id === id) || f.nodes.find(x => x.id === t.at);
    const s = st[v.id];
    const person = v.role ? roleWho(t, v.role) : null;
    const label = x => f.nodes.find(y => y.id === x).label;
    const exits = [
      ...f.edges.filter(e => e[0] === v.id && e[2]).map(e => [e[2], `${label(e[1])}(으)로 진행`]),
      ...f.loops.filter(e => e[0] === v.id).map(e => [e[2], `${label(e[1])}(으)로 돌아감`]),
    ];
    const waiting = v.id === t.at && s === 'turn';
    const mine = waiting && person === ME;
    const tagCls = { done: 'tag--ok', turn: 'tag--turn', stop: 'tag--stop' }[s] || '';
    const canReviewHere = mine && (v.id === 'review' || v.id === 'approve');
    return `
      <div class="step__head">${v.shape === 'gate' ? `<i class="dia" ${waiting ? '' : 'style="background:var(--text-3)"'} aria-hidden="true"></i>` : dot}<span>${v.shape === 'gate' ? '판단 단계' : v.shape === 'end' ? '끝' : '작업 단계'}</span>
        <span class="tag ${tagCls}">${mine ? '내 확인 대기' : STATE_WORD[s]}</span></div>
      <h2>${waiting && t.question ? t.question : v.label}</h2>
      <dl class="facts">
        ${person !== null && v.role ? `<div><dt>담당</dt><dd>${who(person)}</dd></div>` : ''}
        ${nodeNote(t, v, s) ? `<div><dt>상태</dt><dd>${nodeNote(t, v, s)}</dd></div>` : ''}
        ${waiting ? `<div><dt>요청</dt><dd>${who(t.by)}</dd></div>` : ''}
      </dl>
      ${waiting ? `<div class="step__section">
        <h3>할 일</h3>
        <p>${mine ? '내 확인을 기다리고 있습니다. 답변하기 전에는 다음 단계가 시작되지 않고, 기한이 지나도 자동으로 승인되지 않습니다.' : `${nameOf(person)}의 확인을 기다리고 있습니다.`}</p>
        ${mine && t.turnLink ? `<div class="step__actions"><a class="btn btn--turn btn--lg" href="${t.turnLink[1]}">${t.turnLink[0]}</a></div>` : ''}
        ${canReviewHere ? `<div class="inline-box">
          <div class="inline-box__head"><span>리뷰 결과 남기기</span><small>수정이 필요하면 틀린 부분과 재현 방법을 적어 돌려보냅니다</small></div>
          <label class="field"><span class="sr">리뷰 의견</span><textarea id="review-note-${t.id}" autocomplete="off" placeholder="틀린 부분, 빠진 조건 또는 재현 방법을 적어 주세요…"></textarea></label>
          <div class="inline-box__actions">
            <button class="btn btn--stop" type="button" data-review-reject="${t.id}">수정 요청 (반려)</button>
            <button class="btn btn--primary" type="button" data-review-pass="${t.id}">${v.id === 'approve' ? '최종 승인' : '리뷰 통과'}</button>
          </div>
        </div>` : ''}
      </div>` : ''}
      <div class="step__section"><h3>이 단계에서 하는 일</h3><p>${v.desc}</p></div>
      ${exits.length ? `<div class="step__section"><h3>결과에 따라</h3>
        <ul class="deps">${exits.map(([k, to]) => `<li><span class="tag">${k}</span><span>${to}</span></li>`).join('')}</ul></div>` : ''}
      ${t.id === 'invite' && v.id === 'policy' ? `<div class="step__section"><h3>근거</h3><div class="sources">${inviteSources('#/task/invite')}</div></div>` : ''}`;
  };

  const notesPanel = t => {
    const list = t.notes || [];
    return `<section class="panel notes-panel" aria-labelledby="notes-title">
      <header class="panel__head"><h2 id="notes-title">메모와 기록</h2><span class="panel__note">${list.length}건, 다음 AI 세션에도 전달됩니다</span></header>
      <div class="panel__body">
        ${list.length ? `<ul class="notes-list">${list.map(m => {
          const meta = NOTE_KINDS[m.kind] || NOTE_KINDS.memo;
          return `<li class="note-item ${meta.cls}">
            <div class="note-item__head">${who(m.by)}<span class="tag ${m.kind === 'issue' ? 'tag--stop' : m.kind === 'avoid' ? 'tag--turn' : ''}">${meta.label}</span><time>${esc(m.time)}</time></div>
            <p>${esc(m.text)}</p>
          </li>`;
        }).join('')}</ul>` : `<p style="margin-bottom:14px;font-size:13px;color:var(--text-3)">작업 중 발견한 틀린 점, 수정 요청, 하지 않을 접근을 남겨 두면 팀원과 다음 AI 세션이 그대로 이어받습니다.</p>`}
        <div class="composer">
          <label class="sr" for="task-note-input">메모 또는 틀린 점 입력</label>
          <textarea id="task-note-input" autocomplete="off" placeholder="틀린 내용, 수정할 점, 피해야 할 접근이나 메모를 적어 주세요…"></textarea>
          <div class="composer__foot">
            <div class="answer__mode" role="radiogroup" aria-label="기록 종류">
              ${Object.entries(NOTE_KINDS).map(([k, v]) => `<label><input type="radio" name="notekind" value="${k}" ${uiState.noteKind === k ? 'checked' : ''}><span>${v.label}</span></label>`).join('')}
            </div>
            <button class="btn btn--primary" type="button" data-add-note="${t.id}">기록 남기기</button>
          </div>
        </div>
      </div>
    </section>`;
  };

  const viewTask = t => q => {
    const sel = q.get('step') || t.at;
    const colName = COLS.find(c => c.id === t.col).name;
    const stTag = { turn: 'tag--turn', stop: 'tag--stop', done: 'tag--ok' }[t.state.kind] || '';
    const isDirect = t.runMode === 'direct';
    const flowSection = t.gated
      ? `<section class="panel flow" aria-labelledby="flow-title">
          <header class="panel__head">
            <h2 id="flow-title">업무 흐름</h2>
            <div class="flow__legend" aria-hidden="true">
              <span><i class="lg-step"></i>작업</span>
              <span><i class="lg-gate"></i>판단(리뷰, 승인)</span>
              <span><i class="lg-run"></i>진행 중</span>
              <span><i class="lg-turn"></i>사람 확인 대기</span>
              <span><i class="lg-wait"></i>시작 전, 수정 요청·반려 시 돌아가는 단계</span>
            </div>
          </header>
          <div class="flow__scroll" tabindex="0" role="group" aria-label="업무 흐름 그림, 좁은 화면에서는 가로로 넘겨 봅니다">${flowSvg(t, sel)}</div>
          ${stepList(t, sel)}
        </section>`
      : `<details class="panel flow-fold" open>
          <summary>${ic('chevron-right', 'tree__caret')}<span>업무 흐름</span><span class="flow-fold__note">일반 업무는 진행 중에서 바로 완료할 수 있습니다</span></summary>
          <div class="flow__scroll" tabindex="0" role="group" aria-label="업무 흐름 그림">${flowSvg(t, sel)}</div>
          ${stepList(t, sel)}
        </details>`;
    const criteria = t.criteria || [];
    return `<div class="page page--narrow">
      <nav class="crumbs" aria-label="위치"><a href="#/tasks/board">${ic('arrow-left')}업무</a><span aria-hidden="true">/</span><span>${colName}</span></nav>
      <header class="taskhead">
        <div>
          <h1>${t.title}</h1>
          <div class="taskhead__tags">
            <span class="tag">${colName}</span>
            <span class="tag ${stTag}">${isTurn(t) ? dia : ''}${stateText(t)}</span>
            <span>담당</span>${who(t.by)}
            ${dueLabel(t)}
          </div>
        </div>
        <div class="pagehead__actions">
          ${t.gated && t.col !== 'done' ? `<button class="btn btn--stop" type="button" data-stop-toggle="${t.id}">${ic('circle-stop')}작업 중지</button>` : ''}
          ${!t.gated && t.col !== 'done' ? `<button class="btn btn--primary" type="button" data-complete-simple="${t.id}">${ic('check')}완료 처리</button>` : ''}
          ${t.gated ? `<a class="btn" href="#/flow/${t.id}">${ic('pencil')}흐름 편집</a>` : ''}
        </div>
      </header>

      ${uiState.stopConfirmTask === t.id ? `<div class="stop-box" role="alertdialog" aria-label="작업 중지 확인">
        <strong>${isDirect ? '직접 연결 세션 중지' : '자동 실행 작업 중지'}</strong>
        <p>${isDirect
          ? 'Mandu를 통한 쓰기와 상태 변경을 즉시 막습니다. SSH·IDE에서 직접 연 터미널 자체의 종료 여부는 별도로 확인해야 합니다.'
          : '진행 중인 AI 작업을 멈추고 자동 재시도를 끕니다. 서버에서 실제로 종료됐는지 확인될 때까지 다른 곳에 다시 맡기지 않습니다.'}</p>
        <div class="stop-box__actions">
          <button class="btn btn--stop" type="button" data-stop-confirm="${t.id}">${isDirect ? 'Mandu에서 쓰기 막기' : '중지 확정'}</button>
          <button class="btn btn--quiet" type="button" data-stop-cancel="1">취소</button>
        </div>
      </div>` : ''}

      ${flowSection}

      <div class="taskgrid">
        <div>
          <section class="panel step" aria-live="polite"><div class="panel__body" id="step-detail">${stepDetail(t, sel)}</div></section>
          ${notesPanel(t)}
        </div>

        <aside>
          <section class="panel sidecard"><div class="panel__body">
            <div class="sidecard__head"><h2>목표</h2><button class="btn btn--quiet btn--xs" type="button" data-goal-edit="${t.id}">${uiState.goalEditTask === t.id ? '닫기' : '편집'}</button></div>
            ${uiState.goalEditTask === t.id ? `<div class="edit-prose">
              <textarea id="goal-input-${t.id}" autocomplete="off">${esc(t.goal)}</textarea>
              <div class="inline-box__actions"><button class="btn btn--primary btn--xs" type="button" data-goal-save="${t.id}">저장</button></div>
            </div>` : `<p>${esc(t.goal)}</p>`}
          </div></section>

          <section class="panel sidecard"><div class="panel__body">
            <div class="sidecard__head"><h2>완료 조건</h2><button class="btn btn--quiet btn--xs" type="button" data-crit-toggle="${t.id}">${uiState.critAddTask === t.id ? '닫기' : '+ 추가'}</button></div>
            <ul class="checks">
              ${criteria.map((c, idx) => `<li class="${c.state === 'turn' ? 'is-turn' : c.state === 'ok' ? 'is-ok' : ''}">
                ${c.state === 'ok' ? ic('check') : c.state === 'turn' ? dia : '<span class="ring" aria-hidden="true"></span>'}
                <span>${esc(c.text)}</span><small>${esc(c.note)}</small>
              </li>`).join('')}
            </ul>
            ${uiState.critAddTask === t.id ? `<div class="inline-box" style="margin-top:10px;padding:10px">
              <input class="inp" id="crit-input-${t.id}" placeholder="확인 가능한 완료 조건을 적어 주세요…" autocomplete="off">
              <div class="inline-box__actions"><button class="btn btn--primary btn--xs" type="button" data-crit-save="${t.id}">조건 추가</button></div>
            </div>` : ''}
          </div></section>

          <section class="panel sidecard"><div class="panel__body">
            <h2>작업 정보</h2>
            <dl class="props">
              <dt>담당</dt><dd>${who(t.by)}${PERSONAS[t.by] ? `<span class="count">${PERSONAS[t.by].tool}</span>` : ''}</dd>
              ${t.gated ? `<dt>리뷰어</dt><dd>${who(roleWho(t, 'reviewer'))}</dd>
              <dt>승인</dt><dd>${who(roleWho(t, 'owner'))}</dd>` : ''}
              <dt>우선순위</dt><dd>${priLabel(t)}</dd>
              ${t.runMode ? `<dt>실행 방식</dt><dd>${isDirect ? '직접 연결 (SSH·IDE)' : 'AI 자동 실행'}</dd>` : ''}
              ${t.id === 'invite' ? `<dt>서버</dt><dd><span class="dot dot--ok" aria-hidden="true"></span>개발 서버 A</dd>
              <dt>브랜치</dt><dd><span class="mono">task/invite-expiry</span></dd>
              <dt>컨텍스트</dt><dd style="display:grid;gap:4px"><span>62% 사용 <span class="count">실측</span></span><span class="meter" role="img" aria-label="컨텍스트 62% 사용"><i style="width:62%"></i></span></dd>` : ''}
              ${t.handoff ? `<dt>세션 인계</dt><dd style="font-size:12px;color:var(--text-2)">${esc(t.handoff)}</dd>` : ''}
              <dt>필수</dt><dd>${t.gated ? `${ic('shield-check')}코드 리뷰, 문서화` : '없음 (일반 업무)'}</dd>
            </dl>
          </div></section>

          ${t.id === 'invite' ? `<section class="panel sidecard"><div class="panel__body">
            <h2>활동</h2>
            <ol class="log">
              <li><time>오늘 13:24</time><span><b>개발 담당</b>이 사전 조사를 시작</span></li>
              <li><time>12월 21일</time><span><b>세션 인계</b> 컨텍스트 82%에 도달해 새 세션이 사전 조사를 이어받음</span></li>
              <li><time>12월 20일</time><span><b>개발 담당</b>이 정책 확인을 요청, 개발 단계는 대기</span></li>
              <li><time>12월 19일</time><span><b>기획 담당</b>이 작업 단계 정리</span></li>
              <li><time>12월 18일</time><span><b>서윤아</b>가 목표와 완료 조건 확정</span></li>
            </ol>
          </div></section>` : ''}
        </aside>
      </div>
    </div>`;
  };

  /* ---------- 내 결정함: 모든 요청이 같은 유형, 같은 항목, 같은 순서 ---------- */

  // 유형마다 답변 방식과 적용 범위가 정해져 있다. 비교 행은 어떤 유형이든 같은 다섯 가지
  const REQ_TYPES = {
    policy: { name: '정책 확인', scopes: ['이 업무에만 적용', '앞으로의 규칙으로 Wiki에 기록'] },
    change: { name: '범위·일정 변경', scopes: ['이 업무에만 적용'] },
    limit: { name: '한도 추가', scopes: ['이번 한 번만', '이 업무의 한도로 계속 적용'] },
    review: { name: '리뷰', scopes: ['이 버전에만 적용'] },
    approve: { name: '최종 승인', scopes: ['이 업무에만 적용'] },
  };
  const REQ_ROW_LABELS = { people: '영향받는 사람', schedule: '일정', work: '작업량', risk: '위험', undo: '되돌리기' };

  const REQUESTS = [
    { id: 'invite', type: 'policy', status: 'open', title: '이미 보낸 초대 링크도 24시간으로 줄일까요?',
      project: '주문 서비스', task: '초대 링크 만료 시간 단축', taskHref: '#/task/invite', by: 'dev', asked: '12월 20일', due: '12월 23일', dueNote: '내일',
      blocked: '개발', blockedFor: '2일째', keeps: '사전 조사는 답변과 무관하게 계속 진행 중입니다',
      options: [
        { id: 'a', name: '새 링크만 24시간', sub: '이미 보낸 초대는 7일 유지', people: '없음. 이미 받은 초대는 그대로 수락', schedule: '마감 12월 26일 유지', work: '조건 1개, 테스트 2건', risk: '기존 링크는 최대 7일까지 유효', undo: '가능. 조건만 제거' },
        { id: 'b', name: '모든 링크를 24시간으로', sub: '이미 보낸 초대도 즉시 단축', people: '미수락 33명의 초대가 즉시 만료', schedule: '마감 12월 26일 유지', work: '분기 없음, 안내 문구 1건', risk: '없음. 모든 링크가 24시간 안에 만료', undo: '불가. 만료된 초대는 다시 보내야 함' },
        { id: 'c', name: '기존 초대를 다시 발급', sub: '미수락 초대를 취소하고 새로 보냄', people: '미수락 41명이 초대 메일을 다시 받음', schedule: '1일 늦어짐', work: '일괄 재발급, 안내 메일', risk: '없음. 취소 즉시 기존 링크 무효', undo: '불가. 취소한 초대는 복구 안 됨' },
      ],
      rec: 'a', recWhy: '회의록의 기존 사용자 보호 원칙과 맞고, 문제가 생기면 조건만 빼서 되돌릴 수 있습니다.',
      sources: [['초대 정책 회의록', '기존 사용자 보호', '이미 보낸 초대까지 단축하면 일부 사용자는 초대를 다시 받아야 한다.'], ['초대 내역 집계', '아직 수락하지 않은 초대', '미수락 초대 41건 중 33건은 발급한 지 24시간이 지났다.']],
      after: '개발 단계를 한 번 시작합니다' },
    { id: 'limit', type: 'limit', status: 'open', title: '정산 재처리의 재시도를 2회 더 허용할까요?',
      project: '정산 서비스', task: '정산 지연 건 재처리', by: 'dev', asked: '12월 19일', due: '12월 21일', dueNote: '1일 초과', late: true,
      blocked: '개발', blockedFor: '3일째', keeps: '다른 단계는 없습니다. 재시도 한도 3회를 모두 썼습니다',
      options: [
        { id: 'a', name: '승인: 2회 추가', sub: '같은 방법으로 다시 시도', people: '없음', schedule: '오늘 안에 결과 확인', work: 'AI 재시도 2회, 토큰 약 12만', risk: '같은 원인으로 다시 실패할 수 있음', undo: '가능. 언제든 중지' },
        { id: 'b', name: '반려: 사람이 이어받기', sub: '박도현에게 넘김', people: '박도현의 다른 업무가 밀림', schedule: '1~2일 늦어짐', work: '사람 작업 반나절', risk: '없음', undo: '가능. 다시 AI에 맡길 수 있음' },
      ],
      rec: 'b', recWhy: '세 번 모두 같은 잠금 대기 오류로 실패해서, 같은 방법을 반복해도 통과할 가능성이 낮습니다.',
      sources: [['재시도 기록', '실패 3회', '세 번 모두 정산 테이블 잠금 대기 시간 초과로 실패.']],
      after: '선택한 쪽으로 개발 단계를 다시 시작합니다' },
    { id: 'shipping', type: 'review', status: 'open', title: '무료 배송 기준 변경안 v4를 게시할까요?',
      project: '주문 서비스', task: '회원 등급별 무료 배송 기준 변경', taskHref: '#/task/shipping', by: 'docs', asked: '오늘 11시 12분', due: '12월 24일', dueNote: '2일 남음',
      blocked: '최종 승인', blockedFor: '3시간째', keeps: '코드 리뷰는 통과했습니다',
      detail: ['변경 내용 보기', '#/wiki/review'],
      options: [
        { id: 'a', name: '승인하고 게시', sub: 'v4가 현재 버전이 됨', people: '준회원 문의 안내 기준이 바뀜', schedule: '마감 12월 24일 유지', work: '없음', risk: '배포 기록이 없어 본문에 미확인으로 표시됨', undo: '가능. v3로 되돌리기' },
        { id: 'b', name: '수정 요청', sub: 'v3 유지, 문서화로 돌아감', people: '없음', schedule: '반나절 늦어짐', work: '문서 담당이 다시 작성', risk: '없음', undo: '가능' },
      ],
      rec: 'a', recWhy: '바뀐 문장 4개가 모두 결정과 코드 리뷰 결과로 확인되고, 확인되지 않은 배포 여부는 본문에 표시돼 있습니다.',
      sources: [['12월 배송 정책 회의록', '준회원 적용 범위', '준회원은 5만 원 이상 주문부터 적용하고 1월 1일 주문부터 시행한다.'], ['코드 리뷰 결과', '등급별 배송비 계산', '조건 4건 모두 통과.']],
      after: '선택에 따라 최종 승인 단계로 넘어가거나 문서화로 돌아갑니다' },
    { id: 'stats', type: 'change', status: 'hold', title: '주문 취소 사유 통계 화면의 마감을 1주 늦출까요?',
      project: '주문 서비스', task: '주문 취소 사유 통계 화면', taskHref: '#/task/cancel-stats', by: 'plan', asked: '12월 18일', due: '12월 29일', dueNote: '보류 중',
      blocked: '요건 확정', blockedFor: '4일째', keeps: '추가 조사를 요청해 둔 상태입니다',
      options: [
        { id: 'a', name: '승인: 1월 15일로', sub: '범위는 그대로', people: '통계를 기다리는 운영팀', schedule: '1주 늦어짐', work: '변화 없음', risk: '1월 정기 보고에 못 들어감', undo: '가능. 다시 조정' },
        { id: 'b', name: '반려: 1월 8일 유지', sub: '기간 비교 기능을 뺌', people: '없음', schedule: '마감 유지', work: '범위 약 30% 감소', risk: '기간 비교는 다음 업무로 넘어감', undo: '가능. 후속 업무로 추가' },
      ],
      rec: 'b', recWhy: '운영팀이 1월 정기 보고에 쓰려는 화면이라 날짜를 지키는 쪽이 요구에 맞습니다.',
      sources: [['운영 회의록', '1월 정기 보고', '취소 사유 통계는 1월 둘째 주 보고에 쓴다.']],
      after: '요건 확정 단계가 끝나고 기획을 시작합니다' },
  ];

  const reqHref = r => `#/decisions${r.id === 'invite' ? '' : '/' + r.id}`;

  const viewDecisions = r => q => {
    const pick = q.get('pick') || r.rec;
    const isCustom = pick === 'custom';
    const picked = r.options.find(o => o.id === pick) || r.options[0];
    const type = REQ_TYPES[r.type];
    const rows = Object.entries(REQ_ROW_LABELS);
    const open = REQUESTS.filter(x => x.status === 'open' || x.status === 'investigating');
    const hold = REQUESTS.filter(x => x.status === 'hold');
    const done = REQUESTS.filter(x => x.status === 'answered');
    const item = x => `<a class="inbox__item" href="${reqHref(x)}" ${x.id === r.id ? 'aria-current="true"' : ''}>
        <span class="inbox__top"><span class="tag tag--${x.type}">${REQ_TYPES[x.type].name}</span><em class="${x.late ? 'is-late' : ''}">${x.status === 'answered' ? '확정됨' : x.status === 'investigating' ? '추가 조사 요청' : `기한 ${x.due}, ${x.dueNote}`}</em></span>
        <strong>${x.title}</strong>
        <span class="inbox__meta"><span>${x.project}</span><span>멈춘 단계: ${x.blocked}</span>${who(x.by)}</span>
      </a>`;
    const col = o => !isCustom && o.id === picked.id ? 'class="is-picked"' : '';
    const statusBanner = r.status === 'answered' && !r.revising
      ? `<div class="dec-banner dec-banner--ok"><div class="dec-banner__body"><b>답변 확정됨 (v${r.rev || 1}): ${esc(r.answeredText)}</b>${r.answeredNote ? `<p>${esc(r.answeredNote)}</p>` : ''}</div><button class="btn btn--xs" type="button" data-dec-revise="${r.id}">답변 수정</button></div>`
      : r.status === 'investigating'
      ? `<div class="dec-banner dec-banner--turn"><div class="dec-banner__body"><b>추가 조사를 요청했습니다</b><p>${esc(r.feedback)}</p></div></div>`
      : r.status === 'hold' && r.feedback
      ? `<div class="dec-banner dec-banner--hold"><div class="dec-banner__body"><b>보류 중 (자동 승인되지 않습니다)</b><p>${esc(r.feedback)}</p></div></div>`
      : '';
    return `<div class="page page--narrow">
      <div class="pagehead"><h1>내 결정함</h1><span class="scope-pill">전체 프로젝트</span><p class="lede" style="font-size:13px">참여 중인 프로젝트의 답변·리뷰·승인 요청을 한곳에서 처리합니다</p></div>
      <div class="inbox">
        <nav class="panel inbox__list" aria-label="요청 목록">
          <p class="inbox__group">확인 대기 <span class="count count--turn">${open.length}</span></p>
          ${open.map(item).join('')}
          ${hold.length ? `<p class="inbox__group">보류 <span class="count">${hold.length}</span></p>${hold.map(item).join('')}` : ''}
          ${done.length ? `<p class="inbox__group">확정됨 <span class="count">${done.length}</span></p>${done.map(item).join('')}` : ''}
          <p class="inbox__note">알림을 확인하거나 기한이 지나도 승인으로 처리하지 않습니다</p>
        </nav>

        <article class="panel decision">
          <header class="decision__head">
            <div class="step__head"><span class="tag tag--${r.type}">${type.name}</span><span>${r.project}</span><span aria-hidden="true">/</span>${r.taskHref ? `<a href="${r.taskHref}" style="text-decoration:underline;text-underline-offset:3px">${r.task}</a>` : `<span>${r.task}</span>`}
              <span class="tag ${r.late ? 'tag--stop' : 'tag--turn'}">기한 ${r.due}, ${r.dueNote}</span></div>
            <h2>${r.title}</h2>
            <dl class="facts"><div><dt>요청</dt><dd>${who(r.by)}</dd></div><div><dt>요청일</dt><dd>${r.asked}</dd></div>
              ${r.detail ? `<div><a class="btn" href="${r.detail[1]}">${ic('file-diff')}${r.detail[0]}</a></div>` : ''}</dl>
          </header>
          <div class="decision__body">
            ${statusBanner}
            <section>
              <h3><span class="num">1</span>멈춰 있는 것</h3>
              <ul class="effect">
                <li><span class="tag tag--turn">멈춤</span><span><b>${r.blocked}</b> 단계가 ${r.blockedFor} 대기 중입니다</span></li>
                <li><span class="tag">참고</span><span>${r.keeps}</span></li>
              </ul>
            </section>
            <section>
              <h3><span class="num">2</span>선택지 비교</h3>
              <div class="optwrap"><table class="options">
                <thead><tr><th style="width:104px"><span class="sr">비교 항목</span></th>${r.options.map(o => `<th scope="col" ${col(o)}>
                  <label class="opt"><input type="radio" name="option" value="${o.id}" ${!isCustom && o.id === picked.id ? 'checked' : ''}><span class="opt__radio" aria-hidden="true"></span>
                    <span class="opt__name">${o.name}<small>${o.sub}</small>${o.id === r.rec ? '<span class="tag tag--line">AI 추천</span>' : ''}</span></label>
                </th>`).join('')}</tr></thead>
                <tbody>${rows.map(([k, label]) => `<tr><th scope="row">${label}</th>${r.options.map(o => `<td ${col(o)}>${o[k]}</td>`).join('')}</tr>`).join('')}</tbody>
              </table></div>
            </section>
            <section>
              <h3><span class="num">3</span>AI 추천과 이유</h3>
              <p class="recline">${who(r.by)}<span><b>${r.options.find(o => o.id === r.rec).name}</b> ${r.recWhy}</span></p>
            </section>
            <section>
              <h3><span class="num">4</span>근거</h3>
              <div class="sources" style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr))">${r.sources.map(([t, s, quote]) => `<a class="source" href="${reqHref(r)}" data-toast="${SRC_SOON}"><div class="source__title">${ic('file-text')}${t} <span>${s}</span></div><blockquote>${quote}</blockquote></a>`).join('')}</div>
            </section>
            <section>
              <h3><span class="num">5</span>답변</h3>
              <div class="answerform">
                <div class="answer__mode" role="radiogroup" aria-label="답변 방식">
                  <label><input type="radio" name="ansmode" value="${picked.id}" ${!isCustom ? 'checked' : ''}><span>선택한 안으로 답변: ${picked.name}</span></label>
                  <label><input type="radio" name="ansmode" value="custom" ${isCustom ? 'checked' : ''}><span>직접 답변 작성</span></label>
                </div>
                <fieldset class="scope"><legend>적용 범위</legend>${type.scopes.map((s, i) => `<label><input type="radio" name="scope" ${i === 0 ? 'checked' : ''}><span>${s}</span></label>`).join('')}</fieldset>
                <label class="field">
                  <span>${isCustom ? '직접 답변 <b class="req">필수</b>' : '사유 또는 조건 <small>선택. 추가 조사를 요청할 때는 틀린 전제나 확인할 내용을 적습니다</small>'}</span>
                  <textarea id="dec-reason" name="reason" autocomplete="off" placeholder="${isCustom ? '선택지에 없는 제3의 기준이나 예외 조건을 직접 적어 주세요…' : '예외 조건을 덧붙이거나, 전제가 틀렸다면 무엇을 다시 확인할지 적어 주세요…'}">${esc(r.draftReason || '')}</textarea>
                </label>
              </div>
            </section>
            <div class="answer">
              <button class="btn btn--turn btn--lg" type="button" data-dec-confirm="${r.id}">${r.revising ? '수정된 답변 확정' : '답변 확정'}</button>
              <button class="btn btn--lg" type="button" data-dec-investigate="${r.id}">추가 조사 요청</button>
              <button class="btn btn--quiet btn--lg" type="button" data-dec-hold="${r.id}">보류</button>
              <p class="answer__after">답변하면 ${r.after}. 답변한 사람, 시각, 내용이 업무에 남고, 나중에 정정해도 이전 기록은 보존됩니다</p>
            </div>
            ${(r.history || []).length ? `<section>
              <h3>이전 결정 기록</h3>
              <ul class="notes-list">${r.history.map(h => `<li class="note-item"><div class="note-item__head"><b>v${h.rev}</b><span>${esc(h.text)}</span><time>${esc(h.time)}</time></div>${h.note ? `<p>${esc(h.note)}</p>` : ''}</li>`).join('')}</ul>
            </section>` : ''}
          </div>
        </article>
      </div>
    </div>`;
  };

  /* ---------- 팀: 사람과 AI를 한 목록에 ---------- */

  const TEAM = [
    { id: 'yuna', work: '초대 링크 만료 시간 단축', href: '#/task/invite', step: '정책 확인', status: '내 확인 2건', kind: 'turn', note: '답변 1건, 문서 리뷰 1건', link: '#/decisions', env: '웹', count: 3 },
    { id: 'dohyun', work: '주문 목록 커서 페이지네이션 전환', step: '개발', status: '작업 중', kind: 'run', note: '12분 전 업데이트. 리뷰 요청 1건 대기', env: '개발 서버 A', envNote: 'Claude Code 직접 연결', count: 3 },
    { id: 'haram', work: '배송지 변경 실패 응답 문구 통일', step: '요건 정리', status: '시작 전', kind: 'idle', note: '12월 30일 마감', env: '웹', count: 2 },
    { id: 'dev', work: '초대 링크 만료 시간 단축', href: '#/task/invite', step: '사전 조사', status: '작업 중', kind: 'run', note: '38분째. 개발 단계는 답변 대기', env: '개발 서버 A', envNote: '컨텍스트 62%', ctx: 62, count: 3 },
    { id: 'review', work: '쿠폰 중복 적용 차단', step: '코드 리뷰', status: '작업 중', kind: 'run', note: '12분째. 조건 4건 중 2건 확인', env: '개발 서버 A', envNote: '컨텍스트 41% 추정', ctx: 41, count: 1 },
    { id: 'qa', work: '재고 차감 동시성 테스트 보강', step: '개발', status: '연결 끊김', kind: 'stop', note: '4분째 응답 없음. 작업 종료 여부 미확인', env: '개발 서버 B', envNote: '컨텍스트 78%', ctx: 78, count: 1 },
    { id: 'docs', work: '회원 등급별 무료 배송 기준 변경', href: '#/wiki/review', step: '문서화', status: '리뷰 대기', kind: 'idle', note: '변경안을 올리고 사람 리뷰를 기다림', env: '개발 서버 A', envNote: '컨텍스트 확인 불가', count: 1 },
    { id: 'plan', work: null, status: '대기 중', kind: 'idle', note: '배정된 단계 없음', env: '개발 서버 A', count: 1 },
  ];

  const viewTeam = q => {
    const type = q.get('type') || 'all';
    const rows = TEAM.filter(m => type === 'all' || (type === 'ai') === Boolean(PERSONAS[m.id]));
    const tab = (id, label, n) => `<a href="#/team${id === 'all' ? '' : '?type=' + id}" ${type === id ? 'aria-current="page"' : ''}>${label} <span class="count">${n}</span></a>`;
    return `<div class="page">
    <div class="pagehead"><h1>팀</h1>
      <nav class="seg" aria-label="팀원 구분">${tab('all', '전체', TEAM.length)}${tab('human', '사람', 3)}${tab('ai', 'AI', 5)}</nav>
      <div class="pagehead__actions">
        <a class="btn" href="#/settings/ai">${ic('settings')}AI 팀원 설정</a>
        <a class="btn btn--primary" href="#/settings/members">팀원 초대</a>
      </div>
    </div>

    <div class="teamgrid">
      <section class="panel tablewrap" aria-label="팀원 목록">
        <table class="table roster">
          <thead><tr><th scope="col">팀원</th><th scope="col">지금 하는 일</th><th scope="col">상태</th><th scope="col">작업 환경</th><th scope="col">맡은 업무</th></tr></thead>
          <tbody>
            ${rows.map(m => {
              const ai = PERSONAS[m.id];
              const p = ai || PEOPLE[m.id];
              const status = `<span class="statecell statecell--${m.kind}">${m.kind === 'turn' ? dia : m.kind === 'stop' ? ic('unplug') : ''}${m.status}</span>`;
              return `<tr>
                <td><span class="who"><span class="av ${ai ? 'av--ai' : ''}" data-w="${m.id}" aria-hidden="true">${p.glyph}</span><span>${p.name}${m.id === ME ? ' <span class="count">나</span>' : ''}<small>${ai ? 'AI, ' + ai.tool : p.role}</small></span></span></td>
                <td class="roster__work">${m.work ? `${m.href ? `<a href="${m.href}">${m.work}</a>` : m.work}<small>${m.step}</small>` : '<span style="color:var(--text-3)">없음</span>'}</td>
                <td>${m.link ? `<a href="${m.link}">${status}</a>` : status}<small>${m.note}</small></td>
                <td>${m.env}${m.envNote ? `<small>${m.envNote}</small>` : ''}${m.ctx ? `<span class="meter ${m.ctx > 75 ? 'meter--warn' : ''}" style="width:96px;margin-top:4px" role="img" aria-label="컨텍스트 ${m.ctx}% 사용"><i style="width:${m.ctx}%"></i></span>` : ''}</td>
                <td>${m.count}건</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </section>

      <aside>
        <section class="panel">
          <header class="panel__head"><h2>개발 서버</h2></header>
          <ul class="servers">
            <li><div class="servers__name"><span class="dot dot--ok" aria-hidden="true"></span>개발 서버 A<span class="tag">기본</span></div><p>연결됨. AI 4, 직접 연결 1</p></li>
            <li><div class="servers__name"><span class="dot dot--stop" aria-hidden="true"></span>개발 서버 B<span class="tag tag--stop">연결 끊김</span></div><p>14시 2분부터 응답 없음. 새 작업 배정 중단</p></li>
          </ul>
        </section>

        <section class="panel" style="margin-top:16px">
          <header class="panel__head"><h2>오늘 AI 사용량</h2><span class="panel__note">12월 22일</span></header>
          <div class="panel__body usage">
            <div class="usage__row">
              <div class="usage__top"><span>업무에 걸린 시간</span><b>7시간 40분</b></div>
              <div class="usage__split" role="img" aria-label="AI 작업 3시간 12분, 사람 답변 대기 4시간 28분"><i style="width:42%"></i><i style="width:58%"></i></div>
              <div class="usage__key"><span><i></i>AI 작업 3시간 12분</span><span><i></i>사람 답변 대기 4시간 28분</span></div>
            </div>
            <div class="usage__row">
              <div class="usage__top"><span>토큰</span><small>실측</small><b>184만 / 300만</b></div>
              <span class="meter" role="img" aria-label="토큰 한도의 61% 사용"><i style="width:61%"></i></span>
            </div>
            <div class="usage__row">
              <div class="usage__top"><span>재시도</span><b>2 / 6회</b></div>
              <span class="meter" role="img" aria-label="재시도 한도의 33% 사용"><i style="width:33%"></i></span>
            </div>
            <p style="font-size:12px;color:var(--text-3)">비용은 각자 연결한 계정의 제공사 내역에서 확인합니다</p>
          </div>
        </section>
      </aside>
    </div>
  </div>`;
  };

  /* ---------- Wiki: 폴더 트리와 문서 ---------- */

  // 정리된 설명도, 회의록 같은 원문도 모두 Wiki의 폴더 안에 둔다
  const TREE = [
    { name: '서비스 개요', items: [{ name: '주문 서비스 한눈에 보기' }, { name: '용어집' }] },
    { name: '주문', open: true, items: [
      { name: '주문 상태 흐름' },
      { name: '주문 취소와 환불' },
      { name: '결제', open: true, items: [{ name: '결제 실패 재시도' }, { name: '쿠폰 중복 적용' }] },
    ] },
    { name: '배송과 요금', open: true, items: [{ name: '무료 배송 기준', key: 'shipping', href: '#/wiki', draft: true }, { name: '배송지 변경' }, { name: '배송 추적' }] },
    { name: '회원과 권한', items: [{ name: '초대 링크 만료' }, { name: '초대 수락 시 권한 확인' }] },
    { name: '개발 가이드', items: [{ name: 'API 오류 응답 규칙' }, { name: '브랜치와 PR 규칙' }, { name: '테스트 작성 기준' }] },
    { name: '회의록', open: true, items: [{ name: '12월 배송 정책 회의록', key: 'minutes', href: '#/wiki/minutes' }, { name: '초대 정책 회의록' }, { name: '운영 회의록' }, { name: '10월 배송 정책 회의록' }] },
    { name: '요구사항', items: [{ name: '주문 서비스 요구사항' }, { name: '쿠폰 정책 요구사항' }] },
    { name: '설계', items: [{ name: '주문 목록 조회 설계' }, { name: '재고 차감 동시성 설계' }] },
    { name: '작업 보고서', items: [{ name: '코드 리뷰 결과: 등급별 배송비 계산' }, { name: '초대 내역 집계' }, { name: '초대 수락 시 권한 재검사 작업 보고' }] },
  ];
  const countDocs = x => x.items ? x.items.reduce((a, c) => a + countDocs(c), 0) : 1;
  const hasKey = (x, key) => x.key === key || (x.items || []).some(c => hasKey(c, key));
  const ONLY_DOC = '이번 시안에는 ‘무료 배송 기준’과 ‘12월 배송 정책 회의록’만 본문이 있습니다';

  let treeCur = '';
  const treeNode = x => {
    if (x.items) {
      return `<li><details ${x.open || hasKey(x, treeCur) ? 'open' : ''}><summary>${ic('chevron-right', 'tree__caret')}${ic('folder')}<span>${x.name}</span><span class="count">${countDocs(x)}</span></summary>
        <ul>${x.items.map(treeNode).join('')}</ul></details></li>`;
    }
    const attrs = x.href ? `href="${x.href}" ${x.key === treeCur ? 'aria-current="page"' : ''}` : `href="#/wiki/all" data-toast="${ONLY_DOC}"`;
    return `<li><a ${attrs}>${ic('file-text')}<span>${x.name}</span>${x.draft ? `<i class="dia" title="리뷰 대기 중인 변경안 있음"></i><span class="sr">변경안 리뷰 대기</span>` : ''}</a></li>`;
  };

  const wikiTree = cur => {
    treeCur = cur;
    return `<nav class="panel tree" aria-label="Wiki 문서 트리">
      <div class="tree__head">
        <a class="tree__search" href="#/search">${ic('search')}<span>문서 검색</span></a>
        <button class="iconbtn" type="button" aria-label="새 문서" data-toast="새 문서 만들기는 이번 시안에 포함되지 않았습니다">${ic('plus')}</button>
      </div>
      <ul class="tree__list">
        <li><a class="tree__home" href="#/wiki/home" ${cur === 'home' ? 'aria-current="page"' : ''}>${ic('layout-dashboard')}<span>Wiki 홈</span></a></li>
        <li><a class="tree__home" href="#/wiki/all" ${cur === 'all' ? 'aria-current="page"' : ''}>${ic('list')}<span>모든 문서</span><span class="count">${TREE.reduce((a, x) => a + countDocs(x), 0)}</span></a></li>
        ${TREE.map(treeNode).join('')}
      </ul>
    </nav>`;
  };

  const figBranch = (y, cond, result) => `
    <path class="fg-line" d="M12 ${y - 12}Q12 ${y} 24 ${y}H170"/>
    <circle class="fg-end" cx="176" cy="${y}" r="5"/>
    <text class="fg-cond" x="30" y="${y - 11}">${cond}</text>
    <text class="fg-strong" x="190" y="${y + 4}">${result}</text>`;

  const figPub = (h = 184, last = 160) => `<svg viewBox="0 0 300 ${h}" role="img" aria-label="회원 등급과 주문 금액을 확인한다. 정회원 이상이 3만 원 이상 주문하면 무료 배송, 그 밖의 주문은 배송비 3,000원이다.">
    <path class="fg-line" d="M12 16V${last - 12}"/>
    <circle class="fg-node" cx="12" cy="16" r="5"/><text class="fg-strong" x="26" y="20">회원 등급과 주문 금액 확인</text>
    ${figBranch(68, '정회원 이상, 3만 원 이상', '무료 배송')}
    ${figBranch(last, '그 밖의 주문', '배송비 3,000원')}
  </svg>`;

  const figDraft = `<svg viewBox="0 0 300 184" role="img" aria-label="회원 등급과 주문 금액을 확인한다. 정회원 이상이 3만 원 이상 주문하면 무료 배송이다. 새로 추가된 분기: 준회원이 1월 1일 이후 5만 원 이상 주문하면 무료 배송이다. 그 밖의 주문은 배송비 3,000원이다.">
    <rect class="fg-newbg" x="22" y="86" width="278" height="42" rx="6"/>
    <path class="fg-line" d="M12 16V148"/>
    <circle class="fg-node" cx="12" cy="16" r="5"/><text class="fg-strong" x="26" y="20">회원 등급과 주문 금액 확인</text>
    ${figBranch(68, '정회원 이상, 3만 원 이상', '무료 배송')}
    <g class="fg-new">${figBranch(114, '준회원, 5만 원 이상, 1월 1일 주문부터', '무료 배송')}</g>
    ${figBranch(160, '그 밖의 주문', '배송비 3,000원')}
  </svg>`;

  const WIKI_DOC = {
    concl: '무료 배송은 정회원 이상의 3만 원 이상 주문에 적용됩니다. 그 밖의 주문에는 배송비 3,000원이 붙습니다.',
    why: '배송비 부담이 큰 소액 주문을 줄이려고 등급과 금액 기준을 함께 두었습니다.',
    state: '테스트를 통과했고 11월 3일 배포부터 적용 중입니다.',
    next: '배송비 문의에는 회원 등급과 주문 금액을 확인해 안내하세요.',
    edited: false,
  };
  const WIKI_DRAFT = {
    new: '1월 1일 주문부터는 준회원도 5만 원 이상 주문하면 무료로 배송합니다.',
    why2: '준회원은 첫 구매를 배송비 단계에서 포기하는 경우가 많아 금액 기준을 높여 포함했습니다.',
    state: '정회원 기준은 11월 3일부터 적용 중입니다. 준회원 기준은 테스트를 통과했지만 배포 기록이 없어 실제 적용 여부는 확인되지 않았습니다.',
    next: '준회원 고객에게 안내하기 전에 출시 담당자에게 적용 여부를 확인하고, 주문일이 1월 1일 이후인지 확인하세요.',
    humanEdited: false,
    published: false,
    reviseRequests: [],
  };

  const viewWiki = () => `<div class="page wikipage">
    <div class="wiki">
      ${wikiTree('shipping')}

      <article class="panel wikidoc">
        <nav class="crumbs" aria-label="위치">${ic('folder')}<span>배송과 요금</span><span aria-hidden="true">/</span><span>무료 배송 기준</span></nav>
        <header class="wikidoc__head">
          <h1>무료 배송 기준</h1>
          <div class="pagehead__actions">
            <button class="btn" type="button" data-toast="변경 이력은 이번 시안에 포함되지 않았습니다">${ic('history')}이력</button>
            <button class="btn ${uiState.wikiEdit ? 'btn--primary' : ''}" type="button" data-wiki-edit-toggle="1">${ic('pencil')}${uiState.wikiEdit ? '편집 닫기' : '편집'}</button>
          </div>
        </header>
        <p class="wikidoc__meta"><span class="tag">v3</span><span>11월 4일 게시</span><span>작성</span>${who('docs')}<span>승인</span>${who('yuna')}${WIKI_DOC.edited ? ' <span class="tag tag--ok">사람 수정 반영</span>' : ''}</p>

        <a class="notice" href="#/wiki/review">${dia}<span><b>변경안 v4가 내 리뷰를 기다리고 있습니다.</b> 준회원 무료 배송 기준을 추가하는 내용입니다</span><span class="notice__go">변경안 보기${ic('chevron-right')}</span></a>

        ${uiState.wikiEdit ? `<div class="inline-box" style="margin-top:20px">
          <div class="inline-box__head"><span>문서 직접 편집</span><small>사람이 고친 문단은 이후 AI 초안이 올라와도 덮어쓰지 않고 우선 보존합니다</small></div>
          <div class="edit-prose">
            <label>결론<textarea id="wd-concl" autocomplete="off">${esc(WIKI_DOC.concl)}</textarea></label>
            <label>결정 이유<textarea id="wd-why" autocomplete="off">${esc(WIKI_DOC.why)}</textarea></label>
            <label>현재 상태<textarea id="wd-state" autocomplete="off">${esc(WIKI_DOC.state)}</textarea></label>
            <label>문의가 왔을 때<textarea id="wd-next" autocomplete="off">${esc(WIKI_DOC.next)}</textarea></label>
          </div>
          <div class="inline-box__actions">
            <button class="btn btn--primary" type="button" data-wiki-edit-save="1">수정본 저장</button>
            <button class="btn btn--quiet" type="button" data-wiki-edit-toggle="1">취소</button>
          </div>
        </div>` : `<div class="prose">
          <h2 id="w-concl">결론</h2>
          <p>${esc(WIKI_DOC.concl)}</p>
          <h2 id="w-why">결정 이유</h2>
          <p>${esc(WIKI_DOC.why)}</p>
          <h2 id="w-state">현재 상태</h2>
          <p>${esc(WIKI_DOC.state)}</p>
          <h2 id="w-next">문의가 왔을 때</h2>
          <p>${esc(WIKI_DOC.next)}</p>
          <h2 id="w-flow">적용 순서</h2>
          <figure class="fig fig--doc">${figPub(140, 116)}<figcaption>무료 배송 여부를 정하는 순서</figcaption></figure>
          <h2 id="w-src">근거</h2>
          <div class="sources">
            <a class="source" href="#/wiki" data-toast="${SRC_SOON}"><div class="source__title">${ic('file-text')}10월 배송 정책 회의록 <span>등급별 기준</span></div><blockquote>정회원 이상은 3만 원 이상 주문에 무료 배송을 적용한다.</blockquote></a>
            <a class="source" href="#/wiki" data-toast="${SRC_SOON}"><div class="source__title">${ic('git-pull-request')}무료 배송 기준 적용 <span>코드 리뷰 통과, 11월 3일 배포</span></div></a>
          </div>
        </div>`}
      </article>

      <aside class="wikiside">
        <section>
          <h2>이 문서에서</h2>
          <ul class="toc">
            <li><a href="#w-concl">결론</a></li><li><a href="#w-why">결정 이유</a></li><li><a href="#w-state">현재 상태</a></li>
            <li><a href="#w-next">문의가 왔을 때</a></li><li><a href="#w-flow">적용 순서</a></li><li><a href="#w-src">근거</a></li>
          </ul>
        </section>
        <section>
          <h2>관련 업무</h2>
          <ul class="rel">
            <li><a href="#/task/shipping">${dia}<span>회원 등급별 무료 배송 기준 변경<small>문서 리뷰 대기</small></span></a></li>
            <li><a href="#/wiki" data-toast="${NO_TASK}">${ic('check')}<span>무료 배송 기준 적용<small>11월 3일 완료</small></span></a></li>
          </ul>
        </section>
        <section>
          <h2>같은 폴더</h2>
          <ul class="rel">
            <li><a href="#/wiki" data-toast="${ONLY_DOC}">${ic('file-text')}<span>배송지 변경</span></a></li>
            <li><a href="#/wiki" data-toast="${ONLY_DOC}">${ic('file-text')}<span>배송 추적</span></a></li>
          </ul>
        </section>
      </aside>
    </div>
  </div>`;

  /* ---------- Wiki: 변경안 리뷰 ---------- */

  const EVID = {
    new: { title: '결정: 준회원 무료 배송 포함', meta: '서윤아가 12월 15일 확정', quote: '준회원은 5만 원 이상 주문부터 적용하고 1월 1일 주문부터 시행한다.',
      src: [['12월 배송 정책 회의록', '준회원 적용 범위'], ['코드 리뷰 결과', '등급별 배송비 계산 4건 통과']] },
    why2: { title: '12월 배송 정책 회의록', meta: '첫 구매 이탈', quote: '준회원의 첫 구매 이탈이 배송비 단계에서 가장 많다. 금액 기준을 높여 포함하는 안으로 정리.',
      src: [['12월 배송 정책 회의록', '첫 구매 이탈']] },
    state: { title: '코드 리뷰 결과: 등급별 배송비 계산', meta: '리뷰 담당이 12월 21일 통과 처리', quote: '조건 4건 모두 통과. 대상 커밋 이후 배포 기록은 찾지 못함.',
      src: [['코드 리뷰 결과', '등급별 배송비 계산 4건 통과'], ['배포 기록', '11월 3일 릴리스가 마지막']] },
    next: { title: '12월 배송 정책 회의록', meta: '고객 안내', quote: '시행 전 문의에는 적용 여부를 출시 담당자에게 확인하고 답한다.',
      src: [['12월 배송 정책 회의록', '고객 안내']] },
    concl: { title: '결정: 정회원 무료 배송 기준', meta: '서윤아가 10월 28일 확정', quote: '정회원 이상은 3만 원 이상 주문에 무료 배송을 적용한다.',
      src: [['10월 배송 정책 회의록', '등급별 기준']] },
    why: { title: '10월 배송 정책 회의록', meta: '소액 주문', quote: '배송비 부담이 큰 소액 주문 비중을 줄이는 것이 목적.',
      src: [['10월 배송 정책 회의록', '소액 주문']] },
  };

  let curSent = 'new';
  const sent = (k, text, mod = '') => `<span class="sent ${mod ? 'sent--' + mod : ''} ${k === curSent ? 'is-on' : ''}" data-k="${k}" tabindex="0" role="button">${mod === 'del' ? '<span class="sr">삭제: </span>' : mod === 'ins' ? '<span class="sr">추가: </span>' : ''}${text}</span>`;

  const evidence = k => {
    const e = EVID[k];
    return `<header class="panel__head"><h2>선택한 문장의 근거</h2></header>
      <div class="evi__quote"><b>${e.title}</b>${e.quote}<div class="count" style="margin-top:6px">${e.meta}</div></div>
      <div class="sources">${e.src.map(([t, s]) => `<a class="source" href="#/wiki/review" data-toast="${SRC_SOON}"><div class="source__title">${ic('file-text')}${t}</div><blockquote style="padding-left:20px">${s}</blockquote></a>`).join('')}</div>`;
  };

  const viewWikiReview = q => {
    const k = q.get('s') || 'new';
    curSent = k;
    const show = q.get('show') || 'draft';
    const stateHtml = esc(WIKI_DRAFT.state).replace('실제 적용 여부는 확인되지 않았습니다.', '<span class="unverified">실제 적용 여부는 확인되지 않았습니다.</span>');
    return `<div class="page">
      <nav class="crumbs" aria-label="위치"><a href="#/wiki">${ic('arrow-left')}Wiki</a><span aria-hidden="true">/</span><span>배송과 요금</span><span aria-hidden="true">/</span><a href="#/wiki">무료 배송 기준</a><span aria-hidden="true">/</span><span>변경안 v4</span></nav>
      <header class="taskhead" style="margin-bottom:12px">
        <div><h1>무료 배송 기준 변경안 리뷰</h1></div>
        <div class="pagehead__actions">
          <button class="btn btn--lg" type="button" data-wr-revise-toggle="1">수정 요청</button>
          <button class="btn btn--turn btn--lg" type="button" data-wr-publish="1">${WIKI_DRAFT.published ? 'v4 게시됨' : '승인하고 v4 게시'}</button>
        </div>
      </header>
      <div class="reviewbar">
        <span class="tag ${WIKI_DRAFT.published ? 'tag--ok' : 'tag--turn'}">${WIKI_DRAFT.published ? ic('check') + 'v4 게시됨' : dia + '내 리뷰 대기'}</span>
        <span>작성</span>${who('docs')}
        <span>관련 업무 <a href="#/task/shipping" style="text-decoration:underline;text-underline-offset:3px">회원 등급별 무료 배송 기준 변경</a></span>
        <span class="tag tag--ok">${ic('check')}코드 리뷰 통과</span>
        ${WIKI_DRAFT.humanEdited ? '<span class="tag tag--ok">사람 수정 반영</span>' : ''}
        <span class="diffkey" aria-hidden="true"><span><i class="k-del"></i>삭제</span><span><i class="k-ins"></i>추가</span></span>
      </div>

      ${uiState.wikiReviseOpen ? `<div class="inline-box" style="margin-bottom:16px">
        <div class="inline-box__head"><span>틀린 내용 지적 및 수정 요청</span><small>요청을 보내도 현재 게시된 v3는 그대로 유지됩니다</small></div>
        <label class="field"><span class="sr">수정 요청 내용</span><textarea id="wr-revise-input" autocomplete="off" placeholder="사실과 다르거나 고쳐야 할 문장·그림 분기를 적어 주세요…"></textarea></label>
        <div class="inline-box__actions">
          <button class="btn btn--primary" type="button" data-wr-revise-send="1">수정 요청 보내기</button>
          <button class="btn btn--quiet" type="button" data-wr-revise-toggle="1">취소</button>
        </div>
      </div>` : ''}

      ${WIKI_DRAFT.reviseRequests.length ? `<div class="dec-banner dec-banner--turn" style="margin-bottom:16px">
        <div class="dec-banner__body"><b>수정 요청 ${WIKI_DRAFT.reviseRequests.length}건 기록됨 (현재 v3 유지 중)</b>
          <p>${esc(WIKI_DRAFT.reviseRequests[0])}</p>
        </div>
      </div>` : ''}

      <div class="seg panestabs" role="group" aria-label="비교할 버전">
        <a href="#/wiki/review?show=pub&s=${k}" ${show === 'pub' ? 'aria-current="page"' : ''}>현재 v3</a>
        <a href="#/wiki/review?show=draft&s=${k}" ${show === 'draft' ? 'aria-current="page"' : ''}>변경안 v4</a>
      </div>

      <div class="review" data-show="${show}">
        <section class="panel pane pane--pub" aria-labelledby="pane-pub">
          <header class="pane__head"><h2 id="pane-pub">현재 v3</h2><small>11월 4일 게시</small></header>
          <div class="pane__body doc">
            <h3>결론</h3>
            <p>${sent('concl', '무료 배송은 정회원 이상의 3만 원 이상 주문에 적용됩니다.')}</p>
            <h3>결정 이유</h3>
            <p>${sent('why', '배송비 부담이 큰 소액 주문을 줄이려고 등급과 금액 기준을 함께 두었습니다.')}</p>
            <h3>현재 상태</h3>
            <p>${sent('state', '테스트를 통과했고 11월 3일 배포부터 적용 중입니다.', 'del')}</p>
            <h3>문의가 왔을 때</h3>
            <p>${sent('next', '배송비 문의에는 회원 등급과 주문 금액을 확인해 안내하세요.', 'del')}</p>
            <figure class="fig">${figPub()}<figcaption>무료 배송 여부를 정하는 순서</figcaption></figure>
          </div>
        </section>

        <section class="panel pane pane--draft" aria-labelledby="pane-draft">
          <header class="pane__head"><h2 id="pane-draft">변경안 v4</h2><small>오늘 11시 12분 요청</small>
            <button class="btn btn--quiet btn--xs" type="button" style="margin-left:8px" data-wr-edit-toggle="1">${ic('pencil')}${uiState.wikiDraftEdit ? '편집 닫기' : '문장 직접 고치기'}</button></header>
          <div class="pane__body doc">
            ${uiState.wikiDraftEdit ? `<div class="edit-prose">
              <p style="font-size:12px;color:var(--text-3)">사람이 직접 고친 문단은 AI 초안보다 우선 보존됩니다.</p>
              <label>결론 (추가 문장)<textarea id="wrd-new" autocomplete="off">${esc(WIKI_DRAFT.new)}</textarea></label>
              <label>결정 이유 (추가 문장)<textarea id="wrd-why2" autocomplete="off">${esc(WIKI_DRAFT.why2)}</textarea></label>
              <label>현재 상태<textarea id="wrd-state" autocomplete="off">${esc(WIKI_DRAFT.state)}</textarea></label>
              <label>문의가 왔을 때<textarea id="wrd-next" autocomplete="off">${esc(WIKI_DRAFT.next)}</textarea></label>
              <div class="inline-box__actions">
                <button class="btn btn--primary" type="button" data-wr-edit-save="1">수정한 내용 반영</button>
                <button class="btn btn--quiet" type="button" data-wr-edit-toggle="1">취소</button>
              </div>
            </div>` : `
            <h3>결론</h3>
            <p>${sent('concl', '무료 배송은 정회원 이상의 3만 원 이상 주문에 적용됩니다.')} ${sent('new', esc(WIKI_DRAFT.new), 'ins')}</p>
            <h3>결정 이유</h3>
            <p>${sent('why', '배송비 부담이 큰 소액 주문을 줄이려고 등급과 금액 기준을 함께 두었습니다.')} ${sent('why2', esc(WIKI_DRAFT.why2), 'ins')}</p>
            <h3>현재 상태</h3>
            <p>${sent('state', stateHtml, 'ins')}</p>
            <h3>문의가 왔을 때</h3>
            <p>${sent('next', esc(WIKI_DRAFT.next), 'ins')}</p>
            <figure class="fig">${figDraft}<figcaption>무료 배송 여부를 정하는 순서. 준회원 분기가 추가됨</figcaption></figure>
            `}
          </div>
        </section>

        <aside class="evi">
          <section class="panel" id="evidence" aria-live="polite">${evidence(k)}</section>
          <section class="panel" style="margin-top:16px">
            <header class="panel__head"><h2>게시 전 체크</h2></header>
            <ul class="gate">
              <li>${ic('check')}<span>근거 문서 2건을 지금도 열람할 수 있음</span></li>
              <li>${ic('check')}<span>코드 리뷰 결과가 유효함</span><small>리뷰한 커밋 <span class="mono">a41c9e2</span> 이후 변경 없음</small></li>
              <li>${ic('check')}<span>v3 게시 뒤 다른 수정 없음</span></li>
              <li class="is-open">${ic('circle-help')}<span>배포 기록 없음</span><small>본문에 미확인으로 표시한 채 게시됩니다</small></li>
            </ul>
          </section>
        </aside>
      </div>
    </div>`;
  };

  /* ---------- 폼 조각 ---------- */

  const frow = (label, control, hint = '') => `<div class="frow"><span class="frow__label">${label}</span><div class="frow__ctl">${control}${hint ? `<small>${hint}</small>` : ''}</div></div>`;
  const inp = (name, value, label, extra = '') => `<input class="inp" name="${name}" value="${value}" aria-label="${label}" autocomplete="off" ${extra}>`;
  const sel = (name, opts, cur, label) => `<select class="inp" name="${name}" aria-label="${label}">${opts.map(o => `<option ${o === cur ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
  const chk = (name, label, on, hint = '') => `<label class="chk"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}><span>${label}${hint ? `<small>${hint}</small>` : ''}</span></label>`;
  const radio = (name, label, on, hint = '') => `<label class="chk"><input type="radio" name="${name}" ${on ? 'checked' : ''}><span>${label}${hint ? `<small>${hint}</small>` : ''}</span></label>`;
  const SAVE = '저장은 이번 시안에서 동작하지 않습니다';

  /* ---------- 대시보드 ---------- */

  const taskRow = (t, note, cls = '') => `<li><a href="${taskHref(t)}">
      <span class="rows__mark">${stateMark(t.state.kind)}</span>
      <span class="rows__main"><strong>${t.title}</strong><small class="${cls}">${note}</small></span>
      ${who(t.by)}
    </a></li>`;

  // 최근 14일 동안 하루에 쓰인 시간(시간 단위). 예시 데이터
  const DASH_DAYS = [['12/9', '수'], ['12/10', '목'], ['12/11', '금'], ['12/12', '토'], ['12/13', '일'], ['12/14', '월'], ['12/15', '화'], ['12/16', '수'], ['12/17', '목'], ['12/18', '금'], ['12/19', '토'], ['12/20', '일'], ['12/21', '월'], ['12/22', '화']];
  const DASH_SERIES = [
    { id: 'ai', name: 'AI 작업', values: [2.1, 3.0, 2.6, 0.4, 0, 3.4, 3.8, 2.9, 3.1, 2.4, 0.6, 0.3, 3.6, 3.2] },
    { id: 'human', name: '사람 작업', values: [1.5, 1.2, 2.0, 0, 0, 1.8, 1.4, 2.2, 1.6, 1.9, 0, 0, 1.7, 1.3] },
    { id: 'wait', name: '사람 확인 대기', values: [0.8, 1.6, 2.4, 0, 0, 1.2, 0.6, 2.8, 3.6, 4.4, 0, 0, 5.2, 4.5] },
  ];
  const fmtH = v => `${v.toFixed(1)}시간`;

  // 쌓은 세로 막대: 막대 폭 20, 조각 사이 2px 틈, 맨 위 조각만 위쪽 모서리를 둥글게
  const timeChart = () => {
    const W = 720, H = 292, L = 40, R = 12, T = 20, B = 32;
    const pw = W - L - R, ph = H - T - B, max = 12, band = pw / DASH_DAYS.length, bw = 20;
    const y = v => T + ph * (1 - v / max);
    const ticks = [0, 4, 8, 12];
    const cols = DASH_DAYS.map(([d, wd], i) => {
      const x = L + band * i + (band - bw) / 2;
      let acc = 0;
      const parts = DASH_SERIES.map(s => ({ s, v: s.values[i] })).filter(p => p.v > 0);
      const total = parts.reduce((a, p) => a + p.v, 0);
      const marks = parts.map((p, k) => {
        const y0 = y(acc) - (k ? 2 : 0);
        acc += p.v;
        const y1 = y(acc), h = Math.max(y0 - y1, 1);
        if (k === parts.length - 1 && h > 5) {
          return `<path class="viz-${p.s.id}" d="M${x} ${y1 + h}V${y1 + 4}Q${x} ${y1} ${x + 4} ${y1}H${x + bw - 4}Q${x + bw} ${y1} ${x + bw} ${y1 + 4}V${y1 + h}Z"/>`;
        }
        return `<rect class="viz-${p.s.id}" x="${x}" y="${y1}" width="${bw}" height="${h}"/>`;
      }).join('');
      const last = i === DASH_DAYS.length - 1;
      const tip = [`${d.replace('/', '월 ')}일 (${wd})`, ...DASH_SERIES.map(s => `${s.name} ${fmtH(s.values[i])}`), `합계 ${fmtH(total)}`].join('|');
      return `<g class="viz-col" tabindex="0" role="img" aria-label="${tip.replace(/\|/g, ', ')}" data-tip="${tip}">
        <rect class="viz-hit" x="${L + band * i}" y="${T}" width="${band}" height="${ph}"/>
        ${marks}
        ${last ? `<text class="viz-val" x="${x + bw / 2}" y="${y(total) - 6}">${total.toFixed(1)}</text>` : ''}
        ${i % 2 === 1 || last ? `<text class="viz-tick viz-tick--x ${last ? 'is-now' : ''}" x="${x + bw / 2}" y="${H - 10}">${last ? '오늘' : d}</text>` : ''}
      </g>`;
    }).join('');
    return `<svg class="viz" viewBox="0 0 ${W} ${H}" role="group" aria-label="최근 14일 동안 하루에 쓰인 시간. 평일에는 AI 작업이 3시간 안팎으로 일정하고, 사람 확인 대기는 12월 17일부터 늘어 21일에 5.2시간으로 가장 길었다.">
      ${ticks.map(t => `<line class="viz-grid" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text class="viz-tick" x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join('')}
      <text class="viz-tick" x="${L - 8}" y="10" text-anchor="end">시간</text>
      ${cols}
    </svg>`;
  };

  const timeTable = () => `<details class="vizdata"><summary>표로 보기</summary>
    <div class="tablewrap"><table class="table"><thead><tr><th scope="col">날짜</th>${DASH_SERIES.map(s => `<th scope="col">${s.name}</th>`).join('')}<th scope="col">합계</th></tr></thead>
    <tbody>${DASH_DAYS.map(([d, wd], i) => `<tr><td>${d} (${wd})</td>${DASH_SERIES.map(s => `<td>${s.values[i].toFixed(1)}</td>`).join('')}<td>${DASH_SERIES.reduce((a, s) => a + s.values[i], 0).toFixed(1)}</td></tr>`).join('')}</tbody></table></div></details>`;

  // 단계별 평균 소요일. 단계는 흐름 순서를 그대로 둔다
  const STAGE_DAYS = [
    ['요건 확정', 0.3, 'human'], ['기획', 0.4, 'ai'], ['정책 확인', 2.1, 'human'], ['개발', 1.6, 'ai'],
    ['코드 리뷰', 0.5, 'ai'], ['문서화', 0.3, 'ai'], ['문서 리뷰', 0.9, 'human'], ['최종 승인', 0.7, 'human'],
  ];

  const viewOverview = () => {
    const open = TASKS.filter(t => t.col !== 'done');
    const turns = TASKS.filter(isTurn);
    const stops = TASKS.filter(t => t.state.kind === 'stop');
    const late = TASKS.filter(isLate);
    const soon = open.filter(t => t.due && !isLate(t) && daysLate(t.due) >= -1 && t.state.kind !== 'stop').sort((a, b) => a.due.localeCompare(b.due));
    const total = TASKS.length;
    const n = id => TASKS.filter(t => t.col === id).length;
    const done = n('done');
    const stageMax = Math.max(...STAGE_DAYS.map(s => s[1]));
    const load = Object.entries(TASKS.filter(t => t.col !== 'done' && t.by).reduce((a, t) => ({ ...a, [t.by]: (a[t.by] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);
    const loadMax = Math.max(...load.map(l => l[1]));
    const soonSoft = '필터 선택은 이번 시안에 포함되지 않았습니다';
    return `<div class="page">
      <div class="pagehead"><h1>대시보드</h1>
        <nav class="seg" aria-label="기간">
          <a href="#/dashboard" data-toast="${soonSoft}">7일</a><a href="#/dashboard" aria-current="page">14일</a><a href="#/dashboard" data-toast="${soonSoft}">30일</a>
        </nav>
        <div class="pagehead__actions"><a class="btn" href="#/settings">${ic('settings')}프로젝트 설정</a></div>
      </div>

      <div class="tiles">
        <a class="panel tile" href="#/decisions"><span class="tile__label">${dia}사람 확인 대기</span><b class="tile__value">${turns.length}건</b><span class="tile__delta">평균 1.4일째, 지난주 평균은 0.8일</span></a>
        <a class="panel tile" href="#/task/stock"><span class="tile__label">${ic('unplug')}막힌 업무</span><b class="tile__value">${stops.length}건</b><span class="tile__delta">개발 서버 B 연결 끊김 4분째</span></a>
        <a class="panel tile" href="#/tasks/list"><span class="tile__label">${ic('clock')}지연</span><b class="tile__value">${late.length}건</b><span class="tile__delta">지난주보다 1건 적음</span></a>
        <a class="panel tile" href="#/tasks/board"><span class="tile__label">${ic('check')}이번 주 완료</span><b class="tile__value">2건</b><span class="tile__delta">지난주보다 1건 많음</span></a>
      </div>

      <div class="dashgrid">
        <section class="panel" aria-labelledby="dash-time">
          <header class="panel__head"><h2 id="dash-time">시간이 어디에 쓰였나</h2><span class="panel__note">하루 기준, 최근 14일</span></header>
          <div class="panel__body">
            <ul class="vizlegend">${DASH_SERIES.map(s => `<li><i class="viz-${s.id}"></i>${s.name}</li>`).join('')}</ul>
            ${timeChart()}
            <p class="viznote">${dia}사람 확인 대기가 12월 17일부터 평일마다 AI 작업 시간을 넘었습니다. 가장 오래 기다린 것은 초대 링크 업무의 정책 확인입니다</p>
            ${timeTable()}
          </div>
        </section>

        <section class="panel" aria-labelledby="dash-stage">
          <header class="panel__head"><h2 id="dash-stage">단계별 평균 소요</h2><span class="panel__note">단위: 일</span></header>
          <div class="panel__body">
            <ul class="vizlegend"><li><i class="viz-ai"></i>작업과 AI 리뷰</li><li><i class="viz-wait"></i>사람 확인</li></ul>
            <ol class="hbars">${STAGE_DAYS.map(([name, v, kind]) => `<li tabindex="0" data-tip="${name}|평균 ${v.toFixed(1)}일|${kind === 'human' ? '사람이 확인하는 단계' : '작업과 AI 리뷰 단계'}">
              <span class="hbars__name">${name}</span>
              <span class="hbars__track"><i class="${kind === 'human' ? 'viz-wait' : 'viz-ai'}" style="width:${(v / stageMax * 100).toFixed(1)}%"></i></span>
              <span class="hbars__val">${v.toFixed(1)}</span>
            </li>`).join('')}</ol>
            <p class="viznote">사람이 확인하는 네 단계가 전체 6.8일 중 4.0일입니다</p>
          </div>
        </section>
      </div>

      <div class="dashgrid dashgrid--3">
        <section class="panel">
          <header class="panel__head"><h2>사람 확인 대기</h2><span class="panel__note">${turns.length}건</span>
            <a class="btn btn--quiet" href="#/decisions" style="margin-left:8px">결정함</a></header>
          <ul class="rows">${turns.map(t => taskRow(t, `${stateText(t)}, ${t.state.age}`, 'is-turn')).join('')}</ul>
        </section>

        <section class="panel">
          <header class="panel__head"><h2>주의할 업무</h2><span class="panel__note">막힘, 지연, 마감 임박</span></header>
          <ul class="rows">
            ${stops.map(t => taskRow(t, `${t.state.text}, ${t.state.age}`, 'is-late')).join('')}
            ${late.map(t => taskRow(t, `${date(t.due)} 마감, ${daysLate(t.due)}일 지연`, 'is-late')).join('')}
            ${soon.slice(0, 2).map(t => taskRow(t, `${t.due === TODAY ? '오늘 마감' : date(t.due) + ' 마감'}. ${stateText(t)}`)).join('')}
          </ul>
        </section>

        <section class="panel" aria-labelledby="dash-load">
          <header class="panel__head"><h2 id="dash-load">팀원별 진행 중 업무</h2><a class="btn btn--quiet" href="#/team" style="margin-left:auto">팀</a></header>
          <div class="panel__body">
            <ol class="hbars hbars--who">${load.map(([id, v]) => `<li tabindex="0" data-tip="${nameOf(id)}|진행 중 ${v}건">
              <span class="hbars__name">${who(id)}</span>
              <span class="hbars__track"><i class="viz-ai" style="width:${(v / loadMax * 100).toFixed(1)}%"></i></span>
              <span class="hbars__val">${v}</span>
            </li>`).join('')}</ol>
          </div>
        </section>
      </div>
    </div>`;
  };

  /* ---------- Wiki: 모든 문서, 회의록 본문 ---------- */

  const DOCS = [
    { folder: '배송과 요금', title: '무료 배송 기준', by: 'docs', date: '11월 4일', ver: 3, tasks: 2, href: '#/wiki', draft: true },
    { folder: '배송과 요금', title: '배송지 변경', by: 'docs', date: '11월 12일', ver: 2, tasks: 1 },
    { folder: '회원과 권한', title: '초대 링크 만료', by: 'docs', date: '12월 12일', ver: 3, tasks: 1 },
    { folder: '회원과 권한', title: '초대 수락 시 권한 확인', by: 'docs', date: '12월 19일', ver: 2, tasks: 1 },
    { folder: '주문 / 결제', title: '쿠폰 중복 적용', by: 'haram', date: '12월 8일', ver: 1, tasks: 1 },
    { folder: '회의록', title: '12월 배송 정책 회의록', by: 'haram', date: '12월 15일', ver: 3, tasks: 1, href: '#/wiki/minutes' },
    { folder: '회의록', title: '초대 정책 회의록', by: 'yuna', date: '12월 17일', ver: 2, tasks: 1 },
    { folder: '회의록', title: '운영 회의록', by: 'yuna', date: '12월 10일', ver: 1, tasks: 1 },
    { folder: '요구사항', title: '주문 서비스 요구사항', by: 'yuna', date: '11월 20일', ver: 6, tasks: 5 },
    { folder: '설계', title: '재고 차감 동시성 설계', by: 'dohyun', date: '12월 12일', ver: 4, tasks: 1 },
    { folder: '작업 보고서', title: '코드 리뷰 결과: 등급별 배송비 계산', by: 'review', date: '12월 21일', ver: 1, tasks: 1 },
    { folder: '작업 보고서', title: '초대 내역 집계', by: 'dev', date: '12월 20일', ver: 1, tasks: 1 },
  ];

  const viewWikiAll = () => `<div class="page wikipage">
    <div class="wiki wiki--two">
      ${wikiTree('all')}
      <section>
        <div class="pagehead"><h1>모든 문서</h1><p class="lede" style="font-size:13px">정리된 설명과 회의록, 요구사항, 작업 보고서가 한 곳에 있습니다</p>
          <div class="pagehead__actions"><button class="btn btn--primary" type="button" data-toast="새 문서 만들기는 이번 시안에 포함되지 않았습니다">${ic('plus')}새 문서</button></div>
        </div>
        <div class="panel tablewrap"><table class="table">
          <thead><tr><th scope="col">제목</th><th scope="col">폴더</th><th scope="col">작성</th><th scope="col">수정일</th><th scope="col">버전</th><th scope="col">연결된 업무</th></tr></thead>
          <tbody>${DOCS.map(d => `<tr>
            <td><a class="table__title" href="${d.href || '#/wiki/all'}" ${d.href ? '' : `data-toast="${ONLY_DOC}"`}>${d.title}</a>${d.draft ? ` <span class="tag tag--turn">${dia}변경안 리뷰 대기</span>` : ''}</td>
            <td><span class="stepcell stepcell--idle">${ic('folder')}${d.folder}</span></td>
            <td>${who(d.by)}</td>
            <td>${d.date}</td>
            <td>v${d.ver}</td>
            <td>${d.tasks}건</td>
          </tr>`).join('')}</tbody>
        </table></div>
      </section>
    </div>
  </div>`;

  const para = (id, text, links = '', on = false) => `<div class="para ${on ? 'is-on' : ''}" id="${id}">
      <p>${text}</p>
      ${links ? `<div class="para__links">${links}</div>` : ''}
      <a class="para__add" href="#/tasks/new">${ic('plus')}이 문단으로 업무 만들기</a>
    </div>`;

  const MINUTES_DOC = {
    p1: '준회원은 5만 원 이상 주문부터 적용하고 1월 1일 주문부터 시행한다.',
    p2: '정회원 이상의 기준(3만 원 이상)은 바꾸지 않는다.',
    p3: '준회원의 첫 구매 이탈이 배송비 단계에서 가장 많다. 금액 기준을 높여 포함하는 안으로 정리.',
    p4: '이탈률 수치는 다음 회의 전에 운영팀이 다시 뽑아 공유한다.',
    p5: '시행 전 문의에는 적용 여부를 출시 담당자에게 확인하고 답한다.',
    p6: '1월 둘째 주에 시행 결과를 보고 기준 금액을 다시 본다.',
    edited: false,
  };

  const viewDoc = () => `<div class="page wikipage">
    <div class="wiki">
      ${wikiTree('minutes')}

      <article class="panel wikidoc">
        <nav class="crumbs" aria-label="위치">${ic('folder')}<span>회의록</span><span aria-hidden="true">/</span><span>12월 배송 정책 회의록</span></nav>
        <header class="wikidoc__head">
          <h1>12월 배송 정책 회의록</h1>
          <div class="pagehead__actions">
            <button class="btn" type="button" data-toast="버전 비교는 이번 시안에 포함되지 않았습니다">${ic('history')}이력</button>
            <button class="btn ${uiState.minutesEdit ? 'btn--primary' : ''}" type="button" data-min-edit-toggle="1">${ic('pencil')}${uiState.minutesEdit ? '편집 닫기' : '편집'}</button>
          </div>
        </header>
        <p class="wikidoc__meta"><span class="tag">v3</span><span>12월 15일</span><span>작성</span>${who('haram')}<span>참석 서윤아, 박도현, 이하람</span>${MINUTES_DOC.edited ? ' <span class="tag tag--ok">수정됨</span>' : ''}</p>

        ${uiState.minutesEdit ? `<div class="inline-box" style="margin-top:20px">
          <div class="inline-box__head"><span>회의록 원문 편집</span><small>원문을 고치면 이 문단을 인용한 Wiki 변경안에 검토 표시가 붙습니다</small></div>
          <div class="edit-prose">
            <label>준회원 적용 범위<textarea id="min-p1" autocomplete="off">${esc(MINUTES_DOC.p1)}</textarea></label>
            <label>첫 구매 이탈<textarea id="min-p3" autocomplete="off">${esc(MINUTES_DOC.p3)}</textarea></label>
            <label>고객 안내<textarea id="min-p5" autocomplete="off">${esc(MINUTES_DOC.p5)}</textarea></label>
          </div>
          <div class="inline-box__actions">
            <button class="btn btn--primary" type="button" data-min-edit-save="1">원문 저장</button>
            <button class="btn btn--quiet" type="button" data-min-edit-toggle="1">취소</button>
          </div>
        </div>` : `<div class="prose prose--doc">
          <h2 id="d-scope">준회원 적용 범위</h2>
          ${para('p1', esc(MINUTES_DOC.p1),
            `<a class="tag tag--line" href="#/task/shipping">${ic('square-kanban')}업무: 회원 등급별 무료 배송 기준 변경</a><a class="tag tag--line" href="#/wiki/review">${ic('file-text')}무료 배송 기준 변경안 v4에서 인용</a>`, true)}
          ${para('p2', esc(MINUTES_DOC.p2), `<a class="tag tag--line" href="#/wiki">${ic('file-text')}무료 배송 기준에서 인용</a>`)}
          <h2 id="d-drop">첫 구매 이탈</h2>
          ${para('p3', esc(MINUTES_DOC.p3), `<a class="tag tag--line" href="#/wiki/review">${ic('file-text')}무료 배송 기준 변경안 v4에서 인용</a>`)}
          ${para('p4', esc(MINUTES_DOC.p4))}
          <h2 id="d-guide">고객 안내</h2>
          ${para('p5', esc(MINUTES_DOC.p5), `<a class="tag tag--line" href="#/wiki/review">${ic('file-text')}무료 배송 기준 변경안 v4에서 인용</a>`)}
          <h2 id="d-next">다음 회의</h2>
          ${para('p6', esc(MINUTES_DOC.p6))}
        </div>`}
      </article>

      <aside class="wikiside">
        <section>
          <h2>이 문서에서</h2>
          <ul class="toc"><li><a href="#d-scope">준회원 적용 범위</a></li><li><a href="#d-drop">첫 구매 이탈</a></li><li><a href="#d-guide">고객 안내</a></li><li><a href="#d-next">다음 회의</a></li></ul>
        </section>
        <section>
          <h2>이 문서에서 만든 업무</h2>
          <ul class="rel"><li><a href="#/task/shipping">${dia}<span>회원 등급별 무료 배송 기준 변경<small>문서 리뷰 대기</small></span></a></li></ul>
        </section>
        <section>
          <h2>이 문서를 인용한 문서</h2>
          <ul class="rel">
            <li><a href="#/wiki">${ic('file-text')}<span>무료 배송 기준<small>배송과 요금, 문단 1개 인용</small></span></a></li>
            <li><a href="#/wiki/review">${ic('file-diff')}<span>무료 배송 기준 변경안 v4<small>문단 3개 인용</small></span></a></li>
          </ul>
        </section>
        <section>
          <h2>같은 폴더</h2>
          <ul class="rel">
            <li><a href="#/wiki/minutes" data-toast="${ONLY_DOC}">${ic('file-text')}<span>초대 정책 회의록</span></a></li>
            <li><a href="#/wiki/minutes" data-toast="${ONLY_DOC}">${ic('file-text')}<span>운영 회의록</span></a></li>
          </ul>
        </section>
      </aside>
    </div>
  </div>`;

  /* ---------- 검색 ---------- */

  const HITS = [
    { type: '업무', icon: 'square-kanban', title: '회원 등급별 <mark>무료 배송</mark> 기준 변경', text: '준회원도 5만 원 이상 주문하면 <mark>무료 배송</mark>을 받도록 기준을 바꿉니다.', path: '리뷰 중, 내 문서 리뷰 대기', href: '#/task/shipping' },
    { type: 'Wiki', icon: 'book-open', title: '<mark>무료 배송</mark> 기준', text: '<mark>무료 배송</mark>은 정회원 이상의 3만 원 이상 주문에 적용됩니다.', path: '배송과 요금, v3', href: '#/wiki' },
    { type: 'Wiki', icon: 'book-open', title: '<mark>무료 배송</mark> 기준 변경안 v4', text: '1월 1일 주문부터는 준회원도 5만 원 이상 주문하면 <mark>무료</mark>로 <mark>배송</mark>합니다.', path: '배송과 요금, 리뷰 대기', href: '#/wiki/review' },
    { type: 'Wiki', icon: 'book-open', title: '12월 배송 정책 회의록', text: '준회원은 5만 원 이상 주문부터 적용하고 1월 1일 주문부터 시행한다.', path: '회의록, 준회원 적용 범위', href: '#/wiki/minutes' },
    { type: 'Wiki', icon: 'book-open', title: '10월 배송 정책 회의록', text: '정회원 이상은 3만 원 이상 주문에 <mark>무료 배송</mark>을 적용한다.', path: '회의록, 등급별 기준' },
    { type: '그림', icon: 'git-branch', title: '적용 순서: <mark>무료 배송</mark>', text: '정회원 이상, 3만 원 이상이면 <mark>무료 배송</mark>으로 가는 분기', path: 'Wiki 무료 배송 기준의 그림', href: '#/wiki' },
  ];

  const searchResults = q => {
    const type = q.get('type') || '전체';
    const types = ['전체', '업무', 'Wiki', '그림'];
    const plain = v => v.replace(/<[^>]+>/g, '').toLowerCase();
    const term = uiState.searchQuery.trim().toLowerCase();
    const matched = HITS.filter(h => !term || plain(h.title).includes(term) || plain(h.text).includes(term));
    const hits = matched.filter(h => type === '전체' || h.type === type);
    return `<div class="toolbar" style="margin-top:16px">
        ${types.map(t => `<a class="filter" role="button" aria-pressed="${t === type}" href="#/search${t === '전체' ? '' : '?type=' + t}">${t} <b>${t === '전체' ? matched.length : matched.filter(h => h.type === t).length}</b></a>`).join('')}
        <span class="toolbar__note">주문 서비스 안에서, 내가 볼 수 있는 자료만 찾습니다</span>
      </div>
      <ul class="hits">${hits.length ? hits.map(h => `<li><a href="${h.href || '#/search'}" ${h.href ? '' : `data-toast="${ONLY_DOC}"`}>
        <span class="hits__type">${ic(h.icon)}${h.type}</span>
        <span class="hits__main"><strong>${h.title}</strong><span>${h.text}</span><small>${h.path}</small></span>
      </a></li>`).join('') : '<li style="padding:20px 16px;font-size:13px;color:var(--text-3)">일치하는 결과가 없습니다. 검색어나 필터를 바꿔 보세요.</li>'}</ul>`;
  };

  const viewSearch = q => `<div class="page page--narrow">
      <div class="searchbar">${ic('search')}<input class="searchbar__inp" name="q" value="${esc(uiState.searchQuery)}" aria-label="검색어" autocomplete="off"><kbd>Enter</kbd></div>
      <div id="search-results" aria-live="polite">${searchResults(q)}</div>
    </div>`;

  /* ---------- Wiki 홈: 프로젝트 개요도 ---------- */

  const AREAS = [
    { name: '회원과 권한', docs: ['초대 링크 만료', '초대 수락 시 권한 확인'], open: 1 },
    { name: '주문', docs: ['주문 상태 흐름', '주문 취소와 환불'], open: 2 },
    { name: '결제', docs: ['결제 실패 재시도', '쿠폰 중복 적용'], open: 1 },
    { name: '배송과 요금', docs: ['무료 배송 기준', '배송지 변경', '배송 추적'], open: 2, draft: '무료 배송 기준' },
  ];

  const viewWikiHome = () => {
    const tree = wikiTree('home');
    return `<div class="page wikipage">
    <div class="wiki wiki--two">
      ${tree}
      <section>
        <div class="pagehead"><h1>Wiki</h1><p class="lede" style="font-size:13px">주문 서비스가 어떻게 동작하고 왜 그렇게 정했는지 모아 둔 곳입니다</p></div>

        <section class="panel">
          <header class="panel__head"><h2>프로젝트 개요도</h2><span class="panel__note">고객이 거치는 순서</span></header>
          <ol class="areamap" aria-label="회원과 권한, 주문, 결제, 배송과 요금 순서로 이어지는 프로젝트 개요도">
            ${AREAS.map(a => `<li class="area">
              <h3>${ic('folder')}${a.name}</h3>
              <ul>${a.docs.map(d => `<li><a href="#/wiki" ${d === '무료 배송 기준' ? '' : `data-toast="${ONLY_DOC}"`}>${ic('file-text')}<span>${d}</span>${a.draft === d ? `<i class="dia" title="리뷰 대기 중인 변경안 있음"></i>` : ''}</a></li>`).join('')}</ul>
              <p class="area__foot">진행 중인 업무 ${a.open}건</p>
            </li>`).join('')}
          </ol>
        </section>

        <div class="overgrid" style="margin-top:16px">
          <section class="panel">
            <header class="panel__head"><h2>최근 바뀐 문서</h2></header>
            <ul class="rows">
              <li><a href="#/wiki/review"><span class="rows__mark">${dia}</span><span class="rows__main"><strong>무료 배송 기준</strong><small class="is-turn">변경안 v4, 내 리뷰 대기</small></span>${who('docs')}</a></li>
              <li><a href="#/wiki/home" data-toast="${ONLY_DOC}"><span class="rows__mark">${ic('check')}</span><span class="rows__main"><strong>초대 수락 시 권한 확인</strong><small>v2, 12월 19일 게시</small></span>${who('docs')}</a></li>
              <li><a href="#/wiki/home" data-toast="${ONLY_DOC}"><span class="rows__mark">${ic('check')}</span><span class="rows__main"><strong>쿠폰 중복 적용</strong><small>v1, 12월 8일 게시</small></span>${who('haram')}</a></li>
            </ul>
          </section>
          <aside>
            <section class="panel">
              <header class="panel__head"><h2>문서 점검</h2></header>
              <ul class="gate">
                <li>${ic('check')}<span>끊어진 링크 없음</span></li>
                <li class="is-open">${ic('circle-help')}<span>근거가 바뀐 문서 1건</span><small>초대 링크 만료: 관련 업무가 진행 중</small></li>
                <li class="is-open">${ic('circle-help')}<span>근거 없는 문단 2개</span><small>주문 취소와 환불</small></li>
              </ul>
            </section>
          </aside>
        </div>
      </section>
    </div>
  </div>`;
  };

  /* ---------- 설정 ---------- */

  const SETTINGS_TABS = [['settings', '일반'], ['settings/members', '구성원'], ['settings/roles', '역할'], ['settings/ai', 'AI 팀원'], ['settings/servers', '개발 서버'], ['settings/accounts', 'AI 계정']];
  const settingsHead = cur => `
    <div class="pagehead"><h1>설정</h1></div>
    <nav class="subnav" aria-label="설정 화면">${SETTINGS_TABS.map(([h, name]) => `<a href="#/${h}" ${h === cur ? 'aria-current="page"' : ''}>${name}</a>`).join('')}</nav>`;

  const viewSettings = () => `<div class="page page--form">${settingsHead('settings')}
    <section class="panel formpanel">
      <header class="panel__head"><h2>프로젝트</h2></header>
      <div class="panel__body form">
        ${frow('이름', inp('name', '주문 서비스', '프로젝트 이름'))}
        ${frow('표시 언어', sel('lang', ['한국어', 'English'], '한국어', '표시 언어'), '메뉴와 버튼의 언어입니다. 사람이 쓴 업무 제목과 문서 내용은 번역하지 않습니다')}
        ${frow('기준 시간대', sel('tz', ['Asia/Seoul (UTC+9)', 'UTC'], 'Asia/Seoul (UTC+9)', '기준 시간대'), '마감일과 지연은 이 시간대의 날짜로 계산합니다')}
        ${frow('목표', `<textarea class="inp" name="goal" aria-label="목표" autocomplete="off">연말 주문 급증 전에 주문과 초대 흐름의 오류와 문의를 줄입니다</textarea>`)}
        ${frow('목표일', inp('due', '2027-01-31', '목표일', 'type="date"'))}
      </div>
    </section>

    <section class="panel formpanel">
      <header class="panel__head"><h2>저장소</h2><span class="panel__note">프로젝트마다 하나</span></header>
      <div class="panel__body form">
        ${frow('GitHub 저장소', `<span class="linked">${ic('git-branch')}<span class="mono">mandu-demo/order-service</span><span class="tag tag--ok">연결됨</span></span>`, 'GitHub App으로 연결했습니다. PR과 테스트 결과를 업무에 붙입니다')}
        ${frow('기준 브랜치', inp('base', 'main', '기준 브랜치', 'spellcheck="false" style="font-family:var(--mono)"'))}
      </div>
    </section>

    <section class="panel formpanel">
      <header class="panel__head"><h2>기본 흐름</h2></header>
      <div class="panel__body form">
        ${frow('코드가 바뀌는 업무', `<ol class="chain">${mainNodes(FLOW_DEV).map(v => `<li class="${v.shape === 'gate' ? 'is-gate' : ''}">${v.label}</li>`).join('')}</ol>`, '새 업무를 만들 때 이 흐름에서 시작합니다. 업무마다 고칠 수 있습니다')}
        ${frow('일반 업무', `<ol class="chain">${mainNodes(flowSimple('요건 정리', '작성', '공유')).map(v => `<li class="${v.shape === 'gate' ? 'is-gate' : ''}">${v.label}</li>`).join('')}</ol>`)}
      </div>
    </section>

    <div class="formfoot"><button class="btn btn--primary btn--lg" type="button" data-toast="${SAVE}">변경 사항 저장</button></div>

    <section class="panel formpanel danger">
      <header class="panel__head"><h2>보관</h2></header>
      <div class="panel__body form">
        ${frow('프로젝트 보관', `<button class="btn" type="button" data-toast="보관하면 새 업무와 실행이 막히고 읽기만 가능합니다. 확인 화면은 이번 시안에 없습니다">보관하기</button>`, '새 업무와 AI 실행을 막고 기록만 볼 수 있게 합니다. 언제든 복원할 수 있습니다')}
      </div>
    </section>

    <section class="panel formpanel">
      <header class="panel__head"><h2>삭제</h2></header>
      <div class="panel__body form">
        ${frow('프로젝트 삭제', `<button class="btn btn--stop" type="button" data-toast="삭제는 소유자가 다시 로그인한 뒤 요청합니다. 확인 화면은 이번 시안에 없습니다">삭제 요청</button>`, '되돌릴 수 없습니다. 먼저 접근을 막고 보존 기간이 지나면 지웁니다')}
      </div>
    </section>
  </div>`;

  const MEMBERS = [
    { id: 'yuna', role: '소유자', duties: ['정책 답변', '문서 리뷰', '최종 승인'], since: '11월 3일' },
    { id: 'dohyun', role: '팀장', duties: ['코드 리뷰'], since: '11월 3일' },
    { id: 'haram', role: '팀원', duties: [], since: '11월 18일' },
  ];
  // 권한은 팀장과 팀원 두 가지. 소유자는 프로젝트를 만든 사람이고 소유권을 넘길 수 있다.
  const ROLES = ['소유자', '팀장', '팀원'];

  const viewSettingsMembers = () => `<div class="page page--form">${settingsHead('settings/members')}
    <section class="panel">
      <header class="panel__head"><h2>구성원</h2><span class="panel__note">${MEMBERS.length}명</span>
        <button class="btn btn--primary" type="button" style="margin-left:8px" data-toast="초대 링크 만들기는 이번 시안에 포함되지 않았습니다">${ic('plus')}팀원 초대</button></header>
      <div class="tablewrap"><table class="table roster">
        <thead><tr><th scope="col">이름</th><th scope="col">역할</th><th scope="col">맡은 확인</th><th scope="col">참여일</th><th scope="col"><span class="sr">관리</span></th></tr></thead>
        <tbody>${MEMBERS.map(m => `<tr>
          <td>${who(m.id)}${m.id === ME ? ' <span class="count">나</span>' : ''}</td>
          <td>${m.role === '소유자' ? '<span class="tag">소유자</span>' : sel('role-' + m.id, ROLES.slice(1), m.role, `${PEOPLE[m.id].name} 역할`)}</td>
          <td>${m.duties.length ? m.duties.map(d => `<span class="tag tag--line">${d}</span>`).join(' ') : '<span class="count">없음</span>'}</td>
          <td>${m.since}</td>
          <td style="text-align:right">${m.role === '소유자' ? '' : `<button class="btn btn--quiet" type="button" data-toast="제외하면 이 사람의 연결과 진행 중인 작업이 바로 끊기고, 맡은 일은 소유자에게 넘어옵니다">제외</button>`}</td>
        </tr>`).join('')}</tbody>
      </table></div>
    </section>

    <section class="panel" style="margin-top:16px">
      <header class="panel__head"><h2>보낸 초대</h2><span class="panel__note">한 번만 쓸 수 있고 기한이 지나면 만료됩니다</span></header>
      <ul class="rows">
        <li><div class="rows__static"><span class="rows__mark">${ic('clock')}</span><span class="rows__main"><strong>최서진</strong><small>팀원으로 초대. 12월 25일 만료</small></span>
          <button class="btn btn--quiet" type="button" data-toast="초대를 취소했습니다. 취소한 링크는 다시 쓸 수 없습니다">취소</button></div></li>
      </ul>
    </section>

  </div>`;

  const viewSettingsRoles = () => `<div class="page page--form">${settingsHead('settings/roles')}
    <section class="panel">
      <header class="panel__head"><h2>역할별로 할 수 있는 일</h2></header>
      <div class="tablewrap"><table class="table perms">
        <thead><tr><th scope="col">할 수 있는 일</th>${ROLES.map(r => `<th scope="col">${r}</th>`).join('')}<th scope="col">AI 팀원</th></tr></thead>
        <tbody>${[
          ['업무와 문서 보기', 1, 1, 1, '맡은 범위'],
          ['업무 만들기, 고치기, AI에 맡기기', 1, 1, '맡은 범위', '맡은 범위'],
          ['작업 중지', 1, 1, '맡은 업무', '요청만'],
          ['답변, 리뷰, 문서 게시 승인', '지정 시', '지정 시', '지정 시', '요청만'],
          ['최종 승인', 1, 1, 0, 0],
          ['구성원 초대와 역할 변경', 1, '팀원만', 0, 0],
          ['프로젝트 보관, 소유권 넘기기', 1, 0, 0, 0],
          ['저장소, 서버, AI 한도 변경', 1, 0, 0, 0],
        ].map(([label, ...cells]) => `<tr><th scope="row">${label}</th>${cells.map(c => `<td>${c === 1 ? `${ic('check')}<span class="sr">가능</span>` : c === 0 ? '<span class="perms__no">불가</span>' : `<span class="count">${c}</span>`}</td>`).join('')}</tr>`).join('')}</tbody>
      </table></div>
    </section>
  </div>`;

  const TOOLS = ['Codex', 'Claude Code', 'Antigravity'];

  const viewSettingsAi = q => {
    const cur = PERSONAS[q.get('p')] ? q.get('p') : 'dev';
    const p = PERSONAS[cur];
    const stages = ['기획', '개발', '코드 리뷰', '문서화'];
    const own = { plan: ['기획'], dev: ['개발'], review: ['코드 리뷰'], docs: ['문서화'], qa: ['개발'] }[cur];
    const write = cur === 'dev' || cur === 'qa';
    return `<div class="page page--form">${settingsHead('settings/ai')}
    <div class="inbox">
      <nav class="panel inbox__list" aria-label="AI 팀원 목록">
        ${Object.entries(PERSONAS).map(([id, x]) => `<a class="inbox__item" href="#/settings/ai?p=${id}" ${id === cur ? 'aria-current="true"' : ''}>
          <span class="who"><span class="av av--ai" data-w="${id}" aria-hidden="true">${x.glyph}</span><span><strong>${x.name}</strong></span></span>
          <span class="inbox__meta"><span>${x.tool}</span><span>설정 v${{ plan: 2, dev: 4, review: 3, docs: 2, qa: 1 }[id]}</span></span>
        </a>`).join('')}
        <p class="inbox__note"><button class="btn" type="button" data-toast="빈 양식이나 기존 팀원 복사로 시작합니다. 이번 시안에는 포함되지 않았습니다">${ic('plus')}AI 팀원 추가</button></p>
      </nav>

      <div>
        <section class="panel formpanel" style="margin-top:0">
          <header class="panel__head"><h2>${p.name}</h2><span class="panel__note">설정 v${{ plan: 2, dev: 4, review: 3, docs: 2, qa: 1 }[cur]}, 새 작업부터 적용</span></header>
          <div class="panel__body form">
            ${frow('이름', inp('pname', p.name, '이름'))}
            ${frow('하는 일', `<textarea class="inp" name="duty" aria-label="하는 일" autocomplete="off">${{ plan: '목표와 완료 조건을 읽고 작업 단계를 나눕니다. 사람이 정해야 할 것을 골라 질문합니다.', dev: '별도 브랜치에서 코드를 고치고 테스트를 돌린 뒤 PR을 올립니다.', review: '개발에 참여하지 않은 입장에서 완료 조건을 하나씩 확인합니다.', docs: '리뷰를 통과한 내용으로 Wiki 변경안을 만듭니다.', qa: '테스트를 추가하고 실패를 재현합니다.' }[cur]}</textarea>`)}
            ${frow('실행 도구', `<div class="chks chks--row">${TOOLS.map(t => radio('tool', t, t === p.tool)).join('')}</div>`, '각자 개발 서버에 로그인해 둔 계정을 씁니다')}
            ${frow('맡는 단계', `<div class="chks chks--row">${stages.map(s => chk('stage', s, own.includes(s))).join('')}</div>`, '자기가 개발한 업무의 코드 리뷰는 맡을 수 없습니다')}
          </div>
        </section>

        <section class="panel formpanel">
          <header class="panel__head"><h2>할 수 있는 것</h2><span class="panel__note">줄이면 바로 적용, 늘리면 새 작업부터</span></header>
          <div class="panel__body form">
            ${frow('권한', `<div class="chks">
              ${chk('perm', '업무, 문서, Wiki 읽기', true, '이 프로젝트에서 허용한 것만')}
              ${chk('perm', '코드 고치기와 테스트 실행', write, '별도 브랜치에서만')}
              ${chk('perm', 'PR 올리기', write)}
              ${chk('perm', 'Wiki 변경안 올리기', cur === 'docs')}
              ${chk('perm', 'Wiki 바로 게시', false, '끄면 사람이 리뷰한 뒤 게시합니다')}
            </div>`)}
            ${frow('사람에게 묻는 경우', `<div class="chks">
              ${chk('ask', '정책이 없거나 서로 다를 때', true)}
              ${chk('ask', '범위, 일정, 한도가 바뀔 때', true)}
              ${chk('ask', '구현 방법이 여러 가지일 때', false, '끄면 기존 설계와 테스트를 보고 스스로 고릅니다')}
            </div>`)}
            ${frow('답변할 사람', sel('decider', ['서윤아', '박도현', '이하람'], '서윤아', '답변할 사람'))}
          </div>
        </section>

        <section class="panel formpanel">
          <header class="panel__head"><h2>한도</h2><span class="panel__note">넘으면 멈추고 한도 추가를 요청합니다</span></header>
          <div class="panel__body form form--cols">
            ${frow('업무당 시간', inp('time', '4시간', '업무당 시간'))}
            ${frow('업무당 토큰', inp('token', '80만', '업무당 토큰'))}
            ${frow('재시도', inp('retry', '3회', '재시도'))}
            ${frow('결과를 넘길 곳', sel('next', ['리뷰 담당', '문서 담당', '서윤아'], cur === 'review' ? '문서 담당' : cur === 'docs' ? '서윤아' : '리뷰 담당', '결과를 넘길 곳'))}
          </div>
        </section>

        <div class="formfoot">
          <button class="btn btn--primary btn--lg" type="button" data-toast="${SAVE}">새 버전으로 저장</button>
          <button class="btn btn--lg" type="button" data-toast="버전 비교는 이번 시안에 포함되지 않았습니다">이전 버전과 비교</button>
          <button class="btn btn--quiet btn--lg btn--stop" type="button" data-toast="끄면 새 작업을 받지 않고 진행 중인 작업은 멈춥니다. 기록은 남습니다">이 팀원 끄기</button>
        </div>
      </div>
    </div>
  </div>`;
  };

  const viewSettingsServers = () => `<div class="page page--form">${settingsHead('settings/servers')}
    <section class="panel">
      <header class="panel__head"><h2>개발 서버</h2><span class="panel__note">AI 작업과 직접 연결이 실행되는 곳</span>
        <button class="btn" type="button" style="margin-left:8px" data-toast="서버 등록은 그 서버에서 mandu 워커를 실행해 진행합니다. 이번 시안에는 포함되지 않았습니다">${ic('plus')}서버 연결</button></header>
      <div class="tablewrap"><table class="table roster">
        <thead><tr><th scope="col">서버</th><th scope="col">상태</th><th scope="col">설치된 도구</th><th scope="col">실행 중</th><th scope="col">새 작업</th></tr></thead>
        <tbody>
          <tr><td><span class="who"><span class="dot dot--ok" aria-hidden="true"></span><span>개발 서버 A<small>기본 서버</small></span></span></td>
            <td>연결됨<small>4초 전 응답</small></td><td>Codex, Claude Code, Antigravity</td><td>AI 4, 직접 연결 1</td>
            <td>${chk('accept-a', '받기', true)}</td></tr>
          <tr><td><span class="who"><span class="dot dot--stop" aria-hidden="true"></span><span>개발 서버 B</span></span></td>
            <td><span class="statecell statecell--stop">${ic('unplug')}연결 끊김</span><small>14시 2분부터 응답 없음</small></td><td>Codex, Claude Code</td><td>AI 1 <small>종료 여부 미확인</small></td>
            <td>${chk('accept-b', '받기', false)}</td></tr>
        </tbody>
      </table></div>
    </section>

  </div>`;

  const viewSettingsAccounts = () => `<div class="page page--form">${settingsHead('settings/accounts')}
    <section class="panel formpanel" style="margin-top:0">
      <header class="panel__head"><h2>내 AI 계정</h2><span class="panel__note">내 계정은 나만 연결하고 끊을 수 있습니다</span></header>
      <div class="panel__body form">
        ${frow('사용 방식', `<div class="chks">
          ${radio('mode', '기존 로그인 사용', true, '개발 서버의 공식 도구에 직접 로그인해 둔 구독을 씁니다')}
          ${radio('mode', '내 API 키 사용', false, '사용한 만큼 따로 요금이 나옵니다. 키는 개발 서버에만 저장합니다')}
        </div>`)}
        ${frow('도구별 상태', `<ul class="accts">
          <li>${ic('terminal')}<span>Codex<small>개발 서버 A, B</small></span><span class="tag tag--ok">로그인됨</span></li>
          <li>${ic('terminal')}<span>Claude Code<small>개발 서버 A</small></span><span class="tag tag--ok">로그인됨</span></li>
          <li>${ic('terminal')}<span>Antigravity<small>개발 서버 A</small></span><span class="tag tag--stop">로그인 필요</span></li>
        </ul>`, '로그인은 SSH로 그 서버에 들어가 도구에서 직접 합니다')}
        ${frow('내 계정으로 허용', `<div class="chks">
          ${chk('use', '내가 맡긴 업무의 작업', true)}
          ${chk('use', '재시도와 코드 리뷰', true)}
          ${chk('use', 'Wiki 변경안 만들기', false)}
        </div>`, '허용하지 않은 일은 호출하지 않고 기다립니다. 다른 사람이 대신 허용할 수 없습니다')}
        ${frow('하루 한도', inp('daily', '토큰 300만', '하루 한도'), '실제 청구 금액은 제공사 내역에서 확인합니다')}
      </div>
    </section>
    <div class="formfoot"><button class="btn btn--primary btn--lg" type="button" data-toast="${SAVE}">변경 사항 저장</button></div>
  </div>`;

  /* ---------- 흐름 편집 ---------- */

  const inspector = (t, id) => {
    const f = t.flow;
    const v = f.nodes.find(x => x.id === id) || f.nodes[0];
    const others = f.nodes.filter(x => x.id !== v.id).map(x => x.label);
    const label = x => f.nodes.find(y => y.id === x).label;
    const exits = [...f.edges.filter(e => e[0] === v.id).map(e => [e[2] || '다음', label(e[1])]), ...f.loops.filter(e => e[0] === v.id).map(e => [e[2], label(e[1])])];
    return `<h2>단계 설정</h2>
      <div class="form form--tight">
        ${frow('이름', inp('label', v.label, '단계 이름'))}
        ${frow('모양', `<div class="chks chks--row">${radio('shape', '작업', v.shape === 'step')}${radio('shape', '판단', v.shape === 'gate')}${radio('shape', '끝', v.shape === 'end')}</div>`)}
        ${v.role ? frow('담당', sel('who', ['서윤아', '박도현', '이하람', '기획 담당', '개발 담당', '리뷰 담당', '문서 담당', 'QA 담당', '미배정'], nameOf(roleWho(t, v.role)), '담당')) : ''}
        ${exits.length ? frow('결과와 다음 단계', `<ul class="exits">${exits.map(([k, to], i) => `<li>${inp('exit' + i, k, '결과 이름')}${ic('chevron-right')}${sel('to' + i, others, to, '다음 단계')}</li>`).join('')}</ul>
          <button class="btn btn--quiet" type="button" data-toast="결과 추가는 이번 시안에 포함되지 않았습니다">${ic('plus')}결과 추가</button>`) : ''}
        ${frow('하는 일', `<textarea class="inp" name="desc" aria-label="하는 일" autocomplete="off">${v.desc}</textarea>`)}
      </div>
      <button class="btn btn--quiet btn--stop" type="button" data-toast="이미 끝난 단계는 지울 수 없습니다">${ic('x')}이 단계 삭제</button>`;
  };

  const viewFlowEdit = t => q => {
    const sel0 = q.get('step') || t.at;
    return `<div class="page">
      <nav class="crumbs" aria-label="위치"><a href="${taskHref(t)}">${ic('arrow-left')}${t.title}</a><span aria-hidden="true">/</span><span>흐름 편집</span></nav>
      <header class="taskhead">
        <div><h1>흐름 편집</h1>
          <p class="lede" style="margin-top:4px">그림을 고쳐도 업무 상태와 이미 받은 리뷰, 승인은 바뀌지 않습니다. 남은 단계가 달라지면 변경안으로 올려 영향을 확인한 뒤 반영합니다</p></div>
        <div class="pagehead__actions">
          <a class="btn btn--lg" href="${taskHref(t)}">취소</a>
          <button class="btn btn--primary btn--lg" type="button" data-toast="변경안을 올렸습니다. 영향받는 단계와 다시 받아야 할 리뷰를 확인한 뒤 반영됩니다">변경안으로 올리기</button>
        </div>
      </header>

      <div class="editor">
        <section class="panel flow" aria-label="흐름 그림">
          <header class="panel__head">
            <div class="editbar" role="toolbar" aria-label="편집 도구">
              <button class="btn" type="button" data-toast="단계 추가는 이번 시안에서 동작하지 않습니다">${ic('plus')}작업</button>
              <button class="btn" type="button" data-toast="단계 추가는 이번 시안에서 동작하지 않습니다">${ic('plus')}판단</button>
              <button class="btn" type="button" data-toast="연결 그리기는 이번 시안에서 동작하지 않습니다">${ic('corner-down-right')}연결</button>
              <button class="btn" type="button" data-toast="자동 정렬은 이번 시안에서 동작하지 않습니다">${ic('git-branch')}자동 정렬</button>
            </div>
            <span class="panel__note">${who('plan')} 초안에서 시작</span>
          </header>
          <div class="flow__scroll flow__scroll--grid" tabindex="0" role="group" aria-label="흐름 그림">${flowSvg(t, sel0)}</div>
          ${stepList(t, sel0)}
        </section>

        <aside>
          <section class="panel"><div class="panel__body inspector" id="step-detail" aria-live="polite">${inspector(t, sel0)}</div></section>
          <section class="panel" style="margin-top:16px">
            <header class="panel__head"><h2>AI에게 다시 맡기기</h2></header>
            <div class="panel__body">
              <p style="color:var(--text-2);font-size:13px">목표와 완료 조건이 바뀌었다면 기획 담당이 흐름을 다시 제안합니다. 내가 고친 부분은 그대로 둡니다</p>
              <button class="btn" type="button" style="margin-top:12px" data-toast="기획 담당에게 초안을 요청했습니다. 제안이 오면 여기서 비교합니다">초안 다시 받기</button>
            </div>
          </section>
        </aside>
      </div>
    </div>`;
  };

  /* ---------- 업무 등록 ---------- */

  const viewTaskNew = () => {
    const preview = { id: 'new', col: 'todo', title: '환불 완료 안내 메일 문구 정리', by: 'haram', pri: '보통', due: '2027-01-05', flow: flowSimple('요건 정리', '작성', '공유'), at: 's1', state: { kind: 'idle', text: '시작 전', age: '요건 정리 필요' } };
    return `<div class="page">
      <nav class="crumbs" aria-label="위치"><a href="#/tasks/board">${ic('arrow-left')}업무</a><span aria-hidden="true">/</span><span>업무 등록</span></nav>
      <div class="pagehead"><h1>업무 등록</h1><p class="lede" style="font-size:13px">제목만 있어도 등록됩니다. 나머지는 시작하기 전에 채우면 됩니다</p></div>

      <div class="teamgrid">
        <div>
          <section class="panel formpanel" style="margin-top:0">
            <div class="panel__body form">
              ${frow('제목 <b class="req">필수</b>', inp('title', '환불 완료 안내 메일 문구 정리', '제목', 'required'))}
              ${frow('목표', `<textarea class="inp" name="goal" aria-label="목표" autocomplete="off" placeholder="이 업무가 끝나면 무엇이 달라지나요…"></textarea>`)}
              ${frow('완료 조건', `<ul class="conds">
                  <li>${inp('c1', '환불 완료 메일에 환불 금액과 입금 예정일이 들어간다', '완료 조건 1')}</li>
                  <li>${inp('c2', '', '완료 조건 2', 'placeholder="조건 추가…"')}</li>
                </ul>`, '끝났는지 확인할 수 있는 문장으로 적습니다. 비워 두면 AI가 초안을 제안합니다')}
            </div>
          </section>

          <section class="panel formpanel">
            <div class="panel__body form form--cols">
              ${frow('담당', sel('by', ['이하람', '서윤아', '박도현', '개발 담당 (AI)', '기획 담당 (AI)', '미배정'], '이하람', '담당'))}
              ${frow('우선순위', sel('pri', ['긴급', '높음', '보통', '낮음'], '보통', '우선순위'))}
              ${frow('시작일', inp('start', '', '시작일', 'type="date"'))}
              ${frow('마감일', inp('due', '2027-01-05', '마감일', 'type="date"'))}
            </div>
          </section>

          <section class="panel formpanel">
            <header class="panel__head"><h2>흐름</h2><span class="panel__note">등록한 뒤에도 고칠 수 있습니다</span></header>
            <div class="panel__body">
              <div class="tpls">
                <label class="tpl"><input type="radio" name="tpl" checked><span><strong>일반 업무</strong><small>코드 변경 없음, 진행 중에서 바로 완료</small>
                  <ol class="chain">${mainNodes(preview.flow).map(v => `<li class="${v.shape === 'gate' ? 'is-gate' : ''}">${v.label}</li>`).join('')}</ol></span></label>
                <label class="tpl"><input type="radio" name="tpl"><span><strong>코드가 바뀌는 업무</strong><small>코드 리뷰, 문서화, 최종 승인 필수</small>
                  <ol class="chain">${mainNodes(FLOW_DEV).map(v => `<li class="${v.shape === 'gate' ? 'is-gate' : ''}">${v.label}</li>`).join('')}</ol></span></label>
                <label class="tpl"><input type="radio" name="tpl"><span><strong>AI에게 초안 맡기기</strong><small>목표와 완료 조건을 읽고 기획 담당이 흐름을 제안합니다. 내 계정 사용에 동의한 경우에만 실행합니다</small></span></label>
              </div>
            </div>
          </section>

          <div class="formfoot">
            <button class="btn btn--primary btn--lg" type="button" data-toast="업무를 등록했습니다. 할 일 열에 추가됩니다">등록</button>
            <a class="btn btn--lg" href="#/tasks/board">취소</a>
          </div>
        </div>

        <aside>
          <section class="panel">
            <header class="panel__head"><h2>칸반에 이렇게 보입니다</h2></header>
            <div class="panel__body" style="background:var(--bg);border-radius:0 0 var(--r-4) var(--r-4)">${card(preview).replace(/<a href="[^"]*"/, '<a href="#/tasks/new"').replace(/<button class="card__menu"[\s\S]*?<\/button>/, '')}</div>
          </section>
          <section class="panel" style="margin-top:16px">
            <header class="panel__head"><h2>근거 문서</h2></header>
            <div class="panel__body"><p style="font-size:13px;color:var(--text-2)">문서의 문단에서 업무를 만들면 그 문단이 근거로 붙습니다</p>
              <a class="btn" href="#/wiki/all" style="margin-top:12px">${ic('book-open')}Wiki에서 고르기</a></div>
          </section>
        </aside>
      </div>
    </div>`;
  };

  /* ---------- 로그인과 프로젝트 선택 (왼쪽 메뉴 없는 화면) ---------- */

  const brandMark = `<svg class="brand__mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 14.5a9.5 9.5 0 0 1 19 0c0 2-4.3 3.5-9.5 3.5s-9.5-1.5-9.5-3.5Z" fill="currentColor"/><path d="M8.2 8.6l.9 2.3M12 7.4v2.6M15.8 8.6l-.9 2.3" fill="none" stroke="#F6F6F7" stroke-width="1.4" stroke-linecap="round"/></svg>`;

  const viewLogin = () => {
    const t = TASKS.find(x => x.id === 'invite');
    return `<div class="login">
      <section class="login__main">
        <p class="login__brand">${brandMark}<span translate="no">Mandu</span></p>
        <h1>업무마다 흐름이 보이고, 사람이 정할 일만 따로 모입니다</h1>
        <p class="login__lede">사람과 AI가 같은 팀에서 일합니다. 누가 어느 단계에 있는지, 무엇이 내 답변을 기다리는지 한눈에 봅니다</p>
        <a class="btn btn--primary btn--xl" href="#/projects">조직 계정으로 로그인</a>
        <p class="login__note">로그인은 조직의 계정 서비스에서 진행합니다. Mandu는 비밀번호를 받지 않습니다</p>
      </section>
      <section class="login__show" aria-hidden="true">
        <div class="login__card">${card(t).replace(/<button class="card__menu"[\s\S]*?<\/button>/, '')}</div>
        <div class="panel login__flow">${flowSvg(t, t.at)}</div>
      </section>
    </div>`;
  };

  const viewProjects = () => `<div class="projects">
      <header class="projects__top"><a class="login__brand" href="#/projects">${brandMark}<span translate="no">Mandu</span></a><span class="av av--me" title="서윤아">윤</span></header>
      <div class="projects__body">
        <div class="pagehead"><h1>프로젝트</h1>
          <div class="pagehead__actions"><button class="btn btn--primary" type="button" data-toast="이름과 기준 시간대만 정하면 됩니다. 저장소와 서버는 처음 쓸 때 연결합니다. 이번 시안에는 포함되지 않았습니다">${ic('plus')}새 프로젝트</button></div>
        </div>

        <section class="panel">
          <header class="panel__head"><h2>참여 중</h2><span class="panel__note">2개</span></header>
          <ul class="rows rows--lg">
            <li><a href="#/dashboard"><span class="switcher__glyph" aria-hidden="true">주</span>
              <span class="rows__main"><strong>주문 서비스</strong><small>소유자. 진행 중 4, 리뷰 중 3</small></span>
              <span class="tag tag--turn">${dia}내 확인 2건</span></a></li>
            <li><a href="#/projects" data-toast="이번 시안에는 주문 서비스만 담겨 있습니다"><span class="switcher__glyph" aria-hidden="true">정</span>
              <span class="rows__main"><strong>정산 서비스</strong><small>팀장. 진행 중 2, 리뷰 중 1</small></span>
              <span class="tag tag--stop">기한 지난 확인 1건</span></a></li>
          </ul>
        </section>

        <section class="panel" style="margin-top:16px">
          <header class="panel__head"><h2>받은 초대</h2><span class="panel__note">1개</span></header>
          <ul class="rows rows--lg">
            <li><div class="rows__static"><span class="switcher__glyph switcher__glyph--ghost" aria-hidden="true">결</span>
              <span class="rows__main"><strong>결제 서비스</strong><small>박도현이 구성원으로 초대. 12월 25일 만료</small></span>
              <button class="btn" type="button" data-toast="초대를 거절했습니다">거절</button>
              <button class="btn btn--primary" type="button" data-toast="초대를 수락했습니다. 수락할 때 초대한 사람의 권한을 다시 확인합니다">수락</button></div></li>
          </ul>
        </section>
      </div>
    </div>`;

  /* ---------- 틀: 메뉴, 알림, 화면 목록 ---------- */

  const NAV = [
    { id: 'overview', name: '대시보드', icon: 'layout-dashboard', href: '#/dashboard' },
    { id: 'tasks', name: '업무', icon: 'square-kanban', href: '#/tasks/board' },
    { id: 'team', name: '팀', icon: 'users-round', href: '#/team' },
    { id: 'wiki', name: 'Wiki', icon: 'book-open', href: '#/wiki/home' },
    { id: 'settings', name: '설정', icon: 'settings', href: '#/settings' },
  ];

  // 참여 중인 프로젝트를 모두 보여 주고, 프로젝트마다 같은 메뉴를 펼친다
  const PROJECTS = [
    { name: '주문 서비스', glyph: '주', current: true },
    { name: '정산 서비스', glyph: '정', turn: 1 },
  ];
  const OTHER_PROJECT = '이번 시안에는 주문 서비스만 담겨 있습니다';
  const navHtml = active => `<li class="nav__label"><span>프로젝트</span><a href="#/projects" title="모든 프로젝트와 초대" aria-label="모든 프로젝트와 초대">${ic('list')}</a></li>` + PROJECTS.map(p => `<li><details ${p.current && active !== 'decisions' ? 'open' : ''}>
      <summary title="${p.name}">${ic('chevron-right', 'tree__caret')}<span class="switcher__glyph" aria-hidden="true">${p.glyph}</span><span class="nav__name">${p.name}</span>${p.turn ? `<span class="count count--turn" aria-label="내 확인 ${p.turn}건">${p.turn}</span>` : ''}</summary>
      <ul>${NAV.map(x => `<li><a ${p.current ? `href="${x.href}"` : `href="#/projects" data-toast="${OTHER_PROJECT}"`} title="${x.name}" ${p.current && x.id === active ? 'aria-current="page"' : ''}>${ic(x.icon)}<span>${x.name}</span></a></li>`).join('')}</ul>
    </details></li>`).join('');

  const ALERTS = [
    { mark: 'dia', title: '답변 요청: 이미 보낸 초대 링크도 24시간으로 줄일까요?', meta: '주문 서비스, 개발 담당, 2일 전', href: '#/decisions' },
    { mark: 'dia', title: '문서 리뷰 요청: 무료 배송 기준 변경안 v4', meta: '주문 서비스, 문서 담당, 3시간 전', href: '#/wiki/review' },
    { mark: 'unplug', title: '연결 끊김: 개발 서버 B', meta: '재고 차감 동시성 테스트 보강, 4분 전', href: '#/team' },
    { mark: 'dia', title: '기한 초과: 정산 재시도 횟수 답변', meta: '정산 서비스, 기한 1일 초과', href: '#/decisions' },
    { mark: 'check', title: '승인 완료: 초대 수락 시 권한 재검사', meta: '주문 서비스, 12월 19일', href: '#/tasks/board', read: true },
  ];
  const alertsHtml = `<div class="alerts__head">알림<span>읽지 않음 4</span></div><div class="alerts">${ALERTS.map(a => `<a href="${a.href}" class="${a.read ? 'is-read' : ''}">${a.mark === 'dia' ? dia : ic(a.mark)}<strong>${a.title}</strong><small>${a.meta}</small></a>`).join('')}</div>`;

  const PAGES = {
    board: { file: 'index.html', hash: 'tasks/board', view: viewBoard, nav: 'tasks', title: '업무 칸반' },
    list: { file: 'list.html', hash: 'tasks/list', view: viewList, nav: 'tasks', title: '업무 목록' },
    calendar: { file: 'calendar.html', hash: 'tasks/calendar', view: viewCalendar, nav: 'tasks', title: '업무 달력' },
    ...Object.fromEntries(TASKS.map(t => [`task-${t.id}`, { file: `task-${t.id}.html`, hash: `task/${t.id}`, view: viewTask(t), nav: 'tasks', title: t.title }])),
    ...Object.fromEntries(REQUESTS.map(r => [`decisions-${r.id}`, { file: r.id === 'invite' ? 'decisions.html' : `decisions-${r.id}.html`, hash: r.id === 'invite' ? 'decisions' : `decisions/${r.id}`, view: viewDecisions(r), nav: 'decisions', title: '내 결정함' }])),
    team: { file: 'team.html', hash: 'team', view: viewTeam, nav: 'team', title: '팀' },
    wiki: { file: 'wiki.html', hash: 'wiki', view: viewWiki, nav: 'wiki', title: 'Wiki 무료 배송 기준' },
    wikiReview: { file: 'wiki-review.html', hash: 'wiki/review', view: viewWikiReview, nav: 'wiki', title: 'Wiki 변경안 리뷰' },
    wikiHome: { file: 'wiki-home.html', hash: 'wiki/home', view: viewWikiHome, nav: 'wiki', title: 'Wiki' },
    overview: { file: 'dashboard.html', hash: 'dashboard', view: viewOverview, nav: 'overview', title: '대시보드' },
    wikiAll: { file: 'wiki-all.html', hash: 'wiki/all', view: viewWikiAll, nav: 'wiki', title: 'Wiki 모든 문서' },
    wikiMinutes: { file: 'wiki-minutes.html', hash: 'wiki/minutes', view: viewDoc, nav: 'wiki', title: '12월 배송 정책 회의록' },
    search: { file: 'search.html', hash: 'search', view: viewSearch, nav: '', title: '검색' },
    settings: { file: 'settings.html', hash: 'settings', view: viewSettings, nav: 'settings', title: '설정' },
    settingsMembers: { file: 'settings-members.html', hash: 'settings/members', view: viewSettingsMembers, nav: 'settings', title: '구성원' },
    settingsAi: { file: 'settings-ai.html', hash: 'settings/ai', view: viewSettingsAi, nav: 'settings', title: 'AI 팀원 설정' },
    settingsServers: { file: 'settings-servers.html', hash: 'settings/servers', view: viewSettingsServers, nav: 'settings', title: '개발 서버' },
    settingsRoles: { file: 'settings-roles.html', hash: 'settings/roles', view: viewSettingsRoles, nav: 'settings', title: '역할' },
    settingsAccounts: { file: 'settings-accounts.html', hash: 'settings/accounts', view: viewSettingsAccounts, nav: 'settings', title: 'AI 계정' },
    taskNew: { file: 'task-new.html', hash: 'tasks/new', view: viewTaskNew, nav: 'tasks', title: '업무 등록' },
    ...Object.fromEntries(TASKS.map(t => [`flow-${t.id}`, { file: `flow-${t.id}.html`, hash: `flow/${t.id}`, view: viewFlowEdit(t), nav: 'tasks', title: `${t.title} 흐름 편집` }])),
    login: { file: 'login.html', hash: 'login', view: viewLogin, bare: true, title: '로그인' },
    projects: { file: 'projects.html', hash: 'projects', view: viewProjects, bare: true, title: '프로젝트' },
  };
  const fileOf = Object.fromEntries(Object.values(PAGES).map(p => [p.hash, p.file]));
  const fixLinks = html => html.replace(/href="#\/([a-z\/-]+)(\?[^"]*)?"/g, (m, path, query = '') => `href="${fileOf[path] || 'index.html'}${query}"`);
  const renderPage = (id, query = '') => fixLinks(PAGES[id].view(new URLSearchParams(query)));

  window.MANDU = { PAGES, renderPage, navHtml: active => fixLinks(navHtml(active)), alertsHtml: fixLinks(alertsHtml) };
  if (typeof document === 'undefined') return;

  /* ---------- 여기부터 브라우저 동작 ---------- */

  const pageId = document.body.dataset.page || 'board';
  const setQuery = q => { try { history.replaceState(null, '', `${location.pathname}?${q}`); } catch (e) { /* 일부 미리보기는 주소 변경을 막는다 */ } };
  let query = location.search.slice(1);
  // 화면을 옮겨도 눌러 본 결과가 남도록 탭 단위로 기억한다.
  // 탭을 닫거나 왼쪽 아래 '시안 처음 상태로'를 누르면 예시 데이터가 처음으로 돌아간다
  const STORE = 'mandu-mock-v1';
  const TASK_KEYS = ['col', 'at', 'state', 'notes', 'goal', 'criteria', 'doneOn'];
  const REQ_KEYS = ['status', 'revising', 'answeredText', 'answeredNote', 'rev', 'history', 'feedback', 'draftReason'];
  const pickKeys = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
  const save = () => {
    try {
      sessionStorage.setItem(STORE, JSON.stringify({
        tasks: Object.fromEntries(TASKS.map(t => [t.id, pickKeys(t, TASK_KEYS)])),
        reqs: Object.fromEntries(REQUESTS.map(r => [r.id, pickKeys(r, REQ_KEYS)])),
        wikiDoc: WIKI_DOC, wikiDraft: WIKI_DRAFT, minutes: MINUTES_DOC, search: uiState.searchQuery,
      }));
    } catch (e) { /* 저장소를 못 쓰는 미리보기에서는 한 화면 안에서만 유지된다 */ }
  };
  const load = () => {
    try {
      const d = JSON.parse(sessionStorage.getItem(STORE) || 'null');
      if (!d) return false;
      TASKS.forEach(t => Object.assign(t, (d.tasks || {})[t.id]));
      REQUESTS.forEach(r => Object.assign(r, (d.reqs || {})[r.id]));
      Object.assign(WIKI_DOC, d.wikiDoc);
      Object.assign(WIKI_DRAFT, d.wikiDraft);
      Object.assign(MINUTES_DOC, d.minutes);
      if (typeof d.search === 'string') uiState.searchQuery = d.search;
      return true;
    } catch (e) { return false; }
  };
  const render = () => { $('#main').innerHTML = renderPage(pageId, query); save(); };

  let toastTimer;
  const toast = msg => {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('is-on'), 3200);
  };

  const closePops = () => {
    $$('.pop').forEach(p => { p.hidden = true; if (p.dataset.temp) p.remove(); });
    $$('[aria-expanded="true"]').forEach(b => b.setAttribute('aria-expanded', 'false'));
  };

  const moveTask = (id, to) => {
    const t = TASKS.find(x => x.id === id);
    const name = COLS.find(c => c.id === to).name;
    if (t.col === to) return toast(`이미 ‘${name}’에 있습니다`);
    if (to === 'done' && t.gated) return toast('완료로 옮길 수 없습니다. 코드 리뷰와 최종 승인이 남아 있습니다');
    if (t.gated) return toast(`AI에 맡긴 업무는 단계에 따라 자동으로 이동합니다. ‘${name}’ 이동을 요청했습니다`);
    if (to === 'review') return toast('코드 리뷰가 필요 없는 업무는 진행 중에서 바로 완료합니다');
    t.col = to;
    if (to === 'done') {
      t.doneOn = TODAY;
      t.state = { kind: 'done', text: `${PEOPLE[t.by]?.name || '서윤아'} 완료`, age: date(TODAY) };
    }
    render();
    toast(`‘${t.title}’ 업무를 ‘${name}’ 열로 옮겼습니다`);
  };

  const selectStep = id => {
    query = `step=${id}`; setQuery(query);
    $$('[data-step]').forEach(n => n.setAttribute('aria-pressed', String(n.dataset.step === id)));
    const task = TASKS.find(t => t.id === pageId.replace(/^(task|flow)-/, ''));
    $('#step-detail').innerHTML = fixLinks(pageId.startsWith('flow-') ? inspector(task, id) : stepDetail(task, id));
  };

  const selectSentence = k => {
    const q = new URLSearchParams(query); q.set('s', k);
    query = q.toString(); setQuery(query);
    $$('.sent').forEach(n => n.classList.toggle('is-on', n.dataset.k === k));
    $('#evidence').innerHTML = fixLinks(evidence(k));
  };

  document.addEventListener('click', e => {
    if (e.target.closest('[data-reset-mock]')) {
      try { sessionStorage.removeItem(STORE); } catch (err) { /* 저장소 없음 */ }
      location.href = location.pathname;
      return;
    }
    const popBtn = e.target.closest('[data-pop]');
    if (popBtn) {
      const p = $('#pop-' + popBtn.dataset.pop);
      const open = p.hidden;
      closePops();
      p.hidden = !open;
      popBtn.setAttribute('aria-expanded', String(open));
      return;
    }
    const menuBtn = e.target.closest('[data-menu]');
    if (menuBtn) {
      const wasOpen = menuBtn.getAttribute('aria-expanded') === 'true';
      closePops();
      if (wasOpen) return;
      const t = TASKS.find(x => x.id === menuBtn.dataset.menu);
      const p = document.createElement('div');
      p.className = 'pop pop--menu'; p.dataset.temp = '1'; p.setAttribute('role', 'menu');
      p.innerHTML = `<p class="pop__label">상태 바꾸기</p>${COLS.map(c => `<button type="button" role="menuitemradio" aria-checked="${t.col === c.id}" data-move="${t.id}:${c.id}">${c.name}${t.col === c.id ? ic('check', 'pop__check') : ''}</button>`).join('')}`;
      menuBtn.after(p);
      menuBtn.setAttribute('aria-expanded', 'true');
      p.querySelector('button').focus();
      return;
    }
    const mv = e.target.closest('[data-move]');
    if (mv) { const [id, to] = mv.dataset.move.split(':'); closePops(); moveTask(id, to); return; }

    const step = e.target.closest('[data-step]');
    if (step) { selectStep(step.dataset.step); return; }

    const s = e.target.closest('.sent');
    if (s) { selectSentence(s.dataset.k); return; }

    // 내 결정함 동작
    const decConfirm = e.target.closest('[data-dec-confirm]');
    if (decConfirm) {
      const r = REQUESTS.find(x => x.id === decConfirm.dataset.decConfirm);
      const q = new URLSearchParams(query);
      const pick = q.get('pick') || r.rec;
      const reasonEl = $('#dec-reason');
      const reason = (reasonEl?.value || '').trim();
      if (pick === 'custom' && !reason) {
        reasonEl?.classList.add('is-shake');
        reasonEl?.focus();
        setTimeout(() => reasonEl?.classList.remove('is-shake'), 1200);
        return toast('직접 답변 내용을 입력해 주세요');
      }
      if (r.status === 'answered' && r.answeredText) {
        r.history = r.history || [];
        r.history.unshift({ rev: r.rev || 1, text: r.answeredText, note: r.answeredNote || '', time: '방금 전 정정됨' });
        r.rev = (r.rev || 1) + 1;
      } else {
        r.rev = r.rev || 1;
      }
      const picked = r.options.find(o => o.id === pick);
      r.status = 'answered';
      r.revising = false;
      r.answeredText = pick === 'custom' ? reason : picked.name;
      r.answeredNote = pick === 'custom' ? '' : reason;
      r.draftReason = '';
      render();
      return toast(`답변을 확정했습니다 (v${r.rev}). ${r.after}`);
    }
    const decInv = e.target.closest('[data-dec-investigate]');
    if (decInv) {
      const r = REQUESTS.find(x => x.id === decInv.dataset.decInvestigate);
      const reasonEl = $('#dec-reason');
      const reason = (reasonEl?.value || '').trim();
      if (!reason) {
        reasonEl?.classList.add('is-shake');
        reasonEl?.focus();
        setTimeout(() => reasonEl?.classList.remove('is-shake'), 1200);
        return toast('틀린 전제나 추가로 확인할 내용을 사유에 적어 주세요');
      }
      r.status = 'investigating';
      r.revising = false;
      r.feedback = reason;
      r.draftReason = '';
      render();
      return toast(`추가 조사를 요청했습니다. ${r.blocked} 단계는 계속 대기합니다`);
    }
    const decHold = e.target.closest('[data-dec-hold]');
    if (decHold) {
      const r = REQUESTS.find(x => x.id === decHold.dataset.decHold);
      const reason = ($('#dec-reason')?.value || '').trim();
      r.status = 'hold';
      r.revising = false;
      r.feedback = reason || '보류 사유를 남기지 않았습니다 (기한 초과 시에도 자동 승인되지 않음)';
      r.draftReason = '';
      render();
      return toast('보류했습니다. 기한이 지나도 승인으로 처리하지 않습니다');
    }
    const decRevise = e.target.closest('[data-dec-revise]');
    if (decRevise) {
      const r = REQUESTS.find(x => x.id === decRevise.dataset.decRevise);
      r.revising = true;
      render();
      $('#dec-reason')?.focus();
      return;
    }

    // 업무 상세: 작업 중지, 일반 완료, 리뷰 반려/통과, 메모, 목표·완료 조건 편집
    const stopTog = e.target.closest('[data-stop-toggle]');
    if (stopTog) {
      uiState.stopConfirmTask = uiState.stopConfirmTask === stopTog.dataset.stopToggle ? null : stopTog.dataset.stopToggle;
      render();
      return;
    }
    if (e.target.closest('[data-stop-cancel]')) { uiState.stopConfirmTask = null; render(); return; }
    const stopConf = e.target.closest('[data-stop-confirm]');
    if (stopConf) {
      const t = TASKS.find(x => x.id === stopConf.dataset.stopConfirm);
      uiState.stopConfirmTask = null;
      const direct = t.runMode === 'direct';
      t.state = { kind: 'stop', text: direct ? '중지됨: 터미널 종료는 확인 안 됨' : '중지 요청됨: 종료 확인 중', age: '방금 전' };
      t.notes = t.notes || [];
      t.notes.unshift({ by: ME, kind: 'memo', time: '방금 전', text: direct ? '직접 연결 세션의 Mandu 쓰기를 차단했습니다. 터미널 종료 여부는 별도 확인합니다.' : 'AI 작업 중지를 요청했습니다. 종료가 확인될 때까지 다시 맡기지 않습니다.' });
      render();
      return toast(direct ? 'Mandu 쓰기를 차단했습니다. 터미널 종료 여부는 별도 확인합니다' : '작업을 멈추고 종료 확인을 기다립니다');
    }
    const compSimple = e.target.closest('[data-complete-simple]');
    if (compSimple) {
      const t = TASKS.find(x => x.id === compSimple.dataset.completeSimple);
      t.col = 'done';
      t.doneOn = TODAY;
      t.state = { kind: 'done', text: `${PEOPLE[ME].name} 완료`, age: date(TODAY) };
      render();
      return toast(`‘${t.title}’ 업무를 완료했습니다`);
    }
    const revRej = e.target.closest('[data-review-reject]');
    if (revRej) {
      const t = TASKS.find(x => x.id === revRej.dataset.reviewReject);
      const el = $(`#review-note-${t.id}`);
      const txt = (el?.value || '').trim();
      if (!txt) {
        el?.classList.add('is-shake'); el?.focus();
        setTimeout(() => el?.classList.remove('is-shake'), 1200);
        return toast('수정이 필요한 부분이나 재현 방법을 적어 주세요');
      }
      t.notes = t.notes || [];
      t.notes.unshift({ by: ME, kind: 'issue', time: '방금 전', text: txt });
      t.col = 'doing';
      t.at = 'dev';
      t.state = { kind: 'run', text: '수정 요청 반영 대기', age: '방금 전' };
      render();
      return toast('수정을 요청하고 개발 단계로 되돌렸습니다');
    }
    const revPass = e.target.closest('[data-review-pass]');
    if (revPass) {
      const t = TASKS.find(x => x.id === revPass.dataset.reviewPass);
      const txt = ($(`#review-note-${t.id}`)?.value || '').trim();
      t.notes = t.notes || [];
      t.notes.unshift({ by: ME, kind: 'memo', time: '방금 전', text: txt || '리뷰를 통과했습니다.' });
      if (t.at === 'approve') {
        t.col = 'done';
        t.doneOn = TODAY;
        t.state = { kind: 'done', text: `${PEOPLE[ME].name} 승인`, age: date(TODAY) };
        render();
        return toast('최종 승인했습니다. 업무를 완료로 옮겼습니다');
      }
      t.at = 'doc';
      t.state = { kind: 'run', text: '문서화 진행 중', age: '방금 전' };
      render();
      return toast('리뷰를 통과 처리했습니다. 문서화 단계로 넘어갑니다');
    }
    const addNote = e.target.closest('[data-add-note]');
    if (addNote) {
      const t = TASKS.find(x => x.id === addNote.dataset.addNote);
      const el = $('#task-note-input');
      const txt = (el?.value || '').trim();
      if (!txt) {
        el?.classList.add('is-shake'); el?.focus();
        setTimeout(() => el?.classList.remove('is-shake'), 1200);
        return toast('기록할 내용을 적어 주세요');
      }
      t.notes = t.notes || [];
      t.notes.unshift({ by: ME, kind: uiState.noteKind, time: '방금 전', text: txt });
      render();
      return toast('기록을 남겼습니다. 다음 AI 세션에도 전달됩니다');
    }
    const gEdit = e.target.closest('[data-goal-edit]');
    if (gEdit) {
      uiState.goalEditTask = uiState.goalEditTask === gEdit.dataset.goalEdit ? null : gEdit.dataset.goalEdit;
      render();
      $(`#goal-input-${gEdit.dataset.goalEdit}`)?.focus();
      return;
    }
    const gSave = e.target.closest('[data-goal-save]');
    if (gSave) {
      const t = TASKS.find(x => x.id === gSave.dataset.goalSave);
      const val = ($(`#goal-input-${t.id}`)?.value || '').trim();
      if (val) t.goal = val;
      uiState.goalEditTask = null;
      render();
      return toast('목표를 저장했습니다');
    }
    const cTog = e.target.closest('[data-crit-toggle]');
    if (cTog) {
      uiState.critAddTask = uiState.critAddTask === cTog.dataset.critToggle ? null : cTog.dataset.critToggle;
      render();
      $(`#crit-input-${cTog.dataset.critToggle}`)?.focus();
      return;
    }
    const cSave = e.target.closest('[data-crit-save]');
    if (cSave) {
      const t = TASKS.find(x => x.id === cSave.dataset.critSave);
      const val = ($(`#crit-input-${t.id}`)?.value || '').trim();
      if (!val) return toast('완료 조건을 입력해 주세요');
      t.criteria = t.criteria || [];
      t.criteria.push({ text: val, state: 'open', note: '방금 추가' });
      uiState.critAddTask = null;
      render();
      return toast('완료 조건을 추가했습니다');
    }

    // Wiki 문서 및 변경안 편집 · 수정 요청
    if (e.target.closest('[data-wiki-edit-toggle]')) { uiState.wikiEdit = !uiState.wikiEdit; render(); return; }
    if (e.target.closest('[data-wiki-edit-save]')) {
      WIKI_DOC.concl = ($('#wd-concl')?.value || '').trim() || WIKI_DOC.concl;
      WIKI_DOC.why = ($('#wd-why')?.value || '').trim() || WIKI_DOC.why;
      WIKI_DOC.state = ($('#wd-state')?.value || '').trim() || WIKI_DOC.state;
      WIKI_DOC.next = ($('#wd-next')?.value || '').trim() || WIKI_DOC.next;
      WIKI_DOC.edited = true;
      uiState.wikiEdit = false;
      render();
      return toast('문서 수정본을 저장했습니다. 사람 수정 문단은 우선 보존됩니다');
    }
    if (e.target.closest('[data-wr-revise-toggle]')) {
      uiState.wikiReviseOpen = !uiState.wikiReviseOpen;
      render();
      $('#wr-revise-input')?.focus();
      return;
    }
    if (e.target.closest('[data-wr-revise-send]')) {
      const el = $('#wr-revise-input');
      const txt = (el?.value || '').trim();
      if (!txt) {
        el?.classList.add('is-shake'); el?.focus();
        setTimeout(() => el?.classList.remove('is-shake'), 1200);
        return toast('수정이 필요한 문장이나 이유를 적어 주세요');
      }
      WIKI_DRAFT.reviseRequests.unshift(txt);
      uiState.wikiReviseOpen = false;
      render();
      return toast('수정 요청을 보냈습니다. 현재 게시된 v3는 그대로 유지됩니다');
    }
    if (e.target.closest('[data-wr-edit-toggle]')) { uiState.wikiDraftEdit = !uiState.wikiDraftEdit; render(); return; }
    if (e.target.closest('[data-wr-edit-save]')) {
      WIKI_DRAFT.new = ($('#wrd-new')?.value || '').trim() || WIKI_DRAFT.new;
      WIKI_DRAFT.why2 = ($('#wrd-why2')?.value || '').trim() || WIKI_DRAFT.why2;
      WIKI_DRAFT.state = ($('#wrd-state')?.value || '').trim() || WIKI_DRAFT.state;
      WIKI_DRAFT.next = ($('#wrd-next')?.value || '').trim() || WIKI_DRAFT.next;
      WIKI_DRAFT.humanEdited = true;
      uiState.wikiDraftEdit = false;
      render();
      return toast('변경안 v4에 사람 수정 내용을 반영했습니다');
    }
    if (e.target.closest('[data-wr-publish]')) {
      WIKI_DRAFT.published = true;
      render();
      return toast('본문과 그림을 v4로 함께 게시했습니다');
    }
    if (e.target.closest('[data-min-edit-toggle]')) { uiState.minutesEdit = !uiState.minutesEdit; render(); return; }
    if (e.target.closest('[data-min-edit-save]')) {
      MINUTES_DOC.p1 = ($('#min-p1')?.value || '').trim() || MINUTES_DOC.p1;
      MINUTES_DOC.p3 = ($('#min-p3')?.value || '').trim() || MINUTES_DOC.p3;
      MINUTES_DOC.p5 = ($('#min-p5')?.value || '').trim() || MINUTES_DOC.p5;
      MINUTES_DOC.edited = true;
      uiState.minutesEdit = false;
      render();
      return toast('회의록 원문을 저장했습니다. 인용 문서에 변경 검토 표시가 붙습니다');
    }

    const tEl = e.target.closest('[data-toast]');
    if (tEl) { if (tEl.tagName === 'A') e.preventDefault(); toast(tEl.dataset.toast); }
    if (!e.target.closest('.pop') || e.target.closest('.pop a, .pop button')) closePops();
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closePops(); return; }
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target.closest('.fc-node, .sent');
    if (!el) return;
    e.preventDefault();
    el.classList.contains('sent') ? selectSentence(el.dataset.k) : selectStep(el.dataset.step);
  });

  document.addEventListener('change', e => {
    if (e.target.name === 'notekind') { uiState.noteKind = e.target.value; return; }
    if (e.target.name !== 'option' && e.target.name !== 'ansmode') return;
    const curReq = REQUESTS.find(x => pageId === `decisions-${x.id}`);
    if (curReq && $('#dec-reason')) curReq.draftReason = $('#dec-reason').value;
    query = `pick=${e.target.value}`; setQuery(query);
    const y = $('#main').scrollTop;
    render();
    $('#main').scrollTop = y;
    const focusEl = e.target.value === 'custom'
      ? $('#dec-reason')
      : $(`input[name="${e.target.name}"][value="${e.target.value}"]`);
    focusEl?.focus();
  });

  document.addEventListener('input', e => {
    if (!e.target.classList.contains('searchbar__inp')) return;
    // 입력창까지 다시 그리면 한글을 조합하는 도중에 글자가 끊긴다
    uiState.searchQuery = e.target.value;
    $('#search-results').innerHTML = fixLinks(searchResults(new URLSearchParams(query)));
    save();
  });

  // 차트 툴팁: 마우스를 올리거나 키보드로 초점을 주면 같은 내용을 보여 준다
  let tipEl;
  const showTip = (el, x, y) => {
    if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'viztip'; tipEl.setAttribute('role', 'tooltip'); document.body.append(tipEl); }
    const [head, ...rest] = el.dataset.tip.split('|');
    tipEl.innerHTML = `<b>${head}</b>${rest.join('<br>')}`;
    tipEl.hidden = false;
    const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    tipEl.style.left = `${Math.min(Math.max(8, x + 12), innerWidth - w - 8)}px`;
    tipEl.style.top = `${Math.max(8, y - h - 12)}px`;
  };
  const hideTip = () => { if (tipEl) tipEl.hidden = true; };
  document.addEventListener('mousemove', e => {
    const el = e.target.closest ? e.target.closest('[data-tip]') : null;
    if (el) showTip(el, e.clientX, e.clientY); else hideTip();
  });
  document.addEventListener('focusin', e => {
    const el = e.target.closest ? e.target.closest('[data-tip]') : null;
    if (!el) return;
    const r = el.getBoundingClientRect();
    showTip(el, r.left + r.width / 2, r.top);
  });
  document.addEventListener('focusout', hideTip);

  // 정적 HTML이 이미 같은 내용을 담고 있다. 주소에 조건(필터, 선택)이 있을 때만 다시 그린다.
  // 이 탭에서 눌러 본 결과가 남아 있으면 그 상태로 다시 그린다.
  if (load() || query) render();
})();
