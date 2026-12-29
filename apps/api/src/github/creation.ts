import { type Pool, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { forbidden, HttpError, invalidRequest, versionConflict } from '../errors.js';
import { type WriteBody, writeBody } from '../operations.js';
import { taskParams } from '../tasks/routes.js';
import { agentOf, authenticateAgent, tokenHashOf } from '../worker/auth.js';
import type { WorkerAccess } from '../worker/documents.js';
import { type Branches, type OpenPull, validBranch } from './client.js';
import { creationOf, type Github, linksOf } from './service.js';

type Input = Branches & { projectVersion: number } & ({ checkOnly: true } | { title: string; body: string });
const projectVersion = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const branch = { type: 'string', minLength: 1, maxLength: 200 };
const create = writeBody('change', { required: ['projectVersion','head','base','title','body'], properties: {
  projectVersion, head: branch, base: branch, title: { type: 'string', minLength: 1, maxLength: 256, pattern: '^[^\\r\\n]+$' },
  body: { type: 'string', maxLength: 20000 },
} });
const lookup = writeBody('change', { required: ['projectVersion','head','base','checkOnly'], properties: {
  projectVersion, head: branch, base: branch, checkOnly: { const: true },
} });
const response = {
  type: 'object', additionalProperties: false, required: ['version','state','number'], properties: {
    version: { type: 'integer' }, state: { enum: ['linked','unknown'] },
    number: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
  },
};
const publicText = (value: string) => value.replaceAll('@', '＠');

export function registerCreation(app: FastifyInstance, prefix: '/api/v1' | '/worker/v1',
  { github, config, pool }: { github?: Github | undefined; pool: Pool; config: Config }, access: WorkerAccess) {
  app.post<{ Params: { task: string }; Body: WriteBody<Input> }>(prefix + '/tasks/:task/pulls/create', {
    schema: { params: taskParams, querystring: { type: 'object', additionalProperties: false, properties: {} },
      body: { oneOf: [create, lookup] }, response: { 200: response } },
  }, async (request) => {
    const { task } = request.params;
    const { params, update } = request.body;
    const { head, base } = params;
    const checking = 'checkOnly' in params;
    const worker = prefix === '/worker/v1';
    const actor = worker ? agentOf(request) : await requireUser(pool, config, request);
    if (!validBranch(head) || !validBranch(base) || head === base || (!checking && !params.title.trim())) {
      throw invalidRequest('github.branch');
    }
    const snapshot = () => access.read(request, async (tx) => {
      const info = await linksOf(tx, task);
      const repo = info && github?.connected(info);
      if (!info?.editable || !repo?.approval.createPulls) throw forbidden();
      const state = await creationOf(tx, task, info.generation);
      if (!state || (!state.allowed && (!checking || worker))) throw forbidden();
      return { info, repo, state };
    });
    const { info, repo, state } = await snapshot();
    if (params.projectVersion !== state.projectVersion) throw versionConflict();
    const pending = state.requests.find((r) => r.head === head && r.base === base);
    if (checking && !pending) throw forbidden();
    const valid = async () => {
      const current = await snapshot();
      return current.repo === repo && current.info.generation === info.generation;
    };
    const unverified = () => invalidRequest('github.unverified');
    const auth = await repo.authorize(valid).catch(() => { throw unverified(); });
    if (auth.branch !== base) throw invalidRequest('github.branch');
    if (!checking && !repo.canCreate) throw forbidden();
    if (!await valid()) throw forbidden();
    let pull: OpenPull | null = await repo.findOpen(auth, params).catch(() => { throw unverified(); });
    const scope = { userId: actor.id, access: 'write' as const,
      ...(worker && { channel: 'worker' as const, deviceId: agentOf(request).deviceId }) };
    const reauthenticate = async () => {
      const current = worker ? await authenticateAgent(pool, request) : await requireUser(pool, config, request);
      if (current.id !== actor.id) throw forbidden();
    };

    // 이번 트랜잭션에서 처음 접수한 호출만 전송한다. 재생한 operations 결과는 전송권이 아니다.
    let ref = '';
    let expected = 0;
    let dispatched = false;
    const reserve = async () => {
      await reauthenticate();
      const outcome = await access.write(request, 'github.createPull', [task, info.generation], request.body, async (tx) => {
        const result = await tx.query<{ claim: { id: string; version: number; send: boolean } }>(
          'select mandu.reserve_pull($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) as claim',
          [task, update.expectedVersion, info.generation, repo.proof, params.projectVersion, repo.approval.repository, update.operationId,
            head, base, checking, !!pull, worker ? tokenHashOf(request) : null]);
        const claim = result.rows[0]!.claim;
        dispatched = claim.send;
        return { status: 200, project: info.project, body: { id: claim.id, version: claim.version } };
      });
      const saved = outcome.body as { id: string; version: number };
      ref = saved.id;
      expected = saved.version;
      return dispatched;
    };

    if (pull || checking || pending) {
      await reserve();
    } else {
      const link = new URL('/projects/' + info.project + '/tasks/' + task, config.publicUrl).href;
      const body = 'Mandu: ' + link + ' (' + (worker ? 'AI' : 'human') + ')\n\n' + publicText(params.body);
      try {
        pull = await repo.createPull(auth.epoch, { head, base, title: publicText(params.title), body }, reserve);
      } catch (error) {
        if (!ref) {
          if (error instanceof HttpError || (error instanceof Error && 'code' in error && String(error.code).startsWith('MD'))) throw error;
          throw unverified();
        }
        // 전송 이후의 모든 실패는 미확정이다. 다음 요청은 조회만 한다.
      }
    }

    if (pull && dispatched) {
      const { number } = pull;
      // 정기 조회와 같은 승인 소유자 범위로 해당 요청의 외부 결과만 남긴다.
      await withScope(pool, { userId: repo.approval.ownerId, access: 'write' }, (tx) =>
        tx.query('select mandu.note_pull_result($1,$2,$3)', [ref, update.operationId, number]));
    }
    await reauthenticate();
    const now = await snapshot();
    if (now.info.generation !== info.generation || now.repo !== repo) throw forbidden();
    if (pull && repo.verified && repo.epoch === auth.epoch) {
      const { number, sha } = pull;
      const result = await withScope(pool, scope, (tx) => tx.query<{ version: string }>(
        'select mandu.link_requested_pull($1,$2,$3,$4,$5,$6,$7,$8) as version', [task, ref, repo.proof, number, sha, checking, expected, params.projectVersion]));
      return { state: 'linked', version: Number(result.rows[0]!.version), number };
    }
    return { state: 'unknown', version: now.info.version, number: null };
  });
}
