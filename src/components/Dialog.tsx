import { useEffect, useId, useRef, type ReactNode } from 'react';

const focusable = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function Dialog({ open, title, children, onClose, closeLabel = 'Fechar' }: {
  open: boolean;
  title: string;
  children: ReactNode;
  onClose: () => void;
  closeLabel?: string;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const first = node?.querySelector<HTMLElement>(focusable) ?? node;
    first?.focus();
    return () => previouslyFocused?.focus();
  }, [open]);

  if (!open) return null;
  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
    if (event.key !== 'Tab') return;
    const elements = [...(ref.current?.querySelectorAll<HTMLElement>(focusable) ?? [])];
    if (!elements.length) { event.preventDefault(); ref.current?.focus(); return; }
    const first = elements[0], last = elements[elements.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  return <div className="dialog-backdrop">
    <div ref={ref} className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="dialog-heading"><h2 id={titleId}>{title}</h2><button className="icon-button secondary" type="button" aria-label={closeLabel} onClick={onClose}>×</button></div>
      {children}
    </div>
  </div>;
}
