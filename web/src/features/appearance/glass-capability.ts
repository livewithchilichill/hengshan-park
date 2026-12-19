export function supportsGlassRefraction(environment: { userAgent: string; supports: (property: string, value: string) => boolean }): boolean {
  // Syntax support alone also returns true on engines which ignore SVG backdrop references.
  return /(?:Chrome|Chromium|Edg)\//.test(environment.userAgent)
    && !/(?:CriOS|EdgiOS|OPiOS)\//.test(environment.userAgent)
    && environment.supports('backdrop-filter', 'url("#lwcc-probe")')
}

type GlassModule = Pick<typeof import('./glass-refraction'), 'installGlassRefraction'>
export function startGlassRefraction(root: HTMLElement, defs: SVGDefsElement, onFailure: () => void, load: () => Promise<GlassModule> = () => import('./glass-refraction')): () => void {
  let cancelled = false
  let dispose: (() => void) | undefined
  void load().then(({ installGlassRefraction }) => {
    if (!cancelled) dispose = installGlassRefraction(root, defs)
  }).catch(() => { if (!cancelled) onFailure() })
  return () => { cancelled = true; dispose?.(); dispose = undefined }
}
