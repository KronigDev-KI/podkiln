import { Toast } from '@base-ui/react/toast';
import { X } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { errorText } from '../lib/api.ts';

export function useToast() {
  const { add } = Toast.useToastManager();
  const { t } = useI18n();
  return useMemo(
    () => ({
      info: (text: string) => void add({ title: text }),
      /** Takes an error of the server or a finished text. */
      error: (error: unknown) =>
        void add({
          title: typeof error === 'string' ? error : errorText(error, t),
          type: 'error',
          priority: 'high',
          timeout: 8000,
        }),
    }),
    [add, t],
  );
}

function List() {
  const { t } = useI18n();
  const { toasts } = Toast.useToastManager();
  return toasts.map((toast) => (
    <Toast.Root key={toast.id} toast={toast} className={`toast ${toast.type ?? ''}`}>
      <Toast.Title render={<p />} />
      <Toast.Close className="b ghost only" aria-label={t.common.close}>
        <X className="ic" aria-hidden />
      </Toast.Close>
    </Toast.Root>
  ));
}

export function Toasts({ children }: { children: ReactNode }) {
  return (
    <Toast.Provider timeout={4000} limit={3}>
      {children}
      <Toast.Portal>
        <Toast.Viewport className="toasts">
          <List />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}
