import { createContext, useContext, type ReactNode } from 'react';

export type ToastTone = 'success' | 'error' | 'info';

export interface ToastInput {
  /** One short sentence: "3 strings marked reviewed". */
  title: ReactNode;
  /** Optional second line. Errors say what happened and what to do. */
  description?: ReactNode;
  tone?: ToastTone;
  /** One action, typically Undo. `altText` is what a screen reader hears as the alternative. */
  action?: { label: string; onClick: () => void; altText?: string };
  /** Milliseconds; default 5000, errors 8000. */
  duration?: number;
}

export interface ToastApi {
  /** Show a toast; returns its id. */
  toast: (input: ToastInput) => string;
  dismiss: (id: string) => void;
}

export const ToastContext = createContext<ToastApi | null>(null);

/** Show and dismiss toasts. Must be used under `<ToastProvider>`. */
export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (api === null) throw new Error('useToast() must be used inside <ToastProvider>.');
  return api;
}
