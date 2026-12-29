import { type Pool, type Transaction, withScope } from '@mandu/db';
import { type Reading, Repository, type Settings } from './client.js';

export interface Target { link: string; number: number }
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

interface Creation {
  projectVersion: number;
  allowed: boolean;
  requests: Array<{ head: string; base: string; number: number | null; at: string; by: { displayName: string }; linked: boolean }>;
}

export async function creationOf(tx: Transaction, task: string, generation: string) {
  return (await tx.query<{ info: Creation | null }>(
    "select case when mandu.github_links($1)->>'generation'=$2 then mandu.pull_creation($1) end as info", [task, generation])).rows[0]!.info;
}

const interval = 60_000;
const slowInterval = 15 * interval;
interface Snapshot { reading: Reading | null; ended: boolean; closed: boolean; round: number; epoch: number }
interface Scheduled extends Target { ended: boolean; checked: string }
interface Job { slow: boolean; last: number; run(): Promise<void> }

function closed(reading: Reading) {
  return reading.pr.value.state === 'closed' || reading.pr.value.state === 'merged';
}

// 한 설치의 지연으로 다른 저장소의 조회가 모두 밀리지 않도록 요청 수를 제한해 나눠 처리한다.
async function parallel<T>(items: T[], run: (item: T) => Promise<void>) {
  const queue = items.values();
  const drain = async () => {
    for (let item = queue.next(); !item.done; item = queue.next()) await run(item.value);
  };
  await Promise.all(Array.from({ length: Math.min(10, items.length) }, drain));
}

export class Github {
  private readonly repos = new Map<string, Repository>();
  private readonly readings = new Map<string, Snapshot>();
  private active: Promise<void> | undefined;

  constructor(settings: Settings, send: typeof fetch = fetch) {
    const installations = new Map<number, { retryAt: number; failures: number; epoch: number; writes: { retryAt: number; failures: number } }>();
    for (const approval of settings.approvals) {
      const state = installations.get(approval.installation) ?? { retryAt: 0, failures: 0, epoch: 0, writes: { retryAt: 0, failures: 0 } };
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

  forget(link: string) { this.readings.delete(link); }

  remember(link: string, reading: Reading, ended = false, round = reading.at) {
    this.readings.set(link, { reading, ended, round, closed: closed(reading), epoch: reading.epoch });
  }

  async view(tx: Transaction, task: string) {
    const info = await linksOf(tx, task);
    if (!info) return null;
    const repo = this.connected(info);
    const name = repo?.verified ? repo.approval.name : null;
    const creation = name && repo?.approval.createPulls ? await creationOf(tx, task, info.generation) : null;
    return {
      ...(creation && (repo?.canCreate || creation.requests.length) && {
        creation: { ...creation, repository: name, allowed: creation.allowed && !!repo?.canCreate, base: repo?.defaultBranch ?? '' },
      }),
      editable: !!repo && info.editable === true,
      items: info.items.map(({ link, number, head, checkedAt }) => {
        const url = name ? 'https://github.com/' + name + '/pull/' + number : null;
        const snapshot = this.readings.get(link);
        const recent = snapshot?.reading;
        const period = snapshot && (snapshot.ended || snapshot.closed) ? slowInterval : interval;
        const current = url && recent && recent.epoch === repo?.epoch && recent.pr.value.head === head && Date.now() - recent.at < period * 2
          ? { ...recent.pr.value, checks: recent.result } : null;
        return { number, url, checkedAt, current };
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
    const round = Date.now();
    const obsolete = new Set(this.readings.keys());
    const jobs: Job[] = [];
    await parallel([...this.repos.values()], async (repo) => {
      const params = [repo.approval.project, repo.approval.owner, repo.proof];
      const scope = { userId: repo.approval.ownerId, project: repo.approval.project };
      const targets = (link: string | null) => withScope(pool, scope, async (tx) =>
        (await tx.query<Scheduled>('select * from mandu.scheduled_pulls($1,$2,$3,$4)', [...params, link])).rows);
      // PR이 없는 기존 연결도 재시작 후 저장소 이름을 공개하기 전에 다시 확인한다.
      const connected = () => withScope(pool, scope, async (tx) =>
        (await tx.query<{ ok: boolean }>("select mandu.github_settings($1)->>'fingerprint' = $2 as ok",
          [repo.approval.project, repo.proof])).rows[0]!.ok);
      const auth = await repo.authorize(connected).catch(() => null);
      if (!auth) return;
      const rows = await targets(null).catch(() => []);
      const groups = new Map<number, Scheduled[]>();
      for (const row of rows) {
        obsolete.delete(row.link);
        const group = groups.get(row.number) ?? [];
        group.push(row);
        groups.set(row.number, group);
      }
      for (const [number, group] of groups) {
        // 한 PR이 여러 업무에 걸쳐 있으면 가장 자주 확인할 업무를 따른다.
        const first = group.find((row) => !row.ended) ?? group[0]!;
        let slow = true;
        let last = round;
        for (const { link, ended } of group) {
          const snapshot = this.readings.get(link);
          if (!ended && (!snapshot || snapshot.ended || !snapshot.closed)) slow = false;
          if (snapshot) snapshot.ended = ended;
          last = Math.min(last, snapshot?.epoch === auth.epoch ? snapshot.round : 0);
        }
        if (slow && last && round - last < slowInterval) continue;
        jobs.push({ slow, last, run: async () => {
          const previous = this.readings.get(first.link)?.reading ?? undefined;
          const updated = new Set<string>();
          const reading = await repo.read(auth, number, previous, async () => (await targets(first.link)).length > 0,
            async (head) => {
              for (const { link, checked } of group) {
                if (repo.epoch !== auth.epoch || !repo.verified) break;
                const saved = await withScope(pool, { ...scope, access: 'write' }, (tx) =>
                  tx.query<{ ok: boolean }>('select mandu.observe_current_pull($1,$2,$3,$4,$5,$6) as ok',
                    [...params, link, head, checked])).catch(() => null);
                if (saved?.rows[0]?.ok) updated.add(link);
              }
            }).catch(() => null);
          for (const { link, ended } of group) {
            if (reading && repo.epoch === auth.epoch && updated.has(link)) {
              this.remember(link, reading, ended, round);
              continue;
            }
            // 일시 실패해도 느린 확인 주기는 유지하고 이전 판정만 지운다.
            this.readings.set(link, { reading: null, ended, round, epoch: auth.epoch,
              closed: this.readings.get(link)?.closed ?? false });
          }
        } });
      }
    });
    for (const link of obsolete) this.readings.delete(link);

    // 다른 설치의 인증 지연이 PR 조회 시간을 모두 소진하지 않게 한다.
    // 요청 3개가 각각 5초 걸릴 수 있으므로 새 조회는 처음 40초에만 시작한다.
    const deadline = Date.now() + 40_000;
    jobs.sort((a, b) => Number(a.slow) - Number(b.slow) || a.last - b.last);
    await parallel(jobs, async (job) => {
      if (Date.now() < deadline) await job.run();
    });
  }
}
