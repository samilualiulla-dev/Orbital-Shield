import type { ReactNode } from 'react';

export function Panel({ title, sub, actions, children, foot, flush, plain, className = '', id }: {
  title?: ReactNode; sub?: ReactNode; actions?: ReactNode; children?: ReactNode; foot?: ReactNode;
  flush?: boolean; plain?: boolean; className?: string; id?: string;
}) {
  return (
    <section className={`panel ${plain ? 'panel--plain' : ''} ${className}`} aria-labelledby={id && title ? `${id}-t` : undefined}>
      {(title || actions) && (
        <header className="panel__head">
          <div>
            {title && <h2 className="panel__title" id={id ? `${id}-t` : undefined}>{title}</h2>}
            {sub && <div className="panel__sub">{sub}</div>}
          </div>
          {actions && <div className="row">{actions}</div>}
        </header>
      )}
      <div className={flush ? 'panel__body panel__body--flush' : 'panel__body'}>{children}</div>
      {foot && <footer className="panel__foot">{foot}</footer>}
    </section>
  );
}

/** What a number rests on: source, epoch, model, computation time. */
export function Provenance({ items }: { items: [string, ReactNode | null | undefined][] }) {
  return (
    <div className="prov">
      {items.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => (
        <span key={k}>{k} <b>{v}</b></span>
      ))}
    </div>
  );
}

export function PageHead({ title, desc, actions }: { title: string; desc?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {desc && <p>{desc}</p>}
      </div>
      {actions && <div className="page-head__actions">{actions}</div>}
    </div>
  );
}

export function Metric({ label, value, note }: { label: ReactNode; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="metric">
      <div className="metric__label">{label}</div>
      <div className="metric__value">{value}</div>
      {note && <div className="metric__note">{note}</div>}
    </div>
  );
}

/** One key figure inside a <div className="readout"> strip. */
export function Readout({ label, value, note }: { label: ReactNode; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="readout__item">
      <div className="readout__label">{label}</div>
      <div className="readout__value">{value}</div>
      {note && <div className="readout__note">{note}</div>}
    </div>
  );
}
