import { useId } from 'react';
import type { GlassStyle } from './glass-preference';
import './glass-style-switch.css';

const styles: { value: GlassStyle; label: string }[] = [
  { value: 'translucent', label: '半透明' },
  { value: 'frosted', label: '毛玻璃' },
  { value: 'liquid', label: '液态玻璃' },
];

export function GlassStyleSwitch({ style, onChange }: { style: GlassStyle; onChange: (style: GlassStyle) => void }) {
  const id = useId();
  const headingId = `${id}-glass-heading`;
  return <fieldset className="glass-style-switch">
    <legend id={headingId}>玻璃质感</legend>
    <div className="glass-style-segments lwc-connected" role="radiogroup" aria-labelledby={headingId}>
      {styles.map((option) => <label className="glass-style-choice lwc-segment" key={option.value}>
        <input type="radio" name={`${id}-glass-style`} value={option.value} checked={style === option.value}
          tabIndex={style === option.value ? 0 : -1} onChange={() => onChange(option.value)} />
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3 8 3.1 3.1L13 4.5" /></svg>
        <span>{option.label}</span>
      </label>)}
    </div>
  </fieldset>;
}
