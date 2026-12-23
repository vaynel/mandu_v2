// 공유 JSON 스키마(docs/contracts/mandu-v1.schema.json)에서 타입, 동작 목록과 검증기를 만든다.
//
//   node scripts/generate.mjs          생성물을 모두 다시 쓴다
//   node scripts/generate.mjs --check  저장소에 보관하는 생성물이 스키마와 같은지 검사한다
//
// 보관하는 생성물: src/generated/types.ts, src/generated/actions.ts
// 매번 새로 만드는 생성물(.gitignore): src/generated/validate.js

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020Module from 'ajv/dist/2020.js';
import standaloneModule from 'ajv/dist/standalone/index.js';
import addFormatsModule from 'ajv-formats';
import { build } from 'esbuild';
import { compile } from 'json-schema-to-typescript';

const Ajv2020 = Ajv2020Module.default;
const standaloneCode = standaloneModule.default;
const addFormats = addFormatsModule.default;

const PACKAGE = new URL('../', import.meta.url);
const SCHEMA_PATH = new URL('../../docs/contracts/mandu-v1.schema.json', PACKAGE);
const SCHEMA_ID = 'https://mandu.invalid/contracts/mandu-v1.schema.json';
const BANNER = '// 자동 생성 파일. 직접 고치지 않는다.\n// 원본: docs/contracts/mandu-v1.schema.json · 생성: npm run generate\n';

const outputs = {
  types: new URL('src/generated/types.ts', PACKAGE),
  actions: new URL('src/generated/actions.ts', PACKAGE),
  validator: new URL('src/generated/validate.js', PACKAGE),
};

const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));

/** 요청과 성공 응답은 kind와 action 상수로만 갈라진다는 전제를 확인하고 동작 목록을 돌려준다. */
function actionsOf(kind) {
  const branches = schema.$defs[kind].oneOf;
  const actions = branches.map((branch, index) => {
    const where = `$defs.${kind}.oneOf[${index}]`;
    const action = branch.properties?.action?.const;
    if (branch.properties?.kind?.const !== kind) throw new Error(`${where}: kind 상수가 "${kind}"가 아님`);
    if (typeof action !== 'string' || !/^[a-z][a-z0-9_]*$/.test(action)) throw new Error(`${where}: action 상수가 식별자 형식이 아님`);
    for (const key of ['kind', 'action']) {
      if (!branch.required?.includes(key)) throw new Error(`${where}: ${key}가 필수가 아님`);
    }
    return action;
  });
  if (new Set(actions).size !== actions.length) throw new Error(`$defs.${kind}: 같은 action이 두 번 정의됨`);
  return actions;
}

const requestActions = actionsOf('request');
const successActions = actionsOf('success');
if (schema.$defs.error.properties?.kind?.const !== 'error') throw new Error('$defs.error: kind 상수가 "error"가 아님');
if (JSON.stringify(schema.oneOf) !== JSON.stringify(['request', 'success', 'error'].map((kind) => ({ $ref: `#/$defs/${kind}` })))) {
  throw new Error('최상위 oneOf가 request, success, error 순서가 아님');
}

async function generateTypes() {
  const names = { request: 'ManduRequest', success: 'ManduSuccess', error: 'ManduError' };
  const code = await compile(structuredClone(schema), 'ManduMessage', {
    bannerComment: '',
    additionalProperties: false,
    unreachableDefinitions: true,
    customName: (node, key) => {
      if (key !== undefined) return names[key];
      if (node.title === schema.title) return 'ManduMessage';
      // 객체 정의는 키 이름이 전달되지 않아 내용으로 구분한다. 전역 Error와 이름이 겹치지 않게 한다.
      return node.properties?.code && node.properties?.message ? names.error : undefined;
    },
    style: { singleQuote: true, printWidth: 120 },
  });
  return `${BANNER}\n${code}`;
}

function generateActions() {
  const list = (actions) => `[\n${actions.map((action) => `  '${action}',\n`).join('')}] as const`;
  return `${BANNER}
/** 요청으로 보낼 수 있는 동작. 순서는 스키마의 정의 순서와 같다. */
export const REQUEST_ACTIONS = ${list(requestActions)};

/** 성공 응답이 올 수 있는 동작. */
export const SUCCESS_ACTIONS = ${list(successActions)};
`;
}

