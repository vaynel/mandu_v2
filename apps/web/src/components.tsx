import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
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

/* ---------- 알림 ---------- */

const ToastContext = createContext<(message: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ id: number; message: string } | null>(null);
  const counter = useRef(0);

  const show = useCallback((message: string) => {
    counter.current += 1;
    setToast({ id: counter.current, message });
  }, []);

  useEffect(() => {
    if (toast === null) return;
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className={toast === null ? 'toast' : 'toast is-on'} role="status" aria-live="polite">
        {toast?.message}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

/* ---------- 확인 대화 상자 ---------- */

export interface ConfirmRequest {
  title: string;
  body: string;
  action: string;
  danger?: boolean;
}

/** 되돌리기 어려운 동작 전에 묻는다. 닫히면 true(진행) 또는 false(취소)를 돌려준다. */
export function useConfirm(): { ask(request: ConfirmRequest): Promise<boolean>; dialog: ReactNode } {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const [request, setRequest] = useState<ConfirmRequest | null>(null);

  const ask = useCallback((next: ConfirmRequest) => {
    setRequest(next);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  useEffect(() => {
    if (request !== null && ref.current !== null && !ref.current.open) ref.current.showModal();
  }, [request]);

  const close = useCallback((ok: boolean) => {
    ref.current?.close();
    resolver.current?.(ok);
    resolver.current = null;
    setRequest(null);
  }, []);

  const dialog = useMemo(
    () =>
      request === null ? null : (
        <dialog
          ref={ref}
          className="dialog"
          aria-labelledby="confirm-title"
          aria-describedby="confirm-body"
          onCancel={(event) => {
            event.preventDefault();
            close(false);
          }}
        >
          <h2 id="confirm-title">{request.title}</h2>
          <p id="confirm-body">{request.body}</p>
          <div className="dialog__actions">
            <button className="btn" type="button" autoFocus onClick={() => close(false)}>
              {t('confirm.cancel')}
            </button>
            <button className={request.danger === true ? 'btn btn--danger' : 'btn btn--primary'} type="button" onClick={() => close(true)}>
              {request.action}
            </button>
          </div>
        </dialog>
      ),
    [request, close, t],
  );

  return { ask, dialog };
}

/* ---------- 불러오기 ---------- */

export type Loaded<T> = { state: 'loading' } | { state: 'error'; error: unknown } | { state: 'ready'; data: T };

/** 화면에 필요한 자료를 불러온다. reload를 부르면 지금 보이는 내용을 유지한 채 다시 읽는다. */
export function useLoad<T>(load: () => Promise<T>, key: string): { result: Loaded<T>; reload(): Promise<void> } {
  const [result, setResult] = useState<Loaded<T>>({ state: 'loading' });
  const latest = useRef(load);
  latest.current = load;
  const generation = useRef(0);

  const run = useCallback(async () => {
    generation.current += 1;
    const mine = generation.current;
    try {
      const data = await latest.current();
      if (mine === generation.current) setResult({ state: 'ready', data });
    } catch (error) {
      if (mine === generation.current) setResult({ state: 'error', error });
    }
  }, []);

  useEffect(() => {
    setResult({ state: 'loading' });
    void run();
    // key가 바뀌면 다른 대상을 보는 것이므로 처음부터 다시 읽는다.
  }, [key, run]);

  return { result, reload: run };
}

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
