import type { ReportTarget, SubmitReportCommand } from '@lwcc/contracts/reports-v2'
import { CommunitySessionError } from '../../lib/community-session-v2'
import type { CommunityOperationOptions, CommunityReportCapabilities, CommunityReportPort, CommunityReportWriteOptions, CommunitySessionPort } from '../../lib/community-session-v2'
import { CommunityError } from './client'

export type ReportLocalCode = 'reports_unavailable' | 'duplicate_open'

export class ReportLocalError extends Error {
  readonly code: ReportLocalCode
  readonly reportId?: string
  readonly caseState?: string
  constructor(code: ReportLocalCode, message: string, reportId?: string, caseState?: string) {
    super(message); this.name = 'ReportLocalError'; this.code = code
    if (reportId) this.reportId = reportId
    if (caseState) this.caseState = caseState
  }
}

const reportErrorMessages: Record<string, string> = {
  validation_failed: '举报参数有误，请检查理由和说明后重试。',
  unauthenticated: '请先登录后再提交举报。',
  identity_changed: '当前账号已切换，请重新打开举报表单。',
  forbidden: '当前账号没有提交举报的权限。',
  conflict: '举报政策版本已更新，请刷新后重试。',
  quota_exceeded: '举报次数已达上限，请稍后再试。',
  service_unavailable: '举报服务暂未就绪，请稍后重试。',
  not_found: '举报目标已不可见，无法提交。',
  invalid_response: '举报服务响应格式有误，结果仍待确认，请使用原操作标识重试。',
  contract_mismatch: '举报服务等待升级，请稍后重试。',
  duplicate_open: '该目标已有未结束的举报案件。',
}

export function mapReportError(error: unknown): CommunityError | ReportLocalError {
  if (error instanceof CommunitySessionError) {
    if (error.code === 'duplicate_open' && error.duplicateOpen) {
      return new ReportLocalError('duplicate_open', reportErrorMessages.duplicate_open, error.duplicateOpen.reportId, error.duplicateOpen.state)
    }
    const message = reportErrorMessages[error.code] ?? reportErrorMessages.service_unavailable
    return new CommunityError(message, error.code, error.requestId, undefined, error.retryAfterSeconds)
  }
  if (error instanceof CommunityError) return error
  return new CommunityError(reportErrorMessages.service_unavailable, 'service_unavailable')
}

export function reportsPort(port: CommunitySessionPort): CommunityReportPort {
  if (!port.reports) throw new ReportLocalError('reports_unavailable', '举报私有服务尚未就绪，请稍后重试。')
  return port.reports
}

export interface ReportSubmitOptions extends CommunityReportWriteOptions {}

export async function discoverReportCapabilities(
  port: CommunitySessionPort, context: CommunityOperationOptions,
): Promise<CommunityReportCapabilities> {
  return reportsPort(port).capabilities(context)
}

export async function submitReport(
  port: CommunitySessionPort, target: ReportTarget, command: SubmitReportCommand, options: ReportSubmitOptions,
) {
  return reportsPort(port).submit(target, command, options)
}
