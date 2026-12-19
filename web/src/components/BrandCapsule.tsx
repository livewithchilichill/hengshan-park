import type { CSSProperties, Ref } from 'react'
import { SITE_NAME } from '../lib/brand'
import './brand-capsule.css'

interface BrandCapsuleProps {
  variant: 'wordmark'
  onHome: () => void
  /** 传了就渲染成 <a>，点击跳该地址而不是触发 onHome。 */
  homeHref?: string
  frameless?: boolean
  textScale?: 'base' | 'responsive'
  logoSrc?: string
  rootRef?: Ref<HTMLDivElement>
  homeAriaLabel?: string
  caption?: string
}

export default function BrandCapsule({
  variant,
  onHome,
  homeHref,
  frameless = false,
  textScale = 'responsive',
  logoSrc,
  rootRef,
  homeAriaLabel,
  caption,
}: BrandCapsuleProps) {
  const textFactors = {
    '--brand-text-scale': textScale === 'base' ? 1 : 1.3,
  } as CSSProperties
  // 图形与字标都是「回首页」入口。传了 homeHref 就用 <a>，鼠标中键/长按/右键都能正常打开，
  // 也能被读屏识别为链接；否则退回 <button> 走 onHome。
  const HomeTag = homeHref ? 'a' : 'button'
  const homeProps = homeHref
    ? { href: homeHref }
    : { type: 'button' as const, onClick: onHome }
  return (
    <div ref={rootRef} className={`brand-capsule brand-capsule--${variant} brand-capsule--horizontal${frameless ? '' : ' glass'}`} data-titlebar={variant} data-text-scale={textScale} style={textFactors}>
      <HomeTag
        {...homeProps}
        className="brand-home brand-home--mark"
        aria-label={`${SITE_NAME} 标志，返回首页`}
      >
        <span className="brand-mark">
          <img src={logoSrc ?? `${import.meta.env.BASE_URL}brand/nautical/bad-aqua.svg`} width="64" height="64" alt="" aria-hidden="true" draggable={false} />
        </span>
      </HomeTag>
      <HomeTag
        {...homeProps}
        className="brand-home brand-home--copy"
        aria-label={homeAriaLabel ?? `${SITE_NAME}，返回首页`}
      >
        <span className="brand-copy">
          <span className="brand-prefix">Live with</span>
          <strong>ChiliChill</strong>
          {caption ? <span className="brand-caption">{caption}</span> : null}
        </span>
      </HomeTag>
    </div>
  )
}
