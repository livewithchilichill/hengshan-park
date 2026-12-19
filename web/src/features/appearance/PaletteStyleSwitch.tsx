import { useId } from 'react';
import { usePalettePreference, type Palette } from './palette-preference';
import './palette-style-switch.css';

const PALETTE_OPTIONS: { value: Palette; label: string }[] = [
  { value: 'bad-aqua', label: 'Bad² Aqua' },
  { value: 'bon-voyage', label: 'Bon Voyage' },
  { value: 'ahead-flank', label: 'Ahead Flank' },
];

export function PaletteStyleSwitch() {
  const id = useId();
  const paletteId = `${id}-palette`;
  const followLabelId = `${id}-follow-label`;
  const followHelpId = `${id}-follow-help`;
  const { palette, lightPalette, lockedNight, followSystem, setPalette, setFollowSystem } = usePalettePreference();
  const selectedPalette = lockedNight ? 'ahead-flank' : lightPalette;
  const followHelp = lockedNight
    ? '选择浅色配色后可跟随系统。'
    : followSystem && palette === 'ahead-flank' ? '当前使用 Ahead Flank。' : null;
  const followDescription = followHelp ? followHelpId : undefined;

  return <fieldset className="palette-style-switch">
    <legend id={paletteId}>配色</legend>
    <label className="palette-follow-row" htmlFor={`${id}-follow`}>
      <span className="palette-follow-copy">
        <strong id={followLabelId}>明暗跟随系统</strong>
        {followHelp && <small id={followHelpId}>{followHelp}</small>}
      </span>
      <span className="palette-follow-control">
        <input
          id={`${id}-follow`}
          type="checkbox"
          role="switch"
          checked={followSystem}
          disabled={lockedNight}
          aria-labelledby={followLabelId}
          aria-describedby={followDescription}
          onChange={event => setFollowSystem(event.currentTarget.checked)}
        />
        <span className="palette-follow-track" aria-hidden="true">
          <span>
            <svg className="palette-follow-check" viewBox="0 0 16 16" fill="none">
              <path d="m3 8 3.1 3.1L13 4.5" />
            </svg>
          </span>
        </span>
      </span>
    </label>
    <div className="palette-style-segments lwc-connected" role="radiogroup" aria-labelledby={paletteId} aria-describedby={followDescription}>
      {PALETTE_OPTIONS.map(option => <label className="palette-style-choice lwc-segment" data-palette-option={option.value} key={option.value}>
        <input
          type="radio"
          name={`${id}-palette`}
          value={option.value}
          checked={selectedPalette === option.value}
          tabIndex={selectedPalette === option.value ? 0 : -1}
          onChange={() => setPalette(option.value)}
        />
        <span className="palette-style-swatch" aria-hidden="true" />
        <span className="palette-style-label">{option.label}</span>
      </label>)}
    </div>
  </fieldset>;
}
