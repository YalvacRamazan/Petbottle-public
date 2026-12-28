// ============================================================================
// PetBottle - React Frontend (Multi-Filetype Workspace + Tiptap Editor)
// ============================================================================

import { useState, useRef, useEffect, useCallback, lazy, Suspense, memo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { desktopDir } from "@tauri-apps/api/path";
import {
  Menu,
  Check as CheckIcon,
  X as XIcon,
  Info,
  FolderOpen,
  Settings,
  Share2,
  Trash2,
  Save,
  Code2,
  Eye,
} from "lucide-react";

import { Sidebar } from "./Sidebar";
import { TopbarResizeHandle } from "./components/layout/ResizeHandles";
import { CodeTextEditor } from "./components/editor/CodeTextEditor";
import { MediaPreview } from "./components/viewer/MediaPreview";
import { BinaryFileCard } from "./components/viewer/BinaryFileCard";

import "./styles/main.css";
import "./styles/App.css";

import type {
  ThemeName,
  FileNode,
  FileInfo,
  OpenFileResult,
  BootstrapResult,
} from "./types";
import { findPreferredInitialFile, getFileCategoryLabel } from "./utils/fileTypes";

// Keep heavy infrequently-used views lazy; tiny 3-5 KB viewers import eagerly to avoid Suspense blank flashes.
const Paylas = lazy(() => import("./Paylas").then((m) => ({ default: m.Paylas })));
const loadTiptapEditor = () =>
  import("./components/editor/TiptapEditor").then((m) => ({ default: m.TiptapEditor }));
const TiptapEditor = lazy(loadTiptapEditor);

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function isUnknownCommandError(err: unknown): boolean {
  const msg = String(err ?? "").toLowerCase();
  return msg.includes("not found") || msg.includes("unknown command");
}

// Isolated modal & toast components so their JSX stays clean and conditionally mounted
const SettingsModal = memo(({
  theme,
  onChangeTheme,
  onClose,
}: {
  theme: ThemeName;
  onChangeTheme: (theme: ThemeName) => void;
  onClose: () => void;
}) => (
  <div className="settings-overlay open" onClick={onClose}>
    <div className="settings-modal" onClick={(e) => e.stopPropagation()}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "24px",
          borderBottom: "1px solid var(--border-subtle)",
          paddingBottom: "12px",
        }}
      >
        <h2 style={{ margin: 0, fontSize: "1.25rem" }}>Account Settings</h2>
        <button className="btn btn-icon btn-ghost" onClick={onClose} title="Close">
          <XIcon size={16} />
        </button>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
        <div>
          <label
            style={{
              fontSize: "12px",
              fontWeight: 500,
              color: "var(--text-muted)",
              display: "block",
              marginBottom: "4px",
            }}
          >
            Theme Profile
          </label>
          <select
            className="form-input"
            value={theme}
            onChange={(e) => onChangeTheme(e.target.value as ThemeName)}
          >
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="forest">Forest</option>
            <option value="ocean">Ocean</option>
            <option value="sunset">Sunset</option>
          </select>
        </div>
      </div>
    </div>
  </div>
));

