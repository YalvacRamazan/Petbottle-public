import { useState, memo } from "react";
import type { FileCategory, FileNode } from "./types";
import { getDisplayFileName } from "./utils/fileTypes";
import { SidebarResizeHandle } from "./components/layout/ResizeHandles";
import {
  File,
  FileCode,
  FileText,
  Image as ImageIcon,
  Music,
  Film,
  Folder,
  FolderOpen,
  Trash2,
  FilePlus,
  FolderPlus,
  Check,
  X,
  PanelLeftClose,
} from "lucide-react";

interface SidebarProps {
  path: string;
  files: FileNode[];
  selectedFile: string | null;
  openFile: (file: string) => void;
  createFile: (dirPath: string, filename: string) => void;
  deleteFile: (dirPath: string, filename: string, fullPath: string) => void;
  createDirectory: (dirPath: string, dirname: string) => void;
  deleteDirectory: (dirPath: string, dirname: string) => void;
  onClose: () => void;
  onConfirmDelete: (message: string, onConfirm: () => void) => void;
  isOpen?: boolean;
}

function pathIsWithinDir(filePath: string | null, dirPath: string): boolean {
  if (!filePath || !filePath.startsWith(dirPath)) return false;
  const nextChar = filePath.charCodeAt(dirPath.length);
  return nextChar === 47 || nextChar === 92; // '/' or '\\'
}

function renderFileIcon(category?: FileCategory | null) {
  switch (category) {
    case "markdown":
      return (
        <span className="file-icon" data-type="markdown" style={{ marginRight: "8px" }}>
          <FileText size={14} />
        </span>
      );
    case "code":
      return (
        <span className="file-icon" data-type="code" style={{ marginRight: "8px" }}>
          <FileCode size={14} />
        </span>
      );
    case "text":
      return (
        <span className="file-icon" data-type="text" style={{ marginRight: "8px" }}>
          <FileText size={14} />
        </span>
      );
    case "image":
      return (
        <span className="file-icon" data-type="image" style={{ marginRight: "8px" }}>
          <ImageIcon size={14} />
        </span>
      );
    case "pdf":
      return (
        <span className="file-icon" data-type="pdf" style={{ marginRight: "8px" }}>
          <FileText size={14} />
        </span>
      );
    case "audio":
      return (
        <span className="file-icon" data-type="audio" style={{ marginRight: "8px" }}>
          <Music size={14} />
        </span>
      );
    case "video":
      return (
        <span className="file-icon" data-type="video" style={{ marginRight: "8px" }}>
          <Film size={14} />
        </span>
      );
    default:
      return (
        <span className="file-icon" data-type="binary" style={{ marginRight: "8px" }}>
          <File size={14} />
        </span>
      );
  }
}

// Isolated from Sidebar's file list and App so typing into "+ Yeni Öge" never re-renders the tree or editor
const NewItemControls = memo(({
  path,
  createFile,
  createDirectory,
}: {
  path: string;
  createFile: (dirPath: string, filename: string) => void;
  createDirectory: (dirPath: string, dirname: string) => void;
}) => {
  const [showInput, setShowInput] = useState(false);
  const [newName, setNewName] = useState("");

  if (!path) return null;

  return (
    <div className="sidebar-file-actions" style={{ display: "flex", gap: "4px", width: "100%" }}>
      {showInput ? (
        <div className="new-file-input-container" style={{ display: "flex", gap: "4px", width: "100%", minWidth: 0 }}>
          <input
            className="form-input"
            style={{ flex: 1, minWidth: 0, fontSize: "12px", height: "26px", padding: "4px 8px" }}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="not.md, veri.json..."
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter" && newName.trim()) {
                createFile(path, newName);
                setNewName("");
                setShowInput(false);
              } else if (e.key === "Escape") {
                setNewName("");
                setShowInput(false);
              }
            }}
          />
          <button
            className="btn btn-icon btn-secondary"
            style={{ width: "26px", height: "26px", padding: 0, flexShrink: 0 }}
            title="Dosya Oluştur"
            onClick={() => {
              if (newName.trim()) {
                createFile(path, newName);
                setNewName("");
                setShowInput(false);
              }
            }}
          >
            <FileText size={14} />
          </button>
          <button
            className="btn btn-icon btn-secondary"
            style={{ width: "26px", height: "26px", padding: 0, flexShrink: 0 }}
            title="Klasör Oluştur"
            onClick={() => {
              if (newName.trim()) {
                createDirectory(path, newName);
                setNewName("");
                setShowInput(false);
              }
            }}
          >
            <FolderPlus size={14} />
          </button>
          <button
            className="btn btn-icon btn-danger"
            style={{ width: "26px", height: "26px", padding: 0, flexShrink: 0 }}
            onClick={() => {
              setNewName("");
              setShowInput(false);
            }}
          >
            <X size={14} />
          </button>
        </div>
      ) : (
        <button
          className="btn btn-secondary"
          style={{ flex: 1, fontSize: "12px", padding: "6px" }}
          onClick={() => setShowInput(true)}
        >
          <FilePlus size={14} style={{ marginRight: "6px" }} />
          + Yeni Öge
        </button>
      )}
    </div>
  );
});

