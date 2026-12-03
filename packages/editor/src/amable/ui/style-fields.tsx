import type { EmailTheme } from '@amable/email-render';
import { useContext, type ReactNode } from 'react';
import { EmailContext } from '../email-context';
import type { EditorLabels } from '../labels';

/** Small form controls shared by the email settings panel and the text style menu. */

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | null;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="amable-field" role="group" aria-label={label}>
      <span>{label}</span>
      <div className="amable-segmented">
        {options.map(([option, text]) => (
          <button
            key={option}
            type="button"
            aria-pressed={option === value}
            onClick={() => onChange(option)}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

export function RangeField({
  label,
  value,
  shown,
  min = 0,
  max,
  step = 4,
  unit = 'px',
  onChange,
}: {
  label: string;
  value: number;
  /** Text shown instead of the number, e.g. for a value that comes from the brand. */
  shown?: string | undefined;
  min?: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="amable-field">
      <span>
        {label}
        <small>{shown ?? `${String(value)}${unit}`}</small>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

export function TextField({
  label,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="amable-field">
      <span>{label}</span>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

export function ToggleField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="amable-toggle">
      <input type="checkbox" checked={value} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

const DARK = '#161616';

function resolved(value: string | null, theme: EmailTheme): string | null {
  if (value === 'primary') return theme.primaryColor;
  if (value === 'soft') return theme.softColor;
  if (value === 'button') return theme.buttonColor;
  return value;
}

/** `<input type="color">` accepts only six-digit hex. */
export function hexInput(value: string | null, fallback = '#ffffff'): string {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value ?? '');
  if (short)
    return `#${short
      .slice(1)
      .map((digit) => digit + digit)
      .join('')}`;
  return /^#[0-9a-f]{6}/i.exec(value ?? '')?.[0] ?? fallback;
}

/** Brand colors by name, white, dark, no color, or any other one. */
export function ColorField({
  label,
  value,
  labels,
  onChange,
}: {
  label: string;
  value: string | null;
  labels: EditorLabels;
  onChange: (value: string | null) => void;
}) {
  const { theme } = useContext(EmailContext);
  const swatches: readonly (readonly [string | null, string])[] = [
    [null, labels.colorDefault],
    ['#ffffff', labels.colorWhite],
    ['primary', labels.colorPrimary],
    ['soft', labels.colorSoft],
    ['button', labels.colorButton],
    [DARK, labels.colorDark],
  ];
  const custom = value !== null && !swatches.some(([swatch]) => swatch === value);
  return (
    <div className="amable-field" role="group" aria-label={label}>
      <span>{label}</span>
      <div className="amable-swatches">
        {swatches.map(([swatch, name]) => (
          <button
            key={name}
            type="button"
            title={name}
            aria-label={`${label}: ${name}`}
            aria-pressed={swatch === value}
            data-none={swatch === null}
            style={swatch === null ? undefined : { backgroundColor: resolved(swatch, theme) ?? '' }}
            onClick={() => onChange(swatch)}
          />
        ))}
        <input
          type="color"
          title={labels.colorCustom}
          aria-label={`${label}: ${labels.colorCustom}`}
          data-active={custom}
          value={hexInput(resolved(value, theme))}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
    </div>
  );
}

export function FieldGroup({ children }: { children: ReactNode }) {
  return <div className="amable-settings-fields">{children}</div>;
}
