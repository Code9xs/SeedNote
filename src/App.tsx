import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence } from 'framer-motion'
import Chat from './components/Chat/Chat'
import type { Message } from './components/Chat/Chat'
import Notes from './components/Notes/Notes'
import Settings from './components/Settings/Settings'


const MIN_CHAT_WIDTH = 280
const MAX_CHAT_WIDTH = 600
const DEFAULT_CHAT_WIDTH = 380
const CLICK_THRESHOLD_PX = 5

function App() {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [chatPanelOpen, setChatPanelOpen] = useState(true)
  const [chatWidth, setChatWidth] = useState(DEFAULT_CHAT_WIDTH)
  const [chatMessages, setChatMessages] = useState<Message[]>([])
  const [dragging, setDragging] = useState(false)
  const pendingClickRef = useRef(false)
  const startXRef = useRef(0)
  const startWidthRef = useRef(chatWidth)

  const handleDividerMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      if (!chatPanelOpen) {
        setChatPanelOpen(true)
        return
      }
      pendingClickRef.current = true
      startXRef.current = e.clientX
      startWidthRef.current = chatWidth
    },
    [chatPanelOpen, chatWidth]
  )

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (pendingClickRef.current && Math.abs(e.clientX - startXRef.current) > CLICK_THRESHOLD_PX) {
        pendingClickRef.current = false
        setDragging(true)
      }
      if (dragging) {
        const delta = e.clientX - startXRef.current
        const next = Math.min(MAX_CHAT_WIDTH, Math.max(MIN_CHAT_WIDTH, startWidthRef.current + delta))
        setChatWidth(next)
      }
    }
    const onUp = () => {
      if (pendingClickRef.current) {
        setChatPanelOpen(false)
      }
      pendingClickRef.current = false
      setDragging(false)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [dragging])

  useEffect(() => {
    if (dragging) {
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
      return () => {
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
    }
  }, [dragging])

  useEffect(() => {
    const hideTimeouts = new WeakMap<Element, ReturnType<typeof setTimeout>>()
    const onScroll = (e: Event) => {
      const el = e.target as HTMLElement
      if (!el?.classList?.contains('scrollbar-thin')) return
      el.classList.add('scrollbar-thin-visible')
      const prev = hideTimeouts.get(el)
      if (prev) clearTimeout(prev)
      hideTimeouts.set(
        el,
        setTimeout(() => {
          el.classList.remove('scrollbar-thin-visible')
        }, 800)
      )
    }
    document.addEventListener('scroll', onScroll, true)
    return () => document.removeEventListener('scroll', onScroll, true)
  }, [])

  return (
    <div className="flex h-screen bg-slate-50 text-neutral-900 dark:bg-slate-950 dark:text-neutral-100 p-4 gap-3">
      {chatPanelOpen && (
        <aside
          className="flex shrink-0 flex-col rounded-xl shadow-sm bg-white/80 dark:bg-neutral-900/80 backdrop-blur-md overflow-hidden scrollbar-thin"
          style={{ width: chatWidth }}
        >
          <Chat onOpenSettings={() => setSettingsOpen(true)} messages={chatMessages} setMessages={setChatMessages} />
        </aside>
      )}
      <div
        role="button"
        tabIndex={0}
        onMouseDown={handleDividerMouseDown}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setChatPanelOpen((v) => !v)
          }
        }}
        aria-label={chatPanelOpen ? '收起对话' : '展开对话'}
        className={`flex w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/80 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-neutral-700 dark:hover:text-slate-200 transition-colors ${dragging ? 'bg-blue-400/30 text-blue-700 dark:text-blue-300' : ''}`}
      >
        <span className="text-sm font-medium select-none">
          {chatPanelOpen ? '<' : '>'}
        </span>
      </div>
      <main className="flex min-w-0 flex-1 flex-col rounded-xl shadow-sm bg-white/80 dark:bg-neutral-900/80 backdrop-blur-md overflow-hidden min-h-0 scrollbar-thin">
        <Notes />
      </main>
      <AnimatePresence>
        {settingsOpen && (
          <Settings key="settings-modal" onClose={() => setSettingsOpen(false)} />
        )}
      </AnimatePresence>
    </div>
  )
}

export default App
