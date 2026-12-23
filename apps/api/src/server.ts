import { assertAppRole, createPool } from '@mandu/db';
import { buildApp } from './app.js';
import { connectOidc } from './auth/oidc.js';
import { loadConfig } from './config.js';

const config = loadConfig();
// DB 접속 정보는 PGHOST 등 표준 환경 변수로 받는다. 반드시 앱 계정이어야 한다.
const pool = createPool({ applicationName: 'mandu-api' });

try {
  await assertAppRole(pool);
  const oidc = await connectOidc(config);
  const app = await buildApp({ config, pool, oidc });

  const stop = async () => {
    await app.close();
    await pool.end();
  };
  process.once('SIGTERM', () => void stop());
  process.once('SIGINT', () => void stop());

  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  await pool.end().catch(() => {});
  process.exit(1);
}
