import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { motion } from 'framer-motion'

const PRESETS = [
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com', defaultModel: 'gpt-4o-mini' },
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', defaultModel: 'deepseek-chat' },
  { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-5' },
  { id: 'gemini', name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com', defaultModel: 'gemini-1.5-flash' },
  { id: 'custom', name: '自定义', baseUrl: '', defaultModel: 'gpt-4o-mini' },
] as const

interface LlmProviderPayload {
  id: string
  preset: string
  base_url: string
  model: string
  has_api_key: boolean
}

interface LlmConfigPayload {
  providers: LlmProviderPayload[]
  activeId: string
}

export default function Settings({ onClose }: { onClose: () => void }) {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState('')
  const [testResult, setTestResult] = useState<'ok' | 'fail' | null>(null)
  const [config, setConfig] = useState<LlmConfigPayload>({ providers: [], activeId: '' })
  const [edits, setEdits] = useState<Record<string, { base_url: string; model: string }>>({})
  const [apiKeyInputs, setApiKeyInputs] = useState<Record<string, string>>({})
  const [notesRoot, setNotesRoot] = useState('')
  const [addPreset, setAddPreset] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    Promise.all([
      invoke<LlmConfigPayload>('get_llm_config'),
      invoke<string>('get_notes_root').catch(() => ''),
    ])
      .then(([c, root]) => {
        if (!cancelled) {
          setConfig(c)
          setNotesRoot(root || '')
          setLoading(false)
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setError(String(e))
          setLoading(false)
        }
      })
    return () => { cancelled = true }
  }, [])

  const getBaseUrl = (p: LlmProviderPayload) => edits[p.id]?.base_url ?? p.base_url
  const getModel = (p: LlmProviderPayload) => edits[p.id]?.model ?? p.model
  const getProvider = (id: string) => config.providers.find((pr) => pr.id === id)
  const setBaseUrl = (id: string, v: string) =>
    setEdits((e) => ({ ...e, [id]: { base_url: v, model: e[id]?.model ?? getProvider(id)?.model ?? '' } }))
  const setModel = (id: string, v: string) =>
    setEdits((e) => ({ ...e, [id]: { base_url: e[id]?.base_url ?? getProvider(id)?.base_url ?? '', model: v } }))

  const presetName = (presetId: string) => PRESETS.find((x) => x.id === presetId)?.name ?? presetId

  const handleAddProvider = async (presetId: string) => {
    const preset = PRESETS.find((x) => x.id === presetId)
    if (!preset) return
    setError('')
    const id = crypto.randomUUID()
    try {
      await invoke('save_llm_provider', {
        payload: {
          id,
          preset: presetId,
          baseUrl: preset.baseUrl,
          model: preset.defaultModel,
        },
      })
      const next = await invoke<LlmConfigPayload>('get_llm_config')
      setConfig(next)
      setAddPreset(null)
      window.dispatchEvent(new CustomEvent('seednote-llm-config-changed'))
    } catch (e) {
      setError(String(e))
    }
  }

  const handleSave = async () => {
    setError('')
    setTestResult(null)
    setSaving(true)
    try {
      for (const p of config.providers) {
        const base_url = getBaseUrl(p).trim()
        const model = getModel(p).trim()
        if (!base_url || !model) {
          setError('所有提供商的 Base URL 和模型不能为空')
          setSaving(false)
          return
        }
        await invoke('save_llm_provider', {
          payload: { id: p.id, preset: p.preset, baseUrl: base_url, model },
        })
      }
      for (const [providerId, key] of Object.entries(apiKeyInputs)) {
        if (key.trim()) {
          await invoke('set_llm_api_key', { payload: { providerId, apiKey: key.trim() } })
        }
      }
      setApiKeyInputs({})
      await invoke('set_notes_root', { root: notesRoot.trim() })
      const next = await invoke<LlmConfigPayload>('get_llm_config')
      setConfig(next)
      setEdits({})
      window.dispatchEvent(new CustomEvent('seednote-llm-config-changed'))
      onClose()
    } catch (e) {
      setError(String(e))
    } finally {
      setSaving(false)
    }
  }

  const handleActivate = async (id: string) => {
    setError('')
    try {
      await invoke('set_active_llm', { payload: { id } })
      setConfig((c) => ({ ...c, activeId: id }))
      window.dispatchEvent(new CustomEvent('seednote-llm-config-changed'))
    } catch (e) {
      setError(String(e))
    }
  }

  const handleDelete = async (id: string) => {
    setError('')
    try {
      await invoke('delete_llm_provider', { payload: { id } })
      const next = await invoke<LlmConfigPayload>('get_llm_config')
      setConfig(next)
      window.dispatchEvent(new CustomEvent('seednote-llm-config-changed'))
      setEdits((e) => {
        const o = { ...e }
        delete o[id]
        return o
      })
      setApiKeyInputs((a) => {
        const o = { ...a }
        delete o[id]
        return o
      })
    } catch (e) {
      setError(String(e))
    }
  }

  const handleTest = async () => {
    setError('')
    setTestResult(null)
    setTesting(true)
    try {
      const activeId = config.activeId
      const keyFromInput = activeId ? apiKeyInputs[activeId]?.trim() : ''
      if (activeId && keyFromInput) {
        await invoke('set_llm_api_key', {
          payload: { providerId: activeId, apiKey: keyFromInput },
        })
      }
      await invoke('test_llm_connection')
      setTestResult('ok')
    } catch (e) {
      setTestResult('fail')
      setError(String(e))
    } finally {
      setTesting(false)
    }
  }

  if (loading) {
    return (
      <motion.div
        className="fixed inset-0 z-50 flex items-center justify-center p-4"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
      >
        <motion.div
          className="absolute inset-0 bg-black"
          initial={{ opacity: 0 }}
          animate={{ opacity: 0.5 }}
          transition={{ duration: 0.2 }}
          aria-hidden
        />
        <div className="relative z-10 rounded-lg bg-white px-6 py-4 dark:bg-neutral-800">加载中…</div>
      </motion.div>
    )
  }

  const panelVariants = {
    initial: { opacity: 0, scale: 0.95, y: 20 },
    animate: {
      opacity: 1,
      scale: 1,
      y: 0,
      transition: { type: 'spring' as const, stiffness: 300, damping: 25 },
    },
    exit: {
      opacity: 0,
      scale: 0.95,
      transition: { duration: 0.2 },
    },
  }

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
    >
      <motion.div
        className="absolute inset-0 bg-black"
        initial={{ opacity: 0 }}
        animate={{ opacity: 0.5 }}
        transition={{ duration: 0.2 }}
        aria-hidden
      />
      <motion.div
        className="relative z-10 w-full max-w-lg rounded-2xl bg-white dark:bg-neutral-800 max-h-[90vh] flex flex-col shadow-2xl border border-white/10"
        variants={panelVariants}
        initial="initial"
        animate="animate"
        exit="exit"
      >
        <div className="flex items-center justify-between border-b border-neutral-200 px-6 py-4 dark:border-neutral-700 shrink-0">
          <h2 className="text-lg font-semibold">设置</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-700 dark:hover:text-neutral-300"
          >
            关闭
          </button>
        </div>
        <div className="space-y-4 px-6 py-4 overflow-y-auto min-h-0 scrollbar-thin">
          <div>
            <label className="mb-1 block text-sm font-medium text-neutral-600 dark:text-neutral-400">
              LLM 提供商
            </label>
            <p className="mb-2 text-xs text-neutral-500 dark:text-neutral-400">
              预置 Base URL 与模型，只需填写 API Key；可添加多个并选择一个激活。
            </p>
            <div className="mb-2 flex flex-wrap gap-2">
              {PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setAddPreset(addPreset === preset.id ? null : preset.id)}
                  className={`rounded-lg border px-3 py-1.5 text-sm dark:border-neutral-600 ${
                    addPreset === preset.id
                      ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                      : 'border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50 dark:bg-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-600'
                  }`}
                >
                  + {preset.name}
                </button>
              ))}
            </div>
            {addPreset && (
              <div className="mb-3 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm dark:border-neutral-600 dark:bg-neutral-800">
                将添加「{presetName(addPreset)}」，Base URL 与模型已预填。添加后请在下方填写 API Key 并保存。
                <button
                  type="button"
                  onClick={() => handleAddProvider(addPreset)}
                  className="ml-2 rounded bg-blue-600 px-2 py-1 text-white hover:bg-blue-700"
                >
                  确认添加
                </button>
              </div>
            )}

            {config.providers.length === 0 ? (
              <p className="text-sm text-neutral-500 dark:text-neutral-400">暂无提供商，请从上方添加。</p>
            ) : (
              <ul className="space-y-3">
                {config.providers.map((p) => (
                  <li
                    key={p.id}
                    className={`rounded-xl border p-4 dark:border-neutral-600 ${
                      config.activeId === p.id ? 'border-blue-400 bg-blue-50/50 dark:bg-blue-900/20' : 'bg-white dark:bg-neutral-800/50'
                    }`}
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <span className="font-medium text-neutral-800 dark:text-neutral-100">
                        {presetName(p.preset)} {config.activeId === p.id && <span className="text-xs text-blue-600 dark:text-blue-400">(当前)</span>}
                      </span>
                      <div className="flex gap-1">
                        {config.activeId !== p.id && (
                          <button
                            type="button"
                            onClick={() => handleActivate(p.id)}
                            className="rounded-lg px-2 py-1 text-xs font-medium text-blue-600 hover:bg-blue-100 dark:text-blue-400 dark:hover:bg-blue-900/40"
                          >
                            激活
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDelete(p.id)}
                          className="rounded-lg px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-100 dark:text-red-400 dark:hover:bg-red-900/30"
                        >
                          删除
                        </button>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <div>
                        <label className="mb-0.5 block text-xs text-neutral-500 dark:text-neutral-400">Base URL</label>
                        <input
                          type="url"
                          value={getBaseUrl(p)}
                          onChange={(e) => setBaseUrl(p.id, e.target.value)}
                          placeholder="https://api.openai.com"
                          className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-600 dark:bg-neutral-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="mb-0.5 block text-xs text-neutral-500 dark:text-neutral-400">模型</label>
                        <input
                          type="text"
                          value={getModel(p)}
                          onChange={(e) => setModel(p.id, e.target.value)}
                          placeholder="gpt-4o-mini"
                          className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-600 dark:bg-neutral-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="mb-0.5 block text-xs text-neutral-500 dark:text-neutral-400">API Key</label>
                        <input
                          type="password"
                          value={apiKeyInputs[p.id] ?? ''}
                          onChange={(e) => setApiKeyInputs((a) => ({ ...a, [p.id]: e.target.value }))}
                          placeholder={p.has_api_key ? '已配置，输入新值则覆盖' : '请输入 API Key'}
                          className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-600 dark:bg-neutral-900 dark:text-white"
                        />
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-neutral-600 dark:text-neutral-400">
              笔记根目录
            </label>
            <input
              type="text"
              value={notesRoot}
              onChange={(e) => setNotesRoot(e.target.value)}
              placeholder="/Users/xxx/SeedNote 或 绝对路径"
              className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-600 dark:bg-neutral-900 dark:text-white"
            />
          </div>

          {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
          {testResult === 'ok' && <p className="text-sm text-green-600 dark:text-green-400">连接成功</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-neutral-200 px-6 py-4 dark:border-neutral-700 shrink-0">
          <button
            type="button"
            onClick={handleTest}
            disabled={testing || config.providers.length === 0}
            className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
          >
            {testing ? '测试中…' : '测试连接'}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </motion.div>
    </motion.div>
  )
}
