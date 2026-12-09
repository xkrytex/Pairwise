import { cx } from './cx';

export type ChipOption<T extends string = string> = {
  value: T;
  label: string;
  removable?: boolean;
};

export type ChipsProps<T extends string = string> = {
  legend?: string;
  ariaLabel?: string;
  options: ReadonlyArray<ChipOption<T>>;
  value: T | null;
  onChange: (value: T) => void;
  className?: string;
};

export function Chips<T extends string = string>({
  legend,
  ariaLabel,
  options,
  value,
  onChange,
  className,
}: ChipsProps<T>) {
  return (
    <fieldset className={cx('chips', className)}>
      {legend ? (
        <legend>{legend}</legend>
      ) : ariaLabel ? (
        <legend className="vh">{ariaLabel}</legend>
      ) : null}
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={cx('chip', option.removable && 'x')}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}
