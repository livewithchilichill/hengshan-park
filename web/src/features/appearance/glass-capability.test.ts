import { describe, expect, it, vi } from 'vitest'
import { startGlassRefraction } from './glass-capability'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail })
  return { promise, resolve, reject }
}

describe('lazy optical enhancement lifecycle', () => {
  const root = {} as HTMLElement
  const defs = {} as SVGDefsElement
  it('loads on request and disposes the installed enhancement once', async () => {
    const cleanup = vi.fn()
    const install = vi.fn(() => cleanup)
    const failure = vi.fn()
    const dispose = startGlassRefraction(root, defs, failure, async () => ({ installGlassRefraction: install }))
    await Promise.resolve()
    expect(install).toHaveBeenCalledWith(root, defs)
    dispose(); dispose()
    expect(cleanup).toHaveBeenCalledTimes(1)
    expect(failure).not.toHaveBeenCalled()
  })
  it('ignores a late import after a rapid switch or unmount', async () => {
    const install = vi.fn(() => vi.fn())
    const pending = deferred<{ installGlassRefraction: typeof install }>()
    const dispose = startGlassRefraction(root, defs, vi.fn(), () => pending.promise)
    dispose()
    pending.resolve({ installGlassRefraction: install })
    await Promise.resolve()
    expect(install).not.toHaveBeenCalled()
  })
  it('selects soft material when the optical chunk fails to load', async () => {
    const failure = vi.fn()
    const dispose = startGlassRefraction(root, defs, failure, async () => { throw new Error('Chunk unavailable') })
    await Promise.resolve(); await Promise.resolve()
    expect(failure).toHaveBeenCalledTimes(1)
    dispose()
  })
  it('ignores a stale chunk failure after the mode changed', async () => {
    const pending = deferred<never>()
    const failure = vi.fn()
    const dispose = startGlassRefraction(root, defs, failure, () => pending.promise)
    dispose()
    pending.reject(new Error('Late chunk failure'))
    await Promise.resolve(); await Promise.resolve()
    expect(failure).not.toHaveBeenCalled()
  })
  it('selects soft material when the renderer cannot initialize', async () => {
    const failure = vi.fn()
    const dispose = startGlassRefraction(root, defs, failure, async () => ({ installGlassRefraction: () => { throw new Error('Initialization failed') } }))
    await Promise.resolve(); await Promise.resolve()
    expect(failure).toHaveBeenCalledTimes(1)
    dispose()
  })
})
