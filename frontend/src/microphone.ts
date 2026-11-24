import { Capacitor, registerPlugin } from '@capacitor/core'
import type { PluginListenerHandle } from '@capacitor/core'

export type Microphone = { id: string; label: string }

interface MicrophonePlugin {
  listInputs(): Promise<{ inputs: Microphone[] }>
  start(options: { inputId: string; captureId: string }): Promise<{ sampleRate: number; label: string }>
  stop(): Promise<void>
  addListener(
    event: 'audio',
    listener: (event: { captureId: string; pcm: string }) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    event: 'captureError',
    listener: (event: { captureId: string; message: string }) => void,
  ): Promise<PluginListenerHandle>
}

const native = registerPlugin<MicrophonePlugin>('MicrophoneCapture')
const hasNativeCapture = Capacitor.isPluginAvailable('MicrophoneCapture')

export async function listMicrophones(requestAccess = false): Promise<Microphone[]> {
  if (hasNativeCapture) {
    const { inputs } = await native.listInputs()
    return inputs.map(({ id, label }) => ({ id: `native:${id}`, label }))
  }
  const media = navigator.mediaDevices
  if (!media?.enumerateDevices) return []
  const probe = requestAccess ? await media.getUserMedia({ audio: true }) : null
  try {
    const devices = await media.enumerateDevices()
    return devices
      .filter(({ kind, deviceId }) => kind === 'audioinput' && deviceId && deviceId !== 'default' && deviceId !== 'communications')
      .map(({ deviceId, label }, index) => ({ id: `web:${deviceId}`, label: label || `麦克风 ${index + 1}` }))
  } finally {
    probe?.getTracks().forEach((track) => track.stop())
  }
}

const speechConstraints: MediaTrackConstraints = {
  channelCount: { ideal: 1 },
  sampleRate: { ideal: 16_000 },
  sampleSize: { ideal: 16 },
  echoCancellation: { ideal: true },
  noiseSuppression: { ideal: true },
  autoGainControl: { ideal: true },
}

export async function openWebMicrophone(id: string): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前页面无法访问麦克风，请使用 HTTPS 或支持录音的浏览器')
  }
  const deviceId = id.slice(4)
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: id ? { ...speechConstraints, deviceId: { exact: deviceId } } : speechConstraints,
  })
  if (id && stream.getAudioTracks()[0]?.getSettings().deviceId !== deviceId) {
    stream.getTracks().forEach((track) => track.stop())
    throw new Error('浏览器无法确认所选麦克风，请重新选择录音输入')
  }
  return stream
}

function waveHeader(sampleRate: number): ArrayBuffer {
  const header = new ArrayBuffer(44)
  const view = new DataView(header)
  view.setUint32(0, 0x52494646)
  view.setUint32(4, 0xffffffff, true)
  view.setUint32(8, 0x57415645)
  view.setUint32(12, 0x666d7420)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  view.setUint32(36, 0x64617461)
  view.setUint32(40, 0xffffffff, true)
  return header
}

export async function openNativeMicrophone(
  id: string,
  onAudio: (data: ArrayBuffer) => void,
  onError: (message: string) => void,
) {
  const captureId = crypto.randomUUID()
  let enabled = false
  let failure: string | undefined
  const audio = await native.addListener('audio', (event) => {
    if (enabled && event.captureId === captureId) {
      onAudio(Uint8Array.from(atob(event.pcm), (byte) => byte.charCodeAt(0)).buffer)
    }
  })
  const error = await native.addListener('captureError', (event) => {
    if (event.captureId !== captureId) return
    failure = event.message
    if (enabled) onError(failure)
  }).catch(async (reason: unknown) => {
    await audio.remove()
    throw reason
  })
  const stop = async () => {
    try {
      await native.stop()
    } finally {
      enabled = false
      await Promise.all([audio.remove(), error.remove()])
    }
  }
  try {
    const { sampleRate, label } = await native.start({ inputId: id.slice(7), captureId })
    return {
      label,
      bitrate: sampleRate * 16,
      begin() {
        if (failure) throw new Error(failure)
        onAudio(waveHeader(sampleRate))
        enabled = true
      },
      stop,
    }
  } catch (reason) {
    await stop()
    throw reason
  }
}
