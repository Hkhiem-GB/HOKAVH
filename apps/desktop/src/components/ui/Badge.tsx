import type { HTMLAttributes, ReactNode } from 'react';

export type BadgeVariant = 'default' | 'success' | 'warning' | 'danger' | 'info' | 'accent';

interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  children: ReactNode;
  variant?: BadgeVariant;
  dot?: boolean;
}

export function Badge({
  children,
  variant = 'default',
  dot = false,
  className = '',
  ...props
}: BadgeProps) {
  return (
    <span className={`ui-badge ui-badge-${variant} ${className}`} {...props}>
      {dot && <span className="ui-badge-dot" />}
      {children}
    </span>
  );
}
