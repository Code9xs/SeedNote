import { useCallback, useEffect, useRef } from 'react'
import { editorViewCtx, schemaCtx } from '@milkdown/kit/core'
import { Crepe, CrepeFeature } from '@milkdown/crepe'
import { Milkdown, MilkdownProvider, useEditor } from '@milkdown/react'

export interface NoteMilkdownEditorRef {
  getMarkdown: () => string
}

export interface NoteMilkdownEditorProps {
  /** 当前笔记的 Markdown 内容，切换笔记时会用此值重新初始化编辑器 */
  content: string
  /** 用户编辑后触发的回调，用于同步到父组件并标记 dirty */
  onMarkdownChange: (markdown: string) => void
  /** 父组件可通过 ref 在保存前获取编辑器内最新 Markdown（可选） */
  editorRef?: React.RefObject<NoteMilkdownEditorRef | null>
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function NoteMilkdownEditorInner({
  content,
  onMarkdownChange,
  editorRef,
}: NoteMilkdownEditorProps) {
  const crepeRef = useRef<InstanceType<typeof Crepe> | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const { get: getEditor, loading } = useEditor(
    useCallback(
      (root: HTMLElement) => {
        const crepe = new Crepe({
          root,
          defaultValue: content, /* 仅首次挂载时使用，不放入 deps 避免每次输入重建编辑器 */
          features: {
            [CrepeFeature.Toolbar]: false,
          },
          featureConfigs: {
            [CrepeFeature.Placeholder]: {
              text: '选择左侧笔记或从对话整理后在此编辑',
              mode: 'doc',
            },
            [CrepeFeature.CodeMirror]: {
              previewOnlyByDefault: true,
            },
            [CrepeFeature.ImageBlock]: {
              blockOnUpload: async (file: File) => {
                const src = await readFileAsDataUrl(file)
                return src
              },
              inlineOnUpload: async (file: File) => {
                const src = await readFileAsDataUrl(file)
                return src
              },
            },
            [CrepeFeature.BlockEdit]: {
              blockHandle: {
                getOffset: () => ({ mainAxis: -4 }),
              },
            },
          },
        })
        crepe.on((api) => {
          api.markdownUpdated((_ctx, markdown) => {
            onMarkdownChange(markdown)
          })
        })
        crepeRef.current = crepe
        return crepe
      },
      // 不依赖 content，避免每次 onMarkdownChange 导致 editor 销毁重建（Bug 4）
      [onMarkdownChange]
    ),
    [onMarkdownChange]
  )

  useEffect(() => {
    if (!editorRef) return
    const ref = editorRef as React.MutableRefObject<NoteMilkdownEditorRef | null>
    ref.current = {
      getMarkdown: () => crepeRef.current?.getMarkdown() ?? '',
    }
    return () => {
      ref.current = null
    }
  }, [editorRef])

  /** 禁用 ProseMirror 输入时的 scrollToSelection，避免编辑时笔记窗口自动上移 */
  useEffect(() => {
    if (loading) return
    const editor = getEditor()
    if (!editor) return
    const id = window.setTimeout(() => {
      editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        if (view && typeof (view as unknown as { scrollToSelection?: () => void }).scrollToSelection === 'function') {
          (view as unknown as { scrollToSelection: () => void }).scrollToSelection = () => { }
        }
      })
    }, 50)
    return () => window.clearTimeout(id)
  }, [loading, getEditor])

  /** 中文 IME 提交后移除末尾多余空段落：微任务 + 下一帧各执行一次，尽量在重绘前删掉避免闪现 */
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const removeTrailingEmptyParagraph = () => {
      const editor = getEditor()
      if (!editor) return
      editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const { doc } = view.state
        if (doc.childCount < 2) return
        const last = doc.lastChild
        if (!last || last.type.name !== 'paragraph') return
        if (last.content.size > 0) return
        const from = doc.content.size - last.nodeSize
        const tr = view.state.tr.delete(from, doc.content.size)
        view.dispatch(tr)
      })
    }
    const handleCompositionEnd = () => {
      queueMicrotask(removeTrailingEmptyParagraph)
      requestAnimationFrame(removeTrailingEmptyParagraph)
    }
    container.addEventListener('compositionend', handleCompositionEnd, true)
    return () => container.removeEventListener('compositionend', handleCompositionEnd, true)
  }, [getEditor])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const handlePaste = async (e: Event) => {
      const ev = e as ClipboardEvent
      const files = ev.clipboardData?.files
      if (!files?.length) return
      const file = Array.from(files).find((f) => f.type.startsWith('image/'))
      if (!file) return

      ev.preventDefault()
      ev.stopPropagation()

      const editor = getEditor()
      if (!editor) return

      try {
        const src = await readFileAsDataUrl(file)
        editor.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          const schema = ctx.get(schemaCtx)
          const imageType = schema.nodes.image
          if (!imageType) return
          const node = imageType.createAndFill({ src, alt: file.name || 'image' })
          if (!node) return
          const tr = view.state.tr.replaceSelectionWith(node)
          view.dispatch(tr)
        })
        onMarkdownChange(crepeRef.current?.getMarkdown() ?? '')
      } catch {
        // ignore
      }
    }

    container.addEventListener('paste', handlePaste, true)
    return () => container.removeEventListener('paste', handlePaste, true)
  }, [getEditor, onMarkdownChange])

  return (
    <div ref={containerRef} className="milkdown h-full min-h-0">
      <Milkdown />
    </div>
  )
}

export default function NoteMilkdownEditor(props: NoteMilkdownEditorProps) {
  return (
    <MilkdownProvider>
      <NoteMilkdownEditorInner {...props} />
    </MilkdownProvider>
  )
}