const ConfirmDialog = memo(({
  message,
  onConfirm,
  onCancel,
}: {
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
}) => (
  <div className="settings-overlay open" onClick={onCancel}>
    <div
      className="settings-modal confirm-modal"
      onClick={(e) => e.stopPropagation()}
      style={{ maxWidth: "400px", display: "flex", flexDirection: "column", gap: "20px" }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
        <div
          style={{
            padding: "10px",
            backgroundColor: "rgba(239, 68, 68, 0.1)",
            color: "#ef4444",
            borderRadius: "50%",
          }}
        >
          <Trash2 size={24} />
        </div>
        <h3 style={{ margin: 0, fontSize: "18px", fontWeight: 600 }}>Silme Onayı</h3>
      </div>
      <p
        style={{
          margin: 0,
          fontSize: "14px",
          color: "var(--text-secondary)",
          lineHeight: 1.5,
        }}
      >
        {message}
      </p>
      <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end", marginTop: "10px" }}>
        <button className="btn btn-secondary" onClick={onCancel}>
          İptal
        </button>
        <button
          className="btn btn-primary"
          style={{ backgroundColor: "var(--danger-main, #ef4444)", borderColor: "transparent" }}
          onClick={() => {
            onConfirm();
            onCancel();
          }}
        >
          Sil
        </button>
      </div>
    </div>
  </div>
));

const ToastBanner = memo(({
  message,
  type,
  isClosing,
}: {
  message: string;
  type: "success" | "error" | "info";
  isClosing: boolean;
}) => (
  <div className="toast-container">
    <div className={`toast toast-${type} ${isClosing ? "closing" : ""}`}>
      <div className="toast-icon">
        {type === "success" ? (
          <CheckIcon size={14} />
        ) : type === "error" ? (
          <XIcon size={14} />
        ) : (
          <Info size={14} />
        )}
      </div>
      <div className="toast-content">
        <div className="toast-message">{message}</div>
      </div>
    </div>
  </div>
));

const EDITOR_SLOT_VISIBLE_STYLE: React.CSSProperties = {
  display: "flex",
  flex: 1,
  minHeight: 0,
  flexDirection: "column",
};

const EDITOR_SLOT_HIDDEN_STYLE: React.CSSProperties = {
  display: "none",
};

const EDITOR_WRAPPER_FLEX_STYLE: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
};

