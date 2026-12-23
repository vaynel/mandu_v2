// 디자인 가이드의 값을 한 곳(apps/web/src/styles/theme.css)에서 읽어
// 견본 화면의 목록과 가이드 문서의 표를 만들고, 글자와 바탕의 대비를 검사한다.
// 사용: node scripts/design.mjs          만들어 낸 파일을 갱신한다
//       node scripts/design.mjs --check  갱신할 것이 있거나 대비가 모자라면 실패한다
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const THEME = 'apps/web/src/styles/theme.css';
const PAIRS = 'apps/web/src/styles/contrast.json';
const LIST = 'apps/web/src/guide/tokens.gen.ts';
const GUIDE = 'docs/12-디자인-가이드.md';
// 글자는 4.5:1, 글자가 아닌 표식(점, 아이콘)은 짝에 min을 적어 3:1로 본다.
const MIN_CONTRAST = 4.5;
const check = process.argv.includes('--check');
const read = (path) => readFileSync(resolve(ROOT, path), 'utf8');

const KINDS = [
  ['color', '색'], ['spacing', '여백'], ['font-weight', '글자 굵기'], ['font', '글꼴'], ['text', '글자 크기'],
  ['leading', '줄 높이'], ['radius', '모서리'], ['shadow', '그림자'], ['breakpoint', '화면 폭 기준'],
  ['container', '폭'], ['ease', '움직임'],
];

const SAMPLE = { color: 'bg-', spacing: 'w-', text: 'text-', 'font-weight': 'font-', font: 'font-', leading: 'leading-', radius: 'rounded-', shadow: 'shadow-', container: 'max-w-' };

function parseTheme(css) {
  const body = css.slice(css.indexOf('@theme {'));
  const tokens = [];
  let group = '';
  for (const line of body.split('\n')) {
    const comment = line.match(/^\s*\/\*\s*(.+?)\s*\*\/\s*$/);
    if (comment) { group = comment[1]; continue; }
    const found = line.match(/^\s*--([a-z0-9\\.-]+):\s*(.+);\s*$/);
    if (!found || found[2] === 'initial') continue;
    const key = found[1].replaceAll('\\', '');
    const kind = KINDS.find(([prefix]) => key.startsWith(`${prefix}-`));
    if (!kind) throw new Error(`${THEME}: 종류를 알 수 없는 값 --${key}`);
    const value = found[2];
    const pair = value.match(/^light-dark\((.+),\s*(.+)\)$/);
    tokens.push({
      kind: kind[0], group: group.replace(/\..*$/, ''), name: key.slice(kind[0].length + 1), value,
      light: pair ? pair[1] : value, dark: pair ? pair[2] : value,
    });
    // 견본 화면이 쓰는 클래스. 이름을 그대로 적어 두어야 Tailwind가 찾아서 만든다.
    const sample = SAMPLE[kind[0]];
    if (sample) tokens.at(-1).sample = `${sample}${tokens.at(-1).name}`;
  }
  return tokens;
}

function luminance(hex) {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) throw new Error(`대비를 잴 수 없는 색 ${hex}. 대비 짝에는 #rrggbb 색만 쓴다.`);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const tokens = parseTheme(read(THEME));
const colors = new Map(tokens.filter((t) => t.kind === 'color').map((t) => [t.name, t]));
const failures = [];

const pairs = JSON.parse(read(PAIRS)).map(({ text, on, min = MIN_CONTRAST }) => {
  const [fg, bg] = [colors.get(text), colors.get(on)];
  if (!fg || !bg) throw new Error(`${PAIRS}: 없는 색 이름 ${text} / ${on}`);
  const row = { text, on, min, textClass: `text-${text}`, onClass: `bg-${on}`, light: contrast(fg.light, bg.light), dark: contrast(fg.dark, bg.dark) };
  for (const mode of ['light', 'dark']) {
    if (row[mode] < min) failures.push(`대비 부족: ${text} 글자, ${on} 바탕, ${mode === 'light' ? '밝은' : '어두운'} 화면 ${row[mode].toFixed(2)}:1, 기준 ${min}:1`);
  }
  return row;
});

const CLASS = { color: 'bg-', spacing: 'p-', text: 'text-', 'font-weight': 'font-', font: 'font-', leading: 'leading-', radius: 'rounded-', shadow: 'shadow-', breakpoint: '', container: 'max-w-', ease: 'ease-' };
const code = (s) => `\`${s.replaceAll('|', '\\|')}\``;
function table(kind) {
  const rows = tokens.filter((t) => t.kind === kind);
  if (kind === 'color') {
    return ['| 묶음 | 이름 | 밝은 값 | 어두운 값 |', '| --- | --- | --- | --- |',
      ...rows.map((t) => `| ${t.group.replace(/^색: /, '')} | ${code(t.name)} | ${code(t.light)} | ${code(t.dark)} |`)].join('\n');
  }
  return ['| 이름 | 쓰는 모양 | 값 |', '| --- | --- | --- |',
    ...rows.map((t) => `| ${code(t.name)} | ${code(kind === 'breakpoint' ? `${t.name}:` : `${CLASS[kind]}${t.name}`)} | ${code(t.value)} |`)].join('\n');
}
const contrastTable = ['| 글자나 표식 | 바탕 | 기준 | 밝은 화면 | 어두운 화면 |', '| --- | --- | --- | --- | --- |',
  ...pairs.map((p) => `| ${code(p.text)} | ${code(p.on)} | ${p.min}:1 | ${p.light.toFixed(2)}:1 | ${p.dark.toFixed(2)}:1 |`)].join('\n');

