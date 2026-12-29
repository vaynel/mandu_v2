import { type Pool, type Transaction, withScope } from '@mandu/db';
import { versionConflict } from '../errors.js';
import type { WriteBody } from '../operations.js';
import { personSchema } from '../projects/routes.js';
import { type Github, linksOf } from './service.js';

const strict = (properties: Record<string, object>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const text = { type: 'string' };
const integer = { type: 'integer' };
const bool = { type: 'boolean' };
const labels = { type: 'array', items: text };
const heads = { type: 'array', maxItems: 10, items: strict({
  number: { type: 'integer', minimum: 1, maximum: 2147483647 }, head: { type: 'string', pattern: '^[a-f0-9]{40}$' },
}) };
const results = { type: 'array', maxItems: 5000, items: { enum: ['pass', 'changes'] } };
export const opinionSchema = { ...text, minLength: 1, maxLength: 2000, pattern: '\\S' };
export const soloInput = strict({ reason: opinionSchema, heads: { ...heads, minItems: 1 } });
export const inspectionInput = strict({ verdict: { enum: ['pass','changes'] }, opinion: opinionSchema,
  results: { ...results, minItems: 1 }, heads: { ...heads, minItems: 1 } });
export const inspectionsSchema = strict({
  version: integer, revision: integer, criteria: labels, reference: text, canSolo: bool, total: integer, gate: bool, canMove: bool, canPass: bool, canRecord: bool,
  items: { type: 'array', items: strict({ by: personSchema, creator: bool, at: text, step: text,
    verdict: { enum: ['pass','changes','exception','solo'] }, opinion: text, revision: integer, results, criteria: labels, reference: text, heads,
    reason: { anyOf: [text, { type: 'null' }] } }) },
});

interface State {
  version: number; canPass: boolean; canRecord: boolean; gate: boolean; canMove: boolean;
  items: Array<{ verdict: string; reason: string | null; heads: Array<{ number: number; head: string }> }>;
}
async function stateOf(tx: Transaction, task: string, offset = 0) {
  return (await tx.query<{ state: State }>('select mandu.inspection_state($1,$2) as state', [task, offset])).rows[0]!.state;
}

export async function inspectionsOf(tx: Transaction, task: string, github: Github | undefined, offset = 0) {
  const state = await stateOf(tx, task, offset);
  const pulls = await github?.view(tx, task);
  for (const item of state.items) {
    if (item.verdict === 'exception') continue;
    if (!pulls?.items.length || item.heads.length !== pulls.items.length ||
        item.heads.some(({ number, head }, i) => pulls.items[i]?.number !== number || pulls.items[i]?.current?.head !== head)) {
      if (item.verdict !== 'solo') item.reason ??= 'unavailable';
    }
    // 승인된 연결을 확인할 수 없으면 과거 커밋도 공개하지 않는다.
    if (!pulls?.items.some((pr) => pr.url)) item.heads = [];
  }
  return state;
}

type Read = <T>(run: (tx: Transaction) => Promise<T>) => Promise<T>;

// 업무 권한과 연결을 먼저 확인한다. 외부 호출 사이에는 DB 연결을 반납한다.
// 확인 결과는 사용자 입력과 별도로 전달하고, 저장 잠금 안에서 계정, 버전과 모든 연결을 다시 대조한다.
export async function verifyChange(pool: Pool, github: Github | undefined, read: Read, task: string, body: WriteBody<Record<string, unknown>>) {
  const { params, update } = body;
  const unchecked = { status: 'unchecked' };
  if (!github) return { status: 'disabled' };
  if (!params.inspection && params.step !== 'next' && !params.exceptionReason) return unchecked;
  const state = await read((tx) => stateOf(tx, task));
  if (state.version !== update.expectedVersion || !state.canRecord || (!params.inspection && !state.gate)
    || (params.step === 'next' && !state.canMove)) return unchecked;
  const info = await read((tx) => linksOf(tx, task));
  if (!info?.items.length || info.version !== state.version) return unchecked;
  const repo = github.connected(info);
  const unavailable = { ...info, status: 'unavailable' };
  if (!repo) return unavailable;
  const valid = () => read(async (tx) => {
    const current = await linksOf(tx, task);
    return current?.generation === info.generation && current.version === info.version && github.connected(current) === repo;
  });
  const auth = await repo.authorize(valid).catch(() => null);
  const observed = new Map<string, string>();
  const readings = await Promise.all(info.items.map(async (item) => {
    if (!auth) return null;
    return repo.read(auth, item.number, undefined, valid, async (head) => {
      observed.set(item.link, head);
      if (head === item.head) return;
      // 후속 검사에서 접근이 회수돼도 관찰한 변경으로 이전 검수를 무효화한다.
      const saved = await withScope(pool, { userId: repo.approval.ownerId, project: info.project, access: 'write' }, (tx) =>
        tx.query<{ ok: boolean }>('select mandu.observe_current_pull($1,$2,$3,$4,$5,$6) as ok',
          [info.project, info.owner, repo.proof, item.link, head, item.checkedAt]));
      if (!saved.rows[0]?.ok) throw versionConflict();
    }).catch(() => null);
  }));
  if (!await valid()) throw versionConflict();
  let failed = false;
  for (const [index, item] of info.items.entries()) {
    const reading = readings[index];
    if (reading && reading.epoch === repo.epoch && repo.verified) github.remember(item.link, reading);
    else {
      github.forget(item.link);
      failed = true;
    }
  }
  const now = await read((tx) => linksOf(tx, task));
  if (!now || now.generation !== info.generation || now.version !== info.version || github.connected(now) !== repo ||
    now.items.length !== info.items.length || now.items.some((item, i) => item.link !== info.items[i]?.link ||
      item.head !== (observed.get(item.link) ?? info.items[i]?.head))) throw versionConflict();
  return { ...now, status: failed || !auth || repo.epoch !== auth.epoch || !repo.verified ? 'unavailable' : 'verified',
    current: () => repo.verified && repo.epoch === auth?.epoch };
}

export async function applyChange(tx: Transaction, task: string, body: WriteBody<Record<string, unknown>>,
  verification: Awaited<ReturnType<typeof verifyChange>>) {
  if (verification.status === 'verified' && 'current' in verification && !verification.current()) throw versionConflict();
  await tx.query('select mandu.apply_task_change($1,$2,$3,$4)',
    [task, body.update.expectedVersion, JSON.stringify(body.params), JSON.stringify(verification)]);
  if (verification.status === 'verified' && 'current' in verification && !verification.current()) throw versionConflict();
}