function App() {
  const [activeTab, setActiveTab] = useState<"editor" | "share">("editor");

  // Workspace & File State
  const [path, setPath] = useState("");
  const [files, setFiles] = useState<FileNode[]>([]);
  // `selectedFile` updates optimistically for instant sidebar highlight;
  // `loadedFilePath` tracks the file currently loaded in the editor buffer.
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [loadedFilePath, setLoadedFilePath] = useState<string | null>(null);
  const [activeFileInfo, setActiveFileInfo] = useState<FileInfo | null>(null);

  // Document State (Text / Markdown / Code)
  const [loadedContent, setLoadedContent] = useState("");
  const [fileLoadKey, setFileLoadKey] = useState(0);
  const [isDirty, setIsDirty] = useState(false);
  const [markdownMode, setMarkdownMode] = useState<"rich" | "source">("rich");
  const currentContentRef = useRef("");
  const flushEditorContentRef = useRef<(() => string) | null>(null);
  const openRequestIdRef = useRef(0);
  const workspaceRequestIdRef = useRef(0);

  // UI State
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);

  // Theme State
  const [theme, setTheme] = useState<ThemeName>(() => {
    const savedTheme = localStorage.getItem("theme");
    const validThemes: ThemeName[] = ["light", "dark", "forest", "ocean", "sunset"];
    return validThemes.includes(savedTheme as ThemeName) ? (savedTheme as ThemeName) : "light";
  });

  // Toast State
  const [showToast, setShowToast] = useState(false);
  const [toastMessage, setToastMessage] = useState("");
  const [toastType, setToastType] = useState<"success" | "error" | "info">("success");
  const [isToastClosing, setIsToastClosing] = useState(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const themeSwitchRafRef = useRef<number | null>(null);

  // Confirm Dialog State
  const [confirmDialog, setConfirmDialog] = useState<{
    message: string;
    onConfirm: () => void;
  } | null>(null);

  const canSaveActiveFile = Boolean(
    loadedFilePath && activeFileInfo?.is_editable && !activeFileInfo.too_large
  );

  // Refs for referentially stable callbacks (prevents Sidebar & FileTreeNode memo invalidation)
  const pathRef = useRef(path);
  const selectedFileRef = useRef(selectedFile);
  const loadedFilePathRef = useRef(loadedFilePath);
  const isDirtyRef = useRef(isDirty);
  const canSaveActiveFileRef = useRef(canSaveActiveFile);
  pathRef.current = path;
  selectedFileRef.current = selectedFile;
  loadedFilePathRef.current = loadedFilePath;
  isDirtyRef.current = isDirty;
  canSaveActiveFileRef.current = canSaveActiveFile;

  // ----------------------------------------------------------------------------
  // STARTUP WINDOW REVEAL (paired with visible:false in tauri.conf.json & html.app-booting)
  // ----------------------------------------------------------------------------

  useEffect(() => {
    // Preload Tiptap chunk concurrently with workspace bootstrap so first Markdown render never flashes blank
    void loadTiptapEditor();

    let raf2: number | null = null;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        document.documentElement.classList.remove("app-booting");
        if (isTauriRuntime()) {
          getCurrentWindow()
            .show()
            .catch(() => {});
        }
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2 !== null) cancelAnimationFrame(raf2);
    };
  }, []);

  // ----------------------------------------------------------------------------
  // TEMA YONETIMI
  // ----------------------------------------------------------------------------

  const changeTheme = useCallback((newTheme: ThemeName) => {
    if (themeSwitchRafRef.current !== null) {
      cancelAnimationFrame(themeSwitchRafRef.current);
      themeSwitchRafRef.current = null;
    }
    document.body.classList.add("theme-switching");
    document.documentElement.dataset.theme = newTheme;
    document.body.dataset.theme = newTheme;
    localStorage.setItem("theme", newTheme);
    setTheme(newTheme);

    themeSwitchRafRef.current = requestAnimationFrame(() => {
      themeSwitchRafRef.current = requestAnimationFrame(() => {
        themeSwitchRafRef.current = null;
        document.body.classList.remove("theme-switching");
      });
    });
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.body.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (toastCloseTimerRef.current) clearTimeout(toastCloseTimerRef.current);
      if (themeSwitchRafRef.current !== null) cancelAnimationFrame(themeSwitchRafRef.current);
    };
  }, []);

  // ----------------------------------------------------------------------------
  // TOAST HELPER
  // ----------------------------------------------------------------------------

  const showToastMessage = useCallback(
    (message: string, type: "success" | "error" | "info" = "success") => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (toastCloseTimerRef.current) clearTimeout(toastCloseTimerRef.current);

      setToastMessage(message);
      setToastType(type);
      setIsToastClosing(false);
      setShowToast(true);

      toastTimerRef.current = setTimeout(() => {
        setIsToastClosing(true);
        toastCloseTimerRef.current = setTimeout(() => {
          setShowToast(false);
          setIsToastClosing(false);
        }, 300);
      }, 3000);
    },
    []
  );

  // ----------------------------------------------------------------------------
  // WORKSPACE & FILE OPERATIONS
  // ----------------------------------------------------------------------------

  const clearActiveDocument = useCallback(() => {
    openRequestIdRef.current += 1;
    selectedFileRef.current = null;
    loadedFilePathRef.current = null;
    isDirtyRef.current = false;
    setSelectedFile(null);
    setLoadedFilePath(null);
    setActiveFileInfo(null);
    setLoadedContent("");
    currentContentRef.current = "";
    setIsDirty(false);
  }, []);

  const applyOpenedFile = useCallback((info: FileInfo, content: string) => {
    currentContentRef.current = content;
    selectedFileRef.current = info.path;
    loadedFilePathRef.current = info.path;
    isDirtyRef.current = false;
    setLoadedContent(content);
    setActiveFileInfo(info);
    setSelectedFile(info.path);
    setLoadedFilePath(info.path);
    setMarkdownMode("rich");
    setFileLoadKey((k) => k + 1);
    setIsDirty(false);
  }, []);

  const loadFileIntoState = useCallback(
    async (filePath: string) => {
      const requestId = ++openRequestIdRef.current;

      // Prefer single-round-trip `open_file` command; fall back to legacy commands if unavailable
      let info: FileInfo;
      let content = "";

      try {
        const opened = await invoke<OpenFileResult>("open_file", { path: filePath });
        if (requestId !== openRequestIdRef.current) return;
        info = opened.info;
        content = opened.content ?? "";
      } catch (err) {
        if (requestId !== openRequestIdRef.current) return;
        if (!isUnknownCommandError(err)) {
          throw err;
        }
        info = await invoke<FileInfo>("inspect_file", { path: filePath });
        if (requestId !== openRequestIdRef.current) return;

        if (info.is_editable && !info.too_large) {
          try {
            content = await invoke<string>("read_file_content", { path: info.path });
          } catch {
            info = {
              ...info,
              category: "binary",
              is_editable: false,
              can_preview: false,
            };
            content = "";
          }
          if (requestId !== openRequestIdRef.current) return;
        }
      }

      applyOpenedFile(info, content);
    },
    [applyOpenedFile]
  );

  const loadWorkspace = useCallback(
    async (targetPath: string) => {
      const wsRequestId = ++workspaceRequestIdRef.current;
      const result = await invoke<FileNode[]>("list_files", { path: targetPath });
      if (wsRequestId !== workspaceRequestIdRef.current) return;

      setFiles(result);
      setPath(targetPath);
      pathRef.current = targetPath;
      localStorage.setItem("petbottle_last_directory", targetPath);

      const firstFile = findPreferredInitialFile(result);
      if (firstFile) {
        try {
          await loadFileIntoState(firstFile.path);
        } catch (err) {
          if (wsRequestId !== workspaceRequestIdRef.current) return;
          clearActiveDocument();
          showToastMessage("İlk dosya açılamadı: " + err, "error");
        }
      } else {
        clearActiveDocument();
      }
    },
    [loadFileIntoState, clearActiveDocument, showToastMessage]
  );

  useEffect(() => {
    async function initApp() {
      const wsRequestId = ++workspaceRequestIdRef.current;
      try {
        const savedPath = localStorage.getItem("petbottle_last_directory");

        // Prefer single-round-trip `bootstrap_workspace`; fall back to legacy waterfall if unavailable
        try {
          const boot = await invoke<BootstrapResult>("bootstrap_workspace", {
            savedPath: savedPath ?? null,
          });
          if (wsRequestId !== workspaceRequestIdRef.current) return;

          setFiles(boot.files);
          setPath(boot.workspacePath);
          pathRef.current = boot.workspacePath;
          localStorage.setItem("petbottle_last_directory", boot.workspacePath);

          if (boot.initialFile) {
            applyOpenedFile(boot.initialFile.info, boot.initialFile.content ?? "");
          } else {
            clearActiveDocument();
          }
          return;
        } catch (bootErr) {
          if (wsRequestId !== workspaceRequestIdRef.current) return;
          if (!isUnknownCommandError(bootErr)) {
            throw bootErr;
          }
        }

        // Legacy fallback waterfall
        let targetPath: string | null = null;
        if (savedPath) {
          const exists = await invoke<boolean>("check_path_exists", { path: savedPath });
          if (exists) {
            targetPath = savedPath;
          }
        }

        if (!targetPath) {
          targetPath = await invoke<string>("get_default_path");
        }

        await loadWorkspace(targetPath);
      } catch (err) {
        console.error("Çalışma alanı başlatılamadı:", err);
        showToastMessage("Veri klasörü başlatılamadı: " + err, "error");
      }
    }

    initApp();
  }, [applyOpenedFile, clearActiveDocument, loadWorkspace, showToastMessage]);

  const getFiles = useCallback(async (): Promise<FileNode[]> => {
    const currentPath = pathRef.current;
    if (!currentPath) return [];
    try {
      const result = await invoke<FileNode[]>("list_files", { path: currentPath });
      setFiles(result);
      return result;
    } catch (error) {
      console.error("Hata: ", error);
      return [];
    }
  }, []);

  // Persist unsaved edits of the currently open editable file (before switching file/workspace).
  // Uses refs so callback identity stays stable across renders & edits.
  const savePendingChanges = useCallback(async (explicitTargetPath?: string) => {
    const targetPath = explicitTargetPath ?? loadedFilePathRef.current;
    if (!canSaveActiveFileRef.current || !targetPath || !isDirtyRef.current) return;

    const requestSnapshot = openRequestIdRef.current;
    const pendingContent = flushEditorContentRef.current
      ? flushEditorContentRef.current()
      : currentContentRef.current;

    await invoke("save_file_content", {
      path: targetPath,
      content: pendingContent,
    });

    if (openRequestIdRef.current === requestSnapshot) {
      currentContentRef.current = pendingContent;
      isDirtyRef.current = false;
      setIsDirty(false);
    }
  }, []);

  const handleChangeWorkspace = useCallback(async () => {
    try {
      const startPath = await desktopDir();
      const selected = await open({
        directory: true,
        multiple: false,
        defaultPath: startPath,
        title: "Çalışma Alanı Seç",
      });

      if (selected && typeof selected === "string") {
        await savePendingChanges();
        await loadWorkspace(selected);
      }
    } catch (error) {
      console.error("Çalışma alanı seçimi hatası:", error);
      showToastMessage("Çalışma alanı seçilemedi: " + error, "error");
    }
  }, [savePendingChanges, loadWorkspace, showToastMessage]);

  // Stable callback with optimistic sidebar highlight on click
  const openFile = useCallback(
    async (file: string) => {
      const prevSelected = selectedFileRef.current;
      const prevLoaded = loadedFilePathRef.current;
      if (file === prevSelected && file === prevLoaded) {
        setActiveTab("editor");
        return;
      }

      // Capture pending content synchronously BEFORE any async boundary
      const shouldSavePrev = Boolean(
        prevLoaded && canSaveActiveFileRef.current && isDirtyRef.current
      );
      const pendingContent = shouldSavePrev
        ? flushEditorContentRef.current
          ? flushEditorContentRef.current()
          : currentContentRef.current
        : null;

      // Optimistically highlight clicked file immediately on frame 0
      setSelectedFile(file);
      selectedFileRef.current = file;
      setActiveTab("editor");

      try {
        // Save previous dirty file concurrently with loading the next distinct file
        const savePromise =
          shouldSavePrev && prevLoaded && pendingContent !== null
            ? invoke("save_file_content", {
                path: prevLoaded,
                content: pendingContent,
              })
                .then(() => {
                  if (loadedFilePathRef.current === prevLoaded) {
                    isDirtyRef.current = false;
                    setIsDirty(false);
                  }
                })
                .catch((saveErr) => {
                  console.error("Önceki dosya kaydedilemedi:", saveErr);
                  showToastMessage("Önceki dosya kaydedilemedi: " + saveErr, "error");
                })
            : null;

        if (prevLoaded === file && savePromise) {
          await savePromise;
        }
        await loadFileIntoState(file);
        if (prevLoaded !== file && savePromise) {
          void savePromise;
        }
      } catch (error) {
        console.error("Dosya acilamadi:", error);
        // Revert optimistic highlight if still pointing at the failed target
        if (selectedFileRef.current === file) {
          selectedFileRef.current = prevLoaded;
          setSelectedFile(prevLoaded);
        }
        showToastMessage("Dosya açılamadı: " + error, "error");
      }
    },
    [loadFileIntoState, showToastMessage]
  );

  const handleOpenExternal = useCallback(
    async (targetPath: string) => {
      try {
        await invoke("open_in_default_app", { path: targetPath });
      } catch (error) {
        console.error("Sistem uygulamasiyla acilamadi:", error);
        showToastMessage("Dosya açılamadı: " + error, "error");
      }
    },
    [showToastMessage]
  );

  const createFile = useCallback(
    async (dirPath: string, filename: string) => {
      if (!dirPath || !filename.trim()) {
        showToastMessage("Dosya adı boş olamaz", "error");
        return;
      }

      try {
        const createdName = await invoke<string>("create_file", {
          directory: dirPath,
          filename: filename.trim(),
        });

        const updatedTree = await getFiles();
        const trimmedDir = dirPath.replace(/[/\\]+$/, "");
        const findCreatedPath = (nodes: FileNode[]): string | null => {
          for (const node of nodes) {
            if (!node.is_dir && node.name === createdName) {
              const sepIdx = Math.max(node.path.lastIndexOf("/"), node.path.lastIndexOf("\\"));
              const nodeDir = sepIdx >= 0 ? node.path.slice(0, sepIdx) : "";
              if (nodeDir === trimmedDir) {
                return node.path;
              }
            }
            if (node.children) {
              const nested = findCreatedPath(node.children);
              if (nested) return nested;
            }
          }
          return null;
        };

        const sep = dirPath.includes("\\") ? "\\" : "/";
        const fullPath = findCreatedPath(updatedTree) ?? `${trimmedDir}${sep}${createdName}`;

        showToastMessage(`"${createdName}" oluşturuldu`, "success");
        await openFile(fullPath);
      } catch (error) {
        console.error("Dosya olusturulamadi:", error);
        showToastMessage("Dosya oluşturulamadı: " + error, "error");
      }
    },
    [openFile, getFiles, showToastMessage]
  );

  const deleteFile = useCallback(
    async (dirPath: string, filename: string, fullPath: string) => {
      if (!dirPath || !filename) return;

      try {
        await invoke("delete_file", { directory: dirPath, filename });
        await getFiles();

        if (selectedFileRef.current === fullPath) {
          clearActiveDocument();
        }

        showToastMessage(`"${filename}" silindi`, "success");
      } catch (error) {
        console.error("Dosya silinemedi:", error);
        showToastMessage("Dosya silinemedi: " + error, "error");
      }
    },
    [getFiles, clearActiveDocument, showToastMessage]
  );

  const createDirectory = useCallback(
    async (dirPath: string, dirname: string) => {
      if (!dirPath || !dirname.trim()) {
        showToastMessage("Klasör adı boş olamaz", "error");
        return;
      }

      try {
        const newDirName = await invoke<string>("create_directory", {
          directory: dirPath,
          dirname: dirname.trim(),
        });

        await getFiles();
        showToastMessage(`Klasör "${newDirName}" oluşturuldu`, "success");
      } catch (error) {
        console.error("Klasör olusturulamadi:", error);
        showToastMessage("Klasör oluşturulamadı: " + error, "error");
      }
    },
    [getFiles, showToastMessage]
  );

  const deleteDirectory = useCallback(
    async (dirPath: string, dirname: string) => {
      if (!dirPath || !dirname) return;

      try {
        await invoke("delete_directory", { directory: dirPath, dirname });
        await getFiles();

        const sep = dirPath.includes("\\") ? "\\" : "/";
        const deletedDir = `${dirPath.replace(/[/\\]+$/, "")}${sep}${dirname}`;
        const currentSelected = selectedFileRef.current;
        if (
          currentSelected &&
          (currentSelected.startsWith(`${deletedDir}/`) ||
            currentSelected.startsWith(`${deletedDir}\\`))
        ) {
          clearActiveDocument();
        }

        showToastMessage(`Klasör "${dirname}" silindi`, "success");
      } catch (error) {
        console.error("Klasör silinemedi:", error);
        showToastMessage("Klasör silinemedi: " + error, "error");
      }
    },
    [getFiles, clearActiveDocument, showToastMessage]
  );

  // ----------------------------------------------------------------------------
  // SAVE & MODE SWITCHING
  // ----------------------------------------------------------------------------

  const saveFile = useCallback(
    async (overrideContent?: string) => {
      const targetPath = loadedFilePathRef.current;
      if (!canSaveActiveFileRef.current || !targetPath) return;

      const requestSnapshot = openRequestIdRef.current;
      const contentToSave =
        overrideContent !== undefined
          ? overrideContent
          : flushEditorContentRef.current
            ? flushEditorContentRef.current()
            : currentContentRef.current;

      try {
        await invoke("save_file_content", {
          path: targetPath,
          content: contentToSave,
        });
        if (openRequestIdRef.current === requestSnapshot) {
          currentContentRef.current = contentToSave;
          isDirtyRef.current = false;
          setIsDirty(false);
        }
        showToastMessage("Kaydedildi ✓", "success");
      } catch (error) {
        console.error("Kayit hatasi:", error);
        showToastMessage("Kayıt başarısız: " + error, "error");
      }
    },
    [showToastMessage]
  );

  const handleCloseSidebar = useCallback(() => {
    setSidebarOpen(false);
  }, []);

  const handleOpenSidebar = useCallback(() => {
    setSidebarOpen(true);
  }, []);

  const handleOpenSettings = useCallback(() => {
    setSettingsModalOpen(true);
  }, []);

  const handleCloseSettings = useCallback(() => {
    setSettingsModalOpen(false);
  }, []);

  const handleCancelConfirm = useCallback(() => {
    setConfirmDialog(null);
  }, []);

  const handleConfirmDelete = useCallback(
    (message: string, onConfirm: () => void) => {
      setConfirmDialog({ message, onConfirm });
    },
    []
  );

  const handleToggleMarkdownMode = useCallback(() => {
    const flushed = flushEditorContentRef.current
      ? flushEditorContentRef.current()
      : currentContentRef.current;
    currentContentRef.current = flushed;
    setLoadedContent(flushed);
    setFileLoadKey((k) => k + 1);
    setMarkdownMode((prev) => (prev === "rich" ? "source" : "rich"));
  }, []);

  const handleEditorDirty = useCallback(() => {
    if (!isDirtyRef.current) {
      isDirtyRef.current = true;
      setIsDirty(true);
    }
  }, []);

  const handleContentChange = useCallback((content: string) => {
    currentContentRef.current = content;
    if (!isDirtyRef.current) {
      isDirtyRef.current = true;
      setIsDirty(true);
    }
  }, []);

  const handleToggleShareTab = useCallback(() => {
    setActiveTab((prev) => (prev === "editor" ? "share" : "editor"));
  }, []);

  // Global Ctrl+S shortcut — attaches ONCE on mount (saveFile is referentially stable)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveFile();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [saveFile]);

  // Flush unsaved edits cleanly on native window close (with timeout guard so close never hangs)
  useEffect(() => {
    if (!isTauriRuntime()) return;

    let unlisten: (() => void) | null = null;
    let active = true;
    const win = getCurrentWindow();

    win
      .onCloseRequested(async (event) => {
        // Blur active element first so debounced inputs (e.g. ToggleView summary) commit synchronously
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        if (!isDirtyRef.current || !canSaveActiveFileRef.current || !loadedFilePathRef.current) {
          return;
        }
        event.preventDefault();
        const targetPath = loadedFilePathRef.current;
        const contentToSave = flushEditorContentRef.current
          ? flushEditorContentRef.current()
          : currentContentRef.current;
        isDirtyRef.current = false;

        try {
          await Promise.race([
            invoke("save_file_content", {
              path: targetPath,
              content: contentToSave,
            }),
            new Promise<void>((resolve) => setTimeout(resolve, 1500)),
          ]);
        } catch (err) {
          console.error("Kapatırken kaydetme hatası:", err);
        }

        await win.destroy().catch(() => {});
      })
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, []);

  // ----------------------------------------------------------------------------
  // RENDER ACTIVE FILE VIEW
  // ----------------------------------------------------------------------------

  const renderEditorOrViewer = () => {
    if (!loadedFilePath || !activeFileInfo) {
      return (
        <div className="editor-empty-state">
          <p>Sol panelden bir dosya seçin veya yeni bir öge oluşturun.</p>
        </div>
      );
    }

    if (activeFileInfo.is_editable && activeFileInfo.too_large) {
      return (
        <BinaryFileCard
          fileInfo={activeFileInfo}
          reason="too-large-text"
          onOpenExternal={handleOpenExternal}
        />
      );
    }

    if (activeFileInfo.category === "markdown" && markdownMode === "rich") {
      return (
        <div className="editor-wrapper" style={EDITOR_WRAPPER_FLEX_STYLE}>
          <div className="editor-content">
            <TiptapEditor
              fileKey={`${loadedFilePath}-${fileLoadKey}`}
              initialMarkdown={loadedContent}
              onMarkdownChange={handleContentChange}
              onDirty={handleEditorDirty}
              flushMarkdownRef={flushEditorContentRef}
              onSave={saveFile}
            />
          </div>
        </div>
      );
    }

    if (activeFileInfo.is_editable) {
      return (
        <CodeTextEditor
          fileKey={`${loadedFilePath}-${fileLoadKey}`}
          initialContent={loadedContent}
          fileName={activeFileInfo.name}
          extension={activeFileInfo.extension}
          category={activeFileInfo.category}
          onContentChange={handleContentChange}
          onDirty={handleEditorDirty}
          flushContentRef={flushEditorContentRef}
          onSave={saveFile}
        />
      );
    }

    if (activeFileInfo.can_preview) {
      return (
        <MediaPreview
          fileInfo={activeFileInfo}
          onOpenExternal={handleOpenExternal}
        />
      );
    }

    return (
      <BinaryFileCard
        fileInfo={activeFileInfo}
        reason="binary"
        onOpenExternal={handleOpenExternal}
      />
    );
  };

  return (
    <div className={`app-container ${!sidebarOpen ? "sidebar-collapsed" : ""}`} id="main-layout">
      {/* Floating Toggle for Sidebar */}
      <div className="floating-toggle" style={{ zIndex: 100 }}>
        {!sidebarOpen && (
          <button
            className="btn btn-icon btn-secondary"
            onClick={handleOpenSidebar}
            title="Sidebar aç"
          >
            <Menu size={16} />
          </button>
        )}
      </div>

      {/* Sidebar */}
      <Sidebar
        path={path}
        files={files}
        selectedFile={selectedFile}
        openFile={openFile}
        createFile={createFile}
        deleteFile={deleteFile}
        createDirectory={createDirectory}
        deleteDirectory={deleteDirectory}
        onClose={handleCloseSidebar}
        onConfirmDelete={handleConfirmDelete}
      />

      {/* Editor / Viewer Area */}
      <main className="main-content">
        {/* Top Action Bar */}
        <div className="workspace-topbar">
          <div className="workspace-topbar-file">
            {activeTab === "editor" && activeFileInfo && (
              <>
                <span className="workspace-topbar-filename" title={activeFileInfo.name}>
                  {activeFileInfo.name}
                </span>
                {isDirty && canSaveActiveFile && (
                  <span className="workspace-topbar-dirty" title="Kaydedilmemiş değişiklikler" />
                )}
                <span className="file-type-badge">
                  {getFileCategoryLabel(activeFileInfo.category, activeFileInfo.extension)}
                </span>
              </>
            )}
          </div>

          <div className="workspace-topbar-actions">
            {activeTab === "editor" &&
              activeFileInfo?.category === "markdown" &&
              !activeFileInfo.too_large && (
                <button
                  className="btn btn-sm btn-secondary"
                  style={{ display: "flex", alignItems: "center", gap: "6px" }}
                  onClick={handleToggleMarkdownMode}
                  title={markdownMode === "rich" ? "Ham Markdown Kaynağına Geç" : "Zengin Editöre Geç"}
                >
                  {markdownMode === "rich" ? <Code2 size={15} /> : <Eye size={15} />}
                  {markdownMode === "rich" ? "Kaynak" : "Zengin"}
                </button>
              )}

            {activeTab === "editor" && canSaveActiveFile && (
              <button
                className={`btn btn-sm ${isDirty ? "btn-primary" : "btn-secondary"}`}
                style={{ display: "flex", alignItems: "center", gap: "6px" }}
                onClick={() => saveFile()}
                title="Kaydet (Ctrl+S)"
              >
                <Save size={15} />
                {isDirty ? "Kaydet" : "Kaydedildi"}
              </button>
            )}

            <button
              className="btn btn-icon btn-secondary"
              onClick={handleChangeWorkspace}
              title="Çalışma Alanı Seç"
            >
              <FolderOpen size={16} />
            </button>
            <button
              className={`btn btn-sm ${activeTab === "share" ? "btn-primary" : "btn-secondary"}`}
              style={{ display: "flex", gap: "6px" }}
              onClick={handleToggleShareTab}
            >
              <Share2 size={16} />
              Share
            </button>
            <button
              className="btn btn-icon btn-secondary"
              onClick={handleOpenSettings}
              title="Ayarlar"
            >
              <Settings size={16} />
            </button>
          </div>

          <TopbarResizeHandle />
        </div>

        {/* Keep active editor mounted (hidden) when Share tab is active for instant tab switching */}
        <div style={activeTab === "share" ? EDITOR_SLOT_HIDDEN_STYLE : EDITOR_SLOT_VISIBLE_STYLE}>
          <Suspense fallback={null}>{renderEditorOrViewer()}</Suspense>
        </div>

        {activeTab === "share" && (
          <Suspense fallback={null}>
            <Paylas />
          </Suspense>
        )}
      </main>

      {/* Settings Modal — conditionally mounted only when open */}
      {settingsModalOpen && (
        <SettingsModal
          theme={theme}
          onChangeTheme={changeTheme}
          onClose={handleCloseSettings}
        />
      )}

      {/* Toast */}
      {(showToast || isToastClosing) && (
        <ToastBanner
          message={toastMessage}
          type={toastType}
          isClosing={isToastClosing}
        />
      )}

      {/* Confirm Dialog */}
      {confirmDialog && (
        <ConfirmDialog
          message={confirmDialog.message}
          onConfirm={confirmDialog.onConfirm}
          onCancel={handleCancelConfirm}
        />
      )}
    </div>
  );
}

export default App;
