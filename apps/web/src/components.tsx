import type { ReactNode } from 'react';
import { useI18n } from './lib/i18n.js';

/** 로고. 어두운 네모 안의 만두. 파비콘(public/favicon.svg)과 같은 그림이다. */
export function BrandMark() {
  return (
    <svg className="brand__mark" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="currentColor" />
      <path d="M5.5 19.5a10.5 10.5 0 0 1 21 0c0 2.2-4.7 3.9-10.5 3.9S5.5 21.7 5.5 19.5Z" fill="#fff" />
      <path d="M11.8 12.9l1 2.6M16 11.6v2.9M20.2 12.9l-1 2.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** 이름의 첫 글자로 만든 표시. 이름이 비어 있으면 물음표를 쓴다. */
export function initial(name: string): string {
  const first = [...name.trim()][0];
  return first === undefined ? '?' : first.toUpperCase();
}

/* ---------- 화면의 공통 틀 ---------- */

/**
 * 모든 화면이 같은 자리에 같은 순서로 두는 제목 줄: 큰 제목, 그 옆의 보기 전환이나 표시, 오른쪽 끝의 주요 동작.
 * 화면마다 따로 만들지 않고 이 컴포넌트를 쓴다.
 */
export function PageHead({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="pagehead">
      <h1>{title}</h1>
      {children}
      {actions === undefined || actions === null ? null : <div className="pagehead__actions">{actions}</div>}
    </div>
  );
}

/** 화면 안의 한 묶음. 제목과 오른쪽의 짧은 설명, 그 아래 내용으로 이루어진다. */
export function Panel({ id, title, note, next = false, form = false, children }: { id: string; title: string; note?: ReactNode; next?: boolean; form?: boolean; children: ReactNode }) {
  return (
    <section className={`panel${form ? ' formpanel' : ''}${next ? ' panel--next' : ''}`} aria-labelledby={id}>
      <header className="panel__head">
        <h2 id={id}>{title}</h2>
        {note === undefined || note === null ? null : <span className="panel__note">{note}</span>}
      </header>
      {children}
    </section>
  );
}

/* ---------- 알림, 확인, 불러오기 ----------
   옮긴 화면과 같은 것을 쓴다. 이 파일은 아직 옮기지 않은 화면이 쓰는 옛 모양만 남기고, 화면을 다 옮기면 지운다. */

export { type ConfirmRequest, ToastProvider, useConfirm, useToast } from './feedback.js';
export { type Loaded, useLoad } from './lib/load.js';

export function LoadState({ result, retry }: { result: { state: 'loading' } | { state: 'error'; error: unknown }; retry(): void }) {
  const { t, errorText } = useI18n();
  if (result.state === 'loading') {
    return (
      <p className="loadnote" role="status">
        {t('app.loading')}
      </p>
    );
  }
  return (
    <div className="loadnote" role="alert">
      <p>
        {t('app.loadFailed')}. {errorText(result.error)}
      </p>
      <button className="btn" type="button" onClick={retry}>
        {t('app.retry')}
      </button>
    </div>
  );
}
