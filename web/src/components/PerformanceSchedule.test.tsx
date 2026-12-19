import { readFileSync } from 'node:fs'
import { renderToStaticMarkup as renderMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { AuthProvider } from './AuthContext'
import { describe, expect, it, vi } from 'vitest'
import PerformanceSchedule, { filterScheduleStops } from './PerformanceSchedule'
import type { CityPoint, TourStop } from '../types'

const cities: CityPoint[] = [{ id: 'qinhuangdao', name: '秦皇岛市', nameEn: 'Qinhuangdao', province: '河北', lat: 39.93, lng: 119.6, timezone: 'Asia/Shanghai' }]
const stop: TourStop = { id: 'aranya-2026', cityId: 'qinhuangdao', title: '阿那亚虾米音乐节', date: '2026-08-29', series: 'festival', venue: '阿那亚', location: null, locationPrecision: 'city-center', status: 'documented', sourceUrl: 'https://example.test/evidence', sourceTitle: '成员官宣' }
const props = { cities, stops: [stop], asOf: '2026-10-03', loading: false, refreshing: false, error: null, onRefresh: vi.fn(), selectedStopId: null, onSelectStop: vi.fn() }
const renderToStaticMarkup = (element: ReactNode) => renderMarkup(<AuthProvider>{element}</AuthProvider>)
const scheduleCss = readFileSync(new URL('./performance-schedule.css', import.meta.url), 'utf8')

describe('onsite performance records', () => {
  it('exposes connected-segment hooks while preserving button aria-pressed state', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} />)
    expect(html).toContain('class="schedule-scopes lwc-connected"')
    const buttons = [...html.matchAll(/<button[^>]*class="lwc-segment"[^>]*>/g)].map(match => match[0])
    expect(buttons).toHaveLength(4)
    expect(buttons.filter(button => button.includes('aria-pressed="true"'))).toHaveLength(1)
    expect(buttons.filter(button => button.includes('aria-pressed="false"'))).toHaveLength(3)
    expect(html).toContain('1 / 1 场有来源日程')
    expect(html).toContain('刷新公演日程')
  })

  it('shows and searches festival day and stage without turning them into venue text or links', () => {
    const festival = { ...stop, eventDay: 2, stage: '寻光舞台' }
    const listing = renderToStaticMarkup(<PerformanceSchedule {...props} stops={[festival]} />)
    expect(listing).toContain('Day 2 · 寻光舞台')
    const detail = renderToStaticMarkup(<PerformanceSchedule {...props} stops={[festival]} selectedStopId={festival.id} />)
    expect(detail).toContain('<dt>活动日</dt><dd>Day 2</dd>')
    expect(detail).toContain('<dt>演出舞台</dt><dd>寻光舞台</dd>')
    expect(detail).toContain('<p class="detail-venue">阿那亚</p>')
    expect(detail).toContain('href="https://passport.livewith.cc/"')
    for (const query of ['寻光', 'day 2']) expect(filterScheduleStops([festival], new Map(), props.asOf, 'all', query)).toEqual([festival])
  })

  it('omits optional festival labels from ordinary tour records', () => {
    const detail = renderToStaticMarkup(<PerformanceSchedule {...props} selectedStopId={stop.id} />)
    expect(detail).not.toContain('<dt>活动日</dt>')
    expect(detail).not.toContain('<dt>演出舞台</dt>')
    expect(renderToStaticMarkup(<PerformanceSchedule {...props} />)).not.toContain('schedule-performance')
  })
  it('retains an undated known performance in review, not in a precise historical or future scope', () => {
    const undated: TourStop = { ...stop, date: null, year: 2024, status: 'announced', evidence: { scheduleConfidence: 'low', venueConfidence: 'low', occurrence: 'confirmed', note: '两场举办已确认，具体日期没有可靠证据。' } }
    expect(filterScheduleStops([undated], new Map(), props.asOf, 'past', '')).toEqual([])
    expect(filterScheduleStops([undated], new Map(), props.asOf, 'upcoming', '')).toEqual([])
    expect(filterScheduleStops([undated], new Map(), props.asOf, 'unverified', '2024')).toEqual([undated])
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} stops={[undated]} selectedStopId={stop.id} />)
    expect(html).toContain('2024 · 日期待核实')
    expect(html).toContain('已确认发生，具体日期待核实')
    expect(html).not.toContain('<time')
    expect(html).not.toContain('实际发生待核实')
  })
  it('does not list a confirmed performance today as upcoming', () => {
    const today = { ...stop, date: props.asOf }
    const future = { ...stop, id: 'next-event', date: '2026-10-04', status: 'announced' as const }
    expect(filterScheduleStops([today, future], new Map(), props.asOf, 'upcoming', '').map(row => row.id)).toEqual(['next-event'])
    expect(filterScheduleStops([today, future], new Map(), props.asOf, 'past', '').map(row => row.id)).toEqual([today.id])
  })
  it('includes weak venue evidence in review even when occurrence is confirmed', () => {
    const weakVenue: TourStop = { ...stop, evidence: { scheduleConfidence: 'high', venueConfidence: 'low', occurrence: 'confirmed', note: '场館待核。' } }
    expect(filterScheduleStops([weakVenue], new Map(), props.asOf, 'unverified', '')).toEqual([weakVenue])
    expect(filterScheduleStops([weakVenue], new Map(), props.asOf, 'past', '')).toEqual([weakVenue])
  })
  it('reviews low-confidence future schedules but never cancelled events', () => {
    const future: TourStop = { ...stop, date: '2026-10-04', status: 'announced', evidence: { scheduleConfidence: 'low', venueConfidence: 'high', occurrence: 'unverified', note: '原定日程待补证。' } }
    expect(filterScheduleStops([future, { ...future, id: 'cancelled', status: 'cancelled' }], new Map(), props.asOf, 'unverified', '')).toEqual([future])
  })
  it('keeps unverified past events out of history and searches formal names by short input', () => {
    const pastPlan: TourStop = { ...stop, status: 'announced', evidence: { scheduleConfidence: 'high', venueConfidence: 'high', occurrence: 'unverified', note: '只有原日程。' } }
    const names = new Map([['qinhuangdao', '秦皇岛市']])
    expect(filterScheduleStops([pastPlan], names, props.asOf, 'past', '')).toEqual([])
    expect(filterScheduleStops([pastPlan], names, props.asOf, 'unverified', ' 秦皇岛 ')).toEqual([pastPlan])
  })
  it('uses buttons with stable event IDs, never outbound record links', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} />)
    expect(html).toContain('data-event-id="aranya-2026"')
    expect(html).toMatch(/<button[^>]*data-event-id="aranya-2026"[^>]*class="schedule-record"/)
    expect(html).not.toContain('查看本站公演详情')
    expect(html).not.toContain('<a ')
    expect(html).not.toContain(stop.sourceUrl)
    expect(html).toContain('秦皇岛')
  })
  it('keeps the map rail on the list when a stop is selected', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} listOnly selectedStopId={stop.id} updatedAt="2026-11-25T00:00:00.000Z" />)
    expect(html).toContain('class="schedule-search-name"')
    expect(html).toContain('搜索')
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain('data-event-id="aranya-2026"')
    expect(html).not.toContain('返回公演列表')
    expect(html).not.toContain('panel-footnote')
    expect(html).not.toContain('更新于')
    expect(html).not.toContain('<small>')
    expect(html).not.toContain('待确认发生')
    expect(html).not.toContain('schedule-scopes')
    expect(html).not.toContain('schedule-sync')
    expect(html).not.toContain('刷新公演日程')
    expect(html).not.toContain('场有来源日程')
  })
  it('keeps loading, empty and retry states distinct in the list-only rail', () => {
    const loading = renderToStaticMarkup(<PerformanceSchedule {...props} listOnly stops={[]} loading />)
    expect(loading).toContain('正在读取日程')
    expect(loading).not.toContain('没有匹配的公演')
    expect(loading).not.toContain('刷新公演日程')
    const empty = renderToStaticMarkup(<PerformanceSchedule {...props} listOnly stops={[]} />)
    expect(empty).toContain('没有匹配的公演')
    expect(empty).not.toContain('刷新公演日程')
    const failed = renderToStaticMarkup(<PerformanceSchedule {...props} listOnly stops={[]} error="HTTP 503" />)
    expect(failed).toContain('暂时无法读取日程')
    expect(failed).toContain('刷新公演日程')
    expect(failed).not.toContain('场有来源日程')
    expect(failed).not.toContain('没有匹配的公演')
  })
  it('shows sourced details and directs guests to check the real submission status', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} selectedStopId={stop.id} />)
    expect(html).toContain('返回公演列表')
    expect(html).toContain('成员官宣')
    expect(html).toContain('登录后查看投稿状态')
    expect(html).not.toContain('图片、实况照片')
    expect(html).not.toContain('照片和视频将在后续阶段开放')
    expect(html).not.toContain('查看这场笔记')
    expect(html).not.toContain(stop.sourceUrl)
    expect(html).toContain('href="https://passport.livewith.cc/"')
  })
  it('keeps login and policy guidance inside the map schedule without promising posting', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} selectedStopId={stop.id} hasInlineCommunityButton />)
    expect(html).toContain('登录后查看投稿状态')
    expect(html).toContain('href="https://passport.livewith.cc/"')
    expect(html).not.toContain('当前开放文字投稿')
  })
  it('retains supplementary source names without turning them into links', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} selectedStopId={stop.id} stops={[{ ...stop, additionalSources: [{ url: 'https://example.test/another', title: '场地方说明' }] }]} />)
    expect(html).toContain('场地方说明')
    expect(html).not.toContain('https://example.test')
  })
  it('keeps previously announced past events distinct from historical records', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} stops={[{ ...stop, status: 'announced' }]} />)
    expect(html).toContain('待确认发生')
  })
  it('does not describe a failed initial load as a successful empty feed', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} stops={[]} error="HTTP 503" />)
    expect(html).toContain('暂时无法读取日程')
    expect(html).toContain('刷新公演日程')
    expect(html).not.toContain('没有匹配的公演')
  })
  it('keeps stale-detail refresh failures visible instead of silently hiding them', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} selectedStopId={stop.id} error="HTTP 503" />)
    expect(html).toContain('更新失败，保留上一份已验证日程')
    expect(html).toContain('阿那亚虾米音乐节')
  })
  it('shows separate schedule, venue and occurrence verification without exposing evidence links', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} selectedStopId={stop.id} stops={[{ ...stop, evidence: { scheduleConfidence: 'high', venueConfidence: 'low', occurrence: 'confirmed', note: '成员事后回顾确认登台；场地细节待补证。' } }]} />)
    expect(html).toContain('日程可信度')
    expect(html).toContain('场馆可信度')
    expect(html).toContain('低，待核实')
    expect(html).toContain('成员事后回顾确认登台')
    expect(html).not.toContain(stop.sourceUrl)
  })
  it('flags weak venue evidence on a record and provides an unverified scope', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} stops={[{ ...stop, status: 'announced', evidence: { scheduleConfidence: 'high', venueConfidence: 'low', occurrence: 'unverified', note: '只有原定日程。' } }]} />)
    expect(html).toContain('场馆待核实')
    expect(html).toContain('待核实</button>')
    expect(html).toContain('待确认发生')
  })
  it('does not describe a contradictory documented record as confirmed', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} selectedStopId={stop.id} stops={[{ ...stop, evidence: { scheduleConfidence: 'high', venueConfidence: 'high', occurrence: 'unverified', note: '缺少举办证明。' } }]} />)
    expect(html).toContain('日程有来源，实际发生待核实')
  })
  it('explains why a withdrawn stable event link has no detail', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} selectedStopId="withdrawn-event" />)
    expect(html).toContain('该场次已撤下或不在当前日程中')
    expect(html).not.toContain('aria-label="公演详情"')
  })
  it('does not equate declared venue precision with independently verified venue evidence', () => {
    const html = renderToStaticMarkup(<PerformanceSchedule {...props} selectedStopId={stop.id} stops={[{ ...stop, locationPrecision: 'venue', location: { lat: 39.9, lng: 119.6 }, evidence: { scheduleConfidence: 'high', venueConfidence: 'low', occurrence: 'confirmed', note: '地点说明仍需核验。' } }]} />)
    expect(html).toContain('坐标精度不替代来源核验')
    expect(html).not.toContain('已核验场馆坐标')
  })
})

