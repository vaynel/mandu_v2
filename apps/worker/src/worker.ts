import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { createClient, ManduApiError, type ManduClient } from './client.js';
import { loadConfig } from './config.js';
import { elapsed, supervise, type Result } from './mock-runner.js';

const offer = z.strictObject({ kind: z.literal('mock'), taskId: z.uuid(), runId: z.uuid(), generation: z.int().positive() });
const lease = z.strictObject({ ttlMs: z.int().min(0).max(30_000) });
const changes = '/worker/v1/mock/changes';

async function execute(client: ManduClient, assignment: z.infer<typeof offer>, shutdown: AbortSignal) {
  const { taskId, runId, generation } = assignment;
  const instance = randomUUID();
  async function request(action: 'claim' | 'start' | 'renew' | Result) {
    const sent = elapsed();
    const reply = await client.write('POST', '/worker/v1/mock/leases', generation, { taskId, runId, instance, action }, AbortSignal.timeout(4500));
    // 네트워크 지연을 실행 시간에 더하지 않는다. 감시 주기와 시계 해상도만큼 먼저 멈춘다.
    return sent + lease.parse(reply).ttlMs - 250;
  }
  if ((await request('claim')) <= elapsed() || shutdown.aborted) {
    await request('terminated');
    return;
  }
  const deadline = await request('start');
  if (deadline <= elapsed() || shutdown.aborted) {
    await request('terminated');
    return;
  }
  const run = supervise(deadline);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, shutdown]);
  signal.addEventListener('abort', run.stop, { once: true });

  async function monitor() {
    while (!signal.aborted) {
      const update = await client.get(changes, { wait: 1, runId }, signal);
      if (update !== null) return run.stop();
    }
  }
  async function renew() {
    while (!signal.aborted) {
      await sleep(10_000, undefined, { signal });
      const until = await request('renew');
      if (!signal.aborted) run.extend(until);
    }
  }
  // 한쪽 연결의 응답이 늦어져도 다른 쪽과 감시 프로세스의 타이머는 독립적이다.
  void monitor().catch(run.stop);
  void renew().catch(run.stop);
  const result = await run.result;
  controller.abort();
  try {
    await request(result);
  } catch (error) {
    // 정상 종료와 중지가 겹치면 결과를 버리고 종료 사실만 보낸다.
    if (result !== 'unknown' && error instanceof ManduApiError && error.status === 409) await request('terminated');
    else throw error;
  }
}

export async function runWorker() {
  const client = createClient(loadConfig(process.env));
  const controller = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => controller.abort());
  let pause = 500;
  while (!controller.signal.aborted) {
    try {
      const change = await client.get(changes, { wait: 1 }, controller.signal);
      if (change !== null) await execute(client, offer.parse(change), controller.signal);
      pause = 500;
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ManduApiError && [401, 403, 404].includes(error.status)) throw error;
      const retry = error instanceof ManduApiError ? error.retryAfterSeconds : null;
      await sleep(Math.max(pause, (retry ?? 0) * 1000) + Math.random() * 250, undefined, { signal: controller.signal }).catch(() => {});
      pause = Math.min(pause * 2, 15_000);
    }
  }
}
