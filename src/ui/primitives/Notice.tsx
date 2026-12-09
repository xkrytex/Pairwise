import type { ReactNode } from 'react';
import { cx } from './cx';

export type NoticeProps = {
  title: ReactNode;
  tone?: 'default' | 'red';
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
};

export function Notice({
  title,
  tone = 'default',
  actions,
  children,
  className,
}: NoticeProps) {
  return (
    <div
      className={cx('section notice', tone === 'red' && 'red', className)}
    >
      <span className="nt">{title}</span>
      <p className="plain">{children}</p>
      {actions ? <div className="btn-row">{actions}</div> : null}
    </div>
  );
}
