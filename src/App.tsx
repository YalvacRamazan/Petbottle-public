// ============================================================================
// PetBottle - React Frontend (Tiptap Editor + Thema Library)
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
} from "lucide-react";

import { Sidebar } from "./Sidebar";
import { Paylas } from "./Paylas";
import { TiptapEditor } from "./components/editor/TiptapEditor";

import "./styles/main.css";
import "./styles/App.css";

import { ThemeName, FileNode } from "./types";

function App() {
  const [activeTab, setActiveTab] = useState<"editor" | "share">("editor");

  // Workspace & File State
  const [path, setPath] = useState("");
  const [files, setFiles] = useState<FileNode[]>([]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);

  // Document State (Markdown)
  const [loadedMarkdown, setLoadedMarkdown] = useState("");
  const [fileLoadKey, setFileLoadKey] = useState(0);
  const [isDirty, setIsDirty] = useState(false);
  const currentMarkdownRef = useRef("");
  const flushEditorMarkdownRef = useRef<(() => string) | null>(null);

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

  const loadWorkspace = useCallback(
    async (targetPath: string) => {
      const result = await invoke<FileNode[]>("list_files", { path: targetPath });
      setFiles(result);
      setPath(targetPath);
      localStorage.setItem("petbottle_last_directory", targetPath);

      const findFirstFile = (nodes: FileNode[]): FileNode | null => {
        for (const node of nodes) {
          if (!node.is_dir) return node;
          if (node.children) {
            const nested = findFirstFile(node.children);
            if (nested) return nested;
          }
        }
        return null;
      };

      const welcomeFile = result.find((f) => !f.is_dir && f.name === "Hosgeldin.md");
      const firstFile = welcomeFile || findFirstFile(result);
      if (firstFile) {
        const content = await invoke<string>("read_file_content", { path: firstFile.path });
        currentMarkdownRef.current = content;
        setLoadedMarkdown(content);
        setSelectedFile(firstFile.path);
        setFileLoadKey((k) => k + 1);
        setIsDirty(false);
      } else {
        setSelectedFile(null);
        setLoadedMarkdown("");
        currentMarkdownRef.current = "";
        setIsDirty(false);
      }
    },
    []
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

  // Persist unsaved edits of the currently open file (before switching file/workspace).
  // Throws if saving fails so callers can abort instead of discarding edits.
  const savePendingChanges = useCallback(async () => {
    if (!selectedFile || !isDirty) return;
    const pendingContent = flushEditorMarkdownRef.current
      ? flushEditorMarkdownRef.current()
      : currentMarkdownRef.current;
    await invoke("save_file_content", {
      path: selectedFile,
      content: pendingContent,
    });
    currentMarkdownRef.current = pendingContent;
    setIsDirty(false);
  }, [selectedFile, isDirty]);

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
      // Re-clicking the open file must not reload it from disk: that would
      // recreate the editor and silently discard unsaved edits.
      if (file === selectedFile) {
        setActiveTab("editor");
        return;
      }

      try {
        // Save pending changes before switching to another file
        await savePendingChanges();

        const content = await invoke<string>("read_file_content", { path: file });
        currentMarkdownRef.current = content;
        setLoadedMarkdown(content);
        setSelectedFile(file);
        setFileLoadKey((k) => k + 1);
        setIsDirty(false);
        setActiveTab("editor");
      } catch (error) {
        console.error("Dosya acilamadi:", error);
        showToastMessage("Dosya açılamadı: " + error, "error");
      }
    },
    [selectedFile, savePendingChanges, showToastMessage]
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
        const findCreatedPath = (nodes: FileNode[]): string | null => {
          for (const node of nodes) {
            if (!node.is_dir && node.name === createdName) {
              const sepIdx = Math.max(node.path.lastIndexOf("/"), node.path.lastIndexOf("\\"));
              const nodeDir = sepIdx >= 0 ? node.path.slice(0, sepIdx) : "";
              if (nodeDir === dirPath.replace(/[/\\]+$/, "")) {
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
        const trimmedDir = dirPath.replace(/[/\\]+$/, "");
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
          setSelectedFile(null);
          setLoadedMarkdown("");
          currentMarkdownRef.current = "";
          setIsDirty(false);
        }

        showToastMessage(`"${filename}" silindi`, "success");
      } catch (error) {
        console.error("Dosya silinemedi:", error);
        showToastMessage("Dosya silinemedi: " + error, "error");
      }
    },
    [selectedFile, getFiles, showToastMessage]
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

        // The open file lived inside the deleted folder: drop it, otherwise every
        // later file switch tries to save into a missing path and fails.
        const sep = dirPath.includes("\\") ? "\\" : "/";
        const deletedDir = `${dirPath.replace(/[/\\]+$/, "")}${sep}${dirname}`;
        if (
          selectedFile &&
          (selectedFile.startsWith(`${deletedDir}/`) || selectedFile.startsWith(`${deletedDir}\\`))
        ) {
          setSelectedFile(null);
          setLoadedMarkdown("");
          currentMarkdownRef.current = "";
          setIsDirty(false);
        }

        showToastMessage(`Klasör "${dirname}" silindi`, "success");
      } catch (error) {
        console.error("Klasör silinemedi:", error);
        showToastMessage("Klasör silinemedi: " + error, "error");
      }
    },
    [selectedFile, getFiles, showToastMessage]
  );

  // ----------------------------------------------------------------------------
  // SAVE
  // ----------------------------------------------------------------------------

  const saveFile = useCallback(
    async (overrideMarkdown?: string) => {
      if (!selectedFile) return;

      const contentToSave =
        overrideMarkdown !== undefined
          ? overrideMarkdown
          : flushEditorMarkdownRef.current
            ? flushEditorMarkdownRef.current()
            : currentMarkdownRef.current;

      try {
        await invoke("save_file_content", {
          path: selectedFile,
          content: contentToSave,
        });
        currentMarkdownRef.current = contentToSave;
        setLoadedMarkdown(contentToSave);
        setIsDirty(false);
        showToastMessage("Kaydedildi ✓", "success");
      } catch (error) {
        console.error("Kayit hatasi:", error);
        showToastMessage("Kayıt başarısız!", "error");
      }
    },
    [selectedFile, showToastMessage]
  );

  const handleEditorDirty = useCallback(() => {
    setIsDirty(true);
  }, []);

  const handleMarkdownChange = useCallback((markdown: string) => {
    currentMarkdownRef.current = markdown;
    setIsDirty(true);
  }, []);

  // Global Ctrl+S shortcut (when focus is outside editor)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // The editor already handled (and preventDefault-ed) Ctrl+S; avoid a double save.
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
  // RENDER
  // ----------------------------------------------------------------------------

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
        onClose={() => setSidebarOpen(false)}
        onConfirmDelete={(message, onConfirm) => setConfirmDialog({ message, onConfirm })}
      />

      {/* Editor Area */}
      <main className="main-content" style={{ width: "100%" }}>
        {/* Top Action Bar */}
        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            alignItems: "center",
            padding: "var(--space-3) var(--space-4)",
            gap: "var(--space-2)",
            position: "sticky",
            top: 0,
            zIndex: 10,
            backgroundColor: "var(--bg-app)",
          }}
        >
          {selectedFile && activeTab === "editor" && (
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
                const flushed = flushEditorMarkdownRef.current
                  ? flushEditorMarkdownRef.current()
                  : currentMarkdownRef.current;
                currentMarkdownRef.current = flushed;
                setLoadedMarkdown(flushed);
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

        {activeTab === "share" ? (
          <Paylas />
        ) : selectedFile ? (
          <div className="editor-wrapper">
            <div className="editor-content">
              <TiptapEditor
                fileKey={`${selectedFile}-${fileLoadKey}`}
                initialMarkdown={loadedMarkdown}
                onMarkdownChange={handleMarkdownChange}
                onDirty={handleEditorDirty}
                flushMarkdownRef={flushEditorMarkdownRef}
                onSave={saveFile}
              />
            </div>
          </div>
        ) : (
          <div className="editor-empty-state" />
        )}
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
