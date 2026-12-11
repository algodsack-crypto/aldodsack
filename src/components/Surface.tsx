import { useId, type ReactNode } from 'react';

export default function Surface({ title, description, actions, className = '', children }: {
  title?: string;
  description?: string;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const titleId = useId();
  return <section className={`surface ${className}`.trim()} aria-labelledby={title ? titleId : undefined}>
    {(title || description || actions) && <header className="surface-header">
      <div>{title && <h2 id={titleId}>{title}</h2>}{description && <p>{description}</p>}</div>
      {actions && <div className="surface-actions">{actions}</div>}
    </header>}
    <div className="surface-body">{children}</div>
  </section>;
}
