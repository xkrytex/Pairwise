import type { MouseEvent, ReactNode } from 'react';
import { Icon } from '../icons';
import { cx } from './cx';

export type RowRightTone = 'default' | 'warn' | 'good' | 'muted';

export type RowProps = {
  title: ReactNode;
  meta?: ReactNode;
  right?: ReactNode;
  rightMeta?: ReactNode;
  rightTone?: RowRightTone;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  extra?: ReactNode;
  more?: boolean;
  restoreKey?: string;
  className?: string;
};

export function Row({
  title,
  meta,
  right,
  rightMeta,
  rightTone = 'default',
  onClick,
  extra,
  more,
  restoreKey,
  className,
}: RowProps) {
  const hasRight = right !== undefined && right !== null && right !== false;
  const hasRightMeta =
    rightMeta !== undefined && rightMeta !== null && rightMeta !== false;
  const toneClass =
    rightTone === 'warn'
      ? 'warn'
      : rightTone === 'good'
        ? 'good'
        : rightTone === 'muted'
          ? 'meta'
          : undefined;

  const rightContent =
    hasRight || hasRightMeta || onClick ? (
      <span className="rgt">
        {hasRightMeta ? (
          <span>
            {hasRight ? (
              <>
                <span className={cx('amt', 'num', toneClass)}>{right}</span>{' '}
              </>
            ) : null}
            <span className="stat">{rightMeta}</span>
          </span>
        ) : hasRight ? (
          <span className={cx('amt', 'num', toneClass)}>{right}</span>
        ) : null}
        {onClick ? (
          <Icon name={more ? 'next' : 'chev'} className="chev" />
        ) : null}
      </span>
    ) : null;

  const content = (
    <>
      <span className="lft">
        <span className="name">{title}</span>
        {meta ? (
          <>
            {' '}
            <span className="meta">{meta}</span>
          </>
        ) : null}
      </span>
      {rightContent ? (
        <>
          {' '}
          {rightContent}
        </>
      ) : null}
      {extra ? (
        <>
          {' '}
          <span className="full">{extra}</span>
        </>
      ) : null}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        className={cx('row rowbtn', more && 'more', className)}
        data-restore={restoreKey}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }

  return <div className={cx('row', more && 'more', className)}>{content}</div>;
}
