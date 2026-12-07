export type RecordingStatus =
  | 'uploaded'
  | 'transcribing'
  | 'transcribed'
  | 'summarizing'
  | 'completed'
  | 'failed'
  | 'recording'

export interface Recording {
  id: number
  title: string
  course: string
  status: RecordingStatus
  transcript_text: string | null
  summary_text: string | null
  error_message: string | null
  record_type: 'class' | 'homework'
  is_live: boolean
  is_paused: boolean
  is_connected: boolean
  auto_summary: boolean
  language: string
  share_expires_at: string | null
  created_at: string
  updated_at: string
}

export interface RecordingListItem {
  id: number
  title: string
  course: string
  status: RecordingStatus
  record_type: 'class' | 'homework'
  is_live: boolean
  is_paused: boolean
  is_connected: boolean
  has_summary: boolean
  created_at: string
  updated_at: string
}

export interface CourseSummary {
  course: string
  recording_count: number
  homework_open: number
  last_recorded_at: string | null
}

export interface SharedRecording {
  title: string
  language: string
  transcript_text: string | null
  summary_text: string | null
  segments: { seq: number; text: string }[]
  expires_at: string
}

export interface QaRecord {
  id: number
  question: string
  answer: string
  created_at: string
}

export interface LlmProviderPreset {
  key: string
  label: string
  base_url: string
  models: string[]
}

export interface LlmSettings {
  using_server_default: boolean
  provider: string
  base_url: string
  model: string
  api_key_set: boolean
  api_key_hint: string | null
  server_default_base_url: string
  server_default_model: string
  server_default_api_key_set: boolean
  presets: LlmProviderPreset[]
}

export interface LlmSettingsInput {
  use_server_default: boolean
  provider: string
  base_url: string
  model: string
  api_key?: string | null
}

export interface LlmTestResult {
  ok: boolean
  message: string
}

export interface SegmentSummary {
  id: number
  seq: number
  text: string
  created_at: string
}

export interface Preset {
  key: string
  label: string
}

export interface HomeworkExtraction {
  job_id: string
  status: 'pending' | 'processing' | 'completed' | 'failed'
  recording_names: string[]
  homework: string | null
  error: string | null
  result_recording_id: number | null
}

export interface HomeworkTask {
  id: number
  content: string
  deadline: string | null
  details: string | null
  quote: string | null
  completed: boolean
  sort_order: number
  sources: { id: number; title: string }[]
}

// 录制语言：zh/en/ja/ko/yue。中文与粤语由服务器端 SenseVoice 模型识别，
// 其余语言由 Whisper 识别；安卓端本地离线识别仅支持中英双语。
export const LANGUAGES: { key: string; label: string }[] = [
  { key: 'zh', label: '中文' },
  { key: 'en', label: 'English' },
  { key: 'ja', label: '日本語' },
  { key: 'ko', label: '한국어' },
  { key: 'yue', label: '粤语' },
]

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(path, init)
  if (!resp.ok) {
    // FastAPI 错误响应为 {"detail": "..."}，尽量提取可读信息
    let message = `请求失败：${resp.status}`
    try {
      const data = await resp.json()
      if (typeof data?.detail === 'string') message = data.detail
    } catch {
      /* 保留默认错误信息 */
    }
    throw new Error(message)
  }
  return resp.json() as Promise<T>
}

