export const SITE_NAME = 'Live with ChiliChill'
export const FIELD_NOTES_NAME = '现地笔记'

export type NauticalPalette = 'bad-aqua' | 'bon-voyage' | 'ahead-flank'

const NAUTICAL_PALETTES: readonly NauticalPalette[] = ['bad-aqua', 'bon-voyage', 'ahead-flank']

export function getNauticalPalette(value: string | null | undefined): NauticalPalette {
  return NAUTICAL_PALETTES.find(palette => palette === value) ?? 'bad-aqua'
}

export function nauticalBrandMarkSrc(value: string | null | undefined, tier: 'small' | 'simple' | 'glyph' = 'small'): string {
  const palette = getNauticalPalette(value)
  const suffix = tier === 'simple' ? '-simple' : tier === 'glyph' ? '-glyph' : ''
  return `${import.meta.env.BASE_URL}brand/nautical/${palette}${suffix}.svg`
}
