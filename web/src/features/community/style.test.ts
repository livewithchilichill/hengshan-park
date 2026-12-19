import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./community.css', import.meta.url), 'utf8');
const shared = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8');
const drawer = readFileSync(new URL('../../components/community-drawer.css', import.meta.url), 'utf8');
const standalone = readFileSync(new URL('../../components/community-standalone.css', import.meta.url), 'utf8');
const share = readFileSync(new URL('./post-share.css', import.meta.url), 'utf8');

function declarations(selector: string, source = css): string {
  const start = source.indexOf(`\n${selector} {`);
  expect(start, `missing CSS selector ${selector}`).toBeGreaterThanOrEqual(0);
  return source.slice(start + selector.length + 3, source.indexOf('}', start));
}

function luminance(hex: string): number {
  const channels = hex.match(/[\da-f]{2}/gi)!.map((channel) => parseInt(channel, 16) / 255)
    .map((channel) => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
}

function contrast(first: string, second: string): number {
  const values = [luminance(first), luminance(second)].sort((left, right) => right - left);
  return (values[0] + .05) / (values[1] + .05);
}

const palettes = ['bad-aqua', 'bon-voyage', 'ahead-flank'].map(name => {
  const start = shared.indexOf(`.app-shell[data-palette='${name}']`);
  if (start < 0) throw new Error(`Missing app palette: ${name}`);
  const block = shared.slice(start, shared.indexOf('}', start));
  const colors = new Map(Array.from(block.matchAll(/--lwc-([\w-]+):\s*(#[\da-f]{6});/gi), ([, token, value]) => [token, value]));
  function read(token: string): string {
    const value = colors.get(token);
    if (!value) throw new Error(`Missing ${name} token: ${token}`);
    return value;
  }
  const role = (key: string) => read(`md-sys-color-${key}`);
  return {
    name, surface: role('surface'), surfaceContainer: role('surface-container'), surfaceField: role('surface-container-high'),
    ink: role('on-surface'), inkMuted: role('on-surface-variant'), primary: role('primary'), onPrimary: role('on-primary'),
    primaryContainer: role('primary-container'), onPrimaryContainer: role('on-primary-container'),
    secondaryContainer: role('secondary-container'), onSecondaryContainer: role('on-secondary-container'),
    route: read('route'), beacon: read('beacon'), success: read('success'),
  };
});

function srgbMix(first: string, weight: number, second: string): string {
  const channels = (hex: string) => hex.match(/[\da-f]{2}/gi)!.map(value => parseInt(value, 16));
  const base = channels(second);
  return '#' + channels(first).map((a, i) => Math.round(a * weight + base[i] * (1 - weight)).toString(16).padStart(2, '0')).join('');
}

describe('Nautical semantic palette', () => {
  it('maps every community surface through the inherited app-shell roles', () => {
    const tokens = declarations('.community-content');
    expect(tokens).toContain('--community-frame-surface: color-mix(in srgb, var(--lwc-md-sys-color-surface-container, #e3ecf7)');
    expect(tokens).toContain('--community-surface: var(--lwc-md-sys-color-surface, #fafdff);');
    expect(tokens).toContain('--community-surface-raised: color-mix(in srgb, var(--lwc-md-sys-color-surface-container, #e3ecf7)');
    expect(tokens).toContain('--community-surface-field: var(--lwc-md-sys-color-surface-container-high, #dae6f5);');
    expect(tokens).toContain('--community-control: var(--lwc-md-sys-color-secondary-container, #d9e4f3);');
    expect(tokens).toContain('--community-accent: var(--lwc-md-sys-color-primary, #0b59ad);');
    expect(tokens).toContain('--community-on-surface: var(--lwc-md-sys-color-on-surface, #0a2544);');
    expect(tokens).toContain('--community-on-surface-muted: var(--lwc-md-sys-color-on-surface-variant, #445f7d);');
    expect(tokens).toContain('--community-route: var(--lwc-route');
    expect(tokens).toContain('--community-beacon: var(--lwc-beacon');
    expect(tokens).toContain('--community-success: var(--lwc-success');
    expect(tokens).not.toMatch(/--community-(?:surface|control|accent|on-surface|route|beacon|success):\s*#/);
  });

  it('keeps community chrome readable when appearance tokens are missing', () => {
    const tokens = declarations('.community-content');
    const frame = declarations('.community-drawer-dock .terminal-frame', drawer);
    expect(frame).toMatch(/background: var\(--community-frame-surface,/);
    expect(frame).toContain('color: var(--community-on-surface, #0a2544)');
    expect(tokens).toContain('--community-on-surface: var(--lwc-md-sys-color-on-surface, #0a2544);');
    expect(tokens).toContain('--community-surface: var(--lwc-md-sys-color-surface, #fafdff);');
    expect(declarations('.community-drawer-dock .terminal-panel', drawer)).toContain('background: var(--community-surface, #fafdff)');
  });

  it('resolves standalone surface roles on the content element itself and uses a palette-backed media stage', () => {
    const tokens = declarations('.community-standalone .community-content', standalone);
    for (const role of ['frame-surface', 'surface-raised']) {
      expect(tokens).toContain(`--community-${role}: var(--lwc-md-sys-color-surface-container,`);
    }
    expect(declarations('.community-content')).toContain('--community-stage-bg: var(--lwc-stage-bg, var(--community-surface-field))');
    expect(declarations('.xhs-media-stage')).toContain('background: var(--community-stage-bg)');
  });

  it.each(palettes)('$name keeps share fallback text readable over the production error mix', palette => {
    const tokens = declarations('.community-content');
    const mix = tokens.match(/--community-error-container: color-mix\(in srgb, var\(--community-beacon\) (\d+)%, var\(--community-surface\)\)/);
    expect(mix).not.toBeNull();
    expect(tokens).toContain('--community-on-error-container: var(--community-on-surface)');
    expect(declarations('.community-share-fallback', share)).toContain('background: var(--community-error-container)');
    expect(declarations('.community-share-fallback p', share)).toContain('color: var(--community-on-error-container)');
    const background = srgbMix(palette.beacon, Number(mix![1]) / 100, palette.surface);
    expect(contrast(palette.ink, background)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(palettes)('$name keeps all primary text and action pairs at WCAG AA', (palette) => {
    for (const surface of [palette.surface, palette.surfaceContainer, palette.surfaceField, palette.secondaryContainer]) {
      expect(contrast(palette.ink, surface), `${palette.name} primary text on ${surface}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.inkMuted, surface), `${palette.name} muted text on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(palette.primary, palette.surface), `${palette.name} focus ring`).toBeGreaterThanOrEqual(3);
    expect(contrast(palette.onPrimary, palette.primary), `${palette.name} primary action`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.onPrimaryContainer, palette.primaryContainer), `${palette.name} tonal action`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.onSecondaryContainer, palette.secondaryContainer), `${palette.name} secondary action`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.beacon, palette.surface), `${palette.name} error text`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.route, palette.surface), `${palette.name} route text`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.success, palette.surface), `${palette.name} success text`).toBeGreaterThanOrEqual(4.5);
  });

  it('uses semantic roles for errors, warning states and authored-card containers', () => {
    expect(declarations('.community-comment-writer-status.is-error')).toContain('background: var(--community-error-container)');
    expect(declarations('.community-comment-writer-status.is-error')).toContain('color: var(--community-on-error-container)');
    expect(declarations('.community-comment-retained')).toContain('background: var(--community-warning-container)');
    expect(declarations('.community-comment-retained')).toContain('color: var(--community-on-warning-container)');
    expect(declarations('.community-post')).toContain('background: var(--community-surface-raised)');
    expect(declarations('.community-post')).toContain('color: var(--community-on-surface)');
    expect(declarations('.community-search')).toContain('color: var(--community-on-surface)');
  });

  it('uses the shared 48px coarse-pointer hit area for media and close controls', () => {
    expect(css).toMatch(/@media \(pointer: coarse\)[\s\S]*?\.community-media-upload-actions button,[\s\S]*?\.community-lightbox-close,[\s\S]*?\.community-composer-close,[\s\S]*?min-inline-size: var\(--lwc-target\);/s);
    expect(declarations('.community-live-photo-badge')).toContain('min-inline-size: var(--lwc-target)');
    expect(shared).toMatch(/@media \(pointer: coarse\)\s*\{\s*:root\s*\{\s*--lwc-touch: 48px/);
    expect(shared).toMatch(/button:not\(:where\([\s\S]*?min-block-size: var\(--lwc-control-target, var\(--lwc-target\)\)/);
    expect(shared).toMatch(/@media \(pointer: coarse\)[\s\S]*?inline-size: var\(--lwc-touch\);[\s\S]*?block-size: var\(--lwc-touch\);/);
  });

  it('keeps structural isolation and reduced-motion fallbacks', () => {
    expect(css).not.toMatch(/:root|\.world-map|--md-sys-/);
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.community-workspace[^}]*animation: none/);
    const reduced = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toMatch(/\.cw-preview-dock-tab svg,[^{}]*\.cw-media-tile,[^{}]*\.cw-workbench \.m3e-btn svg,[^{}]*\{\s*transition: none;/);
    expect(reduced).toMatch(/\.cw-media-tile, \.cw-hide-preview-btn svg,[^{}]*\.cw-preview-dock-tab svg,[^{}]*\{\s*transform: none;/);
  });
});
