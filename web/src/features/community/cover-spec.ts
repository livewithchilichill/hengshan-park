export const COVER_TEMPLATES = ['moon-note', 'moon-orbit', 'tour-ticket'] as const;
export const COVER_PALETTES = ['cream-moss', 'night-ink', 'chili-rust'] as const;
export const COVER_ALIGNMENTS = ['start', 'center'] as const;
export const COVER_ASPECTS = ['4:5', '1:1'] as const;

export type CoverTemplate = typeof COVER_TEMPLATES[number];
export type CoverPalette = typeof COVER_PALETTES[number];
export type CoverAlignment = typeof COVER_ALIGNMENTS[number];
export type CoverAspect = typeof COVER_ASPECTS[number];

export interface CoverSpecDraft {
  schemaVersion: 1;
  template: CoverTemplate;
  templateVersion: 1;
  fontVersion: 1;
  palette: CoverPalette;
  title: string;
  subtitle: string | null;
  align: CoverAlignment;
  aspect: CoverAspect;
  seed: string;
}

export const COVER_TITLE_MAX_LENGTH = TEXT_POST_LIMITS.coverTitleCharacters;
export const COVER_SUBTITLE_MAX_LENGTH = TEXT_POST_LIMITS.coverSubtitleCharacters;
export const POST_BODY_MAX_LENGTH = TEXT_POST_LIMITS.bodyCharacters;

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyAllowedKeys(value: UnknownRecord, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index++;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return true;
  }
  return false;
}

function validText(value: unknown, maximum: number, allowNewlines: boolean): value is string {
  if (typeof value !== 'string' || hasUnpairedSurrogate(value)) return false;
  const controls = allowNewlines ? /\p{Cc}/u.test(value.replace(/[\n\t]/g, '')) : /\p{Cc}/u.test(value);
  return !controls && Array.from(value).length <= maximum;
}

export function createCoverSpecDraft(seed = 'preview-seed'): CoverSpecDraft {
  return {
    schemaVersion: 1,
    template: 'moon-note',
    templateVersion: 1,
    fontVersion: 1,
    palette: 'cream-moss',
    title: '',
    subtitle: null,
    align: 'start',
    aspect: '4:5',
    seed,
  };
}

export function coverPreviewSeed(performanceId: string): string {
  const normalized = performanceId.normalize('NFC').replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 80) || 'selected';
  return `preview-${normalized}`;
}

export function validateCoverSpecDraft(value: unknown): CoverSpecDraft {
  if (!isRecord(value) || !hasOnlyAllowedKeys(value, [
    'schemaVersion', 'template', 'templateVersion', 'fontVersion', 'palette', 'title', 'subtitle', 'align', 'aspect', 'seed',
  ])) throw new TypeError('封面配置包含不支持的字段。');
  if (value.schemaVersion !== 1 || value.templateVersion !== 1 || value.fontVersion !== 1
    || !COVER_TEMPLATES.includes(value.template as CoverTemplate)
    || !COVER_PALETTES.includes(value.palette as CoverPalette)
    || !COVER_ALIGNMENTS.includes(value.align as CoverAlignment)
    || !COVER_ASPECTS.includes(value.aspect as CoverAspect)) {
    throw new TypeError('封面模板、配色或版本不受支持。');
  }
  if (!validText(value.title, COVER_TITLE_MAX_LENGTH, false)
    || !(value.subtitle === null || validText(value.subtitle, COVER_SUBTITLE_MAX_LENGTH, false))
    || !validText(value.seed, TEXT_POST_LIMITS.coverSeedCharacters, false) || !COVER_SEED_PATTERN.test(value.seed as string)) {
    throw new TypeError('封面文字或稳定标识格式有误。');
  }
  return {
    schemaVersion: 1,
    template: value.template as CoverTemplate,
    templateVersion: 1,
    fontVersion: 1,
    palette: value.palette as CoverPalette,
    title: (value.title as string).normalize('NFC'),
    subtitle: typeof value.subtitle === 'string' && value.subtitle.length ? value.subtitle.normalize('NFC') : null,
    align: value.align as CoverAlignment,
    aspect: value.aspect as CoverAspect,
    seed: value.seed as string,
  };
}

export function validatePostBody(value: string): string {
  if (!validText(value, POST_BODY_MAX_LENGTH, true)) throw new TypeError(`正文最多 ${POST_BODY_MAX_LENGTH} 个字符，并需使用有效文本。`);
  if (!value.trim()) throw new TypeError('请填写正文后再保存。');
  return value.normalize('NFC');
}

export function validateCoverForPost(value: CoverSpecDraft): CoverSpecDraft {
  const cover = validateCoverSpecDraft(value);
  if (!cover.title.trim()) throw new TypeError('请填写封面标题。');
  return cover;
}

export function validateOptionalCoverForPost(value: CoverSpecDraft | null): CoverSpecDraft | null {
  if (value == null || !value.title.trim()) return null;
  return validateCoverSpecDraft(value);
}
import { COVER_SEED_PATTERN, TEXT_POST_LIMITS } from '@lwcc/contracts';