async function generateValidator() {
  // allErrors를 켜지 않는다: 신뢰하지 않는 입력에서 오류를 끝까지 모으면 처리 시간이 길어질 수 있다.
  const ajv = new Ajv2020({
    strictSchema: true,
    strictNumbers: true,
    strictTuples: true,
    strictTypes: false,
    strictRequired: false,
    allowUnionTypes: true,
    allErrors: false,
    code: { source: true, esm: true },
  });
  addFormats(ajv, ['date', 'date-time', 'uuid']);
  ajv.addSchema({ ...schema, $id: SCHEMA_ID });

  const exported = {};
  const table = { request: [], success: [] };
  for (const [kind, actions] of [['request', requestActions], ['success', successActions]]) {
    actions.forEach((action, index) => {
      const name = `${kind}_${action}`;
      ajv.addSchema({ $id: `mandu:${name}`, $ref: `${SCHEMA_ID}#/$defs/${kind}/oneOf/${index}` });
      exported[name] = `mandu:${name}`;
      table[kind].push(`    ${action}: ${name},\n`);
    });
  }
  ajv.addSchema({ $id: 'mandu:error_message', $ref: `${SCHEMA_ID}#/$defs/error` });
  exported.error_message = 'mandu:error_message';

  const standalone = standaloneCode(ajv, exported);
  const entry = `${standalone}
export const validators = {
  request: {\n    __proto__: null,\n${table.request.join('')}  },
  success: {\n    __proto__: null,\n${table.success.join('')}  },
  error: error_message,
};
`;
  // Ajv가 남기는 require() 호출(형식 검사, 문자열 길이 계산)을 한 파일로 묶어 의존성 없는 ESM으로 만든다.
  const result = await build({
    stdin: { contents: entry, resolveDir: fileURLToPath(PACKAGE), loader: 'js' },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['main'],
    target: 'es2022',
    minify: true,
    write: false,
    legalComments: 'none',
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  if (/Dynamic require|\bnew Function\b|\beval\(/.test(code)) throw new Error('검증기에 풀리지 않은 require나 동적 코드 실행이 남아 있음');
  return `${BANNER}${code}`;
}

/** 방금 쓴 검증기를 불러와 동작마다 검증 함수가 있는지 확인한다. */
async function checkValidator() {
  const { validators } = await import(`${outputs.validator.href}?t=${Date.now()}`);
  for (const [kind, actions] of [['request', requestActions], ['success', successActions]]) {
    for (const action of actions) {
      if (typeof validators[kind][action] !== 'function') throw new Error(`검증기 누락: ${kind} ${action}`);
    }
    if (Object.keys(validators[kind]).length !== actions.length) throw new Error(`검증기 개수가 다름: ${kind}`);
  }
  if (typeof validators.error !== 'function') throw new Error('검증기 누락: error');
}

function write(url, content) {
  mkdirSync(dirname(fileURLToPath(url)), { recursive: true });
  writeFileSync(url, content);
}

function isCurrent(url, content) {
  try {
    return readFileSync(url, 'utf8') === content;
  } catch {
    return false;
  }
}

const types = await generateTypes();
const actions = generateActions();

if (process.argv.includes('--check')) {
  const stale = [['types', types], ['actions', actions]].filter(([key, content]) => !isCurrent(outputs[key], content));
  if (stale.length > 0) {
    for (const [key] of stale) console.error(`스키마와 다름: packages/contracts/src/generated/${key}.ts`);
    console.error('npm run generate 를 실행한 뒤 생성물을 함께 커밋하세요.');
    process.exit(1);
  }
  console.log('보관한 생성물이 스키마와 같습니다.');
} else {
  write(outputs.types, types);
  write(outputs.actions, actions);
  write(outputs.validator, await generateValidator());
  await checkValidator();
  console.log(`생성 완료: 요청 ${requestActions.length}개, 성공 응답 ${successActions.length}개, 오류 1개`);
}
