import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

export type ToastTone = 'success' | 'info' | 'warning' | 'error';

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
}

interface ToastContextValue {
  showToast: (tone: ToastTone, message: string) => void;
  showSuccess: (message: string) => void;
  showInfo: (message: string) => void;
  showWarning: (message: string) => void;
  showError: (message: string) => void;
}

const NOOP_TOAST: ToastContextValue = {
  showToast: () => undefined,
  showSuccess: () => undefined,
  showInfo: () => undefined,
  showWarning: () => undefined,
  showError: () => undefined,
};

const ToastContext = createContext<ToastContextValue>(NOOP_TOAST);

let nextToastId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback(
    (tone: ToastTone, message: string) => {
      const text = message.trim();
      if (!text) return;
      const id = nextToastId;
      nextToastId += 1;
      setToasts((prev) => [...prev.slice(-3), { id, tone, message: text }]);
      const durationMs = tone === 'error' ? 7000 : 5000;
      setTimeout(() => dismiss(id), durationMs);
    },
    [dismiss],
  );

  const value = useMemo<ToastContextValue>(
    () => ({
      showToast,
      showSuccess: (m) => showToast('success', m),
      showInfo: (m) => showToast('info', m),
      showWarning: (m) => showToast('warning', m),
      showError: (m) => showToast('error', m),
    }),
    [showToast],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toasts.length > 0 && (
        <div className="ph-toast-stack" role="region" aria-label="Notifications" aria-live="polite">
          {toasts.map((t) => {
            const Icon =
              t.tone === 'success'
                ? CheckCircle2
                : t.tone === 'warning'
                  ? AlertTriangle
                  : t.tone === 'error'
                    ? XCircle
                    : Info;
            return (
              <div key={t.id} className={`ph-toast ph-toast-${t.tone}`} role="status">
                <Icon size={17} style={{ flexShrink: 0, marginTop: 1 }} />
                <span className="ph-toast-msg">{t.message}</span>
                <button
                  type="button"
                  className="ph-toast-close"
                  onClick={() => dismiss(t.id)}
                  aria-label="Dismiss notification"
                >
                  <X size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}
