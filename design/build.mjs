// 시안의 화면별 정적 HTML을 만든다: node design/build.mjs
// app.js의 뷰 함수를 그대로 실행해 shell.html에 채우므로, 스크립트가 막힌 미리보기에서도 화면이 보인다.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const dir = dirname(fileURLToPath(import.meta.url));
const read = name => readFileSync(join(dir, name), 'utf8');

const window = {};
const context = vm.createContext({ window, URLSearchParams, console });
vm.runInContext(read('icons.js'), context);
vm.runInContext(read('app.js'), context);

const { PAGES, renderPage, navHtml, alertsHtml } = window.MANDU;
const fillIcons = html => html.replace(
  /(<svg[^>]*data-ic="([^"]+)"[^>]*>)<\/svg>/g,
  (m, open, name) => `${open}${window.ICONS[name]}</svg>`,
);
const shell = fillIcons(read('shell.html'));
const shellBare = fillIcons(read('shell-bare.html')); // 로그인처럼 왼쪽 메뉴가 없는 화면

for (const [id, page] of Object.entries(PAGES)) {
  const fill = {
    title: page.title,
    page: id,
    nav: navHtml(page.nav),
    main: renderPage(id),
    alerts: alertsHtml,
    decisions_current: page.nav === 'decisions' ? ' aria-current="page"' : '',
  };
  const html = (page.bare ? shellBare : shell).replace(/\{\{(\w+)\}\}/g, (m, key) => fill[key]);
  const note = '<!-- node design/build.mjs 로 만든 파일. shell.html과 app.js를 고친 뒤 다시 만든다 -->';
  writeFileSync(join(dir, page.file), html.replace('<!doctype html>', `<!doctype html>\n${note}`));
  console.log(page.file, html.length);
}
