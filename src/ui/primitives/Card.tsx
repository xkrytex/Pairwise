import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from './cx';

export type CardProps = {
  padded?: boolean;
  as?: 'div' | 'section';
  className?: string;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLElement>, 'className' | 'children'>;

export function Card({
  padded = false,
  as: Tag = 'div',
  className,
  children,
  ...rest
}: CardProps) {
  return (
    <Tag className={cx('card', padded && 'p', className)} {...rest}>
      {children}
    </Tag>
  );
}
