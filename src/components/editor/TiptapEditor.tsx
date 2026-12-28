import {
  memo,
  useEffect,
  useState,
  useCallback,
  useRef,
  type MutableRefObject,
} from "react";
import { createDocument } from "@tiptap/core";
import { useEditor, EditorContent, ReactNodeViewRenderer, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { EditorState } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import Placeholder from "@tiptap/extension-placeholder";
import Highlight from "@tiptap/extension-highlight";
import {
  Bold,
  Italic,
  Strikethrough,
  Code,
  Highlighter,
  Heading1,
  Heading2,
  List,
} from "lucide-react";

import { BlockTypeOption } from "../../types";
import { CommandPanel } from "../CommandPanel";
import { Callout } from "./extensions/Callout";
import { Toggle } from "./extensions/Toggle";
import { CodeBlockComponent } from "./extensions/CodeBlockComponent";
import { markdownToHtml, htmlToMarkdown } from "../../utils/markdown";
import { lowlight } from "../../utils/lowlight";

// Hoisted to module scope so extensions are created ONCE instead of re-instantiated on every render.
const TIPTAP_EXTENSIONS = [
  StarterKit.configure({
    codeBlock: false,
    heading: { levels: [1, 2, 3, 4, 5, 6] },
    link: {
      openOnClick: false,
      HTMLAttributes: {
        rel: "noopener noreferrer nofollow",
        target: "_blank",
      },
    },
  }),
  TaskList,
  TaskItem.configure({
    nested: true,
  }),
  CodeBlockLowlight.extend({
    addNodeView() {
      return ReactNodeViewRenderer(CodeBlockComponent);
    },
  }).configure({
    lowlight,
    defaultLanguage: "plaintext",
  }),
  Placeholder.configure({
    placeholder: ({ node }) => {
      if (node.type.name === "heading") {
        return `Başlık ${node.attrs.level || 1}`;
      }
      return "Yazmaya başlayın veya komutlar için '/' yazın...";
    },
  }),
  Highlight,
  Callout,
  Toggle,
];

interface TiptapEditorProps {
  fileKey: string;
  initialMarkdown: string;
  onMarkdownChange?: (markdown: string) => void;
  onDirty?: () => void;
  flushMarkdownRef?: MutableRefObject<(() => string) | null>;
  onSave?: (markdown: string) => void;
}

export const TiptapEditor = memo(({
  fileKey,
  initialMarkdown,
  onMarkdownChange,
  onDirty,
  flushMarkdownRef,
  onSave,
}: TiptapEditorProps) => {
  const [commandPanelOpen, setCommandPanelOpen] = useState(false);
  const [commandPanelPos, setCommandPanelPos] = useState({ top: 0, left: 0 });
  const slashPosRef = useRef<number | null>(null);
  const latestMarkdownRef = useRef(initialMarkdown);
  const hasPendingChangesRef = useRef(false);
  const pendingEditorRef = useRef<Editor | null>(null);
  const loadedFileKeyRef = useRef(fileKey);

  const initialMarkdownRef = useRef(initialMarkdown);
  initialMarkdownRef.current = initialMarkdown;

  const onMarkdownChangeRef = useRef(onMarkdownChange);
  const onDirtyRef = useRef(onDirty);
  const onSaveRef = useRef(onSave);
  onMarkdownChangeRef.current = onMarkdownChange;
  onDirtyRef.current = onDirty;
  onSaveRef.current = onSave;

  // Lazily parse initial markdown ONCE on mount (never re-runs on unrelated re-renders)
  const [initialHtml] = useState(() => markdownToHtml(initialMarkdown));

  const flushMarkdown = useCallback((): string => {
    const activeEditor = pendingEditorRef.current;
    if (hasPendingChangesRef.current && activeEditor && !activeEditor.isDestroyed) {
      const md = htmlToMarkdown(activeEditor.getHTML());
      latestMarkdownRef.current = md;
      hasPendingChangesRef.current = false;
      onMarkdownChangeRef.current?.(md);
    }
    return latestMarkdownRef.current;
  }, []);

  // Keep ProseMirror instance alive across file switches (deps = []) instead of destroy+recreate
  const editor = useEditor(
    {
      extensions: TIPTAP_EXTENSIONS,
      content: initialHtml,
      editorProps: {
        attributes: {
          class: "petbottle-editor-prose",
          spellcheck: "true",
        },
        handleKeyDown: (view, event) => {
          // Ctrl/Cmd + S -> Serialize on demand and save immediately
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
            event.preventDefault();
            onSaveRef.current?.(flushMarkdown());
            return true;
          }

          // Slash command "/" on empty block (not inside codeBlock)
          // Let "/" be typed so Escape keeps the literal character; selecting a command removes it.
          if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey) {
            const { state } = view;
            const { $from, empty } = state.selection;
            if (!empty || $from.parent.type.name === "codeBlock") {
              return false;
            }

            const textBefore = $from.parent.textBetween(
              0,
              $from.parentOffset,
              undefined,
              "\ufffc"
            );

            if (textBefore.trim() === "") {
              const coords = view.coordsAtPos($from.pos);
              slashPosRef.current = $from.pos;
              setCommandPanelPos({
                top: coords.bottom + 6,
                left: coords.left,
              });
              setCommandPanelOpen(true);
              return false;
            }
          }

          return false;
        },
      },
      onUpdate: ({ editor: activeEditor }) => {
        pendingEditorRef.current = activeEditor;
        if (!hasPendingChangesRef.current) {
          hasPendingChangesRef.current = true;
          onDirtyRef.current?.();
        }
      },
    },
    []
  );

  // Keep pendingEditorRef pointed at the active editor
  useEffect(() => {
    if (editor && !editor.isDestroyed) {
      pendingEditorRef.current = editor;
    }
  }, [editor]);

  // Expose synchronous on-demand flush handle to parent (save, file switch, mode switch)
  useEffect(() => {
    if (flushMarkdownRef) {
      flushMarkdownRef.current = flushMarkdown;
    }
    return () => {
      if (flushMarkdownRef && flushMarkdownRef.current === flushMarkdown) {
        flushMarkdownRef.current = null;
      }
    };
  }, [flushMarkdownRef, flushMarkdown]);

  // Swap document in-place when fileKey changes (without destroying ProseMirror)
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (loadedFileKeyRef.current === fileKey) return;

    loadedFileKeyRef.current = fileKey;
    const nextMarkdown = initialMarkdownRef.current;
    latestMarkdownRef.current = nextMarkdown;
    hasPendingChangesRef.current = false;
    slashPosRef.current = null;
    setCommandPanelOpen(false);

    const nextHtml = markdownToHtml(nextMarkdown);
    const nextDoc = createDocument(nextHtml, editor.schema, editor.options.parseOptions);

    // Build and apply a single fresh EditorState (resetting undo/redo history in one pass
    // instead of running setContent + updateState twice per file switch).
    const freshState = EditorState.create({
      doc: nextDoc,
      plugins: editor.state.plugins,
    });
    editor.view.updateState(freshState);
  }, [fileKey, editor]);

  const handleSelectCommand = useCallback(
    (option: BlockTypeOption) => {
      if (!editor) return;
      setCommandPanelOpen(false);

      const chain = editor.chain().focus();

      // Remove the trigger "/" character if still present at slashPosRef
      if (slashPosRef.current !== null) {
        const pos = slashPosRef.current;
        slashPosRef.current = null;
        const docSize = editor.state.doc.content.size;
        if (pos >= 0 && pos + 1 <= docSize) {
          const charAtPos = editor.state.doc.textBetween(pos, pos + 1);
          if (charAtPos === "/") {
            chain.deleteRange({ from: pos, to: pos + 1 });
          }
        }
      }

      switch (option.type) {
        case "paragraph":
          chain.setParagraph().run();
          break;
        case "heading":
          chain
            .toggleHeading({ level: (option.depth as 1 | 2 | 3) || 1 })
            .run();
          break;
        case "bullet-list":
          chain.toggleBulletList().run();
          break;
        case "numbered-list":
          chain.toggleOrderedList().run();
          break;
        case "checkbox":
          chain.toggleTaskList().run();
          break;
        case "quote":
          chain.toggleBlockquote().run();
          break;
        case "code":
          chain.toggleCodeBlock().run();
          break;
        case "divider":
          chain.setHorizontalRule().run();
          break;
        case "callout":
          chain.toggleCallout().run();
          break;
        case "toggle":
          chain.setToggle("Açılır Blok").run();
          break;
        default:
          chain.setParagraph().run();
      }
    },
    [editor]
  );

  const handleCloseCommandPanel = useCallback(
    (restoreFocus = false) => {
      slashPosRef.current = null;
      setCommandPanelOpen(false);
      if (restoreFocus) {
        editor?.commands.focus();
      }
    },
    [editor]
  );

  const shouldShowBubbleMenu = useCallback(
    ({ editor: activeEditor, state }: { editor: Editor; state: EditorState }) => {
      const { empty } = state.selection;
      if (empty) return false;
      if (activeEditor.isActive("codeBlock")) return false;
      return true;
    },
    []
  );

  const handleShellClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.target === e.currentTarget && editor) {
        editor.commands.focus("end");
      }
    },
    [editor]
  );

  if (!editor) {
    return null;
  }

  return (
    <div className="tiptap-editor-shell" onClick={handleShellClick}>
      <BubbleMenu
        editor={editor}
        className="editor-bubble-menu"
        shouldShow={shouldShowBubbleMenu}
      >
        <button
          type="button"
          className={`bubble-btn ${editor.isActive("bold") ? "is-active" : ""}`}
          onClick={() => editor.chain().focus().toggleBold().run()}
          title="Kalın (Ctrl+B)"
        >
          <Bold size={14} />
        </button>
        <button
          type="button"
          className={`bubble-btn ${editor.isActive("italic") ? "is-active" : ""}`}
          onClick={() => editor.chain().focus().toggleItalic().run()}
          title="İtalik (Ctrl+I)"
        >
          <Italic size={14} />
        </button>
        <button
          type="button"
          className={`bubble-btn ${editor.isActive("strike") ? "is-active" : ""}`}
          onClick={() => editor.chain().focus().toggleStrike().run()}
          title="Üstü Çizili"
        >
          <Strikethrough size={14} />
        </button>
        <button
          type="button"
          className={`bubble-btn ${editor.isActive("code") ? "is-active" : ""}`}
          onClick={() => editor.chain().focus().toggleCode().run()}
          title="Satır İçi Kod (Ctrl+E)"
        >
          <Code size={14} />
        </button>
        <button
          type="button"
          className={`bubble-btn ${editor.isActive("highlight") ? "is-active" : ""}`}
          onClick={() => editor.chain().focus().toggleHighlight().run()}
          title="Vurgula"
        >
          <Highlighter size={14} />
        </button>
        <span className="bubble-divider" />
        <button
          type="button"
          className={`bubble-btn ${editor.isActive("heading", { level: 1 }) ? "is-active" : ""}`}
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          title="Başlık 1"
        >
          <Heading1 size={14} />
        </button>
        <button
          type="button"
          className={`bubble-btn ${editor.isActive("heading", { level: 2 }) ? "is-active" : ""}`}
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          title="Başlık 2"
        >
          <Heading2 size={14} />
        </button>
        <button
          type="button"
          className={`bubble-btn ${editor.isActive("bulletList") ? "is-active" : ""}`}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          title="Liste"
        >
          <List size={14} />
        </button>
      </BubbleMenu>

      <EditorContent editor={editor} />

      <CommandPanel
        isOpen={commandPanelOpen}
        position={commandPanelPos}
        onSelect={handleSelectCommand}
        onClose={handleCloseCommandPanel}
      />
    </div>
  );
});