const FileTreeNode = memo(({
  node,
  level,
  isSelected,
  selectedFileInSubtree,
  openFile,
  createFile,
  deleteFile,
  createDirectory,
  deleteDirectory,
  onConfirmDelete,
}: {
  node: FileNode;
  level: number;
  isSelected: boolean;
  selectedFileInSubtree: string | null;
  openFile: (file: string) => void;
  createFile: (dirPath: string, filename: string) => void;
  deleteFile: (dirPath: string, filename: string, fullPath: string) => void;
  createDirectory: (dirPath: string, dirname: string) => void;
  deleteDirectory: (dirPath: string, dirname: string) => void;
  onConfirmDelete: (message: string, onConfirm: () => void) => void;
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [showInputFor, setShowInputFor] = useState<"file" | "dir" | null>(null);
  const [inputValue, setInputValue] = useState("");

  const paddingLeft = level * 12 + 12;

  if (!node.is_dir) {
    const { stem, ext } = getDisplayFileName(node.name);
    return (
      <div
        className={`file-item ${isSelected ? "active" : ""}`}
        style={{ paddingLeft: `${paddingLeft}px` }}
        onClick={() => openFile(node.path)}
        title={node.name}
      >
        {renderFileIcon(node.category)}
        <span className="file-card-name" style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {stem}
        </span>
        {ext && (
          <span className="file-card-extension" style={{ fontSize: "11px", color: "var(--text-muted)", marginRight: "8px" }}>
            {ext}
          </span>
        )}
        <button
          className="btn btn-icon btn-ghost file-card-delete"
          style={{ width: "24px", height: "24px", padding: 0 }}
          onClick={(e) => {
            e.stopPropagation();
            const sepIdx = Math.max(node.path.lastIndexOf("/"), node.path.lastIndexOf("\\"));
            const dirPath = sepIdx >= 0 ? node.path.substring(0, sepIdx) : "";
            onConfirmDelete(`"${node.name}" silinsin mi?`, () => deleteFile(dirPath, node.name, node.path));
          }}
          title="Dosyayı sil"
        >
          <Trash2 size={12} />
        </button>
      </div>
    );
  }

  return (
    <div className="folder-node">
      <div
        className="file-item folder-item"
        style={{ paddingLeft: `${paddingLeft}px` }}
        onClick={() => setIsOpen(!isOpen)}
      >
        {isOpen ? (
          <FolderOpen size={14} style={{ marginRight: "8px", color: "var(--brand-main)" }} />
        ) : (
          <Folder size={14} style={{ marginRight: "8px", color: "var(--text-muted)" }} />
        )}
        <span className="folder-card-name" style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {node.name}
        </span>

        <div className="folder-card-actions" onClick={(e) => e.stopPropagation()} style={{ display: "flex", gap: "2px" }}>
          <button
            className="btn btn-icon btn-ghost sidebar-btn-xs"
            style={{ width: "24px", height: "24px", padding: 0 }}
            onClick={() => { setIsOpen(true); setShowInputFor("file"); setInputValue(""); }}
            title="Yeni Dosya"
          >
            <FilePlus size={12} />
          </button>
          <button
            className="btn btn-icon btn-ghost sidebar-btn-xs"
            style={{ width: "24px", height: "24px", padding: 0 }}
            onClick={() => { setIsOpen(true); setShowInputFor("dir"); setInputValue(""); }}
            title="Yeni Klasör"
          >
            <FolderPlus size={12} />
          </button>
          <button
            className="btn btn-icon btn-ghost file-card-delete"
            style={{ width: "24px", height: "24px", padding: 0 }}
            onClick={() => {
              const sepIdx = Math.max(node.path.lastIndexOf("/"), node.path.lastIndexOf("\\"));
              const dirPath = sepIdx >= 0 ? node.path.substring(0, sepIdx) : "";
              onConfirmDelete(`"${node.name}" klasörü silinsin mi?`, () => deleteDirectory(dirPath, node.name));
            }}
            title="Klasörü sil"
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      {isOpen && showInputFor && (
        <div className="new-file-input-container" style={{ paddingLeft: `${paddingLeft + 12}px`, marginTop: "4px", marginBottom: "4px", display: "flex", gap: "4px", minWidth: 0 }}>
          <input
            className="form-input"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder={showInputFor === "file" ? "ör. not.md, veri.json..." : "Klasör adı..."}
            autoFocus
            style={{ flex: 1, minWidth: 0, padding: "4px 8px", fontSize: "12px", height: "24px" }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && inputValue.trim()) {
                if (showInputFor === "file") createFile(node.path, inputValue.trim());
                else createDirectory(node.path, inputValue.trim());
                setShowInputFor(null);
                setInputValue("");
              } else if (e.key === "Escape") {
                setShowInputFor(null);
                setInputValue("");
              }
            }}
          />
          <button
            className="btn btn-icon btn-primary"
            style={{ width: "24px", height: "24px", padding: 0, flexShrink: 0 }}
            onClick={() => {
              if (inputValue.trim()) {
                if (showInputFor === "file") createFile(node.path, inputValue.trim());
                else createDirectory(node.path, inputValue.trim());
                setShowInputFor(null);
                setInputValue("");
              }
            }}
          >
            <Check size={12} />
          </button>
          <button
            className="btn btn-icon btn-danger"
            style={{ width: "24px", height: "24px", padding: 0, flexShrink: 0 }}
            onClick={() => {
              setShowInputFor(null);
              setInputValue("");
            }}
          >
            <X size={12} />
          </button>
        </div>
      )}

      {isOpen && node.children && (
        <div className="folder-children">
          {node.children.map((child: FileNode) => (
            <FileTreeNode
              key={child.path}
              node={child}
              level={level + 1}
              isSelected={!child.is_dir && selectedFileInSubtree === child.path}
              selectedFileInSubtree={
                child.is_dir && pathIsWithinDir(selectedFileInSubtree, child.path)
                  ? selectedFileInSubtree
                  : null
              }
              openFile={openFile}
              createFile={createFile}
              deleteFile={deleteFile}
              createDirectory={createDirectory}
              deleteDirectory={deleteDirectory}
              onConfirmDelete={onConfirmDelete}
            />
          ))}
        </div>
      )}
    </div>
  );
});

