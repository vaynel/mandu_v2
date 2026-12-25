// `mandu` 명령을 의존성까지 한 파일(dist/mandu.mjs)로 묶고 그 SHA-256을 옆에 쓴다.
// 저장소가 없는 서버가 이 파일 하나만 받아 Node로 실행한다. Mandu 서버가 /cli/ 아래로 내려 준다(dev-host.sh setup이 복사한다).
//   npm run bundle -w @mandu/worker
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('..', import.meta.url);
const out = fileURLToPath(new URL('dist/mandu.mjs', root));
const { version } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));

// 버전에 커밋을 붙여 어느 빌드인지 알 수 있게 한다. 저장소 밖에서 묶으면 패키지 버전만 쓴다.
let commit = '';
try {
  commit = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: fileURLToPath(root), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
} catch {
  commit = '';
}
const clientVersion = /^[0-9a-f]{7,40}$/.test(commit) ? `${version}+g${commit}` : version;

await build({
  entryPoints: [fileURLToPath(new URL('src/cli.ts', root))],
  outfile: out,
  bundle: true,
  platform: 'node',
  format: 'esm',
  // src/node-version.ts의 기준과 같다.
  target: 'node20.19',
  legalComments: 'none',
  define: { __MANDU_VERSION__: JSON.stringify(clientVersion), __MANDU_BUNDLED__: 'true' },
  logLevel: 'warning',
});
chmodSync(out, 0o755);
const digest = createHash('sha256').update(readFileSync(out)).digest('hex');
// sha256sum -c 가 읽는 형식.
writeFileSync(`${out}.sha256`, `${digest}  mandu.mjs\n`);
console.log(`dist/mandu.mjs  ${clientVersion}  sha256 ${digest}`);
