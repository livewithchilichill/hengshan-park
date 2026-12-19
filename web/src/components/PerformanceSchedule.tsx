import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, CalendarDays, RefreshCw, Search } from 'lucide-react'
import UgcAuthGate from './UgcAuthGate'
import type { CityPoint, TourStop } from '../types'
import { compareTourStopsByDate, formatTourDateLabel, getOccurredStops, TOUR_SERIES_LABELS } from '../lib/tours'
import './performance-schedule.css'

type ScheduleScope = 'all' | 'upcoming' | 'past' | 'unverified'

export function filterScheduleStops(stops: TourStop[], cityNames: Map<string, string>, asOf: string, scope: ScheduleScope, query: string): TourStop[] {
  const occurredIds = new Set(getOccurredStops(stops, asOf).map(stop => stop.id))
  const search = query.trim().toLowerCase()
  return stops.filter(stop => {
    if (scope === 'upcoming' && (!stop.date || stop.date < asOf || stop.status === 'cancelled' || occurredIds.has(stop.id))) return false
    if (scope === 'past' && !occurredIds.has(stop.id)) return false
    if (scope === 'unverified' && (stop.status === 'cancelled' || !(((!stop.date || stop.date <= asOf) && !occurredIds.has(stop.id))
      || stop.evidence?.scheduleConfidence === 'low' || stop.evidence?.venueConfidence === 'low'))) return false
    return `${stop.title} ${stop.venue} ${stop.stage ?? ''} ${stop.eventDay ? `Day ${stop.eventDay}` : ''} ${cityNames.get(stop.cityId) ?? stop.cityId} ${stop.date ?? stop.year ?? ''} ${TOUR_SERIES_LABELS[stop.series]}`.toLowerCase().includes(search)
  }).sort((a, b) => scope === 'upcoming' ? -compareTourStopsByDate(a, b) : compareTourStopsByDate(a, b))
}

interface PerformanceScheduleProps {
  stops: TourStop[]
  cities: CityPoint[]
  asOf: string
  loading: boolean
  refreshing: boolean
  error: string | null
  updatedAt?: string
  onRefresh: () => void
  selectedStopId: string | null
  onSelectStop: (id: string | null) => void
  hasInlineCommunityButton?: boolean
  communityHrefForStop?: (eventId: string) => string
  /** Map rail: keep the list on screen and do not open the source detail. */
  listOnly?: boolean
}

