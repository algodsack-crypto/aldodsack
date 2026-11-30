import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

type ToastKind = 'success' | 'error' | 'info';
type Toast = { id: number; message: string; kind: ToastKind };
type ToastApi = { success: (message: string) => void; error: (message: string) => void; info: (message: string) => void };
const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const add = useCallback((kind: ToastKind, message: string) => setToasts(current => [...current, { id: Date.now() + current.length, kind, message }]), []);
  const value = useMemo<ToastApi>(() => ({ success: message => add('success', message), error: message => add('error', message), info: message => add('info', message) }), [add]);
  return <ToastContext.Provider value={value}>
    {children}
    <div className="toast-region" aria-label="Notificações">
      {toasts.map(toast => <div className={`toast toast-${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'} key={toast.id}>
        <span>{toast.message}</span><button className="icon-button secondary" type="button" aria-label="Dispensar notificação" onClick={() => setToasts(current => current.filter(item => item.id !== toast.id))}>×</button>
      </div>)}
    </div>
  </ToastContext.Provider>;
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast deve ser usado dentro de ToastProvider.');
  return context;
}
