import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api, type HomeworkTask, type QaRecord, type Recording, type SegmentSummary } from '../api'

interface Props {
  recording: Recording | null
  onRetried?: () => void
  onChanged?: () => void
  onSelectRecording?: (id: number) => void
}

type Tab = 'summary' | 'transcript' | 'segments' | 'ask'

function splitTranscript(text: string) {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n|\n/)
    .flatMap((line) => line.split(/(?<=[。！？!?；;])\s*/u))
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
}

// 作业原文定位匹配前做归一化：忽略空白与中英文标点差异，兼容识别误差
function normalizeForMatch(text: string) {
  return text
    .toLowerCase()
    .replace(/[\s，。！？!?；;：:、“”‘’"'"‘’,.。()（）\-—…·《》<>]/g, '')
}

export default function RecordingDetail({ recording, onRetried, onChanged, onSelectRecording }: Props) {
  const [tab, setTab] = useState<Tab>('summary')
  const [retrying, setRetrying] = useState(false)
  const [retryError, setRetryError] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [question, setQuestion] = useState('')
  const [asking, setAsking] = useState(false)
  const [askError, setAskError] = useState<string | null>(null)
  const [qaHistory, setQaHistory] = useState<QaRecord[]>([])
  const [qaLoading, setQaLoading] = useState(false)
  const [segments, setSegments] = useState<SegmentSummary[]>([])
  // 重命名
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [titleBusy, setTitleBusy] = useState(false)
  const [titleError, setTitleError] = useState<string | null>(null)
  // 课程分组（REQ-016）
  const [editingCourse, setEditingCourse] = useState(false)
  const [courseDraft, setCourseDraft] = useState('')
  const [courseBusy, setCourseBusy] = useState(false)
  const [courseError, setCourseError] = useState<string | null>(null)
  // 分享链接
  const [showShare, setShowShare] = useState(false)
  const [shareHours, setShareHours] = useState(24)
  const [shareLink, setShareLink] = useState<string | null>(null)
  const [shareExpires, setShareExpires] = useState<Date | null>(null)
  const [shareBusy, setShareBusy] = useState(false)
  const [shareError, setShareError] = useState<string | null>(null)
  // 手动生成总结
  const [summarizing, setSummarizing] = useState(false)
  const [summarizeError, setSummarizeError] = useState<string | null>(null)
  const [finishing, setFinishing] = useState(false)
  const [finishError, setFinishError] = useState<string | null>(null)
  const [homeworkTasks, setHomeworkTasks] = useState<HomeworkTask[]>([])
  const [homeworkTaskError, setHomeworkTaskError] = useState<string | null>(null)
  const [updatingHomeworkTaskIds, setUpdatingHomeworkTaskIds] = useState<number[]>([])
  const [extractingHomework, setExtractingHomework] = useState(false)
  const transcriptRef = useRef<HTMLDivElement | null>(null)
  const tasksRecordingId = recording?.summary_text ? recording.id : null

  useEffect(() => {
    if (recording?.summary_text) {
      setTab('summary')
    } else if (recording?.is_live) {
      setTab('segments')
    } else if (recording?.transcript_text) {
      setTab('transcript')
    }
    setQuestion('')
    setAskError(null)
    setQaHistory([])
    setSegments([])
    setRetryError(null)
    setFinishError(null)
    setCopied(null)
    setEditingTitle(false)
    setTitleError(null)
    setShowShare(false)
    setShareLink(null)
    setShareExpires(null)
    setShareError(null)
    setHomeworkTasks([])
    setHomeworkTaskError(null)
    setUpdatingHomeworkTaskIds([])
  }, [recording?.id])

  useEffect(() => {
    if (tasksRecordingId === null) return
    let cancelled = false
    let timer: number | undefined
    let polls = 0
    const isHomeworkType = recording?.record_type === 'homework'
    const load = () => {
      api
        .listHomeworkTasks(tasksRecordingId)
        .then((tasks) => {
          if (cancelled) return
          setHomeworkTasks(tasks)
          // 单节课总结完成后由后端自动提取作业重点，列表为空时短暂轮询等待结果
          if (
            tasks.length === 0 &&
            !isHomeworkType &&
            recording?.status === 'completed' &&
            polls < 12
          ) {
            polls += 1
            timer = window.setTimeout(load, 5000)
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setHomeworkTaskError(err instanceof Error ? err.message : '加载待办列表失败')
          }
        })
    }
    load()
    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
    }
  }, [tasksRecordingId, recording?.status, recording?.record_type])

  // 仅随分享过期时间变化：恢复"分享中"状态（撤销按钮）或反映撤销结果，
  // 不重置面板开合与链接文本（否则刚生成的链接会被刷新冲掉）
  useEffect(() => {
    const expiresAt = recording?.share_expires_at ? new Date(recording.share_expires_at) : null
    setShareExpires(expiresAt && expiresAt > new Date() ? expiresAt : null)
  }, [recording?.share_expires_at])

  useEffect(() => {
    if (!recording || !recording.transcript_text) return
    setQaLoading(true)
    api
      .listQa(recording.id)
      .then((items) => setQaHistory([...items].reverse()))
      .catch(() => {
        /* 忽略加载历史失败，不影响继续提问 */
      })
      .finally(() => setQaLoading(false))
  }, [recording?.id])

  useEffect(() => {
    if (!recording || !recording.is_live) return
    let cancelled = false
    const load = () => {
      api
        .listSegments(recording.id)
        .then((items) => {
          if (!cancelled) setSegments(items)
        })
        .catch(() => {
          /* 忽略加载分段小结失败 */
        })
    }
    load()
    const timer =
      recording.status === 'recording' ? window.setInterval(load, 5000) : undefined
    return () => {
      cancelled = true
      if (timer) window.clearInterval(timer)
    }
  }, [recording?.id, recording?.status])

  if (!recording) {
    return <div className="card">选择左侧的一条课堂记录查看详情</div>
  }

  const hasSummary = Boolean(recording.summary_text)
  const hasTranscript = Boolean(recording.transcript_text)
  const hasSegments = segments.length > 0
  const isHomework = recording.record_type === 'homework'

  // 转写原文高亮：任务携带的转写原文片段（quote）归一化后与段落互相包含即命中
  const normalizedQuotes = homeworkTasks
    .map((task) => task.quote)
    .filter((quote): quote is string => Boolean(quote && quote.trim()))
    .map(normalizeForMatch)
    .filter((quote) => quote.length >= 6)
  const isHomeworkParagraph = (paragraph: string) => {
    const normalized = normalizeForMatch(paragraph)
    if (normalized.length < 6 || normalizedQuotes.length === 0) return false
    return normalizedQuotes.some((quote) => normalized.includes(quote) || quote.includes(normalized))
  }

  const jumpToTranscriptHighlight = () => {
    setTab('transcript')
    // 等待 tab 切换渲染完成后再滚动到高亮段落
    window.setTimeout(() => {
      document
        .querySelector('.transcript-hw-highlight')
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 150)
  }

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(key)
      window.setTimeout(() => setCopied((prev) => (prev === key ? null : prev)), 2000)
    } catch {
      setCopied(null)
    }
  }

  const exportMarkdown = () => {
    const parts = [`# ${recording.title}`, '']
    if (recording.summary_text) {
      parts.push(isHomework ? '## ✅ 待办与作业' : '## ✨ 课堂总结', '', recording.summary_text, '')
    }
    if (segments.length > 0) {
      parts.push('## 🧩 分段小结', '')
      segments.forEach((seg) => {
        parts.push(seg.text, '')
      })
    }
    if (recording.transcript_text) {
      parts.push('## 📄 转写原文', '', recording.transcript_text, '')
    }
    const blob = new Blob([parts.join('\n')], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${recording.title}.md`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleRetry = async () => {
    setRetrying(true)
    setRetryError(null)
    try {
      await api.retryRecording(recording.id)
      onRetried?.()
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : '重试失败')
    } finally {
      setRetrying(false)
    }
  }

  const handleFinish = async () => {
    setFinishing(true)
    setFinishError(null)
    try {
      await api.finishRecording(recording.id)
      onChanged?.()
    } catch (err) {
      setFinishError(err instanceof Error ? err.message : '结束录制失败')
    } finally {
      setFinishing(false)
    }
  }

  const handleAsk = async () => {
    const q = question.trim()
    if (!q || asking) return
    setAsking(true)
    setAskError(null)
    try {
      const qa = await api.askQuestion(recording.id, q)
      setQaHistory((prev) => [qa, ...prev])
      setQuestion('')
    } catch (err) {
      setAskError(err instanceof Error ? err.message : '提问失败')
    } finally {
      setAsking(false)
    }
  }

  const startEditTitle = () => {
    setTitleDraft(recording.title)
    setEditingTitle(true)
    setTitleError(null)
  }

  const handleRename = async () => {
    const title = titleDraft.trim()
    if (!title || titleBusy) return
    setTitleBusy(true)
    setTitleError(null)
    try {
      await api.updateRecording(recording.id, { title })
      setEditingTitle(false)
      onChanged?.()
    } catch (err) {
      setTitleError(err instanceof Error ? err.message : '重命名失败')
    } finally {
      setTitleBusy(false)
    }
  }

  const startEditCourse = () => {
    setCourseDraft(recording.course)
    setEditingCourse(true)
    setCourseError(null)
  }

  const handleUpdateCourse = async () => {
    if (courseBusy) return
    setCourseBusy(true)
    setCourseError(null)
    try {
      await api.updateRecording(recording.id, { course: courseDraft.trim().slice(0, 64) })
      setEditingCourse(false)
      onChanged?.()
    } catch (err) {
      setCourseError(err instanceof Error ? err.message : '修改课程失败')
    } finally {
      setCourseBusy(false)
    }
  }

  const handleCreateShare = async () => {
    if (shareBusy) return
    setShareBusy(true)
    setShareError(null)
    try {
      const res = await api.createShareLink(recording.id, shareHours)
      setShareLink(`${window.location.origin}/s/${res.token}`)
      setShareExpires(new Date(res.expires_at))
      onChanged?.()
    } catch (err) {
      setShareError(err instanceof Error ? err.message : '生成分享链接失败')
    } finally {
      setShareBusy(false)
    }
  }

  const handleRevokeShare = async () => {
    if (shareBusy) return
    setShareBusy(true)
    setShareError(null)
    try {
      await api.revokeShareLink(recording.id)
      setShareLink(null)
      setShareExpires(null)
      onChanged?.()
    } catch (err) {
      setShareError(err instanceof Error ? err.message : '撤销分享失败')
    } finally {
      setShareBusy(false)
    }
  }

  const handleSummarize = async () => {
    if (summarizing) return
    setSummarizing(true)
    setSummarizeError(null)
    try {
      await api.summarizeRecording(recording.id)
      onChanged?.()
    } catch (err) {
      setSummarizeError(err instanceof Error ? err.message : '生成总结失败')
    } finally {
      setSummarizing(false)
    }
  }

  const handleHomeworkTaskToggle = async (task: HomeworkTask) => {
    if (!recording || updatingHomeworkTaskIds.includes(task.id)) return
    const completed = !task.completed
    setUpdatingHomeworkTaskIds((ids) => [...ids, task.id])
    setHomeworkTaskError(null)
    setHomeworkTasks((tasks) =>
      tasks.map((item) => (item.id === task.id ? { ...item, completed } : item)),
    )
    try {
      const updated = await api.updateHomeworkTask(recording.id, task.id, completed)
      setHomeworkTasks((tasks) =>
        tasks.map((item) => (item.id === task.id ? updated : item)),
      )
    } catch (err) {
      setHomeworkTasks((tasks) =>
        tasks.map((item) => (item.id === task.id ? task : item)),
      )
      setHomeworkTaskError(err instanceof Error ? err.message : '更新待办状态失败')
    } finally {
      setUpdatingHomeworkTaskIds((ids) => ids.filter((id) => id !== task.id))
    }
  }

  const handleExtractHomework = async () => {
    if (!recording || extractingHomework) return
    setExtractingHomework(true)
    setHomeworkTaskError(null)
    try {
      const tasks = await api.extractRecordingHomework(recording.id)
      setHomeworkTasks(tasks)
    } catch (err) {
      setHomeworkTaskError(err instanceof Error ? err.message : '提取作业重点失败')
    } finally {
      setExtractingHomework(false)
    }
  }

  const scrollTranscriptToBottom = () => {
    const transcript = transcriptRef.current
    if (!transcript) return

    if (transcript.scrollHeight > transcript.clientHeight) {
      transcript.scrollTo({ top: transcript.scrollHeight, behavior: 'smooth' })
      return
    }

    // 移动端原文不设独立滚动区，应滚动页面而不是不可滚动的 text-block。
    transcript.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }

  return (
    // key 随录音 id 变化，切换记录时整卡重挂载以重放入场动画
    <div className="card detail-card" key={recording.id}>
      {editingTitle ? (
        <div className="rename-row">
          <input
            type="text"
            className="ask-input"
            value={titleDraft}
            autoFocus
            onChange={(e) => setTitleDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                handleRename()
              } else if (e.key === 'Escape') {
                setEditingTitle(false)
              }
            }}
            disabled={titleBusy}
          />
          <button className="btn small" onClick={handleRename} disabled={titleBusy || !titleDraft.trim()}>
            {titleBusy ? '保存中...' : '保存'}
          </button>
          <button className="btn small" onClick={() => setEditingTitle(false)} disabled={titleBusy}>
            取消
          </button>
        </div>
      ) : (
        <div className="title-row">
          <h2>{recording.title}</h2>
          {isHomework && <span className="record-tag">待办作业</span>}
          <button
            className="btn small icon-btn"
            title="重命名"
            onClick={startEditTitle}
            disabled={recording.status === 'recording'}
          >
            ✏️
          </button>
        </div>
      )}
      {titleError && <p className="error">{titleError}</p>}

      {recording.status !== 'recording' && !editingTitle && (
        <div className="course-row">
          {editingCourse ? (
            <>
              <input
                type="text"
                className="ask-input course-input"
                placeholder="课程名（留空表示未分组）"
                value={courseDraft}
                autoFocus
                maxLength={64}
                onChange={(e) => setCourseDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleUpdateCourse()
                  } else if (e.key === 'Escape') {
                    setEditingCourse(false)
                  }
                }}
                disabled={courseBusy}
              />
              <button className="btn small" onClick={handleUpdateCourse} disabled={courseBusy}>
                {courseBusy ? '保存中...' : '保存'}
              </button>
              <button className="btn small" onClick={() => setEditingCourse(false)} disabled={courseBusy}>
                取消
              </button>
            </>
          ) : (
            <>
              <span className={`record-tag course-tag ${recording.course ? '' : 'course-tag-empty'}`}>
                {recording.course || '未分组'}
              </span>
              <button className="btn small icon-btn" title="修改课程" onClick={startEditCourse}>
                ✏️
              </button>
            </>
          )}
          {courseError && <span className="error">{courseError}</span>}
        </div>
      )}

      {(hasSummary || hasTranscript) && (
        <div className="detail-actions">
          <button
            className="btn small"
            onClick={() =>
              copyText(
                'all',
                [recording.summary_text, recording.transcript_text]
                  .filter(Boolean)
                  .join('\n\n'),
              )
            }
          >
            {copied === 'all' ? '✓ 已复制' : '复制内容'}
          </button>
          <button className="btn small" onClick={exportMarkdown}>
            导出 Markdown
          </button>
          <button
            className="btn small"
            onClick={() => {
              setShowShare((v) => !v)
              setShareError(null)
            }}
          >
            {showShare ? '收起分享' : '🔗 分享'}
          </button>
        </div>
      )}

      {showShare && (
        <div className="share-panel">
          {shareExpires && (
            <p className="hint share-active-hint">
              链接分享中，有效期至{' '}
              {shareExpires.toLocaleString('zh-CN', { hour12: false })}
            </p>
          )}
          {shareLink && (
            <div className="share-link-row">
              <input type="text" className="ask-input" readOnly value={shareLink} onFocus={(e) => e.target.select()} />
              <button className="btn small" onClick={() => copyText('share', shareLink)}>
                {copied === 'share' ? '✓ 已复制' : '复制链接'}
              </button>
            </div>
          )}
          <div className="share-controls">
            <select
              className="ask-input share-hours"
              value={shareHours}
              onChange={(e) => setShareHours(Number(e.target.value))}
            >
              <option value={24}>24 小时</option>
              <option value={72}>3 天</option>
              <option value={168}>7 天</option>
            </select>
            <button className="btn small" onClick={handleCreateShare} disabled={shareBusy}>
              {shareBusy ? '处理中...' : shareExpires ? '重新生成链接' : '生成分享链接'}
            </button>
            {shareExpires && (
              <button className="btn small danger" onClick={handleRevokeShare} disabled={shareBusy}>
                撤销分享
              </button>
            )}
          </div>
          <p className="hint">访问链接的人无需登录即可查看本记录的总结与转写内容</p>
          {shareError && <p className="error">{shareError}</p>}
        </div>
      )}

      {recording.status === 'failed' && (
        <div className="error-box">
          <p className="error">处理失败：{recording.error_message}</p>
          {retryError && <p className="error">重试失败：{retryError}</p>}
          {hasTranscript && (
            <button className="btn small" onClick={handleRetry} disabled={retrying}>
              {retrying ? '重试中...' : '重试总结'}
            </button>
          )}
        </div>
      )}
      {recording.status === 'recording' && (
        <div className="recording-status">
          <span className="recording-dot" />
          <span className="hint">
            {recording.is_paused
              ? recording.is_connected ? '录制已暂停' : '录制已暂停，连接已断开；可前往实时录制继续，或在此结束录制'
              : !recording.is_connected
                ? '录制连接已断开，可结束录制以保存已有内容'
              : window.sessionStorage.getItem(`live-recording-${recording.id}`)
                ? '正在实时录制与转写...'
                : '正在由其他设备实时录制与转写...'}
          </span>
          {!recording.is_connected && (
            <button className="btn small danger" onClick={() => void handleFinish()} disabled={finishing}>
              {finishing ? '正在结束...' : '结束录制'}
            </button>
          )}
        </div>
      )}
      {finishError && <p className="error">{finishError}</p>}
      {(recording.status === 'uploaded' || recording.status === 'transcribing') && (
        <p className="hint">正在转写语音，请稍候...</p>
      )}
      {recording.status === 'summarizing' && <p className="hint">转写完成，正在生成总结...</p>}

      {(recording.status === 'transcribed' || recording.status === 'completed') &&
        hasTranscript &&
        !hasSummary && (
          <div className="summarize-row">
            <span className="hint">该记录还没有课堂总结</span>
            <button className="btn small primary" onClick={handleSummarize} disabled={summarizing}>
              {summarizing ? '生成中...' : '✨ 生成课堂总结'}
            </button>
          </div>
        )}
      {summarizeError && <p className="error">生成总结失败：{summarizeError}</p>}

      {(hasSummary || hasTranscript || hasSegments) && (
        <div className="detail-tabs">
          {hasSummary && (
            <button
              className={`detail-tab ${tab === 'summary' ? 'active' : ''}`}
              onClick={() => setTab('summary')}
            >
              {isHomework ? '✅ 待办与作业' : '✨ 课堂总结'}
            </button>
          )}
          {hasSegments && (
            <button
              className={`detail-tab ${tab === 'segments' ? 'active' : ''}`}
              onClick={() => setTab('segments')}
            >
              🧩 分段小结
            </button>
          )}
          {hasTranscript && (
            <button
              className={`detail-tab ${tab === 'transcript' ? 'active' : ''}`}
              onClick={() => setTab('transcript')}
            >
              📄 转写原文
            </button>
          )}
          {hasTranscript && (
            <button
              className={`detail-tab ${tab === 'ask' ? 'active' : ''}`}
              onClick={() => setTab('ask')}
            >
              💬 提问
            </button>
          )}
        </div>
      )}

      {tab === 'summary' && hasSummary && (
        <div className="tab-with-action">
          {homeworkTaskError && <p className="error">{homeworkTaskError}</p>}
          {isHomework && homeworkTasks.length > 0 ? (
            <div className="homework-task-list summary-body">
              {homeworkTasks.map((task) => (
                <div className={`homework-task-item ${task.completed ? 'completed' : ''}`} key={task.id}>
                  <label className="homework-task-check">
                    <input
                      type="checkbox"
                      checked={task.completed}
                      disabled={updatingHomeworkTaskIds.includes(task.id)}
                      onChange={() => handleHomeworkTaskToggle(task)}
                    />
                    <span>{task.content}</span>
                  </label>
                  <div className="homework-task-meta">
                    <span>截止：{task.deadline || '未注明'}</span>
                    {task.details && <span>要求：{task.details}</span>}
                  </div>
                  <div className="homework-task-sources">
                    <span>来源：</span>
                    {task.sources.length > 0 ? (
                      task.sources.map((source) => (
                        <button
                          type="button"
                          className="homework-source-link"
                          key={source.id}
                          onClick={() => onSelectRecording?.(source.id)}
                        >
                          {source.title}
                        </button>
                      ))
                    ) : (
                      <span className="hint">原课程记录已删除或来源未注明</span>
                    )}
                  </div>
                </div>
              ))}
              <details className="homework-original">
                <summary>查看完整整理内容</summary>
                <div className="markdown-body">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{recording.summary_text}</ReactMarkdown>
                </div>
              </details>
            </div>
          ) : (
            <div className="markdown-body summary-body">
              {!isHomework && homeworkTasks.length > 0 && (
                <div className="homework-highlight-card">
                  <div className="homework-highlight-head">
                    <span className="homework-highlight-title">📌 作业重点</span>
                    <button
                      className="btn small"
                      onClick={handleExtractHomework}
                      disabled={extractingHomework}
                    >
                      {extractingHomework ? '提取中...' : '🔄 重新提取'}
                    </button>
                  </div>
                  {homeworkTasks.map((task) => (
                    <div
                      className={`homework-highlight-item ${task.completed ? 'completed' : ''}`}
                      key={task.id}
                    >
                      <label className="homework-task-check">
                        <input
                          type="checkbox"
                          checked={task.completed}
                          disabled={updatingHomeworkTaskIds.includes(task.id)}
                          onChange={() => handleHomeworkTaskToggle(task)}
                        />
                        <span>{task.content}</span>
                      </label>
                      <div className="homework-task-meta">
                        <span className={task.deadline ? 'homework-deadline-badge' : ''}>
                          ⏰ 截止：{task.deadline || '未注明'}
                        </span>
                        {task.details && <span>要求：{task.details}</span>}
                        {task.quote && (
                          <button
                            type="button"
                            className="homework-source-link"
                            onClick={jumpToTranscriptHighlight}
                          >
                            🔎 定位原文
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {!isHomework && homeworkTasks.length === 0 && recording.status === 'completed' && (
                <div className="homework-extract-row">
                  <span className="hint">自动标注老师布置的作业、任务及提交时间</span>
                  <button
                    className="btn small"
                    onClick={handleExtractHomework}
                    disabled={extractingHomework}
                  >
                    {extractingHomework ? '提取中...' : '📌 提取作业重点'}
                  </button>
                </div>
              )}
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{recording.summary_text}</ReactMarkdown>
            </div>
          )}
          {isHomework && (
            <label className="weekly-summary-placeholder">
              <input type="checkbox" disabled />
              每周自动总结（即将支持）
            </label>
          )}
          <button className="btn small copy-btn" onClick={() => copyText('summary', recording.summary_text ?? '')}>
            {copied === 'summary' ? '✓ 已复制' : '复制'}
          </button>
        </div>
      )}

      {tab === 'segments' && hasSegments && (
        <div className="live-segments">
          {segments.map((seg) => (
            <div key={seg.id} className="live-segment-item">
              <div className="markdown-body">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{seg.text}</ReactMarkdown>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'transcript' && hasTranscript && (
        <div className="tab-with-action">
          <div className="transcript-floating-actions">
            <button className="btn small bottom-btn" onClick={scrollTranscriptToBottom}>
              ↓ 跳转到底部
            </button>
            <button
              className="btn small copy-btn"
              onClick={() => copyText('transcript', recording.transcript_text ?? '')}
            >
              {copied === 'transcript' ? '✓ 已复制' : '复制'}
            </button>
          </div>
          <div className="text-block" ref={transcriptRef}>
            {splitTranscript(recording.transcript_text ?? '').map((paragraph, index) => (
              <p
                key={`${index}-${paragraph.slice(0, 12)}`}
                className={isHomeworkParagraph(paragraph) ? 'transcript-hw-highlight' : undefined}
              >
                {paragraph}
              </p>
            ))}
          </div>
        </div>
      )}

      {tab === 'ask' && hasTranscript && (
        <div className="ask-panel">
          <div className="ask-history">
            {qaLoading && <p className="hint">加载历史提问...</p>}
            {!qaLoading && qaHistory.length === 0 && (
              <p className="hint">针对本节课的转写内容提出你的问题，例如"这节课讲了哪些知识点？"</p>
            )}
            {qaHistory.map((item) => (
              <div key={item.id} className="qa-item">
                <div className="qa-question">Q：{item.question}</div>
                <div className="markdown-body qa-answer">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{item.answer}</ReactMarkdown>
                </div>
              </div>
            ))}
          </div>
          {askError && <p className="error">{askError}</p>}
          <div className="ask-input-row">
            <input
              type="text"
              className="ask-input"
              placeholder="输入你的问题..."
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  handleAsk()
                }
              }}
              disabled={asking}
            />
            <button className="btn small" onClick={handleAsk} disabled={asking || !question.trim()}>
              {asking ? '提问中...' : '提问'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
