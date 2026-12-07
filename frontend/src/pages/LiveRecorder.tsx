import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api, LANGUAGES, type RecordingListItem } from '../api'
import { usePresets } from '../hooks/usePresets'
import type { Preset } from '../api'
import { startRecordingKeepAlive, stopRecordingKeepAlive, updateRecordingNotification } from '../nativeRecording'
import { isNativeSttSupported, nativeStt } from '../nativeStt'
import { listMicrophones, openNativeMicrophone, openWebMicrophone } from '../microphone'
import type { Microphone } from '../microphone'

interface Props {
  onStarted: () => void
  onFinished: () => void
}

type DownMessage =
  | { type: 'transcript_full'; text: string }
  | { type: 'transcript_patch'; prefix_length: number; text: string }
  | { type: 'segment_summary'; seq: number; text: string }
  | { type: 'error'; message: string }
  | { type: 'done' }
  | { type: 'pong' }

// 课堂语音以可懂度为主。32 kbps 单声道 Opus 约为 14.4 MB/小时，
// 相比浏览器常见的 128 kbps 默认值可减少约 75% 的音频传输量。
const LIVE_AUDIO_BITS_PER_SECOND = 32_000
const LIVE_AUDIO_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/ogg;codecs=opus',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
]

interface AudioCapture {
  label: string
  bitrate: number
  begin(): void
  stop(): Promise<void>
}

function createCompressedAudioRecorder(stream: MediaStream): MediaRecorder {
  for (const mimeType of LIVE_AUDIO_MIME_TYPES) {
    if (typeof MediaRecorder.isTypeSupported !== 'function' || !MediaRecorder.isTypeSupported(mimeType)) continue
    try {
      return new MediaRecorder(stream, {
        mimeType,
        audioBitsPerSecond: LIVE_AUDIO_BITS_PER_SECOND,
      })
    } catch {
      // 部分旧 WebView 虽声称支持该 MIME，却会在构造时拒绝；继续尝试下一项。
    }
  }

  try {
    // 让不支持上述 MIME 的浏览器自行选择封装格式，但仍请求压低语音码率。
    return new MediaRecorder(stream, { audioBitsPerSecond: LIVE_AUDIO_BITS_PER_SECOND })
  } catch {
    // 最后兼容旧版 WebView，宁可沿用默认编码，也不要让录音功能不可用。
    return new MediaRecorder(stream)
  }
}

