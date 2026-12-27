export const FEEDBACK_ISSUES_PAGE = 'https://gitee.com/deng_xiaohui/paperead_issue/issues'
const OFFICIAL_FEEDBACK = 'https://paperead.cn/api/paperead/feedback'
export interface OfficialFeedbackStatus {
  available: boolean
  issue_page: string
  max_images: number
  max_image_bytes: number
  max_total_image_bytes: number
}

export interface FeedbackStatus {
  configured: boolean
  source: 'user' | 'none'
  owner: string
  repo: string
  issue_page: string
  max_images: number
  max_image_bytes: number
}

export interface FeedbackImagePayload {
  name?: string
  type: string
  data: string
}

export interface FeedbackPayload {
  title: string
  body: string
  images: FeedbackImagePayload[]
}

export interface QueuedFeedbackResult {
  accepted: true
  feedback_id: string
  images: number
}

export interface FeedbackResult {
  issue_url: string
  number: string
  images: number
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const detail = (data as { detail?: unknown }).detail
    throw new Error(typeof detail === 'string' && detail ? detail : `HTTP ${res.status}`)
  }
  return data as T
}

export function getFeedbackStatus(): Promise<FeedbackStatus> {
  return json<FeedbackStatus>('/api/feedback/status')
}

export function submitFeedback(payload: FeedbackPayload): Promise<FeedbackResult> {
  return json<FeedbackResult>('/api/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export function saveFeedbackToken(token: string): Promise<FeedbackStatus> {
  return json<FeedbackStatus>('/api/feedback/token', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  })
}

export function clearFeedbackToken(): Promise<FeedbackStatus> {
  return json<FeedbackStatus>('/api/feedback/token', { method: 'DELETE' })
}
// This public HTTPS endpoint accepts feedback only. It never receives any account credential.
export function getOfficialFeedbackStatus(): Promise<OfficialFeedbackStatus> {
  return json<OfficialFeedbackStatus>(`${OFFICIAL_FEEDBACK}/status`, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000),
  })
}

export function submitOfficialFeedback(payload: FeedbackPayload, requestId: string): Promise<QueuedFeedbackResult | FeedbackResult> {
  return json<QueuedFeedbackResult | FeedbackResult>(`${OFFICIAL_FEEDBACK}/submit`, {
    method: 'POST', credentials: 'omit', redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: payload.title, body: payload.body, images: payload.images, request_id: requestId }),
    signal: AbortSignal.timeout(30000),
  })
}
