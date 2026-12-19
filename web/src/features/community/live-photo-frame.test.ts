import { describe, expect, it, vi } from 'vitest'
import { captureLivePhotoFrame, isLiveMotionVideoFile, revokeLivePhotoPreviewUrl } from './live-photo-frame'

describe('live-photo-frame capture', () => {
  it('recognizes mp4/mov motion files', () => {
    expect(isLiveMotionVideoFile({ name: 'a.mp4', type: 'video/mp4' })).toBe(true)
    expect(isLiveMotionVideoFile({ name: 'b.MOV', type: '' })).toBe(true)
    expect(isLiveMotionVideoFile({ name: 'c.jpg', type: 'image/jpeg' })).toBe(false)
  })

  it('captures a JPEG still from an offscreen video/canvas pair', async () => {
    const objectUrls: string[] = []
    const createObjectURL = vi.fn((blob: Blob) => {
      const url = `blob:test-${objectUrls.length}-${blob.type}`
      objectUrls.push(url)
      return url
    })
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })

    const listeners = new Map<string, Set<() => void>>()
    const video = {
      muted: false,
      playsInline: false,
      preload: '',
      src: '',
      duration: 2,
      videoWidth: 320,
      videoHeight: 180,
      currentTime: 0,
      addEventListener(type: string, listener: () => void) {
        let set = listeners.get(type)
        if (!set) { set = new Set(); listeners.set(type, set) }
        set.add(listener)
        if (type === 'loadeddata') queueMicrotask(() => listener())
      },
      removeEventListener(type: string, listener: () => void) {
        listeners.get(type)?.delete(listener)
      },
      load() {},
      removeAttribute() {},
    } as unknown as HTMLVideoElement

    Object.defineProperty(video, 'currentTime', {
      get() { return (video as unknown as { _t: number })._t ?? 0 },
      set(value: number) {
        (video as unknown as { _t: number })._t = value
        queueMicrotask(() => {
          for (const listener of listeners.get('seeked') ?? []) listener()
        })
      },
    })

    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage: vi.fn(),
      }),
      toBlob(callback: (blob: Blob | null) => void) {
        callback(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }))
      },
    } as unknown as HTMLCanvasElement

    const file = new File([new Uint8Array([0, 1, 2])], 'encore.mp4', { type: 'video/mp4' })
    const frame = await captureLivePhotoFrame(file, {
      timeSeconds: 0.4,
      createObjectURL,
      createVideoElement: () => video,
      createCanvasElement: () => canvas,
    })

    expect(frame.width).toBe(320)
    expect(frame.height).toBe(180)
    expect(frame.timeSeconds).toBe(0.4)
    expect(frame.file.type).toBe('image/jpeg')
    expect(frame.file.name).toBe('encore.jpg')
    expect(frame.objectUrl.startsWith('blob:')).toBe(true)
    expect(revokeObjectURL).toHaveBeenCalled()

    revokeLivePhotoPreviewUrl(frame.objectUrl)
    expect(revokeObjectURL).toHaveBeenCalledWith(frame.objectUrl)
  })
})