function formatDuration(totalSeconds: number) {
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function formatTransferRate(bytesPerSecond: number) {
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`
  return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`
}

/**
 * 实时流式录制：通过 WebSocket 持续推送 MediaRecorder 音频块到后端，
 * 后端增量转写后推回文本，并在达到分段阈值时推回一段小结。
 * 支持暂停/恢复；暂停状态下刷新页面后可从横幅继续或结束。
 */
export default function LiveRecorder({ onStarted, onFinished }: Props) {
  // 手机原生离线语音识别模式：客户端用内置中英模型识别后仅推送文字，服务器不做转写
  const sttMode = isNativeSttSupported()
  const [title, setTitle] = useState('')
  // 课程分组（REQ-016）：开录前可选填
  const [course, setCourse] = useState('')
  const [courseOptions, setCourseOptions] = useState<string[]>([])
  const presets: Preset[] = usePresets()
  const [preset, setPreset] = useState('default')
  const [language, setLanguage] = useState('zh')
  const [autoSummary, setAutoSummary] = useState(true)
  // 内置离线模型仅支持中英双语：其他语言回落到音频推流 + 服务器端识别
  const nativeSttActive = sttMode && (language === 'zh' || language === 'en')
  const nativeSttActiveRef = useRef(false)
  const [isLive, setIsLive] = useState(false)
  const [paused, setPaused] = useState(false)
  // paused 的同步 ref：ws.onclose 等闭包在连接创建时捕获旧 state，
  // 必须读 ref 才能拿到当前是否处于暂停
  const pausedRef = useRef(false)
  const setPausedState = (v: boolean) => {
    pausedRef.current = v
    setPaused(v)
  }
  const [connecting, setConnecting] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [transferredBytes, setTransferredBytes] = useState(0)
  const [transferRate, setTransferRate] = useState(0)
  const [audioBitrate, setAudioBitrate] = useState(LIVE_AUDIO_BITS_PER_SECOND)
  const [transcript, setTranscript] = useState('')
  const [partialText, setPartialText] = useState('')
  const [segments, setSegments] = useState<{ seq: number; text: string }[]>([])
  const [error, setError] = useState('')
  // 刷新恢复：检测到暂停中的录制时显示横幅
  const [resumables, setResumables] = useState<RecordingListItem[]>([])
  const [resuming, setResuming] = useState(false)
  const [microphones, setMicrophones] = useState<Microphone[]>([])
  const [inputId, setInputId] = useState('')
  const [activeInput, setActiveInput] = useState('')
  const [loadingInputs, setLoadingInputs] = useState(false)
  const [changingInput, setChangingInput] = useState(false)
  const inputBusyRef = useRef(false)
  const isInputChangingRef = useRef(false)
  const mountedRef = useRef(false)
  const captureRef = useRef<AudioCapture | null>(null)
  const captureStopRef = useRef<Promise<void>>(Promise.resolve())
  const wsRef = useRef<WebSocket | null>(null)
  const timerRef = useRef<number | null>(null)
  const heartbeatRef = useRef<number | null>(null)
  const lastServerMessageRef = useRef(0)
  const transferRateIdleRef = useRef<number | null>(null)
  const elapsedRef = useRef(0)
  const activeIdRef = useRef<number | null>(null)
  const lastTransferAtRef = useRef(0)
  const snippetRef = useRef('')
  const transcriptTextRef = useRef('')
  const transcriptEndRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    api
      .listCourses()
      .then((items) => setCourseOptions(items.map((item) => item.course).filter((c) => c !== '')))
      .catch(() => setCourseOptions([]))
  }, [])

  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      void listMicrophones().then((inputs) => {
        if (!cancelled) setMicrophones(inputs)
      }).catch(() => undefined)
    }
    refresh()
    const media = navigator.mediaDevices
    media?.addEventListener('devicechange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      cancelled = true
      media?.removeEventListener('devicechange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  const clearSessionKeys = (id: number) => {
    window.sessionStorage.removeItem(`live-recording-${id}`)
    window.sessionStorage.removeItem(`live-paused-${id}`)
    window.sessionStorage.removeItem(`live-elapsed-${id}`)
    window.sessionStorage.removeItem(`live-preset-${id}`)
    window.sessionStorage.removeItem(`live-bytes-${id}`)
  }

  // 从服务端发现暂停会话，支持缓存丢失、跨设备及当前页面断线后的恢复。
  useEffect(() => {
    if (isLive || connecting) return
    let cancelled = false
    const load = async () => {
      try {
        const list = await api.listRecordings()
        const pausedRecordings = list.filter((rec) => rec.status === 'recording' && rec.is_paused && !rec.is_connected)
        if (!cancelled) setResumables(pausedRecordings)
      } catch {
        // 网络失败保留恢复入口，下次轮询或网络恢复后重试。
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), 5000)
    window.addEventListener('online', load)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('online', load)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLive, connecting])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current) window.clearInterval(timerRef.current)
      if (heartbeatRef.current) window.clearInterval(heartbeatRef.current)
      if (transferRateIdleRef.current) window.clearTimeout(transferRateIdleRef.current)
      const capture = captureRef.current
      captureRef.current = null
      void capture?.stop().catch(() => undefined)
      wsRef.current?.close()
      void stopRecordingKeepAlive()
    }
  }, [])

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [transcript, partialText])

  const cleanup = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    if (heartbeatRef.current) {
      window.clearInterval(heartbeatRef.current)
      heartbeatRef.current = null
    }
    if (transferRateIdleRef.current) {
      window.clearTimeout(transferRateIdleRef.current)
      transferRateIdleRef.current = null
    }
    void releaseCapture().catch(() => undefined)
    setActiveInput('')
    wsRef.current = null
    if (nativeSttActiveRef.current) void nativeStt.stop()
    nativeSttActiveRef.current = false
    void stopRecordingKeepAlive()
  }

  const startElapsedTimer = (id: number) => {
    timerRef.current = window.setInterval(() => {
      setElapsedSeconds((prev) => {
        const next = prev + 1
        elapsedRef.current = next
        window.sessionStorage.setItem(`live-elapsed-${id}`, String(next))
        // 切后台后通知栏作为"准悬浮窗"展示录制时长
        void updateRecordingNotification(next, snippetRef.current)
        return next
      })
    }, 1000)
  }

  const sendAudio = (data: Blob | ArrayBuffer) => {
    const ws = wsRef.current
    const size = data instanceof Blob ? data.size : data.byteLength
    if (!size || ws?.readyState !== WebSocket.OPEN) return
    ws.send(data)
    const now = performance.now()
    const elapsedSeconds = Math.max((now - lastTransferAtRef.current) / 1000, 0.1)
    const currentRate = size / elapsedSeconds
    lastTransferAtRef.current = now
    setTransferRate((previousRate) =>
      previousRate === 0 ? currentRate : previousRate * 0.6 + currentRate * 0.4,
    )
    if (transferRateIdleRef.current) window.clearTimeout(transferRateIdleRef.current)
    transferRateIdleRef.current = window.setTimeout(() => setTransferRate(0), 3500)
    setTransferredBytes((bytes) => {
      const next = bytes + size
      if (activeIdRef.current !== null) {
        window.sessionStorage.setItem(`live-bytes-${activeIdRef.current}`, String(next))
      }
      return next
    })
  }

  const prepareCapture = async (id: string): Promise<AudioCapture> => {
    await captureStopRef.current
    const interrupted = (message: string) => {
      const ws = wsRef.current
      if (ws?.readyState !== WebSocket.OPEN || pausedRef.current || inputBusyRef.current) return
      setError(message)
      void runInputAction(() => pauseCapture(ws))
    }
    if (id.startsWith('native:')) return openNativeMicrophone(id, sendAudio, interrupted)
    const stream = await openWebMicrophone(id)
    const track = stream.getAudioTracks()[0]
    let recorder: MediaRecorder
    try {
      recorder = createCompressedAudioRecorder(stream)
    } catch (reason) {
      stream.getTracks().forEach((item) => item.stop())
      throw reason
    }
    const ended = () => interrupted('麦克风已断开，请重新选择录音输入')
    track?.addEventListener('ended', ended)
    recorder.ondataavailable = (event) => sendAudio(event.data)
    recorder.onerror = () => interrupted('麦克风录音中断，请继续录制')
    return {
      label: track?.label || '系统默认',
      bitrate: recorder.audioBitsPerSecond || LIVE_AUDIO_BITS_PER_SECOND,
      begin() {
        if (track?.readyState !== 'live') throw new Error('麦克风已断开')
        recorder.start(2000)
      },
      async stop() {
        try {
          if (recorder.state !== 'inactive') {
            await new Promise<void>((resolve) => {
              recorder.addEventListener('stop', () => resolve(), { once: true })
              recorder.stop()
            })
          }
        } finally {
          track?.removeEventListener('ended', ended)
          stream.getTracks().forEach((item) => item.stop())
        }
      },
    }
  }

  const releaseCapture = () => {
    const capture = captureRef.current
    if (!capture) return captureStopRef.current
    captureRef.current = null
    const stopped = capture.stop()
    captureStopRef.current = stopped.catch(() => undefined)
    return stopped
  }

  const beginCapture = (capture: AudioCapture) => {
    setAudioBitrate(capture.bitrate)
    setTransferRate(0)
    if (transferRateIdleRef.current) window.clearTimeout(transferRateIdleRef.current)
    lastTransferAtRef.current = performance.now()
    capture.begin()
    setActiveInput(capture.label)
  }

  const startLive = async (existing?: RecordingListItem) => {
    const resumeMode = Boolean(existing)
    if (inputBusyRef.current || connecting || stopping) return
    if (!resumeMode && !title.trim()) {
      setError('请填写课堂标题')
      return
    }
    inputBusyRef.current = true
    setError('')
    setConnecting(true)
    setResuming(resumeMode)
    if (!resumeMode) {
      setTranscript('')
      transcriptTextRef.current = ''
      setSegments([])
      setTransferredBytes(0)
    }
    try {
      const existingRecord = existing ? await api.getRecording(existing.id) : null
      if (existingRecord && (existingRecord.status !== 'recording' || existingRecord.is_connected)) {
        throw new Error('该记录已结束或正在其他连接中录制，请刷新后重试')
      }
      const recordLanguage = existingRecord?.language ?? language
      const nativeMode = sttMode && (recordLanguage === 'zh' || recordLanguage === 'en')
      if (!nativeMode) {
        const capture = await prepareCapture(inputId)
        if (!mountedRef.current) {
          await capture.stop()
          return
        }
        captureRef.current = capture
        void listMicrophones().then(setMicrophones).catch(() => undefined)
      }
      const recording = existingRecord ?? await api.createLiveRecording(title.trim(), language, autoSummary, course.trim().slice(0, 64))
      if (!mountedRef.current) return
      if (existing) {
        setTranscript(recording.transcript_text ?? '')
        transcriptTextRef.current = recording.transcript_text ?? ''
        setSegments([])
        setLanguage(recording.language)
      }
      const recLanguage = recording.language
      const recPreset = existing
        ? (window.sessionStorage.getItem(`live-preset-${recording.id}`) ?? 'default')
        : preset
      nativeSttActiveRef.current = nativeMode
      activeIdRef.current = recording.id
      setTransferredBytes(
        resumeMode ? Number(window.sessionStorage.getItem(`live-bytes-${recording.id}`) ?? 0) : 0,
      )

      // 原生离线识别模式：识别在手机本地完成，先确保麦克风运行时权限已授予
      if (nativeMode) {
        const check = await nativeStt.checkPermission()
        if (!check.granted) {
          const req = await nativeStt.requestPermission()
          if (!req.granted) {
            setConnecting(false)
            setResuming(false)
            setError('未授予麦克风权限，无法使用语音识别')
            return
          }
        }
      }
      const ws = new WebSocket(api.liveStreamUrl(recording.id, recPreset))

      ws.onopen = async () => {
        const capture = captureRef.current
        if (!nativeMode) {
          const keepAlive = await startRecordingKeepAlive()
          if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) {
            if (keepAlive && !wsRef.current) void stopRecordingKeepAlive()
            return
          }
          if (!keepAlive) {
            setError('无法启动录制保活，请检查通知权限')
            ws.close()
            return
          }
        }
        window.sessionStorage.setItem(`live-recording-${recording.id}`, '1')
        window.sessionStorage.setItem(`live-preset-${recording.id}`, recPreset)
        // 恢复时还原累计时长；全新录制从 0 开始
        if (resumeMode) {
          elapsedRef.current = Number(window.sessionStorage.getItem(`live-elapsed-${recording.id}`) ?? 0)
        } else {
          elapsedRef.current = 0
          window.sessionStorage.setItem(`live-elapsed-${recording.id}`, '0')
        }
        snippetRef.current = ''
        setIsLive(true)
        setResumables([])
        setPausedState(recording.is_paused)
        setConnecting(false)
        setResuming(false)
        setElapsedSeconds(elapsedRef.current)
        // 心跳保活：每 30 秒发送空字符串 ping，防止切后台时 TCP 被系统回收导致断连
        lastServerMessageRef.current = Date.now()
        heartbeatRef.current = window.setInterval(() => {
          if (Date.now() - lastServerMessageRef.current > 150_000) {
            setError('录制连接已中断，请在网络恢复后继续或结束录制')
            ws.close()
            return
          }
          if (ws.readyState === WebSocket.OPEN) {
            ws.send('')
          }
        }, 30000)
        onStarted()

        // 恢复暂停中的录制：通知服务器从新分片继续
        if (recording.is_paused) {
          ws.send(JSON.stringify({ type: 'resume' }))
          window.sessionStorage.removeItem(`live-paused-${recording.id}`)
        }
        setPausedState(false)
        inputBusyRef.current = false

        if (nativeMode) {
          startElapsedTimer(recording.id)
          nativeStt.onPartial((text) => setPartialText(text))
          nativeStt.onFinal((text) => {
            setPartialText('')
            if (!text) return
            transcriptTextRef.current += text + ' '
            setTranscript(transcriptTextRef.current)
            snippetRef.current = text
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'stt_text', text }))
            }
            void updateRecordingNotification(elapsedRef.current, text)
          })
          nativeStt.onError((msg) => setError(msg))
          nativeStt.start(recLanguage === 'en' ? 'en-US' : 'zh-CN').catch((e) => {
            ws.close()
            setError(e instanceof Error ? e.message : '启动语音识别失败')
          })
          return
        }

        try {
          if (!capture) throw new Error('麦克风不可用')
          beginCapture(capture)
          startElapsedTimer(recording.id)
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : '无法开始录音')
          await runInputAction(() => pauseCapture(ws))
        }
      }

      ws.onmessage = (event) => {
        lastServerMessageRef.current = Date.now()
        const msg = JSON.parse(event.data) as DownMessage
        if (msg.type === 'transcript_full') {
          // 兼容旧服务端的全量消息。
          transcriptTextRef.current = msg.text
          setTranscript(msg.text)
          snippetRef.current = msg.text.slice(-80)
          // 转写更新时同步刷新通知栏正文
          void updateRecordingNotification(elapsedRef.current, snippetRef.current)
        } else if (msg.type === 'transcript_patch') {
          const next = transcriptTextRef.current.slice(0, msg.prefix_length) + msg.text
          transcriptTextRef.current = next
          setTranscript(next)
          snippetRef.current = next.slice(-80)
          void updateRecordingNotification(elapsedRef.current, snippetRef.current)
        } else if (msg.type === 'segment_summary') {
          setSegments((prev) => [...prev, { seq: msg.seq, text: msg.text }])
        } else if (msg.type === 'error') {
          setError(msg.message)
        } else if (msg.type === 'done') {
          if (activeIdRef.current !== null) clearSessionKeys(activeIdRef.current)
          activeIdRef.current = null
          cleanup()
          setStopping(false)
          setIsLive(false)
          setPausedState(false)
          onFinished()
        }
      }

      ws.onerror = () => {
        setError('实时连接出错，请重试')
      }

      ws.onclose = () => {
        if (wsRef.current && wsRef.current !== ws) return
        // 暂停中断开（如刷新）：保留 sessionStorage 标记以便恢复横幅出现。
        // 必须读 pausedRef——onclose 闭包里的 paused state 是连接创建时的快照
        if (!pausedRef.current && activeIdRef.current !== null) {
          clearSessionKeys(activeIdRef.current)
        }
        activeIdRef.current = null
        cleanup()
        setStopping(false)
        setIsLive(false)
        setPausedState(false)
        setConnecting(false)
        setResuming(false)
        if (!isInputChangingRef.current) inputBusyRef.current = false
        onFinished()
      }

      wsRef.current = ws
    } catch (err) {
      inputBusyRef.current = false
      setConnecting(false)
      setResuming(false)
      setError(err instanceof Error ? err.message : '无法开始实时录制，请检查麦克风权限')
      void releaseCapture().catch(() => undefined)
    }
  }

  const stopLive = async () => {
    if (inputBusyRef.current) return
    inputBusyRef.current = true
    // 立即反馈：后端还要收尾最后一段转写 + 生成整课总结，可能耗时较长
    setStopping(true)
    if (nativeSttActiveRef.current) {
      // 先停止本地识别，让最后一次 final 结果有机会推送到服务器，再通知收尾
      void nativeStt.stop()
      window.setTimeout(() => {
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send('stop')
        }
      }, 800)
      return
    }
    const ws = wsRef.current
    await releaseCapture().catch(() => undefined)
    if (ws?.readyState === WebSocket.OPEN) ws.send('stop')
  }

  const pauseCapture = async (ws: WebSocket) => {
    if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN || pausedRef.current) return
    if (nativeSttActiveRef.current) {
      void nativeStt.stop()
      setPartialText('')
    } else {
      await releaseCapture().catch(() => undefined)
    }
    if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) return
    ws.send(JSON.stringify({ type: 'pause' }))
    setPausedState(true)
    setActiveInput('')
    setTransferRate(0)
    if (transferRateIdleRef.current) {
      window.clearTimeout(transferRateIdleRef.current)
      transferRateIdleRef.current = null
    }
    // 暂停期间冻结计时：时长不应包含暂停时间
    if (timerRef.current) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    if (activeIdRef.current !== null) {
      window.sessionStorage.setItem(`live-paused-${activeIdRef.current}`, '1')
    }
  }

  const resumeCapture = async (ws: WebSocket, selected: string) => {
    if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN || !pausedRef.current) return
    if (nativeSttActiveRef.current) {
      await nativeStt.start(language === 'en' ? 'en-US' : 'zh-CN')
      ws.send(JSON.stringify({ type: 'resume' }))
    } else {
      const capture = await prepareCapture(selected)
      if (!mountedRef.current || wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) {
        await capture.stop()
        return
      }
      captureRef.current = capture
      ws.send(JSON.stringify({ type: 'resume' }))
      try {
        beginCapture(capture)
      } catch (reason) {
        await releaseCapture().catch(() => undefined)
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'pause' }))
        throw reason
      }
    }
    setPausedState(false)
    if (activeIdRef.current !== null) {
      window.sessionStorage.removeItem(`live-paused-${activeIdRef.current}`)
      if (!timerRef.current) startElapsedTimer(activeIdRef.current)
    }
  }

  const runInputAction = async (action: () => Promise<void>) => {
    if (inputBusyRef.current) return
    inputBusyRef.current = true
    isInputChangingRef.current = true
    setChangingInput(true)
    try {
      await action()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法打开所选麦克风，请检查连接或权限')
    } finally {
      inputBusyRef.current = false
      isInputChangingRef.current = false
      setChangingInput(false)
    }
  }

  const changeMicrophone = (selected: string) => {
    if (inputBusyRef.current) return
    setInputId(selected)
    setError('')
    const ws = wsRef.current
    if (ws?.readyState !== WebSocket.OPEN || pausedRef.current) return
    void runInputAction(async () => {
      await pauseCapture(ws)
      await resumeCapture(ws, selected)
    })
  }

  const refreshMicrophones = async () => {
    if (inputBusyRef.current || loadingInputs) return
    setLoadingInputs(true)
    setError('')
    try {
      setMicrophones(await listMicrophones(!isLive || paused))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法读取麦克风列表')
    } finally {
      setLoadingInputs(false)
    }
  }

  const finishResumable = async (resumable: RecordingListItem) => {
    setStopping(true)
    try {
      await api.finishRecording(resumable.id)
      clearSessionKeys(resumable.id)
      setResumables((previous) => previous.filter((rec) => rec.id !== resumable.id))
      onFinished()
    } catch (err) {
      setError(err instanceof Error ? err.message : '结束录制失败')
    } finally {
      setStopping(false)
    }
  }

  const microphonePicker = (
    <div>
      <div className="row">
        <select
          className="input"
          value={inputId}
          aria-label="录音麦克风"
          disabled={connecting || stopping || changingInput || loadingInputs}
          onChange={(event) => changeMicrophone(event.target.value)}
        >
          <option value="">麦克风：系统默认</option>
          {inputId && !microphones.some(({ id }) => id === inputId) && (
            <option value={inputId} disabled>所选麦克风不可用</option>
          )}
          {microphones.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
        <button
          className="btn small"
          disabled={connecting || stopping || changingInput || loadingInputs}
          onClick={() => void refreshMicrophones()}
        >
          {loadingInputs ? '读取中…' : '刷新麦克风'}
        </button>
      </div>
      {changingInput && <span className="hint" role="status">正在调整录音输入…</span>}
      {activeInput && <span className="hint" role="status">当前输入：{activeInput}</span>}
    </div>
  )

  return (
    <div className="card">
      <h2>实时课堂记录</h2>

      {!isLive && resumables.map((resumable) => (
        <div className="resume-banner" key={resumable.id}>
          <span className="hint">
            「{resumable.title}」录制已暂停
          </span>
          <div className="resume-actions">
            <button className="btn small primary" onClick={() => void startLive(resumable)} disabled={resuming || connecting || stopping || loadingInputs || changingInput}>
              {resuming ? '连接中...' : '继续录制'}
            </button>
            <button className="btn small danger" onClick={() => void finishResumable(resumable)} disabled={stopping || connecting}>
              {stopping ? '正在结束...' : '结束录制'}
            </button>
          </div>
        </div>
      ))}

      <input
        className="input"
        placeholder="课堂标题"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        disabled={isLive || connecting}
      />

      <input
        className="input"
        placeholder="课程（可选，留空为未分组）"
        value={course}
        maxLength={64}
        list="live-course-options"
        onChange={(e) => setCourse(e.target.value)}
        disabled={isLive || connecting}
      />
      <datalist id="live-course-options">
        {courseOptions.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>

      <select
        className="input"
        value={language}
        onChange={(e) => setLanguage(e.target.value)}
        disabled={isLive || connecting}
        aria-label="识别语言"
      >
        {LANGUAGES.map((l) => (
          <option key={l.key} value={l.key}>
            {l.label}
          </option>
        ))}
      </select>

      <select
        className="input"
        value={preset}
        onChange={(e) => setPreset(e.target.value)}
        disabled={isLive || connecting}
        aria-label="课程内容类型"
        hidden={nativeSttActive}
      >
        {presets.length === 0 && <option value="default">默认增强</option>}
        {presets.map((p) => (
          <option key={p.key} value={p.key}>
            {p.label}
          </option>
        ))}
      </select>

      <label className="check-row">
        <input
          type="checkbox"
          checked={autoSummary}
          onChange={(e) => setAutoSummary(e.target.checked)}
          disabled={isLive || connecting}
        />
        录制结束后自动生成课堂总结
      </label>

      {!isLive && !nativeSttActive && microphonePicker}

      {!isLive && (
        <div className="row">
          <button className="btn primary" onClick={() => void startLive()} disabled={connecting || resuming || stopping || loadingInputs || changingInput}>
            {connecting ? '连接中...' : '开始实时录制'}
          </button>
        </div>
      )}

      {isLive && (
        <div className="recording-status">
          <span className={paused ? 'recording-dot paused' : 'recording-dot'} />
          <span className="recording-time">{formatDuration(elapsedSeconds)}</span>
          <span className="recording-size">
            {stopping
              ? '正在生成课堂总结...'
              : paused
                ? '已暂停'
                : nativeSttActiveRef.current
                  ? '本地识别 · 音频净荷 0 B/s（仅传文字）'
                  : `音频净荷 ${formatSize(transferredBytes)} · ${formatTransferRate(transferRate)} · 编码 ${Math.round(audioBitrate / 1000)} kbps`}
          </span>
        </div>
      )}

      {error && <p className="error">{error}</p>}

      {(isLive || transcript || segments.length > 0) && (
        <div className="live-panel">
          {isLive && (
            <div className="live-recording-actions">
              {paused ? (
                <button className="btn primary" onClick={() => {
                  const ws = wsRef.current
                  setError('')
                  if (ws) void runInputAction(() => resumeCapture(ws, inputId))
                }} disabled={stopping || changingInput || loadingInputs}>
                  继续录制
                </button>
              ) : (
                <button className="btn" onClick={() => {
                  const ws = wsRef.current
                  if (ws) void runInputAction(() => pauseCapture(ws))
                }} disabled={stopping || changingInput}>
                  ⏸ 暂停
                </button>
              )}
              <button className="btn danger" onClick={stopLive} disabled={stopping || changingInput}>
                {stopping ? '停止中...' : '结束录制'}
              </button>
            </div>
          )}
          {isLive && !nativeSttActiveRef.current && microphonePicker}
          {segments.length > 0 && (
            <div className="live-segments">
              <div className="live-panel-title">分段小结</div>
              {segments.map((seg) => (
                <div key={seg.seq} className="live-segment-item">
                  <div className="markdown-body">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{seg.text}</ReactMarkdown>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="live-transcript">
            <div className="live-panel-title">实时转写</div>
            <p className="text-block">
              {transcript || '正在等待语音输入...'}
              {partialText && <span className="live-partial">{partialText}</span>}
              <div ref={transcriptEndRef} />
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
