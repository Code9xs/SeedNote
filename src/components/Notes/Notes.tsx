import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { AnimatePresence, motion } from 'framer-motion'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism'

type TocItem = { level: number; text: string }

function getHeadings(md: string): TocItem[] {
  const list: TocItem[] = []
  const lines = md.split('\n')
  let inFenced = false
  let fenceChar = ''

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trimStart()
    const leadingSpaces = line.length - trimmed.length

    // 围栏代码块：``` 或 ~~~
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      const match = trimmed.match(/^(`+|~+)/)
      if (match) {
        const close = match[1]
        if (!inFenced) {
          inFenced = true
          fenceChar = close[0]
        } else if (trimmed.startsWith(close) && fenceChar === close[0]) {
          inFenced = false
        }
      }
      continue
    }
    if (inFenced) continue

    // 缩进代码块：行首 4 空格或制表符（CommonMark）
    if (trimmed === '') continue
    if (leadingSpaces >= 4 || line.startsWith('\t')) continue

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/)
    if (headingMatch) {
      list.push({ level: headingMatch[1].length, text: headingMatch[2].trim() })
    }
  }
  return list
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9\u4e00-\u9fa5-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'heading'
}

function flattenToText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flattenToText).join('')
  if (node && typeof node === 'object' && 'props' in node && node.props && typeof node.props === 'object' && 'children' in node.props) {
    return flattenToText((node.props as { children?: React.ReactNode }).children)
  }
  return ''
}

type NoteNode =
  | { type: 'dir'; name: string; children: NoteNode[] }
  | { type: 'file'; name: string; path: string }

function TreeItem({
  node,
  parentLogicalPath,
  selectedPath,
  dragOverDir,
  onSelect,
  onContextMenu,
  onDropOnDir,
  setDragOverDir,
}: {
  node: NoteNode
  parentLogicalPath: string
  selectedPath: string | null
  dragOverDir: string | null
  onSelect: (path: string) => void
  onContextMenu: (e: React.MouseEvent, kind: 'file' | 'dir', logicalPath: string) => void
  onDropOnDir: (fromPath: string, toDirLogical: string) => void
  setDragOverDir: (dir: string | null) => void
}) {
  if (node.type === 'file') {
    const isSelected = selectedPath === node.path
    return (
      <div
        data-tree-item
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('text/plain', node.path)
          e.dataTransfer.effectAllowed = 'move'
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onContextMenu(e, 'file', node.path)
        }}
        className="rounded-lg"
      >
        <button
          type="button"
          onClick={() => onSelect(node.path)}
          className={`w-full truncate rounded-lg px-2 py-1.5 text-left text-sm transition-all duration-200 hover:translate-x-1 ${
            isSelected
              ? 'bg-slate-200/80 dark:bg-neutral-700'
              : 'hover:bg-slate-100 dark:hover:bg-neutral-800'
          }`}
        >
          {node.name}
        </button>
      </div>
    )
  }
  const dirLogicalPath = parentLogicalPath ? `${parentLogicalPath}/${node.name}` : node.name
  const isDragOver = dragOverDir === dirLogicalPath
  return (
    <div className="py-0.5" data-tree-item>
      <div
        className={`rounded-lg px-2 py-0.5 text-xs font-medium text-slate-500 dark:text-neutral-400 transition-all duration-200 hover:translate-x-1 hover:bg-slate-100 dark:hover:bg-neutral-800 ${isDragOver ? 'bg-slate-200/80 dark:bg-neutral-700' : ''}`}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onContextMenu(e, 'dir', dirLogicalPath)
        }}
        onDragOver={(e) => {
          e.preventDefault()
          e.stopPropagation()
          e.dataTransfer.dropEffect = 'move'
          setDragOverDir(dirLogicalPath)
        }}
        onDragLeave={() => setDragOverDir(null)}
        onDrop={(e) => {
          e.preventDefault()
          setDragOverDir(null)
          const fromPath = e.dataTransfer.getData('text/plain')
          if (fromPath && fromPath !== dirLogicalPath) onDropOnDir(fromPath, dirLogicalPath)
        }}
      >
        {node.name}
      </div>
      <div className="pl-2">
        {node.children.map((child) => (
          <TreeItem
            key={child.type === 'dir' ? child.name : child.path}
            node={child}
            parentLogicalPath={dirLogicalPath}
            selectedPath={selectedPath}
            dragOverDir={dragOverDir}
            onSelect={onSelect}
            onContextMenu={onContextMenu}
            onDropOnDir={onDropOnDir}
            setDragOverDir={setDragOverDir}
          />
        ))}
      </div>
    </div>
  )
}

export default function Notes() {
  const [notesRoot, setNotesRoot] = useState('')
  const [tree, setTree] = useState<NoteNode[]>([])
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [content, setContent] = useState('')
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const [showSource, setShowSource] = useState(false)
  const [tocOpen, setTocOpen] = useState(true)
  const [contextMenu, setContextMenu] = useState<{
    x: number
    y: number
    kind: 'file' | 'dir' | 'empty'
    logicalPath: string
  } | null>(null)
  const [dragOverDir, setDragOverDir] = useState<string | null>(null)
  const [archiveToastVisible, setArchiveToastVisible] = useState(false)
  const [archivedPath, setArchivedPath] = useState<string | null>(null)
  const [contentHighlight, setContentHighlight] = useState(false)
  const contextMenuRef = useRef<HTMLDivElement | null>(null)
  const [promptModal, setPromptModal] = useState<{
    type: 'newDir' | 'newNote' | 'newSubDir' | 'newNoteInDir'
    parentPath?: string
    title: string
    placeholder: string
  } | null>(null)
  const [promptInput, setPromptInput] = useState('')
  const promptInputRef = useRef<HTMLInputElement | null>(null)

  const loadTree = useCallback(async () => {
    try {
      const root = await invoke<string>('get_notes_root')
      setNotesRoot(root || '')
      if (!root?.trim()) {
        setTree([])
        return
      }
      const list = await invoke<NoteNode[]>('list_note_tree')
      setTree(list)
    } catch (e) {
      setError(String(e))
      setTree([])
    }
  }, [])

  const loadNote = useCallback(async (path: string) => {
    try {
      const text = await invoke<string>('read_note', { logicalPath: path })
      setContent(text)
      setSelectedPath(path)
      setDirty(false)
      setError('')
    } catch (e) {
      setError(String(e))
    }
  }, [])

  useEffect(() => {
    loadTree()
  }, [loadTree])

  useEffect(() => {
    const onNotesSaved = (e: Event) => {
      const path = (e as CustomEvent<{ path?: string }>).detail?.path ?? null
      loadTree()
      if (path) {
        setArchivedPath(path)
        setArchiveToastVisible(true)
        if (selectedPath === path) {
          loadNote(path)
          setContentHighlight(true)
        }
      }
    }
    window.addEventListener('seednote-notes-saved', onNotesSaved)
    return () => window.removeEventListener('seednote-notes-saved', onNotesSaved)
  }, [loadTree, selectedPath, loadNote])

  useEffect(() => {
    if (!archiveToastVisible) return
    const t = window.setTimeout(() => setArchiveToastVisible(false), 2200)
    return () => window.clearTimeout(t)
  }, [archiveToastVisible])

  useEffect(() => {
    if (!contentHighlight) return
    const t = window.setTimeout(() => setContentHighlight(false), 2500)
    return () => window.clearTimeout(t)
  }, [contentHighlight])

  const saveNote = useCallback(async () => {
    if (!selectedPath || !dirty) return
    try {
      await invoke('save_note', {
        logicalPath: selectedPath,
        content,
      })
      setDirty(false)
      setError('')
    } catch (e) {
      setError(String(e))
    }
  }, [selectedPath, content, dirty])

  const headings = useMemo(() => getHeadings(content), [content])

  const scrollToHeading = useCallback(
    (id: string) => {
      if (showSource) setShowSource(false)
      requestAnimationFrame(() => {
        document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
    },
    [showSource]
  )

  const handleNoteContextMenu = useCallback(
    (e: React.MouseEvent, kind: 'file' | 'dir', logicalPath: string) => {
      e.preventDefault()
      setContextMenu({ x: e.clientX, y: e.clientY, kind, logicalPath })
    },
    []
  )

  const handleDropOnDir = useCallback(
    async (fromPath: string, toDirLogical: string) => {
      try {
        await invoke('move_note', { fromLogical: fromPath, toDirLogical })
        if (selectedPath === fromPath) setSelectedPath(null)
        loadTree()
      } catch (e) {
        setError(String(e))
      }
    },
    [selectedPath, loadTree]
  )

  const runAndCloseMenu = useCallback(
    (fn: () => void | Promise<void>) => {
      const run = async () => {
        try {
          await fn()
          loadTree()
        } catch (e) {
          setError(String(e))
        }
        setContextMenu(null)
      }
      run()
    },
    [loadTree]
  )

  useEffect(() => {
    if (!contextMenu) return
    const close = (e: MouseEvent) => {
      if (contextMenuRef.current?.contains(e.target as Node)) return
      setContextMenu(null)
    }
    const t = setTimeout(() => window.addEventListener('click', close), 0)
    return () => {
      clearTimeout(t)
      window.removeEventListener('click', close)
    }
  }, [contextMenu])

  useEffect(() => {
    if (promptModal) {
      setPromptInput('')
      const id = requestAnimationFrame(() => promptInputRef.current?.focus())
      return () => cancelAnimationFrame(id)
    }
  }, [promptModal])

  const submitPrompt = useCallback(async () => {
    if (!promptModal) return
    const name = promptInput.trim()
    if (!name) return
    setPromptModal(null)
    try {
      if (promptModal.type === 'newDir') {
        await invoke('create_note_dir', { logicalDir: name })
      } else if (promptModal.type === 'newNote') {
        const logical = name.replace(/\.md$/i, '')
        await invoke('create_note', { logicalPath: logical })
        loadNote(logical)
      } else if (promptModal.type === 'newSubDir' && promptModal.parentPath !== undefined) {
        await invoke('create_note_dir', { logicalDir: `${promptModal.parentPath}/${name}`.replace(/\/+/g, '/') })
      } else if (promptModal.type === 'newNoteInDir' && promptModal.parentPath !== undefined) {
        const logical = `${promptModal.parentPath}/${name}`.replace(/\.md$/i, '').replace(/\/+/g, '/')
        await invoke('create_note', { logicalPath: logical })
        loadNote(logical)
      }
      loadTree()
    } catch (e) {
      setError(String(e))
    }
  }, [promptModal, promptInput, loadTree, loadNote])

  return (
    <div className="flex h-full flex-col min-h-0">
      <header className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-3 dark:border-neutral-800">
        <span className="font-medium text-slate-800 dark:text-neutral-100">笔记</span>
        {notesRoot && (
          <span className="max-w-[240px] truncate text-xs text-slate-500 dark:text-neutral-400" title={notesRoot}>
            {notesRoot}
          </span>
        )}
      </header>
      <div className="flex flex-1 min-h-0">
        <aside
          className="w-56 shrink-0 overflow-y-auto border-r border-slate-100 dark:border-neutral-800 py-3 pl-4 pr-2 bg-white/80 dark:bg-neutral-900/80 backdrop-blur-md scrollbar-thin"
          onContextMenu={(e) => {
            if (!notesRoot?.trim()) return
            const target = e.target as HTMLElement
            if (target.closest('[data-tree-item]')) return
            e.preventDefault()
            setContextMenu({ x: e.clientX, y: e.clientY, kind: 'empty', logicalPath: '' })
          }}
        >
          {!notesRoot?.trim() ? (
            <p className="text-sm text-slate-500 dark:text-neutral-400">请在设置中配置笔记根目录</p>
          ) : (
            <>
              <p className="mb-2 text-xs text-slate-400 dark:text-neutral-500">右键空白处：新建目录 / 新建笔记</p>
              {tree.map((node) => (
                <TreeItem
                  key={node.type === 'dir' ? node.name : node.path}
                  node={node}
                  parentLogicalPath=""
                  selectedPath={selectedPath}
                  dragOverDir={dragOverDir}
                  onSelect={loadNote}
                  onContextMenu={handleNoteContextMenu}
                  onDropOnDir={handleDropOnDir}
                  setDragOverDir={setDragOverDir}
                />
              ))}
            </>
          )}
        </aside>
        <div className="relative flex flex-1 flex-col min-w-0 min-h-0">
          {archiveToastVisible && (
            <div
              className="absolute top-4 left-1/2 z-10 -translate-x-1/2 rounded-xl bg-slate-800 px-4 py-2.5 text-sm font-medium text-white shadow-lg animate-[fadeIn_0.25s_ease-out] dark:bg-slate-700"
              role="status"
              aria-live="polite"
            >
              知识已归档
            </div>
          )}
          {selectedPath && (
            <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-2.5 dark:border-neutral-800">
              <span className="min-w-0 truncate text-sm text-slate-500 dark:text-neutral-400">
                {selectedPath}
              </span>
              <button
                type="button"
                onClick={() => setShowSource((v) => !v)}
                className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-neutral-400 dark:hover:bg-neutral-700"
              >
                {showSource ? '预览' : '源代码'}
              </button>
            </div>
          )}
          <div className="flex flex-1 min-h-0 overflow-hidden">
            {selectedPath && (
              <div
                className={`shrink-0 border-r border-slate-100 dark:border-neutral-800 flex flex-col bg-slate-50/50 dark:bg-neutral-800/30 ${
                  tocOpen ? 'w-48' : 'w-9'
                }`}
              >
                <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-2 py-1.5 dark:border-neutral-800">
                  {tocOpen ? (
                    <>
                      <span className="text-xs font-medium text-slate-600 dark:text-neutral-400">
                        目录
                      </span>
                      <button
                        type="button"
                        onClick={() => setTocOpen(false)}
                        className="rounded-lg p-1 text-slate-500 hover:bg-slate-200/80 dark:hover:bg-neutral-600"
                        title="收起目录"
                      >
                        <span className="text-xs">◀</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setTocOpen(true)}
                      className="flex items-center gap-0.5 rounded-lg p-1.5 text-slate-500 hover:bg-slate-200/80 dark:hover:bg-neutral-600"
                      title="展开目录"
                    >
                      <span className="text-xs">▶</span>
                      <span className="text-xs">目录</span>
                    </button>
                  )}
                </div>
                {tocOpen && (
                  <nav className="min-h-0 flex-1 overflow-y-auto p-2 scrollbar-thin">
                    {headings.length === 0 ? (
                      <p className="text-xs text-slate-400 dark:text-neutral-500">无标题</p>
                    ) : (
                      <ul className="space-y-0.5 text-xs">
                        {headings.map((h, i) => (
                          <li
                            key={i}
                            style={{ paddingLeft: (h.level - 1) * 8 }}
                            className="truncate"
                          >
                            <button
                              type="button"
                              onClick={() => scrollToHeading(slug(h.text))}
                              className="w-full text-left text-slate-600 hover:text-slate-900 hover:underline dark:text-neutral-400 dark:hover:text-neutral-100"
                            >
                              {h.text}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </nav>
                )}
              </div>
            )}
            <div className="flex flex-1 flex-col overflow-hidden p-5 min-w-0 min-h-0">
            {error && (
              <p className="mb-2 text-sm text-red-600 dark:text-red-400">{error}</p>
            )}
            {showSource ? (
              <>
                <textarea
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value)
                    setDirty(true)
                  }}
                  onBlur={saveNote}
                  placeholder="选择左侧笔记或从对话整理后在此编辑"
                  className="min-h-0 flex-1 w-full resize-none rounded-xl border border-slate-200 bg-white p-4 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-600 dark:bg-neutral-900 dark:text-white"
                />
                {dirty && (
                  <button
                    type="button"
                    onClick={saveNote}
                    className="mt-2 self-end rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
                  >
                    保存
                  </button>
                )}
              </>
            ) : (
              <div
                className={`notes-markdown min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 text-sm leading-[1.7] scrollbar-thin dark:border-neutral-800 dark:bg-neutral-900 ${contentHighlight && selectedPath === archivedPath ? 'note-breathe-glow' : ''}`}
              >
                <AnimatePresence mode="wait">
                  <motion.div
                    key={selectedPath ?? 'empty'}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.3 }}
                    className="min-h-full"
                  >
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      components={{
                    p: ({ children }) => (
                      <p className="mb-3 last:mb-0 leading-[1.7] text-neutral-800 dark:text-neutral-200">
                        {children}
                      </p>
                    ),
                    ul: ({ children }) => (
                      <ul className="my-3 list-disc pl-6 leading-[1.7]">{children}</ul>
                    ),
                    ol: ({ children }) => (
                      <ol className="my-3 list-decimal pl-6 leading-[1.7]">{children}</ol>
                    ),
                    li: ({ children }) => (
                      <li className="mb-1.5 leading-[1.7]">{children}</li>
                    ),
                    code: ({ className, children, ...props }) => {
                      const match = /language-(\w+)/.exec(className ?? '')
                      const isBlock = !!match
                      if (isBlock) {
                        const lang = match[1]
                        return (
                          <SyntaxHighlighter
                            language={lang}
                            style={oneDark}
                            PreTag="div"
                            customStyle={{
                              margin: '0.75rem 0',
                              padding: '1.25rem 1.5rem',
                              borderRadius: '0.75rem',
                              background: '#1f2937',
                              fontSize: '0.8125rem',
                              lineHeight: 1.6,
                            }}
                            codeTagProps={{ style: { fontFamily: 'ui-monospace, monospace' } }}
                            showLineNumbers={false}
                          >
                            {String(children).replace(/\n$/, '')}
                          </SyntaxHighlighter>
                        )
                      }
                      return (
                        <code
                          className="rounded bg-slate-200 px-1.5 py-0.5 text-[0.8125rem] dark:bg-neutral-700 dark:text-neutral-200"
                          {...props}
                        >
                          {children}
                        </code>
                      )
                    },
                    pre: ({ children }) => <>{children}</>,
                    h1: ({ children }) => (
                      <h1
                        id={slug(flattenToText(children))}
                        className="mb-2 mt-4 text-lg font-bold leading-tight scroll-mt-4 text-neutral-900 dark:text-neutral-100"
                      >
                        {children}
                      </h1>
                    ),
                    h2: ({ children }) => (
                      <h2
                        id={slug(flattenToText(children))}
                        className="mb-1.5 mt-3 text-base font-bold leading-tight scroll-mt-4 text-neutral-900 dark:text-neutral-100"
                      >
                        {children}
                      </h2>
                    ),
                    h3: ({ children }) => (
                      <h3
                        id={slug(flattenToText(children))}
                        className="mb-1 mt-3 text-sm font-semibold leading-tight scroll-mt-4 text-neutral-900 dark:text-neutral-100"
                      >
                        {children}
                      </h3>
                    ),
                    h4: ({ children }) => (
                      <h4
                        id={slug(flattenToText(children))}
                        className="mb-1 mt-2 text-sm font-semibold leading-tight scroll-mt-4 text-neutral-900 dark:text-neutral-100"
                      >
                        {children}
                      </h4>
                    ),
                    h5: ({ children }) => (
                      <h5
                        id={slug(flattenToText(children))}
                        className="mb-1 mt-2 text-sm font-medium leading-tight scroll-mt-4 text-neutral-900 dark:text-neutral-100"
                      >
                        {children}
                      </h5>
                    ),
                    h6: ({ children }) => (
                      <h6
                        id={slug(flattenToText(children))}
                        className="mb-1 mt-2 text-xs font-medium leading-tight scroll-mt-4 text-neutral-900 dark:text-neutral-100"
                      >
                        {children}
                      </h6>
                    ),
                    blockquote: ({ children }) => (
                      <blockquote className="my-3 border-l-2 border-slate-300 pl-4 italic leading-[1.7] text-neutral-600 dark:border-neutral-500 dark:text-neutral-400">
                        {children}
                      </blockquote>
                    ),
                    a: ({ href, children }) => (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-600 underline dark:text-blue-400"
                      >
                        {children}
                      </a>
                    ),
                    strong: ({ children }) => (
                      <strong className="font-semibold">{children}</strong>
                    ),
                      }}
                    >
                      {content || ''}
                    </ReactMarkdown>
                  </motion.div>
                </AnimatePresence>
              </div>
            )}
            </div>
          </div>
        </div>
      </div>

      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="fixed z-50 min-w-[140px] rounded-lg border border-slate-200 bg-white py-1 shadow-lg dark:border-neutral-600 dark:bg-neutral-800"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.kind === 'empty' && (
            <>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-100 dark:text-neutral-200 dark:hover:bg-neutral-700"
                onClick={() => {
                  setContextMenu(null)
                  setPromptModal({
                    type: 'newDir',
                    title: '新建目录',
                    placeholder: '可含 / 表示多级，如 分类/子类',
                  })
                }}
              >
                新建目录
              </button>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-100 dark:text-neutral-200 dark:hover:bg-neutral-700"
                onClick={() => {
                  setContextMenu(null)
                  setPromptModal({
                    type: 'newNote',
                    title: '新建笔记',
                    placeholder: '可含 / 表示路径，如 分类/笔记名',
                  })
                }}
              >
                新建笔记
              </button>
            </>
          )}
          {contextMenu.kind === 'file' && (
            <>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-100 dark:text-neutral-200 dark:hover:bg-neutral-700"
                onClick={() => {
                  runAndCloseMenu(async () => {
                    await invoke('delete_note', { logicalPath: contextMenu.logicalPath })
                    if (selectedPath === contextMenu.logicalPath) setSelectedPath(null)
                  })
                }}
              >
                删除
              </button>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-100 dark:text-neutral-200 dark:hover:bg-neutral-700"
                onClick={() => {
                  navigator.clipboard.writeText(contextMenu.logicalPath)
                  setContextMenu(null)
                }}
              >
                复制路径
              </button>
            </>
          )}
          {contextMenu.kind === 'dir' && (
            <>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-100 dark:text-neutral-200 dark:hover:bg-neutral-700"
                onClick={() => {
                  setContextMenu(null)
                  setPromptModal({
                    type: 'newSubDir',
                    parentPath: contextMenu.logicalPath,
                    title: '新建子目录',
                    placeholder: '输入子目录名',
                  })
                }}
              >
                新建子目录
              </button>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-100 dark:text-neutral-200 dark:hover:bg-neutral-700"
                onClick={() => {
                  setContextMenu(null)
                  setPromptModal({
                    type: 'newNoteInDir',
                    parentPath: contextMenu.logicalPath,
                    title: '新建笔记',
                    placeholder: '输入笔记名',
                  })
                }}
              >
                新建笔记
              </button>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-left text-sm text-red-600 hover:bg-slate-100 dark:text-red-400 dark:hover:bg-neutral-700"
                onClick={() => {
                  runAndCloseMenu(() => invoke('delete_note_dir', { logicalDir: contextMenu.logicalPath }))
                }}
              >
                删除空目录
              </button>
            </>
          )}
        </div>
      )}

      {promptModal && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30"
          onClick={() => setPromptModal(null)}
        >
          <div
            className="w-[320px] rounded-xl border border-slate-200 bg-white p-4 shadow-xl dark:border-neutral-600 dark:bg-neutral-800"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="mb-3 text-sm font-medium text-slate-800 dark:text-neutral-100">{promptModal.title}</p>
            <input
              ref={promptInputRef}
              type="text"
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitPrompt()
                if (e.key === 'Escape') setPromptModal(null)
              }}
              placeholder={promptModal.placeholder}
              className="mb-4 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-600 dark:bg-neutral-900 dark:text-white"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPromptModal(null)}
                className="rounded-lg px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:text-neutral-400 dark:hover:bg-neutral-700"
              >
                取消
              </button>
              <button
                type="button"
                onClick={submitPrompt}
                disabled={!promptInput.trim()}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 disabled:hover:bg-blue-600"
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
