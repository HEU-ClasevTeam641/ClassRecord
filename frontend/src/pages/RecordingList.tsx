import { useEffect, useState } from 'react'
import { api, type CourseSummary, type HomeworkExtraction, type RecordingListItem, type RecordingStatus } from '../api'

const STATUS_LABEL: Record<RecordingStatus, string> = {
  uploaded: '已上传',
  transcribing: '转写中',
  transcribed: '已转写',
  summarizing: '总结中',
  completed: '已完成',
  failed: '处理失败',
  recording: '实时录制中',
}

interface Props {
  recordings: RecordingListItem[]
  selectedId: number | null
  onSelect: (id: number) => void
  onDelete: (id: number) => void
  onMerge: (ids: number[]) => void
  onHomeworkCreated: (id: number) => void
}

export default function RecordingList({ recordings, selectedId, onSelect, onDelete, onMerge, onHomeworkCreated }: Props) {
  const [keyword, setKeyword] = useState('')
  // 课程筛选：null 显示全部分组，'' 为未分组，其余为具体课程名
  const [activeCourse, setActiveCourse] = useState<string | null>(null)
  const [courseStats, setCourseStats] = useState<CourseSummary | null>(null)
  // 多选合并模式
  const [selectMode, setSelectMode] = useState(false)
  const [checked, setChecked] = useState<number[]>([])
  const [homeworkError, setHomeworkError] = useState<string | null>(null)
  const [extractingHomework, setExtractingHomework] = useState(false)
  const [extractingCourse, setExtractingCourse] = useState<string | null>(null)
  const [expandedHomeworkIds, setExpandedHomeworkIds] = useState<number[]>([])
  const [relatedRecordingIds, setRelatedRecordingIds] = useState<Record<number, number[]>>({})
  const [loadingRelatedIds, setLoadingRelatedIds] = useState<number[]>([])
  const [relatedErrors, setRelatedErrors] = useState<Record<number, string>>({})

  const kw = keyword.trim().toLowerCase()
  const keywordMatch = (r: RecordingListItem) =>
    !kw || r.title.toLowerCase().includes(kw) || r.course.toLowerCase().includes(kw)

  // 课程筛选条：全部 / 各课程 / 未分组（有记录时才显示）
  const courseNames = [...new Set(recordings.map((r) => r.course).filter((c) => c !== ''))].sort()
  const hasUngrouped = recordings.some((r) => r.course === '')
  const showCourseBar = courseNames.length > 0 || hasUngrouped

  // 选中课程时拉取聚合统计（记录数、未完成作业）
  useEffect(() => {
    if (activeCourse === null) {
      setCourseStats(null)
      return
    }
    let cancelled = false
    api
      .listCourses()
      .then((items) => {
        if (!cancelled) setCourseStats(items.find((item) => item.course === activeCourse) ?? null)
      })
      .catch(() => {
        if (!cancelled) setCourseStats(null)
      })
    return () => {
      cancelled = true
    }
  }, [activeCourse, recordings])

  const filtered = recordings.filter(keywordMatch)
  const courseOf = (r: RecordingListItem) => r.course
  // 「全部」视图的分组顺序：具名课程按名称排序，未分组排在最后
  const groupOrder = [...courseNames, ...(hasUngrouped ? [''] : [])].filter(
    (course) => activeCourse === null || course === activeCourse,
  )

  const recordingIds = recordings.filter((r) => r.status === 'recording').map((r) => r.id)
  const mergeable = checked.filter((id) => {
    const recording = recordings.find((item) => item.id === id)
    return recording?.record_type === 'class' && !recordingIds.includes(id)
  })
  const canMerge = mergeable.length >= 2
  const homeworkEligibleIds = new Set(
    recordings
      .filter((r) => r.record_type === 'class' && r.status !== 'recording' && r.has_summary)
      .map((r) => r.id),
  )
  const homeworkSelection = checked.filter((id) => homeworkEligibleIds.has(id))
  const canExtractHomework = homeworkSelection.length >= 2

  const toggleChecked = (id: number) => {
    setChecked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const exitSelectMode = () => {
    setSelectMode(false)
    setChecked([])
  }

  const toggleRelatedRecordings = async (homeworkId: number) => {
    if (expandedHomeworkIds.includes(homeworkId)) {
      setExpandedHomeworkIds((ids) => ids.filter((id) => id !== homeworkId))
      return
    }
    setExpandedHomeworkIds((ids) => [...ids, homeworkId])
    if (relatedRecordingIds[homeworkId] || loadingRelatedIds.includes(homeworkId)) return
    setLoadingRelatedIds((ids) => [...ids, homeworkId])
    setRelatedErrors((errors) => ({ ...errors, [homeworkId]: '' }))
    try {
      const tasks = await api.listHomeworkTasks(homeworkId)
      const sourceIds = Array.from(
        new Set(tasks.flatMap((task) => task.sources.map((source) => source.id))),
      )
      setRelatedRecordingIds((items) => ({ ...items, [homeworkId]: sourceIds }))
    } catch (err) {
      setRelatedErrors((errors) => ({
        ...errors,
        [homeworkId]: err instanceof Error ? err.message : '加载相关课程失败',
      }))
    } finally {
      setLoadingRelatedIds((ids) => ids.filter((id) => id !== homeworkId))
    }
  }

  const pollHomeworkJob = async (job: HomeworkExtraction) => {
    let result = job
    while (result.status === 'pending' || result.status === 'processing') {
      await new Promise((resolve) => window.setTimeout(resolve, 2000))
      result = await api.getHomeworkJob(job.job_id)
    }
    if (result.status === 'failed' || result.result_recording_id === null) {
      throw new Error(result.error || '整理待办与作业失败')
    }
    return result.result_recording_id
  }

  const handleExtractHomework = async () => {
    if (!canExtractHomework || extractingHomework) return
    setExtractingHomework(true)
    setHomeworkError(null)
    try {
      const jobId = await api.extractHomework(homeworkSelection)
      const resultId = await pollHomeworkJob(jobId)
      onHomeworkCreated(resultId)
      exitSelectMode()
    } catch (err) {
      setHomeworkError(err instanceof Error ? err.message : '整理待办与作业失败')
    } finally {
      setExtractingHomework(false)
    }
  }

  // 按课程一键整理：后端自动选取该课程下全部有转写的课堂记录
  const handleExtractCourseHomework = async (course: string) => {
    if (extractingCourse) return
    setExtractingCourse(course)
    setHomeworkError(null)
    try {
      const jobId = await api.extractHomework([], course)
      const resultId = await pollHomeworkJob(jobId)
      onHomeworkCreated(resultId)
    } catch (err) {
      setHomeworkError(err instanceof Error ? err.message : '按课程整理作业失败')
    } finally {
      setExtractingCourse(null)
    }
  }

  const courseEligibleCount = (course: string) =>
    recordings.filter(
      (r) => r.course === course && homeworkEligibleIds.has(r.id),
    ).length

  const renderRecording = (r: RecordingListItem) => {
    const homeworkEligible = homeworkEligibleIds.has(r.id)
    const selectable = r.record_type === 'class'
    const relatedIds = relatedRecordingIds[r.id] ?? []
    const relatedRecordings = relatedIds
      .map((id) => recordings.find((recording) => recording.id === id))
      .filter((recording): recording is RecordingListItem => Boolean(recording))
    const relatedExpanded = expandedHomeworkIds.includes(r.id)
    return (
      <li
        key={r.id}
        className={`list-item ${r.id === selectedId && !selectMode ? 'active' : ''} ${selectMode && checked.includes(r.id) ? 'checked' : ''}`}
        onClick={() => (selectMode ? selectable && toggleChecked(r.id) : onSelect(r.id))}
      >
        <div className="list-item-title">
          {selectMode && selectable && (
            <input
              type="checkbox"
              checked={checked.includes(r.id)}
              onChange={() => toggleChecked(r.id)}
              onClick={(e) => e.stopPropagation()}
              aria-label={`选择${r.title}`}
            />
          )}
          {r.title}
          {r.record_type === 'homework' && <span className="record-tag">待办作业</span>}
          {activeCourse === null && r.course !== '' && <span className="record-tag course-tag">{r.course}</span>}
          {selectMode && selectable && !homeworkEligible && (
            <span className="hint" title="该记录仍可用于合并，但还没有可供整理的课堂总结">
              暂无课堂总结
            </span>
          )}
        </div>
        <div className="list-item-meta">
          <span className={`status status-${r.status}`}>
            {r.status === 'recording' && r.is_paused ? '已暂停' : STATUS_LABEL[r.status]}
          </span>
          <span>{new Date(r.created_at).toLocaleString()}</span>
        </div>
        {r.record_type === 'homework' && !selectMode && (
          <div className="homework-related" onClick={(event) => event.stopPropagation()}>
            <button
              type="button"
              className="homework-related-toggle"
              aria-expanded={relatedExpanded}
              onClick={() => toggleRelatedRecordings(r.id)}
            >
              <span className={`homework-related-arrow ${relatedExpanded ? 'expanded' : ''}`}>▶</span>
              相关课程
              {relatedRecordingIds[r.id] && `（${relatedRecordings.length}）`}
            </button>
            {relatedExpanded && (
              <div className="homework-related-list">
                {loadingRelatedIds.includes(r.id) && <span className="hint">加载中...</span>}
                {relatedErrors[r.id] && <span className="error">{relatedErrors[r.id]}</span>}
                {!loadingRelatedIds.includes(r.id) && !relatedErrors[r.id] && relatedRecordings.length === 0 && (
                  <span className="hint">没有可用的相关课程记录</span>
                )}
                {relatedRecordings.map((related) => (
                  <button
                    type="button"
                    className="homework-related-item"
                    key={related.id}
                    onClick={() => onSelect(related.id)}
                  >
                    <span>{related.title}</span>
                    <span className="homework-related-date">
                      {new Date(related.created_at).toLocaleDateString()}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {!selectMode && (
          <button
            className="btn small danger"
            onClick={(e) => {
              e.stopPropagation()
              onDelete(r.id)
            }}
          >
            删除
          </button>
        )}
      </li>
    )
  }

  if (recordings.length === 0) {
    return <p className="hint">还没有课堂记录，上传一段录音开始吧</p>
  }

  return (
    <div>
      <div className="list-toolbar">
        {recordings.length >= 3 && (
          <input
            className="input list-search"
            placeholder="搜索课堂标题或课程..."
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        )}
        <button
          className="btn small"
          onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
        >
          {selectMode ? '取消选择' : '选择记录'}
        </button>
      </div>

      {showCourseBar && (
        <div className="course-chips">
          <button
            type="button"
            className={`course-chip ${activeCourse === null ? 'active' : ''}`}
            onClick={() => setActiveCourse(null)}
          >
            全部
          </button>
          {courseNames.map((course) => (
            <button
              type="button"
              key={course}
              className={`course-chip ${activeCourse === course ? 'active' : ''}`}
              onClick={() => setActiveCourse(course)}
            >
              {course}
              <span className="course-chip-count">
                {recordings.filter((r) => r.course === course).length}
              </span>
            </button>
          ))}
          {hasUngrouped && (
            <button
              type="button"
              className={`course-chip ${activeCourse === '' ? 'active' : ''}`}
              onClick={() => setActiveCourse('')}
            >
              未分组
              <span className="course-chip-count">
                {recordings.filter((r) => r.course === '').length}
              </span>
            </button>
          )}
        </div>
      )}

      {courseStats && (
        <div className="course-stats">
          {courseStats.recording_count} 条记录
          {courseStats.homework_open > 0 && ` · ${courseStats.homework_open} 项作业未完成`}
        </div>
      )}

      {selectMode && (
        <div className="merge-bar">
          <span className="hint">选择 2 条及以上记录后，可合并；有课堂总结的记录还可整理待办与作业</span>
          <div className="selection-actions">
            <button
              className="btn small"
              disabled={!canMerge}
              onClick={() => {
                onMerge(mergeable)
                exitSelectMode()
              }}
            >
              合并所选{canMerge ? `（${mergeable.length} 条）` : ''}
            </button>
            <button
              className="btn small primary"
              disabled={!canExtractHomework || extractingHomework}
              onClick={handleExtractHomework}
            >
              {extractingHomework ? '整理中...' : `整理待办与作业${canExtractHomework ? `（${homeworkSelection.length} 条）` : ''}`}
            </button>
          </div>
        </div>
      )}

      {homeworkError && <p className="error">{homeworkError}</p>}

      {filtered.length === 0 ? (
        <p className="hint">没有匹配「{keyword}」的记录</p>
      ) : (
        groupOrder.map((course) => {
          const items = filtered.filter((r) => courseOf(r) === course)
          if (items.length === 0) return null
          const eligibleCount = courseEligibleCount(course)
          return (
            <section key={course || 'ungrouped'} className="course-group">
              {activeCourse === null ? (
                <div className="course-group-header">
                  <span className="course-group-name">
                    {course === '' ? '未分组' : course}
                    <span className="course-chip-count">{items.length}</span>
                  </span>
                  {course !== '' && eligibleCount >= 2 && (
                    <button
                      type="button"
                      className="btn small"
                      disabled={extractingCourse !== null}
                      onClick={() => handleExtractCourseHomework(course)}
                    >
                      {extractingCourse === course ? '整理中...' : '按课程整理作业'}
                    </button>
                  )}
                </div>
              ) : null}
              <ul className="list">{items.map(renderRecording)}</ul>
            </section>
          )
        })
      )}
    </div>
  )
}
