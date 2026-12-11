import type { ReactNode } from 'react';

export default function PageHeader({ eyebrow, title, description, meta, children }: {
  eyebrow?: string;
  title: string;
  description?: string;
  meta?: ReactNode;
  children?: ReactNode;
}) {
  return <header className="page-header">
    <div className="page-header-copy">
      {eyebrow && <p className="eyebrow">{eyebrow}</p>}
      <h1>{title}</h1>
      {description && <p className="page-description">{description}</p>}
      {meta && <div className="page-meta">{meta}</div>}
    </div>
    {children && <div className="page-actions">{children}</div>}
  </header>;
}
