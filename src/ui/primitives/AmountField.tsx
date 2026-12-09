import type { Ref } from 'react';
import { formatRupiah, parseRupiah } from '../../lib/money';

export type AmountFieldProps = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  error?: string;
  placeholder?: string;
  autoFocus?: boolean;
  required?: boolean;
  inputRef?: Ref<HTMLInputElement>;
};

export function AmountField({
  id,
  label,
  value,
  onChange,
  hint,
  error,
  placeholder,
  autoFocus,
  required,
  inputRef,
}: AmountFieldProps) {
  const parsed = parseRupiah(value);
  const reading = parsed !== null ? `Terbaca ${formatRupiah(parsed)}` : '';
  const hintId = hint ? `${id}-hint` : undefined;
  const readId = `${id}-read`;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, readId, errorId].filter(Boolean).join(' ');

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        ref={inputRef}
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        className="amount num"
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoFocus={autoFocus}
        data-autofocus={autoFocus ? '' : undefined}
        required={required}
        aria-describedby={describedBy}
        aria-invalid={error ? true : undefined}
      />
      {hint ? (
        <p id={hintId} className="hint">
          {hint}
        </p>
      ) : null}
      <p id={readId} className="read num" aria-live="polite">
        {reading}
      </p>
      {error ? (
        <p id={errorId} className="err" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
