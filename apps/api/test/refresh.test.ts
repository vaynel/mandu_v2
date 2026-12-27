import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Pool } from '@mandu/db';
import { buildApp } from '../src/app.js';
import type { Oidc } from '../src/auth/oidc.js';
import { sealRefresh } from '../src/auth/refresh.js';
import { newToken, tokenHash } from '../src/auth/session.js';
import { loadConfig } from '../src/config.js';
import { USER_PUBLIC_ID } from './fake-pool.js';

const config = loadConfig({
  MANDU_PUBLIC_URL: 'https://mandu.example',
  MANDU_OIDC_ISSUER: 'https://login.example/realms/mandu',
  MANDU_OIDC_CLIENT_ID: 'mandu-web',
  MANDU_OIDC_CLIENT_SECRET: newToken(),
  MANDU_SESSION_SECRET: newToken(),
  MANDU_LOG_LEVEL: 'info',
});

describe('세션 재확인', () => {
  it('로그인 서버 장애는 503으로 막고, 복구하면 다시 확인한다. 교체한 값은 암호문으로만 남는다', async () => {
    const cookie = newToken();
    const hash = tokenHash(config.sessionSecret, cookie)!;
    const original = newToken();
    const rotated = newToken();
    let stored = sealRefresh(config, hash, '7', original);
    let due = true;
    const query = async (sql: string, params: unknown[] = []) => {
      if (sql.includes('mandu.find_session')) return { rows: [{ user_id: '7', public_id: USER_PUBLIC_ID, kind: 'human', refresh_due: due,
        display_name: '시험', can_create_projects: false, is_install_admin: false }] };
      if (sql.includes('mandu.begin_session_refresh')) return { rows: [{ token: stored }] };
      if (sql.includes('mandu.finish_session_refresh')) {
        stored = params[2] as Buffer;
        due = false;
      }
      return { rows: [] };
    };
    const pool = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
    const refresh = vi.fn<Oidc['refresh']>().mockRejectedValueOnce(new Error(original)).mockResolvedValue(rotated);
    const logs: string[] = [];
    const app = await buildApp({ config, pool, oidc: { refresh } as unknown as Oidc, logStream: { write: line => logs.push(line) } });
    const me = () => app.inject({ url: '/api/v1/me', headers: { cookie: '__Host-mandu_session=' + cookie } });
    try {
      const outage = await me();
      expect(outage.statusCode).toBe(503);
      expect(outage.json().code).toBe('unavailable');
      expect(due).toBe(true);
      const recovered = await me();
      expect(recovered.statusCode).toBe(200);
      expect(stored.includes(rotated)).toBe(false);
      due = true;
      expect((await me()).statusCode).toBe(200);
      expect(refresh.mock.calls[2]?.[0] === rotated).toBe(true);
      for (const value of [original, rotated, cookie]) expect((logs.join('') + outage.body + recovered.body).includes(value)).toBe(false);
      // 다른 세션에서 가져온 암호문은 Keycloak에 보내지 않는다.
      stored = sealRefresh(config, randomBytes(32), '7', original);
      due = true;
      expect((await me()).statusCode).toBe(503);
      expect(refresh).toHaveBeenCalledTimes(3);
    } finally {
      await app.close();
    }
  });
});
