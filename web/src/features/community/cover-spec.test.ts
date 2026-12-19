import { describe, expect, it } from 'vitest';
import {
  COVER_ASPECTS, COVER_PALETTES, COVER_TEMPLATES, COVER_TITLE_MAX_LENGTH, POST_BODY_MAX_LENGTH,
  createCoverSpecDraft, validateCoverForPost, validateOptionalCoverForPost, validateCoverSpecDraft, validatePostBody,
} from './cover-spec';

describe('controlled cover specification', () => {
  it('creates a stable spec with the exact allowlisted fields and versions', () => {
    const spec = createCoverSpecDraft('preview-test-performance');
    expect(spec).toEqual({
      schemaVersion: 1, template: 'moon-note', templateVersion: 1, fontVersion: 1,
      palette: 'cream-moss', title: '', subtitle: null, align: 'start', aspect: '4:5', seed: 'preview-test-performance',
    });
    expect(Object.keys(spec)).toEqual(['schemaVersion', 'template', 'templateVersion', 'fontVersion', 'palette', 'title', 'subtitle', 'align', 'aspect', 'seed']);
    expect(COVER_TEMPLATES).toEqual(['moon-note', 'moon-orbit', 'tour-ticket']);
    expect(COVER_PALETTES).toEqual(['cream-moss', 'night-ink', 'chili-rust']);
    expect(COVER_ASPECTS).toEqual(['4:5', '1:1']);
  });

  it('accepts every fixed template, palette, alignment and aspect without adding arbitrary style data', () => {
    for (const template of COVER_TEMPLATES) for (const palette of COVER_PALETTES) for (const align of ['start', 'center'] as const)
      for (const aspect of COVER_ASPECTS) {
        const result = validateCoverSpecDraft({ ...createCoverSpecDraft(), template, palette, align, aspect, title: '弯月之下', subtitle: '一场现场' });
        expect(result).toMatchObject({ schemaVersion: 1, templateVersion: 1, fontVersion: 1, template, palette, align, aspect });
        expect(Object.keys(result).sort()).toEqual(['align', 'aspect', 'fontVersion', 'palette', 'schemaVersion', 'seed', 'subtitle', 'template', 'templateVersion', 'title'].sort());
      }
  });

  it('normalizes Unicode text while retaining literal markup as safe text data', () => {
    const cover = validateCoverSpecDraft({ ...createCoverSpecDraft(), title: 'e\u0301 <script>', subtitle: '复制这一行' });
    expect(cover.title).toBe('é <script>');
    expect(cover.subtitle).toBe('复制这一行');
  });

  it('limits cover title by Unicode code points', () => {
    const value = createCoverSpecDraft();
    expect(validateCoverSpecDraft({ ...value, title: '💫'.repeat(COVER_TITLE_MAX_LENGTH) }).title).toHaveLength(COVER_TITLE_MAX_LENGTH * 2);
    expect(() => validateCoverSpecDraft({ ...value, title: '💫'.repeat(COVER_TITLE_MAX_LENGTH + 1) })).toThrow('封面文字或稳定标识格式有误');
  });

  it('rejects unsupported schema fields, versions, values and malformed text', () => {
    const value = createCoverSpecDraft();
    for (const patch of [
      { script: 'alert(1)' }, { css: 'body{display:none}' }, { url: 'javascript:alert(1)' },
      { schemaVersion: 2 }, { templateVersion: 2 }, { fontVersion: 0 },
      { template: 'custom' }, { palette: 'https://example.test/image' }, { align: 'end' }, { aspect: '16:9' },
      { title: 'line\nbreak' }, { subtitle: 'tab\there' }, { seed: 'not seed / slash' }, { title: '\ud800' }, { title: 'ends\ud800' },
    ]) {
      let rejected = false;
      try { validateCoverSpecDraft({ ...value, ...patch }); } catch { rejected = true; }
      expect(rejected, JSON.stringify(patch)).toBe(true);
    }
  });

  it('requires a nonempty cover title when the post is being validated', () => {
    expect(() => validateCoverForPost(createCoverSpecDraft())).toThrow('请填写封面标题');
    expect(validateCoverForPost({ ...createCoverSpecDraft(), title: '一首歌之后' }).title).toBe('一首歌之后');
  });

  it('omits typographic cover when the optional title is empty', () => {
    expect(validateOptionalCoverForPost(createCoverSpecDraft())).toBeNull();
    expect(validateOptionalCoverForPost(null)).toBeNull();
    expect(validateOptionalCoverForPost({ ...createCoverSpecDraft(), title: '   ' })).toBeNull();
    expect(validateOptionalCoverForPost({ ...createCoverSpecDraft(), title: '一首歌之后' })?.title).toBe('一首歌之后');
    expect(() => validateCoverForPost(createCoverSpecDraft())).toThrow('请填写封面标题');
  });

  it('normalizes and validates copyable post body text without interpreting HTML', () => {
    expect(validatePostBody('e\u0301\n<script>text</script>')).toBe('é\n<script>text</script>');
    expect(() => validatePostBody('   ')).toThrow('请填写正文');
    expect(() => validatePostBody('a'.repeat(POST_BODY_MAX_LENGTH + 1))).toThrow(`最多 ${POST_BODY_MAX_LENGTH}`);
    expect(() => validatePostBody('line\u0000break')).toThrow('有效文本');
  });
});
