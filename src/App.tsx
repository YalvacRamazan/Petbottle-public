// ============================================================================
// PetBottle - React Frontend (Multi-Filetype Workspace + Tiptap Editor)
// ============================================================================

import { useState, useRef, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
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
import { Paylas } from "./Paylas";
import { TiptapEditor } from "./components/editor/TiptapEditor";
import { CodeTextEditor } from "./components/editor/CodeTextEditor";
import { MediaPreview } from "./components/viewer/MediaPreview";
import { BinaryFileCard } from "./components/viewer/BinaryFileCard";

import "./styles/main.css";
import "./styles/App.css";

import type { ThemeName, FileNode, FileInfo } from "./types";
import { findPreferredInitialFile, getFileCategoryLabel } from "./utils/fileTypes";

function App() {
  const [activeTab, setActiveTab] = useState<"editor" | "share">("editor");

  // Workspace & File State
  const [path, setPath] = useState("");
  const [files, setFiles] = useState<FileNode[]>([]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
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

  // Confirm Dialog State
  const [confirmDialog, setConfirmDialog] = useState<{
    message: string;
    onConfirm: () => void;
  } | null>(null);

  // New File Input State
  const [newFileName, setNewFileName] = useState("");
  const [showNewFileInput, setShowNewFileInput] = useState(false);

  const canSaveActiveFile = Boolean(
    selectedFile && activeFileInfo?.is_editable && !activeFileInfo.too_large
  );

  // ----------------------------------------------------------------------------
  // TEMA YONETIMI
  // ----------------------------------------------------------------------------

  const changeTheme = useCallback((newTheme: ThemeName) => {
    document.body.dataset.theme = newTheme;
    localStorage.setItem("theme", newTheme);
    setTheme(newTheme);
  }, []);

  useEffect(() => {
    document.body.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (toastCloseTimerRef.current) clearTimeout(toastCloseTimerRef.current);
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
    setSelectedFile(null);
    setActiveFileInfo(null);
    setLoadedContent("");
    currentContentRef.current = "";
    setIsDirty(false);
  }, []);

  const loadFileIntoState = useCallback(async (filePath: string) => {
    const requestId = ++openRequestIdRef.current;
    let info = await invoke<FileInfo>("inspect_file", { path: filePath });
    if (requestId !== openRequestIdRef.current) return;

    let content = "";
    if (info.is_editable && !info.too_large) {
      try {
        content = await invoke<string>("read_file_content", { path: info.path });
      } catch {
        // File passed initial 8 KB sniff but failed full UTF-8 validation:
        // gracefully fall back to the binary metadata card with external open.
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

    currentContentRef.current = content;
    setLoadedContent(content);
    setActiveFileInfo(info);
    setSelectedFile(info.path);
    setMarkdownMode("rich");
    setFileLoadKey((k) => k + 1);
    setIsDirty(false);
  }, []);

  const loadWorkspace = useCallback(
    async (targetPath: string) => {
      const wsRequestId = ++workspaceRequestIdRef.current;
      const result = await invoke<FileNode[]>("list_files", { path: targetPath });
      if (wsRequestId !== workspaceRequestIdRef.current) return;

      setFiles(result);
      setPath(targetPath);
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
      try {
        const savedPath = localStorage.getItem("petbottle_last_directory");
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
  }, [loadWorkspace, showToastMessage]);

  const getFiles = useCallback(async (): Promise<FileNode[]> => {
    if (!path) return [];
    try {
      const result = await invoke<FileNode[]>("list_files", { path });
      setFiles(result);
      localStorage.setItem("petbottle_last_directory", path);
      return result;
    } catch (error) {
      console.error("Hata: ", error);
      return [];
    }
  }, [path]);

  // Persist unsaved edits of the currently open editable file (before switching file/workspace).
  // Throws if saving fails so callers can abort instead of discarding edits.
  const savePendingChanges = useCallback(async () => {
    if (!canSaveActiveFile || !selectedFile || !isDirty) return;
    const targetPath = selectedFile;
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
      setIsDirty(false);
    }
  }, [canSaveActiveFile, selectedFile, isDirty]);

  const handleChangeWorkspace = async () => {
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
  };

  const openFile = useCallback(
    async (file: string) => {
      if (file === selectedFile) {
        setActiveTab("editor");
        return;
      }

      try {
        await savePendingChanges();
        await loadFileIntoState(file);
        setActiveTab("editor");
      } catch (error) {
        console.error("Dosya acilamadi:", error);
        showToastMessage("Dosya açılamadı: " + error, "error");
      }
    },
    [selectedFile, savePendingChanges, loadFileIntoState, showToastMessage]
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

        if (selectedFile === fullPath) {
          clearActiveDocument();
        }

        showToastMessage(`"${filename}" silindi`, "success");
      } catch (error) {
        console.error("Dosya silinemedi:", error);
        showToastMessage("Dosya silinemedi: " + error, "error");
      }
    },
    [selectedFile, getFiles, clearActiveDocument, showToastMessage]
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
        if (
          selectedFile &&
          (selectedFile.startsWith(`${deletedDir}/`) || selectedFile.startsWith(`${deletedDir}\\`))
        ) {
          clearActiveDocument();
        }

        showToastMessage(`Klasör "${dirname}" silindi`, "success");
      } catch (error) {
        console.error("Klasör silinemedi:", error);
        showToastMessage("Klasör silinemedi: " + error, "error");
      }
    },
    [selectedFile, getFiles, clearActiveDocument, showToastMessage]
  );

  // ----------------------------------------------------------------------------
  // SAVE & MODE SWITCHING
  // ----------------------------------------------------------------------------

  const saveFile = useCallback(
    async (overrideContent?: string) => {
      if (!canSaveActiveFile || !selectedFile) return;

      const targetPath = selectedFile;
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
          setLoadedContent(contentToSave);
          setIsDirty(false);
        }
        showToastMessage("Kaydedildi ✓", "success");
      } catch (error) {
        console.error("Kayit hatasi:", error);
        showToastMessage("Kayıt başarısız: " + error, "error");
      }
    },
    [canSaveActiveFile, selectedFile, showToastMessage]
  );

  const handleCloseSidebar = useCallback(() => {
    setSidebarOpen(false);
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
    setIsDirty(true);
  }, []);

  const handleContentChange = useCallback((content: string) => {
    currentContentRef.current = content;
    setIsDirty(true);
  }, []);

  // Global Ctrl+S shortcut (when focus is outside editor)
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

  // ----------------------------------------------------------------------------
  // RENDER ACTIVE FILE VIEW
  // ----------------------------------------------------------------------------

  const renderWorkspaceContent = () => {
    if (activeTab === "share") {
      return <Paylas />;
    }

    if (!selectedFile || !activeFileInfo) {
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
        <div className="editor-wrapper">
          <div className="editor-content">
            <TiptapEditor
              fileKey={`${selectedFile}-${fileLoadKey}`}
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
          fileKey={`${selectedFile}-${fileLoadKey}`}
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
            onClick={() => setSidebarOpen(true)}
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
        showNewFileInput={showNewFileInput}
        setShowNewFileInput={setShowNewFileInput}
        newFileName={newFileName}
        setNewFileName={setNewFileName}
        onClose={handleCloseSidebar}
        onConfirmDelete={handleConfirmDelete}
      />

      {/* Editor / Viewer Area */}
      <main className="main-content" style={{ width: "100%" }}>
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
              onClick={() => {
                if (activeTab === "editor") {
                  if (canSaveActiveFile) {
                    const flushed = flushEditorContentRef.current
                      ? flushEditorContentRef.current()
                      : currentContentRef.current;
                    currentContentRef.current = flushed;
                    setLoadedContent(flushed);
                  }
                  setActiveTab("share");
                } else {
                  setActiveTab("editor");
                }
              }}
            >
              <Share2 size={16} />
              Share
            </button>
            <button
              className="btn btn-icon btn-secondary"
              onClick={() => setSettingsModalOpen(true)}
              title="Ayarlar"
            >
              <Settings size={16} />
            </button>
          </div>
        </div>

        {renderWorkspaceContent()}
      </main>

      {/* Settings Modal */}
      <div
        className={`settings-overlay ${settingsModalOpen ? "open" : ""}`}
        onClick={() => setSettingsModalOpen(false)}
      >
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
            <button
              className="btn btn-icon btn-ghost"
              onClick={() => setSettingsModalOpen(false)}
              title="Close"
            >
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
                onChange={(e) => changeTheme(e.target.value as ThemeName)}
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

      {/* Toast */}
      {(showToast || isToastClosing) && (
        <div className="toast-container">
          <div className={`toast toast-${toastType} ${isToastClosing ? "closing" : ""}`}>
            <div className="toast-icon">
              {toastType === "success" ? (
                <CheckIcon size={14} />
              ) : toastType === "error" ? (
                <XIcon size={14} />
              ) : (
                <Info size={14} />
              )}
            </div>
            <div className="toast-content">
              <div className="toast-message">{toastMessage}</div>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Dialog */}
      {confirmDialog && (
        <div className="settings-overlay open" onClick={() => setConfirmDialog(null)}>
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
              {confirmDialog.message}
            </p>
            <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end", marginTop: "10px" }}>
              <button className="btn btn-secondary" onClick={() => setConfirmDialog(null)}>
                İptal
              </button>
              <button
                className="btn btn-primary"
                style={{ backgroundColor: "var(--danger-main, #ef4444)", borderColor: "transparent" }}
                onClick={() => {
                  confirmDialog.onConfirm();
                  setConfirmDialog(null);
                }}
              >
                Sil
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