export default function PerformanceSchedule({
  stops,
  cities,
  asOf,
  loading,
  refreshing,
  error,
  updatedAt,
  onRefresh,
  selectedStopId,
  onSelectStop,
  hasInlineCommunityButton = false,
  communityHrefForStop,
  listOnly = false,
}: PerformanceScheduleProps) {
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<ScheduleScope>('all')
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())
  const cityNames = new Map(cities.map(city => [city.id, city.name]))
  const selectedStop = stops.find(stop => stop.id === selectedStopId)
  const occurredIds = new Set(getOccurredStops(stops, asOf).map(stop => stop.id))
  const confidenceLabels = { high: '高', medium: '中', low: '低，待核实' }
  function statusLabel(stop: TourStop) {
    if (stop.status === 'cancelled') return '已取消'
    if (!stop.date || stop.evidence?.scheduleConfidence === 'low') return stop.evidence?.occurrence === 'confirmed' ? '已确认发生，具体日期待核实' : '日程日期待核实'
    if (stop.date > asOf) return '已公布日程，尚未发生'
    if (!occurredIds.has(stop.id)) return '日程有来源，实际发生待核实'
    return stop.evidence ? '已确认发生' : '有来源历史记录'
  }
  const searchRef = useRef<HTMLInputElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const previousDetail = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (listOnly) return
    if (selectedStop?.id) backRef.current?.focus({ preventScroll: true })
    else if (previousDetail.current) searchRef.current?.focus({ preventScroll: true })
    previousDetail.current = selectedStop?.id
  }, [selectedStop?.id, listOnly])
  const filtered = filterScheduleStops(stops, cityNames, asOf, listOnly ? 'all' : scope, deferredQuery)

  if (selectedStop && !listOnly) return <article className="performance-detail" data-event-id={selectedStop.id} aria-label="公演详情">
    <button ref={backRef} type="button" className="schedule-back" onClick={() => onSelectStop(null)}><ArrowLeft size={17} />返回公演列表</button>
    {error && <p className="schedule-error" role="alert">更新失败，保留上一份已验证日程。返回列表可刷新重试。</p>}
    <div className="detail-date"><CalendarDays size={18} />{selectedStop.date && selectedStop.evidence?.scheduleConfidence !== 'low' ? <time dateTime={selectedStop.date}>{formatTourDateLabel(selectedStop)}</time> : <span>{selectedStop.year ?? selectedStop.date?.slice(0, 4)} · 日期待核实</span>}<span>{cityNames.get(selectedStop.cityId) ?? selectedStop.cityId}</span></div>
    <h3>{selectedStop.title}</h3>
    <p className="detail-venue">{selectedStop.venue}</p>
    <dl className="detail-facts"><dt>演出状态</dt><dd>{statusLabel(selectedStop)}</dd>{selectedStop.eventDay && <><dt>活动日</dt><dd>Day {selectedStop.eventDay}</dd></>}{selectedStop.stage && <><dt>演出舞台</dt><dd>{selectedStop.stage}</dd></>}<dt>地图定位</dt><dd>{selectedStop.locationPrecision === 'venue' ? '场馆级定位，坐标精度不替代来源核验' : '城市中心锚点，非场馆精确坐标'}</dd><dt>资料来源</dt><dd>{selectedStop.sourceTitle}{selectedStop.additionalSources?.map(source => <span key={source.url}>{source.title}</span>)}</dd></dl>
    {selectedStop.evidence && <section className="evidence-review" aria-label="来源核验"><h4>来源核验</h4><dl className="detail-facts"><dt>日程可信度</dt><dd>{confidenceLabels[selectedStop.evidence.scheduleConfidence]}</dd><dt>场馆可信度</dt><dd>{confidenceLabels[selectedStop.evidence.venueConfidence]}</dd><dt>发生核验</dt><dd>{selectedStop.evidence.occurrence === 'confirmed' ? '已确认发生' : '尚无逐场发生证明，不纳入地图取景'}</dd></dl><p>{selectedStop.evidence.note}</p></section>}
    <UgcAuthGate key={selectedStop.id} eventId={selectedStop.id} inlineCommunityAction={hasInlineCommunityButton} communityHref={communityHrefForStop?.(selectedStop.id)} />
  </article>

  return <div className="performance-schedule">
    <label className="search-field"><Search size={18} />{listOnly && <span className="schedule-search-name">搜索</span>}<input ref={searchRef} value={query} onChange={event => setQuery(event.target.value)} placeholder={listOnly ? '城市、场馆或场次' : '搜索城市、年份、巡演或场馆'} aria-label={listOnly ? undefined : '搜索公演日程'} /></label>
    {!listOnly && <div className="schedule-scopes lwc-connected" role="group" aria-label="公演时间范围">
      {([['all', '全部'], ['upcoming', '即将演出'], ['past', '历史记录'], ['unverified', '待核实']] as const).map(([id, label]) => <button key={id} type="button" className="lwc-segment" aria-pressed={scope === id} onClick={() => setScope(id)}>{label}</button>)}
    </div>}
    {(!listOnly || loading || error) && <div className="schedule-sync">
      {loading ? <span role="status">正在读取日程</span> : !listOnly && <span role="status">{filtered.length} / {stops.length} 场有来源日程</span>}
      {(!listOnly || error) && <button type="button" className="icon-button" disabled={loading || refreshing} onClick={onRefresh} aria-label="刷新公演日程"><RefreshCw size={16} className={refreshing ? 'is-spinning' : ''} /></button>}
    </div>}
    {error && <p className="schedule-error" role="alert">{stops.length ? '更新失败，保留上一份已验证日程。' : '暂时无法读取日程。'}可点击刷新重试。</p>}
    {!loading && !error && selectedStopId && !selectedStop && <p className="schedule-error" role="status">该场次已撤下或不在当前日程中，不再提供公演详情。</p>}
    <div className="schedule-list" aria-label="有来源的公演列表">
      {filtered.map(stop => {
        const when = stop.date && stop.evidence?.scheduleConfidence !== 'low'
          ? <time dateTime={stop.date}>{formatTourDateLabel(stop)}</time>
          : <span>{stop.year ?? stop.date?.slice(0, 4)} · 日期待核实</span>
        const city = cityNames.get(stop.cityId) ?? stop.cityId
        if (listOnly) return <button type="button" key={stop.id} data-event-id={stop.id} className={`schedule-record${stop.status === 'cancelled' ? ' is-cancelled' : ''}`} aria-pressed={stop.id === selectedStopId} onClick={() => onSelectStop(stop.id)}>
          <span className="schedule-record-when">{when}<span>{city}</span></span>
          <span className="schedule-record-what"><strong>{stop.title}</strong><span className="schedule-venue">{stop.venue}</span></span>
        </button>
        return <button type="button" key={stop.id} data-event-id={stop.id} className={`schedule-record${stop.status === 'cancelled' ? ' is-cancelled' : ''}`} onClick={() => onSelectStop(stop.id)}>
          <span className="schedule-record-meta">{when}<span>{city}</span><small>{stop.status === 'cancelled' ? '已取消' : !stop.date || stop.evidence?.scheduleConfidence === 'low' ? '日期待核实' : stop.date > asOf ? '已官宣' : !occurredIds.has(stop.id) ? '待确认发生' : '历史记录'}</small></span>
          <strong>{stop.title}</strong><span className="schedule-venue">{stop.venue}<ArrowRight size={14} aria-hidden="true" /></span>
          {(stop.eventDay || stop.stage) && <span className="schedule-performance">{[stop.eventDay ? `Day ${stop.eventDay}` : null, stop.stage].filter(Boolean).join(' · ')}</span>}
          {stop.evidence?.venueConfidence === 'low' && <span className="schedule-caution">场馆待核实</span>}
        </button>
      })}
      {!loading && !error && !filtered.length && <div className="empty-search" role="status"><CalendarDays size={26} aria-hidden="true" /><p>{!listOnly && scope === 'upcoming' && !deferredQuery ? '暂无未来日程。' : '没有匹配的公演。'}</p></div>}
    </div>
    {!listOnly && updatedAt && <p className="panel-footnote">更新于 <time dateTime={updatedAt}>{updatedAt.slice(0, 10)}</time></p>}
  </div>
}