describe('schedule local control geometry', () => {
  it('keeps schedule captions and date labels at or above 11px', () => {
    expect(scheduleCss).not.toMatch(/font(?:-size)?:\s*(?:\d{3} )?(?:\d|10)px\b/)
  })

  it('removes the local scope tray and selected-state paint', () => {
    expect(scheduleCss).not.toMatch(/\.schedule-scopes\s*\{[^}]*(?:gap|padding|border|background|border-radius):/)
    expect(scheduleCss).not.toContain(".schedule-scopes button[aria-pressed='true']")
    expect(scheduleCss).not.toMatch(/\.performance-schedule \.schedule-scopes button\s*\{[^}]*border-radius:/)
  })

  it('keeps paper records at the shared rest shape and contracts to the shared press shape', () => {
    expect(scheduleCss).toContain('--lwc-control-rest: var(--lwc-shape-lg, 16px);')
    expect(scheduleCss).toContain('--lwc-control-press: var(--lwc-shape-sm, 8px);')
    expect(scheduleCss).toMatch(/\.schedule-record:hover\s*\{[^}]*border-radius: var\(--lwc-shape-md, 12px\)/)
    expect(scheduleCss).toMatch(/\.schedule-record:focus-visible\s*\{[^}]*outline: 3px solid [^}]*outline-offset: -3px/)
    expect(scheduleCss).toContain('border-radius: var(--lwc-control-rest);')
    expect(scheduleCss).toContain('border-radius: var(--lwc-control-press);')
  })

  it('aligns local buttons to the shared target size token', () => {
    expect(scheduleCss).toContain('min-block-size: var(--lwc-target, 48px)')
    expect(scheduleCss).toContain('inline-size: var(--lwc-target, 48px)')
    expect(scheduleCss).toContain('block-size: var(--lwc-target, 48px)')
  })
})
