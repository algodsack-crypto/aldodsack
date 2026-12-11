import type { ReactNode } from 'react';

export type StatusTone = 'success' | 'warning' | 'critical' | 'neutral' | 'info';

export default function StatusBadge({ tone = 'neutral', children }: { tone?: StatusTone; children: ReactNode }) {
  return <span className={`status-badge ${tone}`}>{children}</span>;
}
