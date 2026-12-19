import { Check } from 'lucide-react';

export type M3SwitchProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  className?: string;
};

export function M3Switch({ checked, onChange, label, disabled = false, className }: M3SwitchProps) {
  const classes = ['m3-switch', checked ? 'is-checked' : '', className].filter(Boolean).join(' ');

  return <button
    type="button"
    className={classes}
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={() => onChange(!checked)}
    disabled={disabled}
  >
    <span aria-hidden="true"><Check className="m3-switch-check" size={14} strokeWidth={2.4} /></span>
  </button>;
}
