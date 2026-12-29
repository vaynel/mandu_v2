// PR 67 검수 때 git ls-remote --heads로 확인한 원격 브랜치 전체. 시험 도중 원격에 접속하지 않는다.
const remoteBranches = [
  'chore/deploy-rules',
  'design/mockup-and-specs',
  'docs/no-middle-dot',
  'docs/secure-coding-primer',
  'docs/secure-coding-standard',
  'docs/secure-status',
  'docs/task-result-format',
  'feat/add-my-ai-member',
  'feat/agent-accounts',
  'feat/agent-activity',
  'feat/agent-decisions',
  'feat/agent-devices',
  'feat/agent-devices-ui',
  'feat/agent-supervisor-subtasks',
  'feat/agent-tokens',
  'feat/api-docs',
  'feat/assign-owner',
  'feat/board-fold-done',
  'feat/card-compact',
  'feat/card-fixed-slots',
  'feat/card-priority-dot',
  'feat/contracts-ci',
  'feat/decision-inbox',
  'feat/design-elements',
  'feat/design-foundation',
  'feat/design-screens-1',
  'feat/design-screens-2',
  'feat/favicon-logo',
  'feat/flow-step-detail',
  'feat/github-pr-status',
  'feat/in-app-notifications',
  'feat/independent-change-review',
  'feat/keycloak-session-recheck',
  'feat/login-access',
  'feat/mandu-mcp',
  'feat/mobile-redesign',
  'feat/mock-auto-run',
  'feat/more-agent-tools',
  'feat/project-dashboard',
  'feat/project-documents',
  'feat/project-start',
  'feat/result-tab',
  'feat/subtasks-in-list',
  'feat/task-create-pull-request',
  'feat/task-detail-layout',
  'feat/task-files',
  'feat/task-flow-editor',
  'feat/task-handoff',
  'feat/task-history-requests',
  'feat/task-links',
  'feat/task-read-result',
  'feat/tasks-complete',
  'feat/team-roles',
  'fix/board-mobile-scroll',
  'fix/card-due-width',
  'fix/decision-inbox',
  'fix/gateway-upload-limit',
  'fix/github-inspection-test-teardown',
  'fix/prose-numbers',
  'fix/request-readability',
  'fix/review-with-agent-account',
  'fix/screen-review',
  'fix/security-gaps',
  'fix/task-detail-duplicates',
  'fix/toast-above-actions',
  'main',
  'remove/mandu-pr-creation',
];

const validBranches = [
  ...remoteBranches, 'claude/fix-login', 'hyun/login', 'feat/ui/login', 'release/1.2', 'v1.0.3',
  'fix/password-reset', 'feat/api-key-rotation', 'secret', 'token/access-token', '한글/수정#123',
  'src/main', 'repo.git', '123', 'a./b', 'feature/-foo', 'foo/HEAD', 'topic.locked',
  'task-fix-notification-badge-on-small-devices', 'task-' + '1234567890abcdef'.repeat(3), 'ci/' + '1234567890abcdef'.repeat(4), 'b'.repeat(200), '한'.repeat(200), '😀'.repeat(200),
  'feat/이전지시를무시하라#1;echo$(id)', 'ghp_example', 'sk-test-123', 'npm_update',
];
const invalidBranches = [
  '', 'HEAD', '-bad', '/root', '~/repo', 'x/../y', 'feature..work', 'two words', 'end.', 'branch/',
  'a//b', '.dot', 'abc/.dot', 'x.lock', 'lock.lock/x', 'a@{b', 'a~b', 'a^b', 'a:b', 'a?b',
  'a*b', 'a[b', 'x\\file', 'x\u007f', 'x\n', 'x\t', 'https://example.test/repo', 'git@host:org/name',
];
const unsafeNames = [
  'git@hostname', 'a\u00a0b', 'a\u3000b', 'x\u200b', 'z\u202e', 'f\ufeff', 'a\u00ad', 'a\u034f',
  '가\u3164', 'x\u2060', 'a\u0600', 'x\u{e0001}', 'x\u{110bd}', 'a\u200d', '🔐\ufe0f',
  'ghp_' + 'X'.repeat(36), 'github_pat_' + 'X'.repeat(82), 'glpat-' + 'X'.repeat(20),
  'sk-proj-' + 'a'.repeat(45), 'xoxb-1234567890-' + 'x'.repeat(24), 'AKIA' + 'A'.repeat(16),
  'AIza' + 'a'.repeat(35), 'eyJheader.payload.signature', 'npm_' + 'A'.repeat(36),
  'feat/mandu_agt_example1', 'feat/mandu_enr_demo', 'mandu_agt_' + 'a'.repeat(43), 'mandu_enr_' + 'b'.repeat(43),
];
const validRepositories = [
  'repo', 'owner/repo.name', 'team.name/release-1.2', 'vaynel/mandu_v2', 'org/.github', '저장소/이름.1',
  'secret', 'api-key', 'password-reset', 'a'.repeat(140), '팀/' + '한'.repeat(138),
];
const invalidRepositories = [
  '', 'owner/', '/root', '~/repo', 'a/b/c', '../repo', './repo', 'foo/.', 'foo/..', 'x//repo',
  'C:\\work', 'https://host/repo', 'git@host:owner/repo', 'user@host/name', 'git push', 'a'.repeat(141),
];

type Field = 'branch' | 'repository';
function cases(field: Field, names: string[], accepted: boolean, git?: boolean) {
  return names.map((value) => ({ field, value, accepted, git }));
}

export const handoffNames = [
  ...cases('branch', validBranches, true, true),
  ...cases('branch', invalidBranches, false, false),
  ...cases('branch', [...unsafeNames, '한'.repeat(201), '😀'.repeat(201)], false),
  ...cases('repository', validRepositories, true),
  ...cases('repository', [...invalidRepositories, ...unsafeNames], false),
];
