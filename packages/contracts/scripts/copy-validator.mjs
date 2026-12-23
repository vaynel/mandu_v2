// tsc는 생성한 검증기(.js)를 옮기지 않으므로 빌드 결과에 따로 복사한다.
import { copyFileSync, mkdirSync } from 'node:fs';

const from = new URL('../src/generated/validate.js', import.meta.url);
const to = new URL('../dist/generated/validate.js', import.meta.url);
mkdirSync(new URL('./', to), { recursive: true });
copyFileSync(from, to);