export const api = {
  listRecordings: (course?: string) =>
    request<RecordingListItem[]>(
      `/api/recordings/compact${course !== undefined ? `?course=${encodeURIComponent(course)}` : ''}`,
    ),
  listCourses: () => request<CourseSummary[]>('/api/recordings/courses'),
  getRecording: (id: number) => request<Recording>(`/api/recordings/${id}`),
  deleteRecording: (id: number) =>
    request<{ ok: boolean }>(`/api/recordings/${id}`, { method: 'DELETE' }),
  // title / course 二选一或同时更新（course 为空串表示移出课程分组）
  updateRecording: (id: number, payload: { title?: string; course?: string }) =>
    request<Recording>(`/api/recordings/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  createShareLink: (id: number, hours: number) =>
    request<{ token: string; expires_at: string }>(`/api/recordings/${id}/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hours }),
    }),
  revokeShareLink: (id: number) =>
    request<Recording>(`/api/recordings/${id}/share`, { method: 'DELETE' }),
  // 免登录的公开接口，token 即凭据
  getSharedRecording: (token: string) => request<SharedRecording>(`/api/share/${token}`),
  // 应用内更新检查（免登录）
  checkAppUpdate: (currentVersionCode: number) =>
    request<{
      has_update: boolean
      version_name: string
      version_code: number
      apk_url: string | null
      changelog: string
      force: boolean
    }>(`/api/app/check-update?current_version_code=${currentVersionCode}`),
  retryRecording: (id: number) =>
    request<Recording>(`/api/recordings/${id}/retry`, { method: 'POST' }),
  askQuestion: (id: number, question: string) =>
    request<QaRecord>(`/api/recordings/${id}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question }),
    }),
  listQa: (id: number) => request<QaRecord[]>(`/api/recordings/${id}/qa`),
  listPresets: () => request<Preset[]>('/api/recordings/presets'),
  getLlmSettings: () => request<LlmSettings>('/api/settings/llm'),
  updateLlmSettings: (payload: LlmSettingsInput) =>
    request<LlmSettings>('/api/settings/llm', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  resetLlmSettings: () => request<LlmSettings>('/api/settings/llm', { method: 'DELETE' }),
  testLlmSettings: (payload: LlmSettingsInput) =>
    request<LlmTestResult>('/api/settings/llm/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  // 为已有转写的记录手动生成（或重新生成）总结
  summarizeRecording: (id: number) =>
    request<Recording>(`/api/recordings/${id}/summarize`, { method: 'POST' }),
  uploadRecording: (file: Blob, title: string, filename: string, preset: string, language: string, autoSummary: boolean, course?: string) => {
    const form = new FormData()
    form.append('file', file, filename)
    form.append('title', title)
    form.append('preset', preset)
    form.append('language', language)
    form.append('auto_summary', String(autoSummary))
    form.append('course', course ?? '')
    return request<Recording>('/api/recordings', { method: 'POST', body: form })
  },
  listSegments: (id: number) => request<SegmentSummary[]>(`/api/recordings/${id}/segments`),
  // 结束一条暂停中的实时录制并生成总结
  finishRecording: (id: number) =>
    request<Recording>(`/api/recordings/${id}/finish`, { method: 'POST' }),
  // 把 source_ids 合并进 mainId（按时间拼接转写后重新总结，来源记录被删除）
  mergeRecordings: (mainId: number, sourceIds: number[]) =>
    request<Recording>(`/api/recordings/${mainId}/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_ids: sourceIds }),
    }),
  // recordingIds 与 course 二选一：course 由后端自动选取该课程全部可提取记录
  extractHomework: (recordingIds: number[], course?: string) =>
    request<HomeworkExtraction>('/api/recordings/homework', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recording_ids: recordingIds, course: course ?? null }),
    }),
  getHomeworkJob: (jobId: string) => request<HomeworkExtraction>(`/api/recordings/homework/${jobId}`),
  listHomeworkTasks: (recordingId: number) =>
    request<HomeworkTask[]>(`/api/recordings/${recordingId}/homework-tasks`),
  updateHomeworkTask: (recordingId: number, taskId: number, completed: boolean) =>
    request<HomeworkTask>(`/api/recordings/${recordingId}/homework-tasks/${taskId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ completed }),
    }),
  // 手动提取（或重新提取）单节课的作业重点，返回最新任务列表
  extractRecordingHomework: (recordingId: number) =>
    request<HomeworkTask[]>(`/api/recordings/${recordingId}/homework-tasks/extract`, {
      method: 'POST',
    }),
  createLiveRecording: (title: string, language: string, autoSummary: boolean, course?: string) => {
    const form = new FormData()
    form.append('title', title)
    form.append('language', language)
    form.append('auto_summary', String(autoSummary))
    form.append('course', course ?? '')
    return request<Recording>('/api/recordings/live', { method: 'POST', body: form })
  },
  liveStreamUrl: (id: number, preset: string) => {
    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws'
    return `${protocol}://${window.location.host}/api/recordings/ws/${id}/stream?preset=${encodeURIComponent(preset)}&transcript_protocol=patch`
  },
}
