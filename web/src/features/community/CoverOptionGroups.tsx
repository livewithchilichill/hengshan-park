import { useId } from 'react';
import {
  COVER_ALIGNMENTS,
  COVER_ASPECTS,
  COVER_PALETTES,
} from './cover-spec';
import type {
  CoverAlignment,
  CoverAspect,
  CoverPalette,
  CoverSpecDraft,
} from './cover-spec';
import './cover-option-groups.css';

type CoverOptionPatch = Partial<Pick<CoverSpecDraft, 'palette' | 'align' | 'aspect'>>;

interface CoverOption<T extends string> {
  value: T;
  label: string;
}

const paletteLabels: Record<CoverPalette, string> = {
  'cream-moss': '奶油苔绿',
  'night-ink': '夜航墨绿',
  'chili-rust': '辣椒锈红',
};
const alignmentLabels: Record<CoverAlignment, string> = {
  start: '左对齐',
  center: '居中',
};
const aspectLabels: Record<CoverAspect, string> = {
  '4:5': '4:5',
  '1:1': '1:1',
};

const paletteOptions: readonly CoverOption<CoverPalette>[] = COVER_PALETTES
  .map(value => ({ value, label: paletteLabels[value] }));
const alignmentOptions: readonly CoverOption<CoverAlignment>[] = COVER_ALIGNMENTS
  .map(value => ({ value, label: alignmentLabels[value] }));
const aspectOptions: readonly CoverOption<CoverAspect>[] = COVER_ASPECTS
  .map(value => ({ value, label: aspectLabels[value] }));

function optionSlug(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '-');
}

function CoverRadioGroup<T extends string>({
  idPrefix,
  legend,
  name,
  value,
  options,
  disabled,
  onChange,
}: {
  idPrefix: string;
  legend: string;
  name: string;
  value: T;
  options: readonly CoverOption<T>[];
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  return <fieldset className="lwc-connected" disabled={disabled || undefined}>
    <legend>{legend}</legend>
    {options.map(option => {
      const id = `${idPrefix}-${optionSlug(option.value)}`;
      return <label key={option.value} className="lwc-segment" htmlFor={id}>
        <input
          id={id}
          type="radio"
          name={name}
          value={option.value}
          checked={value === option.value}
          disabled={disabled || undefined}
          onChange={() => onChange(option.value)}
        />
        <span>{option.label}</span>
      </label>;
    })}
  </fieldset>;
}

export function CoverOptionGroups({
  cover,
  disabled = false,
  onChange,
}: {
  cover: Pick<CoverSpecDraft, 'palette' | 'align' | 'aspect'>;
  disabled?: boolean;
  onChange: (update: CoverOptionPatch) => void;
}) {
  const rawId = useId();
  const instanceId = rawId.replace(/[^A-Za-z0-9_-]/g, '') || 'cover-options';
  const paletteId = `${instanceId}-palette`;
  const alignmentId = `${instanceId}-alignment`;
  const aspectId = `${instanceId}-aspect`;

  return <div className="community-cover-select-grid">
    <CoverRadioGroup
      idPrefix={paletteId}
      legend="配色"
      name={`cover-palette-${instanceId}`}
      value={cover.palette}
      options={paletteOptions}
      disabled={disabled}
      onChange={palette => onChange({ palette })}
    />
    <CoverRadioGroup
      idPrefix={alignmentId}
      legend="对齐"
      name={`cover-alignment-${instanceId}`}
      value={cover.align}
      options={alignmentOptions}
      disabled={disabled}
      onChange={align => onChange({ align })}
    />
    <CoverRadioGroup
      idPrefix={aspectId}
      legend="版式"
      name={`cover-aspect-${instanceId}`}
      value={cover.aspect}
      options={aspectOptions}
      disabled={disabled}
      onChange={aspect => onChange({ aspect })}
    />
  </div>;
}
