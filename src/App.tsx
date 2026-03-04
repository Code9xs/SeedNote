import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { PanelLeft } from 'lucide-react'
import Chat from './components/Chat/Chat'
import type { Message } from './components/Chat/Chat'
import Notes from './components/Notes/Notes'
import Settings from './components/Settings/Settings'

const SIDEBAR_WIDTH = 500
const EDGE_HIT_WIDTH = 10
const EDGE_PILL_HEIGHT = 80

function App() {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [isSidebarOpen, setIsSidebarOpen] = useState(true)
  const [edgeHover, setEdgeHover] = useState(false)
  const [chatMessages, setChatMessages] = useState<Message[]>([])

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
    <div className="flex h-screen bg-slate-50 text-neutral-900 dark:bg-slate-950 dark:text-neutral-100 p-4 gap-2">
      {!isSidebarOpen ? (
        <>
          <div
            className="relative flex shrink-0 items-center justify-center"
            style={{ width: EDGE_HIT_WIDTH }}
            onMouseEnter={() => setEdgeHover(true)}
            onMouseLeave={() => setEdgeHover(false)}
          >
            <button
              type="button"
              onClick={() => setIsSidebarOpen(true)}
              aria-label="展开对话"
              className="absolute inset-0 w-full cursor-pointer"
            />
            <motion.div
              className="pointer-events-none absolute left-0 top-1/2 -translate-y-1/2 rounded-r-lg bg-white/60 dark:bg-neutral-800/60 backdrop-blur-sm border border-white/20 dark:border-neutral-600/40 shadow-md"
              style={{ width: EDGE_HIT_WIDTH, height: EDGE_PILL_HEIGHT }}
              initial={{ opacity: 0, scaleX: 0.6 }}
              animate={{
                opacity: edgeHover ? 1 : 0,
                scaleX: edgeHover ? 1 : 0.6,
              }}
              transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            />
          </div>
          <button
            type="button"
            onClick={() => setIsSidebarOpen(true)}
            aria-label="展开对话"
            className="flex shrink-0 items-center justify-center w-10 h-10 rounded-lg text-slate-500 hover:bg-slate-200/80 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-neutral-700 dark:hover:text-slate-200 transition-colors"
          >
            <PanelLeft className="w-5 h-5" />
          </button>
        </>
      ) : null}
      <motion.aside
        className="flex shrink-0 flex-col rounded-xl shadow-sm bg-white/80 dark:bg-neutral-900/80 backdrop-blur-md overflow-hidden scrollbar-thin"
        initial={false}
        animate={{ width: isSidebarOpen ? SIDEBAR_WIDTH : 0 }}
        transition={{ type: 'spring', stiffness: 300, damping: 30 }}
        style={{ overflow: 'hidden' }}
      >
        <div className="h-full flex flex-col min-h-0" style={{ width: SIDEBAR_WIDTH, minWidth: SIDEBAR_WIDTH }}>
          <Chat
            onOpenSettings={() => setSettingsOpen(true)}
            onToggleSidebar={() => setIsSidebarOpen(false)}
            messages={chatMessages}
            setMessages={setChatMessages}
          />
        </div>
      </motion.aside>
      <motion.main
        layout
        className="flex min-w-0 flex-1 flex-col rounded-xl shadow-sm bg-white/80 dark:bg-neutral-900/80 backdrop-blur-md overflow-hidden min-h-0 scrollbar-thin ml-0"
      >
        <Notes />
      </motion.main>
      <AnimatePresence>
        {settingsOpen && (
          <Settings key="settings-modal" onClose={() => setSettingsOpen(false)} />
        )}
      </AnimatePresence>
    </div>
  )
}

export default App
