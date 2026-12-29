import { type Pool, type Transaction, withScope } from '@mandu/db';
import { type Reading, Repository, type Settings } from './client.js';

interface Target { link: string; number: number }
interface Links {
  project: string;
  owner: string;
  fingerprint: string;
  generation: string;
  editable: boolean | null;
  version: number;
  items: Array<Target & { head: string; checkedAt: string }>;
}

export async function linksOf(tx: Transaction, task: string) {
  return (await tx.query<{ info: Links | null }>('select mandu.github_links($1) as info', [task])).rows[0]!.info;
}

const interval = 60_000;

export class Github {
  private readonly repos = new Map<string, Repository>();
  private readonly readings = new Map<string, Reading>();
  private active: Promise<void> | undefined;

  constructor(settings: Settings, send: typeof fetch = fetch) {
    const installations = new Map<number, { retryAt: number; failures: number; epoch: number }>();
    for (const approval of settings.approvals) {
      const state = installations.get(approval.installation) ?? { retryAt: 0, failures: 0, epoch: 0 };
      installations.set(approval.installation, state);
      this.repos.set(approval.project, new Repository(settings, approval, send, state));
    }
  }

  approved(project: string, owner: string) {
    const repo = this.repos.get(project);
    return repo?.approval.owner === owner ? repo : undefined;
  }

  connected(info: Links) {
    const repo = this.approved(info.project, info.owner);
    return repo?.proof === info.fingerprint ? repo : undefined;
  }

  remember(link: string, reading: Reading) {
    this.readings.set(link, reading);
  }

  async view(tx: Transaction, task: string) {
    const info = await linksOf(tx, task);
    if (!info) return null;
    const repo = this.connected(info);
    return {
      editable: !!repo && info.editable === true,
      items: info.items.map(({ link, number, head, checkedAt }) => {
        const recent = repo ? this.readings.get(link) : undefined;
        const current = recent && recent.epoch === repo?.epoch && recent.pr.value.head === head && Date.now() - recent.at < interval * 2
          ? { ...recent.pr.value, checks: recent.result } : null;
        return { number, checkedAt, current };
      }),
    };
  }

  start(pool: Pool) {
    const timer = setInterval(() => void this.poll(pool), interval);
    timer.unref();
    void this.poll(pool);
    return async () => {
      clearInterval(timer);
      await this.active;
    };
  }

  poll(pool: Pool): Promise<void> {
    return this.active ??= this.refresh(pool).catch(() => {
      this.readings.clear();
    }).finally(() => { this.active = undefined; });
  }

  private async refresh(pool: Pool) {
    const obsolete = new Set(this.readings.keys());
    for (const repo of this.repos.values()) {
      const params = [repo.approval.project, repo.approval.owner, repo.proof];
      const scope = { userId: repo.approval.ownerId, project: repo.approval.project };
      const rows = await withScope(pool, scope, async (tx) =>
        (await tx.query<Target>('select * from mandu.github_targets($1,$2,$3)', params)).rows).catch(() => []);
      if (!rows.length) continue;
      // DB 트랜잭션은 외부 요청을 기다리지 않는다. 다음 요청 직전에 연결과 권한을 다시 확인한다.
      const valid = (link?: string) => withScope(pool, scope, async (tx) =>
        (await tx.query<{ ok: boolean }>('select exists(select from mandu.github_targets($1,$2,$3) where $4::uuid is null or link=$4) as ok',
          [...params, link ?? null])).rows[0]!.ok);
      const token = await repo.authorize(valid).catch(() => null);
      const byNumber = new Map<number, Reading | null>();
      for (const { link, number } of rows) {
        obsolete.delete(link);
        if (token && !byNumber.has(number)) {
          byNumber.set(number, await repo.read(token, number, this.readings.get(link), () => valid(link)).catch(() => null));
        }
        const reading = byNumber.get(number);
        if (reading) {
          const saved = await withScope(pool, { ...scope, access: 'write' }, (tx) => tx.query<{ ok: boolean }>('select mandu.observe_github_pull($1,$2,$3,$4,$5) as ok',
            [...params, link, reading.pr.value.head]));
          if (saved.rows[0]?.ok) {
            this.remember(link, reading);
            continue;
          }
        }
        this.readings.delete(link);
      }
    }
    for (const link of obsolete) this.readings.delete(link);
  }
}
