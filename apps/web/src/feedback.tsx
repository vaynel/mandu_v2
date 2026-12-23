import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useI18n } from './lib/i18n.js';
import { Button } from './ui/Button.js';
import { Dialog } from './ui/Dialog.js';
import { Note } from './ui/Note.js';
import { Toast } from './ui/Toast.js';

/* 화면이 사람에게 돌려주는 반응: 잠깐 뜨는 알림, 되돌리기 어려운 동작의 확인, 불러오는 중과 실패. */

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
      <Toast message={toast?.message ?? null} />
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

export interface ConfirmRequest {
  title: string;
  body: string;
  action: string;
  danger?: boolean;
}

/** 되돌리기 어려운 동작 전에 묻는다. 닫히면 true(진행) 또는 false(취소)를 돌려준다. */
export function useConfirm(): { ask(request: ConfirmRequest): Promise<boolean>; dialog: ReactNode } {
  const { t } = useI18n();
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const [request, setRequest] = useState<ConfirmRequest | null>(null);

  const ask = useCallback((next: ConfirmRequest) => {
    setRequest(next);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const close = useCallback((ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setRequest(null);
  }, []);

  const dialog =
    request === null ? null : (
      <Dialog
        open
        title={request.title}
        onClose={() => close(false)}
        actions={
          <>
            <Button autoFocus onClick={() => close(false)}>
              {t('confirm.cancel')}
            </Button>
            <Button variant={request.danger === true ? 'danger' : 'primary'} onClick={() => close(true)}>
              {request.action}
            </Button>
          </>
        }
      >
        <p>{request.body}</p>
      </Dialog>
    );

  return { ask, dialog };
}

/** 불러오는 중이거나 실패했을 때 내용 자리에 두는 안내. */
export function LoadState({ result, retry }: { result: { state: 'loading' } | { state: 'error'; error: unknown }; retry(): void }) {
  const { t, errorText } = useI18n();
  if (result.state === 'loading') return <Note live>{t('app.loading')}</Note>;
  return (
    <Note tone="stop" action={<Button onClick={retry}>{t('app.retry')}</Button>}>
      {t('app.loadFailed')}. {errorText(result.error)}
    </Note>
  );
}
