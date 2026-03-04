import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { AnimatePresence, motion } from 'framer-motion'
import { Check, ChevronUp, PanelLeft } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

export interface Message {
  id: string
  role: 'user' | 'assistant'
  content: string
}

interface ExtractResult {
  suggested_path: string
  markdown: string
}

const PRESET_NAMES: Record<string, string> = {
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  zhipu: '智谱 GLM',
  gemini: 'Google Gemini',
  custom: '自定义',
}

interface LlmConfigPayload {
  providers: { id: string; preset: string; model: string }[]
  activeId: string
}

interface ChatProps {
  onOpenSettings: () => void
  onClose?: () => void
  onToggleSidebar?: () => void
  messages: Message[]
  setMessages: Dispatch<SetStateAction<Message[]>>
}

export default function Chat({ onOpenSettings, onClose, onToggleSidebar, messages, setMessages }: ChatProps) {
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [llmConfig, setLlmConfig] = useState<LlmConfigPayload>({ providers: [], activeId: '' })
  const [modelSelectOpen, setModelSelectOpen] = useState(false)
  const modelSelectRef = useRef<HTMLDivElement>(null)
  const [extractStep, setExtractStep] = useState<'select' | 'modal' | null>(null)
  const [extractOrigin, setExtractOrigin] = useState<{ x: number; y: number } | null>(null)
  const [extractModal, setExtractModal] = useState<{
    path: string
    markdown: string
    extracting: boolean
  } | null>(null)
  const [selectedTurnIndices, setSelectedTurnIndices] = useState<Set<number>>(new Set())
  const [archiveSaving, setArchiveSaving] = useState(false)

  const isExtractBusy = !!(extractModal?.extracting || archiveSaving)

  const MAX_TURNS = 10

  function getTurns(msgs: Message[]): Message[][] {
    const turns: Message[][] = []
    for (const m of msgs) {
      if (m.role === 'user') turns.push([m])
      else if (turns.length > 0) turns[turns.length - 1].push(m)
      else turns.push([m])
    }
    return turns.slice(-MAX_TURNS)
  }

  const streamingIdRef = useRef<string | null>(null)
  const messagesScrollRef = useRef<HTMLDivElement>(null)

  const loadLlmConfig = useCallback(() => {
    invoke<LlmConfigPayload>('get_llm_config').then(setLlmConfig).catch(() => {})
  }, [])

  useEffect(() => {
    loadLlmConfig()
    const onConfigChange = () => loadLlmConfig()
    window.addEventListener('seednote-llm-config-changed', onConfigChange)
    return () => window.removeEventListener('seednote-llm-config-changed', onConfigChange)
  }, [loadLlmConfig])

  useEffect(() => {
    if (!modelSelectOpen) return
    const onDocClick = (e: MouseEvent) => {
      if (modelSelectRef.current?.contains(e.target as Node)) return
      setModelSelectOpen(false)
    }
    const t = setTimeout(() => window.addEventListener('click', onDocClick), 0)
    return () => {
      clearTimeout(t)
      window.removeEventListener('click', onDocClick)
    }
  }, [modelSelectOpen])

  useEffect(() => {
    const unlistenChunk = listen<[string, string]>('chat-stream-chunk', (event) => {
      const [messageId, content] = event.payload
      if (streamingIdRef.current !== messageId) return
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId ? { ...m, content: m.content + content } : m
        )
      )
    })
    const unlistenDone = listen<string>('chat-stream-done', (event) => {
      if (streamingIdRef.current === event.payload) {
        streamingIdRef.current = null
        setLoading(false)
      }
    })
    const unlistenError = listen<[string, string]>('chat-stream-error', (event) => {
      const [messageId, err] = event.payload
      if (streamingIdRef.current === messageId) {
        streamingIdRef.current = null
        setLoading(false)
        setError(err)
      }
    })
    return () => {
      unlistenChunk.then((fn) => fn())
      unlistenDone.then((fn) => fn())
      unlistenError.then((fn) => fn())
    }
  }, [])


  useEffect(() => {
    const el = messagesScrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [messages])

  const send = async () => {
    const text = input.trim()
    if (!text || loading) return
    setInput('')
    setError('')
    const userMsg: Message = {
      id: crypto.randomUUID(),
      role: 'user',
      content: text,
    }
    const assistantId = crypto.randomUUID()
    const assistantMsg: Message = {
      id: assistantId,
      role: 'assistant',
      content: '',
    }
    setMessages((prev) => [...prev, userMsg, assistantMsg])
    setLoading(true)
    streamingIdRef.current = assistantId
    const nextMessages = [...messages, userMsg]
    try {
      await invoke('chat_stream', {
        payload: {
          messages: nextMessages.map((m) => ({ role: m.role, content: m.content })),
          message_id: assistantId,
        },
      })
    } catch (e) {
      setError(String(e))
      streamingIdRef.current = null
      setLoading(false)
    }
  }

  const runExtractWithMessages = async (msgs: Message[]) => {
    if (msgs.length === 0) return
    setError('')
    setExtractStep('modal')
    setExtractModal({ path: '', markdown: '', extracting: true })
    try {
      const taxonomy = await invoke<string>('get_taxonomy')
      const result = await invoke<ExtractResult>('extract_to_note', {
        payload: {
          messages: msgs.map((m) => ({ role: m.role, content: m.content })),
          taxonomy_json: taxonomy,
        },
      })
      setExtractModal({
        path: result.suggested_path,
        markdown: result.markdown,
        extracting: false,
      })
    } catch (e) {
      setError(String(e))
      setExtractStep(null)
      setExtractModal(null)
    }
  }

  const handleExtractToNote = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (messages.length === 0) return
    setError('')
    const rect = e.currentTarget.getBoundingClientRect()
    setExtractOrigin({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
    const turns = getTurns(messages)
    setSelectedTurnIndices(new Set(turns.map((_, i) => i)))
    setExtractStep('select')
  }

  const handleConfirmTurnSelection = async () => {
    const turns = getTurns(messages)
    const msgs = Array.from(selectedTurnIndices)
      .sort((a, b) => a - b)
      .flatMap((i) => turns[i])
    setExtractStep(null)
    await runExtractWithMessages(msgs)
  }

  const handleUseAllMessages = async () => {
    setExtractStep(null)
    await runExtractWithMessages(messages)
  }

  const toggleTurnIndex = (i: number) => {
    setSelectedTurnIndices((prev) => {
      const next = new Set(prev)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })
  }

  const selectAllTurns = () => {
    const turns = getTurns(messages)
    setSelectedTurnIndices(new Set(turns.map((_, i) => i)))
  }

  const deselectAllTurns = () => setSelectedTurnIndices(new Set())

  const handleSaveExtract = async () => {
    if (!extractModal || extractModal.extracting || archiveSaving) return
    const { path, markdown } = extractModal
    if (!path.trim() || !markdown.trim()) return
    setArchiveSaving(true)
    try {
      await invoke('archive_note', {
        payload: {
          logicalPath: path.trim(),
          newContent: markdown.trim(),
        },
      })
      const keywords = messages.map((m) => m.content.slice(0, 80)).join(' ').slice(0, 200)
      await invoke('save_extract_rule', {
        keywords: keywords || path.trim(),
        path: path.trim(),
      })
      setExtractOrigin(null)
      setExtractModal(null)
      setExtractStep(null)
      window.dispatchEvent(new CustomEvent('seednote-notes-saved', { detail: { path: path.trim() } }))
    } catch (e) {
      setError(String(e))
    } finally {
      setArchiveSaving(false)
    }
  }

  const clearConversation = () => {
    streamingIdRef.current = null
    setLoading(false)
    setError('')
    setInput('')
    setExtractStep(null)
    setExtractModal(null)
    setSelectedTurnIndices(new Set())
    setArchiveSaving(false)
    setMessages([])
  }

  return (
    <div className="flex h-full flex-col min-h-0">
      <header className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-3 dark:border-neutral-800">
        <div className="flex items-center gap-2 min-w-0">
          {onToggleSidebar && (
            <button
              type="button"
              onClick={onToggleSidebar}
              aria-label="收起对话"
              className="shrink-0 rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-neutral-700 dark:hover:text-neutral-300"
            >
              <PanelLeft className="w-5 h-5" />
            </button>
          )}
          <span className="font-medium text-slate-800 dark:text-neutral-100 truncate">对话</span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={clearConversation}
            disabled={messages.length === 0 && !loading}
            className="rounded-lg px-2.5 py-1.5 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50 dark:hover:bg-neutral-700 dark:hover:text-neutral-300"
            aria-label="清除会话"
          >
            清除会话
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="rounded-lg px-2.5 py-1.5 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-neutral-700 dark:hover:text-neutral-300"
          >
            设置
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-2.5 py-1.5 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-neutral-700 dark:hover:text-neutral-300"
              aria-label="关闭对话"
            >
              关闭
            </button>
          )}
        </div>
      </header>
      <div className="relative flex-1 min-w-0 flex flex-col min-h-0">
        <div
          ref={messagesScrollRef}
          className={`flex-1 min-w-0 overflow-y-auto overflow-x-hidden p-5 pb-52 transition-transform duration-300 scrollbar-thin ${isExtractBusy ? '-translate-y-1.5' : ''}`}
        >
          {messages.length === 0 && (
            <p className="text-sm text-slate-500 dark:text-neutral-400">
              在下方输入消息与 AI 对话。请先在设置中配置 LLM。
            </p>
          )}
          <AnimatePresence initial={false}>
            {messages.map((m) => (
              <motion.div
                key={m.id}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.28, ease: 'easeOut' }}
                className={`mb-4 flex min-w-0 ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`min-w-0 max-w-[85%] rounded-3xl px-4 py-3 text-sm transition-all duration-200 hover:translate-x-1 ${
                    m.role === 'user'
                      ? 'bg-blue-500 text-white'
                      : 'bg-white text-neutral-900 shadow-sm border border-slate-100 dark:bg-white dark:text-neutral-900 dark:border-slate-200'
                  }`}
                >
                  {m.role === 'assistant' ? (
                    <div className="chat-markdown min-w-0 break-words overflow-hidden [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
                      <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      components={{
                        p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
                        ul: ({ children }) => <ul className="my-2 list-disc pl-5">{children}</ul>,
                        ol: ({ children }) => <ol className="my-2 list-decimal pl-5">{children}</ol>,
                        li: ({ children }) => <li className="mb-0.5">{children}</li>,
                        code: ({ className, children, ...props }) => {
                          const isBlock = className?.includes('language-')
                          if (isBlock) {
                            return (
                              <pre className="my-2 min-w-0 w-full max-w-full overflow-x-auto rounded-xl bg-slate-800 p-3 text-xs text-slate-100 whitespace-pre">
                                <code {...props} className="block min-w-0">{children}</code>
                              </pre>
                            )
                          }
                          return (
                            <code
                              className="rounded bg-slate-200 px-1.5 py-0.5 text-xs text-slate-800"
                              {...props}
                            >
                              {children}
                            </code>
                          )
                        },
                        pre: ({ children }) => <>{children}</>,
                        h1: ({ children }) => <h1 className="mb-2 mt-3 text-base font-bold text-neutral-900">{children}</h1>,
                        h2: ({ children }) => <h2 className="mb-1.5 mt-2 text-sm font-bold text-neutral-900">{children}</h2>,
                        h3: ({ children }) => <h3 className="mb-1 mt-2 text-sm font-semibold text-neutral-900">{children}</h3>,
                        blockquote: ({ children }) => (
                          <blockquote className="border-l-2 border-slate-300 pl-3 italic text-neutral-600">
                            {children}
                          </blockquote>
                        ),
                        a: ({ href, children }) => (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-blue-600 underline"
                          >
                            {children}
                          </a>
                        ),
                        strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
                      }}
                    >
                      {m.content || ''}
                    </ReactMarkdown>
                  </div>
                  ) : (
                    <div className="whitespace-pre-wrap">{m.content}</div>
                  )}
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
          {loading && messages[messages.length - 1]?.content === '' && (
            <div className="flex justify-start">
              <div className="rounded-3xl bg-white px-4 py-3 text-sm text-neutral-900 shadow-sm border border-slate-100 dark:bg-white dark:border-slate-200">
                思考中…
              </div>
            </div>
          )}
          {error && (
            <p className="mb-2 text-sm text-red-600 dark:text-red-400">{error}</p>
          )}
        </div>
        <div className="absolute bottom-0 left-0 right-0 p-4 pointer-events-none">
          <div className="pointer-events-auto rounded-2xl bg-white shadow-md border border-slate-100 dark:border-slate-200 p-4">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  send()
                }
              }}
              placeholder="输入消息…"
              rows={2}
              className="w-full resize-none rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-neutral-900 transition-all duration-200 focus:border-blue-400 focus:outline-none focus:bg-slate-50/80 focus:shadow-[0_0_0_3px_rgba(59,130,246,0.2),0_0_12px_rgba(59,130,246,0.15)] dark:border-neutral-300 dark:bg-neutral-50 dark:text-neutral-900 dark:focus:bg-neutral-100/80 dark:focus:shadow-[0_0_0_3px_rgba(96,165,250,0.25),0_0_12px_rgba(96,165,250,0.15)]"
            />
            <div className="mt-3 flex justify-between items-center flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExtractToNote}
                  disabled={messages.length === 0 || loading || isExtractBusy}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-neutral-700 hover:bg-slate-50 disabled:opacity-50 active:scale-95 transition-transform duration-150 dark:border-neutral-300 dark:bg-neutral-50 dark:text-neutral-800"
                >
                  整理到笔记
                </button>
                {isExtractBusy && (
                  <div className="flex items-center justify-center" aria-hidden>
                    <svg className="h-4 w-4 animate-spin text-blue-500" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" fill="none" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                    </svg>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2">
                <div ref={modelSelectRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setModelSelectOpen((o) => !o)}
                    className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-neutral-700 hover:bg-slate-50 focus:border-blue-400 focus:outline-none focus:ring-1 focus:ring-blue-400 dark:border-neutral-300 dark:bg-neutral-50 dark:text-neutral-900 dark:hover:bg-neutral-100"
                    title="选择模型"
                  >
                    {llmConfig.providers.length === 0 ? (
                      <span className="text-neutral-500">请先在设置中添加模型</span>
                    ) : (
                      <>
                        <span>
                          {(() => {
                            const p = llmConfig.providers.find(
                              (x) => x.id === (llmConfig.activeId || llmConfig.providers[0]?.id)
                            )
                            return p ? `${PRESET_NAMES[p.preset] ?? p.preset} · ${p.model}` : '选择模型'
                          })()}
                        </span>
                        <ChevronUp
                          className={`h-4 w-4 text-neutral-500 transition-transform ${modelSelectOpen ? '' : 'rotate-180'}`}
                          aria-hidden
                        />
                      </>
                    )}
                  </button>
                  <AnimatePresence>
                    {modelSelectOpen && llmConfig.providers.length > 0 && (
                      <motion.div
                        initial={{ opacity: 0, scale: 0.95 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.95 }}
                        transition={{ duration: 0.15 }}
                        style={{ transformOrigin: 'center bottom' }}
                        className="absolute bottom-full left-1/2 z-50 mb-1 min-w-full -translate-x-1/2 rounded-lg border border-slate-200 bg-white/95 py-1 shadow-xl backdrop-blur dark:border-neutral-600 dark:bg-neutral-800/95"
                      >
                        {llmConfig.providers.map((p) => {
                          const isActive =
                            p.id === (llmConfig.activeId || llmConfig.providers[0]?.id)
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={async () => {
                                try {
                                  await invoke('set_active_llm', { payload: { id: p.id } })
                                  setLlmConfig((c) => ({ ...c, activeId: p.id }))
                                  setModelSelectOpen(false)
                                } catch {
                                  loadLlmConfig()
                                }
                              }}
                              className={`flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm text-neutral-700 hover:bg-blue-50 dark:text-neutral-200 dark:hover:bg-blue-900/30 ${
                                isActive ? 'bg-blue-50/80 dark:bg-blue-900/20' : ''
                              }`}
                            >
                              {isActive ? (
                                <Check className="h-4 w-4 shrink-0 text-blue-500" aria-hidden />
                              ) : (
                                <span className="h-4 w-4 shrink-0" aria-hidden />
                              )}
                              <span>
                                {PRESET_NAMES[p.preset] ?? p.preset} · {p.model}
                              </span>
                            </button>
                          )
                        })}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
                <button
                  type="button"
                  onClick={send}
                  className="rounded-xl bg-blue-500 px-4 py-2 text-sm font-medium text-white hover:bg-blue-600 disabled:opacity-50 active:scale-95 transition-transform duration-150"
                  disabled={!input.trim() || loading}
                >
                  发送
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {extractStep === 'select' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 p-4">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl bg-white shadow-2xl border border-white/10 dark:bg-neutral-800">
            <div className="flex items-center justify-between border-b border-neutral-200 px-6 py-4 dark:border-neutral-700">
              <h3 className="text-lg font-semibold">整理到笔记</h3>
              <button
                type="button"
                onClick={() => setExtractStep(null)}
                className="rounded-lg px-2 py-1 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-700"
              >
                关闭
              </button>
            </div>
            <div className="flex flex-1 flex-col gap-4 overflow-auto p-6 scrollbar-thin">
              <p className="text-sm text-neutral-500 dark:text-neutral-400">
                选择要参与整理的对话轮次（不选则无法继续，可点「使用全部对话」跳过）
              </p>
              <div className="flex flex-col gap-2 max-h-60 overflow-y-auto scrollbar-thin">
                {getTurns(messages).map((turn, i) => {
                  const userMsg = turn.find((m) => m.role === 'user')
                  const asstMsg = turn.find((m) => m.role === 'assistant')
                  const preview =
                    [userMsg?.content.slice(0, 20), asstMsg?.content.slice(0, 20)]
                      .filter(Boolean)
                      .join(' / ') + ((userMsg?.content?.length ?? 0) > 20 || (asstMsg?.content?.length ?? 0) > 20 ? '…' : '')
                  return (
                    <label
                      key={i}
                      className="flex items-center gap-3 rounded-lg border border-neutral-200 px-3 py-2 cursor-pointer hover:bg-neutral-50 dark:border-neutral-600 dark:hover:bg-neutral-700/50"
                    >
                      <input
                        type="checkbox"
                        checked={selectedTurnIndices.has(i)}
                        onChange={() => toggleTurnIndex(i)}
                        className="rounded border-neutral-300"
                      />
                      <span className="text-sm text-neutral-700 dark:text-neutral-300 truncate flex-1">
                        轮次 {i + 1}：{preview || '(空)'}
                      </span>
                    </label>
                  )
                })}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={selectAllTurns}
                  className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-600 dark:bg-neutral-800"
                >
                  全选
                </button>
                <button
                  type="button"
                  onClick={deselectAllTurns}
                  className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-600 dark:bg-neutral-800"
                >
                  取消全选
                </button>
                <button
                  type="button"
                  onClick={handleUseAllMessages}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700"
                >
                  使用全部对话
                </button>
                <button
                  type="button"
                  onClick={handleConfirmTurnSelection}
                  disabled={selectedTurnIndices.size === 0}
                  className="rounded-lg bg-slate-700 px-3 py-1.5 text-sm text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-600"
                >
                  使用以上勾选内容整理
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <AnimatePresence>
        {extractStep === 'modal' && extractModal !== null && !extractModal.extracting && (
          <motion.div
            key="extract-preview-modal"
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
              className="relative z-10 flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl bg-white shadow-2xl border border-white/10 dark:bg-neutral-800"
              style={{
                transformOrigin: extractOrigin
                  ? `${extractOrigin.x}px ${extractOrigin.y}px`
                  : '50% 50%',
              }}
              initial={{ opacity: 0, scale: 0.35 }}
              animate={{
                opacity: 1,
                scale: 1,
                transition: { type: 'spring', stiffness: 300, damping: 25 },
              }}
              exit={{ opacity: 0, scale: 0.35, transition: { duration: 0.2 } }}
            >
              <div className="flex items-center justify-between border-b border-neutral-200 px-6 py-4 dark:border-neutral-700">
                <h3 className="text-lg font-semibold">整理到笔记</h3>
                <button
                  type="button"
                onClick={() => { setExtractOrigin(null); setExtractModal(null); setExtractStep(null) }}
                className="rounded-lg px-2 py-1 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-700"
                >
                  关闭
                </button>
              </div>
            <div className="flex flex-1 flex-col gap-4 overflow-auto p-6 scrollbar-thin">
              <div>
                <label className="mb-1 block text-sm font-medium text-neutral-600 dark:text-neutral-400">
                  保存路径（如 中间件/ES/运维命令）
                </label>
                <input
                  type="text"
                  value={extractModal.path}
                  onChange={(e) =>
                    setExtractModal((m) => (m ? { ...m, path: e.target.value } : m))
                  }
                  className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-600 dark:bg-neutral-900 dark:text-white"
                />
              </div>
              <div className="flex-1 min-h-0">
                <label className="mb-1 block text-sm font-medium text-neutral-600 dark:text-neutral-400">
                  内容（Markdown）
                </label>
                <textarea
                  value={extractModal.markdown}
                  onChange={(e) =>
                    setExtractModal((m) => (m ? { ...m, markdown: e.target.value } : m))
                  }
                  rows={12}
                  className="w-full resize-none rounded-lg border border-neutral-300 bg-white p-3 text-sm dark:border-neutral-600 dark:bg-neutral-900 dark:text-white"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-neutral-200 px-6 py-4 dark:border-neutral-700">
              <button
                type="button"
                onClick={() => { setExtractOrigin(null); setExtractModal(null); setExtractStep(null) }}
                className="rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium dark:border-neutral-600 dark:bg-neutral-800"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleSaveExtract}
                disabled={archiveSaving}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {archiveSaving ? '归档中…' : '保存到笔记'}
              </button>
            </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  )
}
