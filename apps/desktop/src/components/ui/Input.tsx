import type { InputHTMLAttributes, ReactNode } from 'react';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  error?: string;
  leftIcon?: ReactNode;
}

export function Input({ label, hint, error, leftIcon, className = '', id, ...props }: InputProps) {
  const inputId = id ?? props.name;

  return (
    <div className="ui-input-group">
      {label && (
        <label className="ui-input-label" htmlFor={inputId}>
          {label}
        </label>
      )}

      <div className={`ui-input-wrapper ${error ? 'has-error' : ''}`}>
        {leftIcon && <span className="ui-input-icon">{leftIcon}</span>}

        <input
          id={inputId}
          className={`ui-input ${className}`}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined}
          {...props}
        />
      </div>

      {error && (
        <span className="ui-input-error" id={`${inputId}-error`}>
          {error}
        </span>
      )}

      {!error && hint && (
        <span className="ui-input-hint" id={`${inputId}-hint`}>
          {hint}
        </span>
      )}
    </div>
  );
}
