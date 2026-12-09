import type { ReactNode } from 'react';
import { Icon } from '../icons';
import { cx } from './cx';

export type HeroProps = {
  title: string;
  back?: boolean;
  onBack?: () => void;
  sync?: ReactNode;
  tone?: 'default' | 'save' | 'login';
  onSettings?: () => void;
  children?: ReactNode;
  className?: string;
};

export function Hero({
  title,
  back,
  onBack,
  sync,
  tone = 'default',
  onSettings,
  children,
  className,
}: HeroProps) {
  if (tone === 'login') {
    return (
      <div className={cx('hero login-hero', className)}>
        <h1 tabIndex={-1} className="headline screen-title">
          {title}
        </h1>
        {children}
      </div>
    );
  }

  const showBack = (back ?? Boolean(onBack)) && Boolean(onBack);

  return (
    <div
      className={cx('hero on-hero', tone === 'save' && 'tone-save', className)}
    >
      <header className="topbar">
        {showBack ? (
          <button
            type="button"
            className="icon-btn"
            aria-label="Kembali"
            onClick={onBack}
          >
            <Icon name="back" />
          </button>
        ) : null}
        <div className="tt">
          <h1 tabIndex={-1} className="screen-title">
            {title}
          </h1>
        </div>
        {sync ?? null}
        {onSettings ? (
          <button
            type="button"
            className="icon-btn"
            aria-label="Atur"
            onClick={onSettings}
          >
            <Icon name="gear" />
          </button>
        ) : null}
      </header>
      {children ? <div className="inner">{children}</div> : null}
    </div>
  );
}
