import { readFileSync } from 'node:fs';
import { parse } from 'postcss';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GlassStyleSwitch } from './GlassStyleSwitch';
import type { GlassStyle } from './glass-preference';

const noop = () => undefined;
const css = readFileSync(new URL('./glass-style-switch.css', import.meta.url), 'utf8');
const sharedCss = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8');
const source = readFileSync(new URL('./GlassStyleSwitch.tsx', import.meta.url), 'utf8');

describe('glass style segmented selector semantics', () => {
  it.each(['translucent', 'frosted', 'liquid'] as GlassStyle[])('selects only %s with one Tab entry point', (style) => {
    const markup = renderToStaticMarkup(<GlassStyleSwitch style={style} onChange={noop} />);
    const inputs = markup.match(/<input[^>]+>/g)!;
    expect(inputs).toHaveLength(3); expect(inputs.every((input) => input.includes('type="radio"'))).toBe(true);
    const selected = inputs.filter((input) => input.includes('checked=""'));
    expect(selected).toHaveLength(1); expect(selected[0]).toContain(`value="${style}"`); expect(selected[0]).toContain('tabindex="0"');
    expect(inputs.filter((input) => input.includes('tabindex="-1"'))).toHaveLength(2);
    const names = inputs.map((input) => input.match(/name="([^"]+)"/)![1]);
    expect(new Set(names).size).toBe(1);
  });
  it('labels all three native radio options and associates the group with its single legend', () => {
    const markup = renderToStaticMarkup(<GlassStyleSwitch style="frosted" onChange={noop} />);
    expect(markup).toContain('<fieldset'); expect(markup).toContain('<legend'); expect(markup).toContain('玻璃质感');
    const headingId = markup.match(/<legend id="([^"]+)">/)?.[1];
    expect(headingId).toBeTruthy(); expect(markup).toContain(`role="radiogroup" aria-labelledby="${headingId}"`);
    expect(markup).toContain('class="glass-style-segments lwc-connected"');
    expect(markup.match(/class="glass-style-choice lwc-segment"/g)).toHaveLength(3);
    expect(markup).toContain('半透明'); expect(markup).toContain('毛玻璃'); expect(markup).toContain('液态玻璃');
    expect(markup).not.toMatch(/<p\b|aria-describedby=|autofocus/);
    expect(markup.match(/aria-hidden="true"/g)).toHaveLength(3);
  });
  it('keeps two selector instances in different native radio groups', () => {
    const markup = renderToStaticMarkup(<><GlassStyleSwitch style="frosted" onChange={noop} /><GlassStyleSwitch style="liquid" onChange={noop} /></>);
    const names = [...markup.matchAll(/<input[^>]*name="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(names).size).toBe(2); expect(names[0]).not.toBe(names[3]);
  });
  it('uses native direction-key radio behavior and a controlled change callback instead of clickable generic elements', () => {
    expect(source).toContain('type="radio"'); expect(source).toContain('checked={style === option.value}');
    expect(source).toContain('onChange={() => onChange(option.value)}');
    expect(source).not.toMatch(/onClick=|onKeyDown=|role="button"|preventDefault/);
  });
});

describe('glass segmented selector layout and focus styles', () => {
  it('centers a full touch-height radio within each glass segment without widening it', () => {
    const markup = renderToStaticMarkup(<GlassStyleSwitch style="frosted" onChange={noop} />);
    expect(markup.match(/<label class="glass-style-choice lwc-segment"><input type="radio"/g)).toHaveLength(3);
    const baseInput: Record<string, string> = {};
    parse(css).walkRules('.glass-style-choice > input', rule => {
      rule.walkDecls(({ prop, value }) => { baseInput[prop] = value; });
    });
    expect(baseInput).toMatchObject({ position: 'absolute', inset: '0', width: '100%', height: '100%', opacity: '0' });

    const touchInput: Record<string, string> = {};
    parse(css).walkRules(".app-shell .glass-style-switch .glass-style-segments.lwc-connected > .glass-style-choice > input[type='radio']", rule => {
      if (rule.parent?.type !== 'root') return;
      rule.walkDecls(({ prop, value }) => { touchInput[prop] = value; });
    });
    expect(touchInput).toMatchObject({
      'inset-block-start': '50%', 'inset-inline': '0', translate: '0 -50%', margin: '0',
      'inline-size': '100%', 'block-size': 'max(100%, var(--lwc-touch, 40px))',
      overflow: 'visible', 'clip-path': 'none',
    });

    const segment: Record<string, string> = {};
    parse(css).walkRules('.glass-style-choice', rule => {
      rule.walkDecls(({ prop, value }) => { segment[prop] = value; });
    });
    expect(segment).toMatchObject({ position: 'relative', 'user-select': 'none' });

    expect(segment.overflow ?? 'visible').toBe('visible');

    let coarseTouchSize: string | undefined;
    parse(sharedCss).walkAtRules('media', atRule => {
      if (atRule.params !== '(pointer: coarse)') return;
      atRule.walkDecls('--lwc-touch', declaration => { coarseTouchSize = declaration.value; });
    });
    expect(coarseTouchSize).toBe('48px');

  });

  it('fits a 330px panel and permits wrapping in narrow containers instead of overflowing', () => {
    expect(css).not.toContain('grid-template-columns');
    expect(css).toContain('.glass-style-switch { min-width: 0; width: 100%');
    expect(css).toContain('.app-shell .glass-style-switch .lwc-connected > .lwc-segment');
    expect(sharedCss).toMatch(/\.app-shell\.app-shell :is\([\s\S]*?\.lwc-segment[\s\S]*?\)\s*\{[^}]*min-block-size: var\(--lwc-control-target, var\(--lwc-target\)\)/);
    expect(sharedCss).toContain('--lwc-target: 40px;');
    expect(css).not.toContain('--lwc-control-target: var(--lwc-touch');
    expect(css).toContain('.glass-style-choice > span { min-inline-size: 0; overflow-wrap: anywhere; }');
    expect(css).not.toMatch(/white-space:\s*nowrap|min-width:\s*\d{2,}px/);
  });
  it('leaves connected geometry to the shared primitive and supplies a visible label focus ring', () => {
    expect(css).not.toContain('.glass-style-option');
    expect(css).not.toMatch(/\.glass-style-segments\s*\{[^}]*(?:padding|border|background|border-radius):/);
    expect(css).toContain('.glass-style-choice > input');
    expect(css).toContain('.glass-style-choice input:focus-visible { outline: none; }');
    expect(css).toMatch(/\.glass-style-choice:has\(input:focus-visible\)\s*\{[^}]*outline: 3px solid var\(--lwc-focus-ring\);[^}]*outline-offset: 2px/);
    expect(css).toContain('opacity: 0; cursor: pointer;');
  });
  it('shows the selected check without reserving width in unselected segments', () => {
    expect(css).toMatch(/\.glass-style-choice > svg\s*\{[^}]*display: none/);
    expect(css).toMatch(/\.glass-style-choice:has\(input:checked\) > svg\s*\{[^}]*display: block/);
    expect(css).toContain('.glass-style-choice:has(input:checked) { font-weight: 700; }');
  });
  it('isolates radio hit regions from drag selection without disabling selection on the legend', () => {
    expect(css).toMatch(/\.glass-style-choice\s*\{[^}]*user-select: none/);
    expect(css).not.toMatch(/\.glass-style-switch\s*\{[^}]*user-select: none/);
  });
  it('uses the site color tokens without owning global theme state', () => {
    expect(css).toContain('color: var(--lwc-ink)');
    expect(css).not.toContain('#283b31');
    expect(css).not.toMatch(/:root|\.world-map|\.community-/);
  });
});
