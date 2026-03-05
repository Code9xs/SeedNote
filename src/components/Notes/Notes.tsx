import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { invoke } from '@tauri-apps/api/core'
import { AnimatePresence, motion } from 'framer-motion'
import NoteMilkdownEditor, { type NoteMilkdownEditorRef } from './NoteMilkdownEditor'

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

type NoteNode =
  | { type: 'dir'; name: string; children: NoteNode[] }
  | { type: 'file'; name: string; path: string }

interface NoteSearchHit {
  path: string
  title: string
  snippet: string
  score: number
  matched_term: string
  matched_index: number
  matched_occurrence: number
}

interface PendingLocate {
  path: string
  term: string
  index: number
  occurrence: number
  attempts: number
}

function findAllMatchIndices(text: string, term: string): number[] {
  const out: number[] = []
  if (!term) return out
  let pos = 0
  while (pos <= text.length - term.length) {
    const idx = text.indexOf(term, pos)
    if (idx < 0) break
    out.push(idx)
    pos = idx + term.length
  }
  return out
}

function TreeItem({
  node,
  parentLogicalPath,
  selectedPath,
  dragOverDir,
  onSelect,
  onContextMenu,
  onDropOnDir,
  setDragOverDir,
  draggedPathRef,
}: {
  node: NoteNode
  parentLogicalPath: string
  selectedPath: string | null
  dragOverDir: string | null
  onSelect: (path: string) => void
  onContextMenu: (e: React.MouseEvent, kind: 'file' | 'dir', logicalPath: string) => void
  onDropOnDir: (fromPath: string, toDirLogical: string) => void
  setDragOverDir: (dir: string | null) => void
  draggedPathRef: React.MutableRefObject<string | null>
}) {
  if (node.type === 'file') {
    const isSelected = selectedPath === node.path
    return (
      <div
        data-tree-item
        draggable
        onDragStart={(e) => {
          draggedPathRef.current = node.path
          e.dataTransfer.setData('text/plain', node.path)
          e.dataTransfer.effectAllowed = 'move'
        }}
        onDragEnd={() => {
          draggedPathRef.current = null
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
  const dragHandlers = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      setDragOverDir(dirLogicalPath)
    },
    onDragLeave: (e: React.DragEvent) => {
      const related = e.relatedTarget as Node | null
      if (!related || !e.currentTarget.contains(related)) setDragOverDir(null)
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      setDragOverDir(null)
      const fromPath = draggedPathRef.current ?? e.dataTransfer.getData('text/plain')
      if (fromPath && fromPath !== dirLogicalPath) onDropOnDir(fromPath, dirLogicalPath)
      draggedPathRef.current = null
    },
  }
  return (
    <div
      className="py-0.5"
      data-tree-item
      {...dragHandlers}
    >
      <div
        className={`rounded-lg px-2 py-0.5 text-xs font-medium text-slate-500 dark:text-neutral-400 transition-all duration-200 hover:translate-x-1 hover:bg-slate-100 dark:hover:bg-neutral-800 ${isDragOver ? 'bg-slate-200/80 dark:bg-neutral-700' : ''}`}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onContextMenu(e, 'dir', dirLogicalPath)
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
            draggedPathRef={draggedPathRef}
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
  const [searchQuery, setSearchQuery] = useState('')
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchResults, setSearchResults] = useState<NoteSearchHit[]>([])
  const [showSource, setShowSource] = useState(false)
  const [tocOpen, setTocOpen] = useState(true)
  const [contextMenu, setContextMenu] = useState<{
    x: number
    y: number
    kind: 'file' | 'dir' | 'empty'
    logicalPath: string
  } | null>(null)
  const [dragOverDir, setDragOverDir] = useState<string | null>(null)
  const draggedPathRef = useRef<string | null>(null)
  const [archiveToastVisible, setArchiveToastVisible] = useState(false)
  const [archivedPath, setArchivedPath] = useState<string | null>(null)
  const [autoSavedAt, setAutoSavedAt] = useState<number | null>(null)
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
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const sourceTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const pendingLocateRef = useRef<PendingLocate | null>(null)
  const activeFlashElsRef = useRef<HTMLElement[]>([])
  const [locateTick, setLocateTick] = useState(0)
  const noteEditorRef = useRef<NoteMilkdownEditorRef | null>(null)
  const noteScrollContainerRef = useRef<HTMLDivElement | null>(null)
  const selectedPathRef = useRef<string | null>(selectedPath)
  const saveDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 上次保存的完整内容，用于避免编辑器重复触发 onMarkdownChange 时在「保存/已保存」间来回切换 */
  const lastSavedContentRef = useRef<string>('')

  useEffect(() => {
    selectedPathRef.current = selectedPath
    setAutoSavedAt(null)
    if (saveDebounceRef.current) {
      clearTimeout(saveDebounceRef.current)
      saveDebounceRef.current = null
    }
  }, [selectedPath])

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
      lastSavedContentRef.current = text
      setSelectedPath(path)
      setDirty(false)
      setError('')
    } catch (e) {
      setError(String(e))
    }
  }, [])

  const clearFlashOverlays = useCallback(() => {
    for (const el of activeFlashElsRef.current) {
      el.remove()
    }
    activeFlashElsRef.current = []
  }, [])

  const flashRange = useCallback((range: Range) => {
    clearFlashOverlays()
    const rects = Array.from(range.getClientRects())
    if (rects.length === 0) return
    const created: HTMLElement[] = []
    for (const rect of rects) {
      if (rect.width <= 0 || rect.height <= 0) continue
      const el = document.createElement('span')
      el.className = 'search-hit-flash-overlay'
      el.style.left = `${rect.left}px`
      el.style.top = `${rect.top}px`
      el.style.width = `${rect.width}px`
      el.style.height = `${rect.height}px`
      document.body.appendChild(el)
      created.push(el)
    }
    activeFlashElsRef.current = created
    window.setTimeout(() => {
      clearFlashOverlays()
    }, 1600)
  }, [clearFlashOverlays])

  useEffect(() => {
    return () => {
      clearFlashOverlays()
    }
  }, [clearFlashOverlays])

  useEffect(() => {
    loadTree()
  }, [loadTree])

  useEffect(() => {
    const onKeydown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchInputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeydown)
    return () => window.removeEventListener('keydown', onKeydown)
  }, [])

  useEffect(() => {
    const q = searchQuery.trim()
    if (!q || !notesRoot.trim()) {
      setSearchResults([])
      setSearchLoading(false)
      return
    }
    let cancelled = false
    setSearchLoading(true)
    const timer = setTimeout(async () => {
      try {
        const results = await invoke<NoteSearchHit[]>('search_notes', {
          payload: { query: q, limit: 30 },
        })
        if (!cancelled) setSearchResults(results)
      } catch (e) {
        if (!cancelled) {
          setSearchResults([])
          setError(String(e))
        }
      } finally {
        if (!cancelled) setSearchLoading(false)
      }
    }, 200)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [searchQuery, notesRoot])

  useEffect(() => {
    const pending = pendingLocateRef.current
    if (!pending || pending.path !== selectedPath) return
    const term = pending.term.trim()
    if (!term) {
      pendingLocateRef.current = null
      return
    }
    const lowerTerm = term.toLowerCase()
    const timer = window.setTimeout(() => {
      if (showSource && sourceTextareaRef.current) {
        const textarea = sourceTextareaRef.current
        const lowerContent = content.toLowerCase()
        let idx = pending.index
        if (
          idx < 0 ||
          idx >= content.length ||
          lowerContent.slice(idx, idx + lowerTerm.length) !== lowerTerm
        ) {
          idx = lowerContent.indexOf(lowerTerm)
        }
        if (idx >= 0) {
          textarea.focus()
          textarea.setSelectionRange(idx, idx + term.length)
          const lines = content.slice(0, idx).split('\n').length - 1
          const lineHeight = Number.parseFloat(getComputedStyle(textarea).lineHeight || '20') || 20
          textarea.scrollTop = Math.max(0, (lines - 3) * lineHeight)
          pendingLocateRef.current = null
        } else {
          pending.attempts += 1
          if (pending.attempts <= 15) setLocateTick((v) => v + 1)
          else pendingLocateRef.current = null
        }
        return
      }

      const container = noteScrollContainerRef.current
      if (!container) return
      const proseMirrors = Array.from(container.querySelectorAll<HTMLElement>('.ProseMirror')).filter(
        (el) => el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden'
      )

      let located = false
      for (const proseRoot of proseMirrors) {
        const walker = document.createTreeWalker(proseRoot, NodeFilter.SHOW_TEXT)
        const segments: Array<{ node: Text; start: number; end: number }> = []
        let flat = ''
        let n: Node | null = walker.nextNode()
        while (n) {
          if (n.nodeType === Node.TEXT_NODE) {
            const node = n as Text
            const val = node.nodeValue ?? ''
            if (val.length > 0) {
              const start = flat.length
              flat += val
              segments.push({ node, start, end: flat.length })
            }
          }
          n = walker.nextNode()
        }
        const flatLc = flat.toLowerCase()
        const renderMatches = findAllMatchIndices(flatLc, lowerTerm)
        if (renderMatches.length === 0) continue

        const rawLc = content.toLowerCase()
        const rawMatches = findAllMatchIndices(rawLc, lowerTerm)
        let targetIdx = renderMatches[Math.min(pending.occurrence, renderMatches.length - 1)]
        if (pending.index >= 0 && content.length > 0) {
          const ratio = pending.index / content.length
          targetIdx = renderMatches.reduce((best, cur) => {
            const bestDelta = Math.abs(best / Math.max(1, flat.length) - ratio)
            const curDelta = Math.abs(cur / Math.max(1, flat.length) - ratio)
            return curDelta < bestDelta ? cur : best
          }, targetIdx)
          if (rawMatches.length > 0 && renderMatches.length > 1) {
            const occRatio = pending.occurrence / Math.max(1, rawMatches.length - 1)
            const ratioPick = renderMatches[Math.round(occRatio * (renderMatches.length - 1))]
            if (Math.abs(ratioPick - targetIdx) > term.length * 4) {
              targetIdx = ratioPick
            }
          }
        }

        const mapOffset = (offset: number): { node: Text; offset: number } | null => {
          for (const seg of segments) {
            if (offset >= seg.start && offset <= seg.end) {
              return { node: seg.node, offset: offset - seg.start }
            }
          }
          const last = segments[segments.length - 1]
          if (!last) return null
          return { node: last.node, offset: last.end - last.start }
        }

        const startPos = mapOffset(targetIdx)
        const endPos = mapOffset(targetIdx + term.length)
        if (!startPos || !endPos) continue

        const range = document.createRange()
        range.setStart(startPos.node, startPos.offset)
        range.setEnd(endPos.node, endPos.offset)
        ;((startPos.node.parentElement as HTMLElement | null) ?? proseRoot).scrollIntoView({ behavior: 'smooth', block: 'center' })
        requestAnimationFrame(() => flashRange(range))
        pendingLocateRef.current = null
        located = true
        break
      }

      if (!located) {
        pending.attempts += 1
        if (pending.attempts <= 15) setLocateTick((v) => v + 1)
        else pendingLocateRef.current = null
      }
    }, 90)
    return () => window.clearTimeout(timer)
  }, [content, selectedPath, showSource, locateTick])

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
    const toSave = noteEditorRef.current?.getMarkdown?.() ?? content
    try {
      await invoke('save_note', {
        logicalPath: selectedPath,
        content: toSave,
      })
      setContent(toSave)
      lastSavedContentRef.current = toSave
      setDirty(false)
      setError('')
    } catch (e) {
      setError(String(e))
    }
  }, [selectedPath, content, dirty])

  /** 内容变更后 2s 防抖自动保存，保存完成后延后更新 UI 状态，避免打断输入/选区 */
  const AUTO_SAVE_DEBOUNCE_MS = 2000
  const scheduleAutoSave = useCallback(() => {
    if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current)
    saveDebounceRef.current = setTimeout(async () => {
      saveDebounceRef.current = null
      const path = selectedPathRef.current
      if (!path) return
      const toSave = noteEditorRef.current?.getMarkdown?.()
      if (toSave == null) return
      try {
        await invoke('save_note', { logicalPath: path, content: toSave })
        lastSavedContentRef.current = toSave
        /* 不在此处 setContent，避免触发重渲染打断编辑器焦点/选区；content 会在下次输入时由 onMarkdownChange 同步 */
        requestAnimationFrame(() => {
          setContent(toSave)
          setDirty(false)
          setError('')
          setAutoSavedAt(Date.now())
        })
      } catch (e) {
        setError(String(e))
      }
    }, AUTO_SAVE_DEBOUNCE_MS)
  }, [])

  useEffect(() => {
    return () => {
      if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current)
    }
  }, [])

  useEffect(() => {
    if (autoSavedAt == null) return
    const t = setTimeout(() => setAutoSavedAt(null), 2000)
    return () => clearTimeout(t)
  }, [autoSavedAt])

  /** 稳定引用，避免 useEditor 依赖变化导致每次输入后编辑器被销毁重建（只能输入一个字符即被打断） */
  const onMarkdownChange = useCallback((md: string) => {
    if (md === lastSavedContentRef.current) return
    setContent(md)
    setDirty(true)
    setAutoSavedAt(null)
    scheduleAutoSave()
  }, [scheduleAutoSave])

  /** 禁止编辑时笔记窗口被 ProseMirror scrollIntoView 自动上移：输入/按键/IME 后一段时间内的滚动视为程序触发并还原 */
  const noteScrollSavedTopRef = useRef<number>(0)
  const noteScrollRestoringRef = useRef<boolean>(false)
  const noteScrollLastInputAtRef = useRef<number>(0)
  useEffect(() => {
    const el = noteScrollContainerRef.current
    if (!el) return
    const INPUT_TO_SCROLL_MS = 700
    const markInput = () => {
      noteScrollLastInputAtRef.current = Date.now()
    }
    const onScroll = () => {
      if (noteScrollRestoringRef.current) {
        noteScrollRestoringRef.current = false
        return
      }
      if (Date.now() - noteScrollLastInputAtRef.current > INPUT_TO_SCROLL_MS) {
        noteScrollSavedTopRef.current = el.scrollTop
        return
      }
      noteScrollRestoringRef.current = true
      el.scrollTop = noteScrollSavedTopRef.current
      requestAnimationFrame(() => {
        if (el.scrollTop !== noteScrollSavedTopRef.current) {
          el.scrollTop = noteScrollSavedTopRef.current
        }
      })
    }
    el.addEventListener('keydown', markInput, true)
    el.addEventListener('input', markInput, true)
    el.addEventListener('compositionend', markInput, true)
    el.addEventListener('compositionstart', markInput, true)
    el.addEventListener('scroll', onScroll, { passive: true })
    noteScrollSavedTopRef.current = el.scrollTop
    return () => {
      el.removeEventListener('keydown', markInput, true)
      el.removeEventListener('input', markInput, true)
      el.removeEventListener('compositionend', markInput, true)
      el.removeEventListener('compositionstart', markInput, true)
      el.removeEventListener('scroll', onScroll)
    }
  }, [])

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
        await invoke('move_note', { from_logical: fromPath, to_dir_logical: toDirLogical })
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

  const handleSelectSearchResult = useCallback(
    async (hit: NoteSearchHit) => {
      pendingLocateRef.current = {
        path: hit.path,
        term: hit.matched_term || searchQuery.trim(),
        index: hit.matched_index ?? -1,
        occurrence: hit.matched_occurrence ?? 0,
        attempts: 0,
      }
      await loadNote(hit.path)
      setLocateTick((v) => v + 1)
      setSearchQuery('')
      setSearchResults([])
    },
    [loadNote, searchQuery]
  )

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
      <div className="shrink-0 border-b border-slate-100 px-5 py-3 dark:border-neutral-800">
        <input
          ref={searchInputRef}
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          disabled={!notesRoot?.trim()}
          placeholder="搜索笔记（标题 / 路径 / 正文），Cmd/Ctrl+K 聚焦"
          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:cursor-not-allowed disabled:bg-slate-100 dark:border-neutral-600 dark:bg-neutral-900 dark:text-white dark:disabled:bg-neutral-800"
        />
        {searchQuery.trim() && (
          <div className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white dark:border-neutral-700 dark:bg-neutral-900">
            {searchLoading ? (
              <p className="px-3 py-2 text-sm text-slate-500 dark:text-neutral-400">搜索中...</p>
            ) : searchResults.length === 0 ? (
              <p className="px-3 py-2 text-sm text-slate-500 dark:text-neutral-400">没有匹配结果</p>
            ) : (
              searchResults.map((hit) => (
                <button
                  key={hit.path}
                  type="button"
                  onClick={() => handleSelectSearchResult(hit)}
                  className={`block w-full border-b border-slate-100 px-3 py-2 text-left last:border-b-0 hover:bg-slate-50 dark:border-neutral-800 dark:hover:bg-neutral-800 ${
                    selectedPath === hit.path ? 'bg-slate-100 dark:bg-neutral-800' : ''
                  }`}
                >
                  <div className="truncate text-sm font-medium text-slate-800 dark:text-neutral-100">{hit.path}</div>
                  <div className="mt-0.5 line-clamp-2 text-xs text-slate-500 dark:text-neutral-400">
                    {hit.snippet || hit.title}
                  </div>
                </button>
              ))
            )}
          </div>
        )}
      </div>
      <div className="flex flex-1 min-h-0">
        <aside
          className="w-56 shrink-0 overflow-y-auto border-r border-slate-100 dark:border-neutral-800 py-3 pl-4 pr-2 bg-white/80 dark:bg-neutral-900/80 backdrop-blur-md scrollbar-thin"
          onDragOver={(e) => {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
          }}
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
                  draggedPathRef={draggedPathRef}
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
                  ref={sourceTextareaRef}
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value)
                    setDirty(true)
                  }}
                  onBlur={saveNote}
                  placeholder="选择左侧笔记或从对话整理后在此编辑"
                  className="min-h-0 flex-1 w-full resize-none rounded-xl border border-slate-200 bg-white p-4 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-600 dark:bg-neutral-900 dark:text-white"
                />
                <div className="mt-2 flex min-h-[2.5rem] items-center justify-end">
                  {(dirty || autoSavedAt != null) && (
                    <button
                      type="button"
                      onClick={dirty ? saveNote : undefined}
                      disabled={!dirty}
                      className={`rounded-lg px-4 py-2 text-sm font-medium ${
                        !dirty && autoSavedAt != null
                          ? 'bg-slate-200 text-slate-600 dark:bg-slate-600 dark:text-slate-300 cursor-default'
                          : 'bg-blue-600 text-white hover:bg-blue-700'
                      }`}
                    >
                      {dirty ? '保存' : '已保存'}
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <div
                  ref={noteScrollContainerRef}
                  className={`notes-markdown min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 text-sm leading-[1.7] scrollbar-thin dark:border-neutral-800 dark:bg-neutral-900 ${contentHighlight && selectedPath === archivedPath ? 'note-breathe-glow' : ''}`}
                >
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={selectedPath ?? 'empty'}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.3 }}
                      className="min-h-full [&_[data-milkdown-root]]:min-h-full [&_.milkdown]:min-h-full"
                    >
                      <NoteMilkdownEditor
                        content={content}
                        onMarkdownChange={onMarkdownChange}
                        editorRef={noteEditorRef}
                      />
                    </motion.div>
                  </AnimatePresence>
                </div>
                {/* 固定高度占位，避免保存按钮显隐时整行高度变化导致闪烁 */}
                <div className="mt-2 flex min-h-[2.5rem] items-center justify-end">
                  {(dirty || autoSavedAt != null) && (
                    <button
                      type="button"
                      onClick={dirty ? saveNote : undefined}
                      disabled={!dirty}
                      className={`rounded-lg px-4 py-2 text-sm font-medium ${
                        !dirty && autoSavedAt != null
                          ? 'bg-slate-200 text-slate-600 dark:bg-slate-600 dark:text-slate-300 cursor-default'
                          : 'bg-blue-600 text-white hover:bg-blue-700'
                      }`}
                    >
                      {dirty ? '保存' : '已保存'}
                    </button>
                  )}
                </div>
              </>
            )}
            </div>
          </div>
        </div>
      </div>

      {contextMenu &&
        createPortal(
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
          </div>,
          document.body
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
