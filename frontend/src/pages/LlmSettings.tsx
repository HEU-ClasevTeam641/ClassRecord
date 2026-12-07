import { useEffect, useState } from 'react'
import { api, type LlmProviderPreset, type LlmSettings as LlmSettingsData } from '../api'

interface Props {
  onClose: () => void
}

export default function LlmSettings({ onClose }: Props) {
  const [data, setData] = useState<LlmSettingsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [useServerDefault, setUseServerDefault] = useState(true)
  const [provider, setProvider] = useState('custom')
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const applyData = (next: LlmSettingsData) => {
    setData(next)
    setUseServerDefault(next.using_server_default)
    setProvider(next.using_server_default ? 'custom' : next.provider)
    setBaseUrl(next.base_url)
    setModel(next.model)
    setApiKey('')
  }

  useEffect(() => {
    api
      .getLlmSettings()
      .then(applyData)
      .catch((err) => setError(err instanceof Error ? err.message : '加载模型设置失败'))
      .finally(() => setLoading(false))
  }, [])

  const presets: LlmProviderPreset[] = data?.presets ?? []
  const currentPreset = presets.find((item) => item.key === provider)

  const handleProviderChange = (key: string) => {
    setProvider(key)
    const preset = presets.find((item) => item.key === key)
    if (preset && preset.base_url) {
      setBaseUrl(preset.base_url)
      setModel(preset.models[0] ?? '')
    }
  }

  const buildPayload = () => ({
    use_server_default: useServerDefault,
    provider,
    base_url: baseUrl.trim(),
    model: model.trim(),
    api_key: apiKey.trim() ? apiKey.trim() : null,
  })

  const handleSave = async () => {
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      applyData(await api.updateLlmSettings(buildPayload()))
      setNotice('模型设置已保存')
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const handleTest = async () => {
    setTesting(true)
    setError(null)
    setNotice(null)
    try {
      const result = await api.testLlmSettings(buildPayload())
      if (result.ok) {
        setNotice(result.message)
      } else {
        setError(result.message)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '测试连接失败')
    } finally {
      setTesting(false)
    }
  }

  const handleReset = async () => {
    if (!window.confirm('确定恢复为服务器默认模型？你的自定义 API Key 会被删除。')) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      applyData(await api.resetLlmSettings())
      setNotice('已恢复服务器默认模型')
    } catch (err) {
      setError(err instanceof Error ? err.message : '恢复默认失败')
    } finally {
      setSaving(false)
    }
  }

  const apiKeyPlaceholder = data?.api_key_set
    ? `已保存：${data.api_key_hint ?? '****'}，留空则不变`
    : '请输入 API Key'

  return (
    <div className="settings-overlay" onClick={onClose}>
      <div className="card settings-panel" onClick={(event) => event.stopPropagation()}>
        <div className="settings-header">
          <h2>模型设置</h2>
          <button className="btn small" type="button" onClick={onClose}>
            关闭
          </button>
        </div>
        {loading ? (
          <p className="hint">加载中...</p>
        ) : (
          <>
            <label className="settings-field">
              <span>使用方式</span>
              <select
                className="input"
                value={useServerDefault ? 'server' : 'user'}
                onChange={(event) => setUseServerDefault(event.target.value === 'server')}
                disabled={saving}
              >
                <option value="server">使用服务器默认模型</option>
                <option value="user">使用我的自定义模型</option>
              </select>
            </label>

            {!useServerDefault && (
              <>
                <label className="settings-field">
                  <span>供应商</span>
                  <select
                    className="input"
                    value={provider}
                    onChange={(event) => handleProviderChange(event.target.value)}
                    disabled={saving}
                  >
                    {presets.map((item) => (
                      <option key={item.key} value={item.key}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="settings-field">
                  <span>接口地址（Base URL）</span>
                  <input
                    className="input"
                    value={baseUrl}
                    onChange={(event) => setBaseUrl(event.target.value)}
                    placeholder="https://api.deepseek.com/v1"
                    disabled={saving}
                  />
                </label>

                <label className="settings-field">
                  <span>模型名</span>
                  <input
                    className="input"
                    list="llm-model-options"
                    value={model}
                    onChange={(event) => setModel(event.target.value)}
                    placeholder="deepseek-chat"
                    disabled={saving}
                  />
                  <datalist id="llm-model-options">
                    {(currentPreset?.models ?? []).map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                </label>

                <label className="settings-field">
                  <span>API Key</span>
                  <input
                    className="input"
                    type="password"
                    value={apiKey}
                    onChange={(event) => setApiKey(event.target.value)}
                    placeholder={apiKeyPlaceholder}
                    autoComplete="new-password"
                    disabled={saving}
                  />
                </label>
              </>
            )}

            <p className="hint">
              服务器默认：{data?.server_default_model} @ {data?.server_default_base_url}
              {data?.server_default_api_key_set ? '' : '（未配置 API Key）'}
            </p>
            {error && <p className="error">{error}</p>}
            {notice && <p className="hint">{notice}</p>}

            <div className="settings-actions">
              <button className="btn small danger" type="button" onClick={handleReset} disabled={saving}>
                恢复服务器默认
              </button>
              <button className="btn small" type="button" onClick={handleTest} disabled={testing || saving}>
                {testing ? '测试中...' : '测试连接'}
              </button>
              <button className="btn small primary" type="button" onClick={handleSave} disabled={saving}>
                {saving ? '保存中...' : '保存'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}