// 시험 전용 API 프로세스. 모의 GitHub가 생성 요청을 받는 순간 응답과 종료 처리 없이 멈춘다.
import { generateKeyPairSync } from 'node:crypto';
import { buildApp, Github, loadConfig } from '@mandu/api';
import { createPool } from '@mandu/db';
import { apiServerEnv, appDb } from './env.ts';

process.once('message', async ({ approval, url, headers, payload }) => {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const repo = { id: approval.repository, full_name: approval.name };
  const github = new Github({ key, appId: 10, approvals: [approval] }, async (input, init) => {
    const path = new URL(input).pathname;
    if (path.endsWith('/access_tokens')) {
      const { permissions } = JSON.parse(init.body);
      return Response.json({ token: 'fake', permissions, repositories: [repo] }, { status: 201 });
    }
    if (path.startsWith('/app/')) return Response.json({ id: 123, app_id: 10, permissions: { pull_requests: 'write' } });
    if (path === '/repos/' + approval.name) return Response.json({ ...repo, default_branch: 'main' });
    if (path.endsWith('/pulls') && init.method === 'GET') return Response.json([]);
    if (path.endsWith('/pulls') && init.method === 'POST') process.exit(73);
    throw new Error('Unexpected request');
  });
  const unused = async () => { throw new Error('Unexpected login'); };
  const app = await buildApp({ pool: createPool(appDb), config: loadConfig(apiServerEnv), github,
    oidc: { start: unused, finish: unused, refresh: unused, logoutUrl: () => '/' } });
  await app.inject({ url, method: 'POST', headers, payload });
  process.exit(1);
});