export const Sidebar = memo(({
  path,
  files,
  selectedFile,
  openFile,
  createFile,
  deleteFile,
  createDirectory,
  deleteDirectory,
  onClose,
  onConfirmDelete,
  isOpen = true,
}: SidebarProps) => {
  return (
    <aside className="sidebar" id="sidebar">
      <div className="sidebar-header">
        <span>Petbottle Workspace</span>
        <div className="sidebar-actions">
          <button className="btn btn-icon btn-ghost" onClick={onClose} title="Kapat">
            <PanelLeftClose size={16} />
          </button>
        </div>
      </div>

      <div style={{ padding: "12px", borderBottom: "1px solid var(--border-subtle)", display: "flex", flexDirection: "column", gap: "8px" }}>
        <NewItemControls
          path={path}
          createFile={createFile}
          createDirectory={createDirectory}
        />
      </div>

      <div className="file-list">
        {files.map((node) => (
          <FileTreeNode
            key={node.path}
            node={node}
            level={0}
            isSelected={!node.is_dir && selectedFile === node.path}
            selectedFileInSubtree={
              node.is_dir && pathIsWithinDir(selectedFile, node.path)
                ? selectedFile
                : null
            }
            openFile={openFile}
            createFile={createFile}
            deleteFile={deleteFile}
            createDirectory={createDirectory}
            deleteDirectory={deleteDirectory}
            onConfirmDelete={onConfirmDelete}
          />
        ))}
      </div>

      {isOpen && <SidebarResizeHandle />}
    </aside>
  );
});