const blocks = { ...Object.fromEntries(KINDS.map(([kind]) => [kind, table(kind)])), contrast: contrastTable };
let guide = read(GUIDE);
for (const [name, body] of Object.entries(blocks)) {
  const pattern = new RegExp(`(<!-- design:${name} -->\\n)[\\s\\S]*?(\\n<!-- /design:${name} -->)`);
  if (!pattern.test(guide)) throw new Error(`${GUIDE}: <!-- design:${name} --> 자리가 없다`);
  guide = guide.replace(pattern, (_, start, end) => `${start}\n${body}\n${end}`);
}

const list = `// scripts/design.mjs가 ${THEME}에서 만들어 낸 파일이다. 직접 고치지 않는다.
export type Token = { kind: string; group: string; name: string; value: string; light: string; dark: string; sample?: string };
export type Pair = { text: string; on: string; min: number; textClass: string; onClass: string; light: number; dark: number };

export const TOKENS: Token[] = ${JSON.stringify(tokens, null, 2)};

export const PAIRS: Pair[] = ${JSON.stringify(pairs.map((p) => ({ ...p, light: Number(p.light.toFixed(2)), dark: Number(p.dark.toFixed(2)) })), null, 2)};
`;

// 요소 컴포넌트마다 견본 화면의 견본과 가이드 문서의 절이 있어야 하고, 그 반대도 같다.
const UI = 'apps/web/src/ui';
const ELEMENTS = 'apps/web/src/guide/Elements.tsx';
const SOURCES = 'apps/web/src';
const uiFiles = readdirSync(resolve(ROOT, UI)).filter((name) => name.endsWith('.tsx')).map((name) => name.slice(0, -4)).sort();
// 견본은 guide 폴더의 Elements로 시작하는 파일들에 나눠 둔다.
const specimenFiles = readdirSync(resolve(ROOT, 'apps/web/src/guide')).filter((name) => /^Elements.*\.tsx$/.test(name));
const specimens = specimenFiles.flatMap((name) => [...read(`apps/web/src/guide/${name}`).matchAll(/<Specimen name="([A-Za-z]+)"/g)].map((m) => m[1]));
const sections = [...guide.matchAll(/^### 9\.\d+ .+ \(`([A-Za-z]+)`\)$/gm)].map((m) => m[1]);
for (const name of uiFiles) {
  if (!specimens.includes(name)) failures.push(`견본 없음: ${UI}/${name}.tsx의 견본을 ${ELEMENTS}에 둔다.`);
  if (!sections.includes(name)) failures.push(`문서 없음: ${UI}/${name}.tsx의 절을 ${GUIDE} 9장에 둔다. 제목은 "### 9.n 이름 (\`${name}\`)" 형식이다.`);
}
for (const name of new Set([...specimens, ...sections])) {
  if (!uiFiles.includes(name)) failures.push(`요소 없음: 견본이나 문서에 있는 ${name}이 ${UI}에 없다.`);
}

// 클래스는 검사가 읽는 자리에만 적는다: className의 글자, cx()의 인자, 이름이 Class나 CLASS로 끝나는 상수.
// 검사에서 빼 둔 옛 화면 파일은 보지 않는다.
const skipped = new Set(JSON.parse(read('.oxlintrc.json')).ignorePatterns);
function sources(dir) {
  return readdirSync(resolve(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.gen.ts') && !skipped.has(path) ? [path] : [];
  });
}
for (const path of sources(SOURCES)) {
  read(path).split('\n').forEach((line, index) => {
    const at = `${path}:${index + 1}`;
    if (/className=\{(?!cx\(|`|[A-Za-z]*(Class|Classes|className)\b)/.test(line)) failures.push(`${at} className에는 글자, cx(), 이름이 Class로 끝나는 상수만 준다.`);
    // 그림(SVG)의 색을 속성으로 직접 적으면 값 파일을 거치지 않는다. 요소와 견본 밖에서는 none과 currentColor만 쓴다.
    if (path.endsWith('.tsx') && !/^apps\/web\/src\/(ui|guide)\//.test(path) && /\b(?:fill|stroke)=(?:"(?!(?:none|currentColor)")[^"]*"|'(?!(?:none|currentColor)')[^']*'|\{(?!\s*['"](?:none|currentColor)['"]\s*\})[^}]*\})/.test(line)) failures.push(`${at} SVG의 fill과 stroke에는 none과 currentColor만 쓴다. 색은 ${UI}의 요소가 정한다.`);
    if (/['"`\s][a-z:-]+-\[[^\]]+\]/.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)) failures.push(`${at} 임의 값은 쓸 수 없다. 값은 ${THEME}에 등록한다.`);
  });
}

for (const [path, next] of [[GUIDE, guide], [LIST, list]]) {
  let now = '';
  try { now = read(path); } catch { /* 처음 만든다 */ }
  if (now === next) continue;
  if (check) failures.push(`갱신 필요: ${path}. node scripts/design.mjs를 실행한다.`);
  else { writeFileSync(resolve(ROOT, path), next); console.log(`갱신: ${path}`); }
}

if (failures.length > 0) { console.error(failures.join('\n')); process.exit(1); }
console.log(`값 ${tokens.length}개, 대비 짝 ${pairs.length}개, 요소 ${uiFiles.length}개 확인`);
