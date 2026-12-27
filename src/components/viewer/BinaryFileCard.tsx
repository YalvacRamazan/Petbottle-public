import { memo } from "react";
import {
  File,
  FileArchive,
  FileText,
  ExternalLink,
  FolderOpen,
  AlertTriangle,
  ShieldAlert,
} from "lucide-react";
import type { FileInfo } from "../../types";
import { formatFileSize, getFileCategoryLabel } from "../../utils/fileTypes";

export type FallbackReason = "binary" | "too-large-text" | "too-large-preview";

interface BinaryFileCardProps {
  fileInfo: FileInfo;
  reason: FallbackReason;
  onOpenExternal: (path: string) => void;
}

const ARCHIVE_EXTENSIONS = new Set(["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar"]);

export const BinaryFileCard = memo(({
  fileInfo,
  reason,
  onOpenExternal,
}: BinaryFileCardProps) => {
  const isArchive =
    fileInfo.extension !== null && ARCHIVE_EXTENSIONS.has(fileInfo.extension);
  const isExecutable = fileInfo.is_executable;

  const title = isExecutable
    ? "Çalıştırılabilir dosya güvenlik nedeniyle doğrudan çalıştırılmaz"
    : reason === "too-large-text"
      ? "Dosya uygulama içi düzenleme için çok büyük"
      : reason === "too-large-preview"
        ? "Dosya uygulama içi önizleme için çok büyük"
        : "Bu dosya türü uygulama içinde düzenlenemiyor";

  const description = isExecutable
    ? "Bu dosya bir program veya sistem betiği olabilir. Yanlışlıkla çalıştırmayı önlemek için dosya yöneticisinde konumunu açabilirsiniz."
    : reason === "too-large-text"
      ? "10 MB üzerindeki metin ve kod dosyaları performansı korumak için doğrudan editörde açılmaz. Sisteminizin varsayılan uygulamasıyla açabilirsiniz."
      : reason === "too-large-preview"
        ? "50 MB üzerindeki medya veya belge dosyaları bellek kullanımını korumak için uygulama içinde yüklenmez. Sisteminizin varsayılan uygulamasıyla açabilirsiniz."
        : "İkili (binary) veya harici formatlı bu dosyayı görüntülemek ve düzenlemek için sisteminizin varsayılan uygulamasını kullanabilirsiniz.";

  return (
    <div className="binary-file-shell">
      <div className="binary-file-card">
        <div className="binary-file-icon">
          {isExecutable ? (
            <ShieldAlert size={36} />
          ) : reason !== "binary" ? (
            <AlertTriangle size={36} />
          ) : isArchive ? (
            <FileArchive size={36} />
          ) : fileInfo.category === "pdf" ? (
            <FileText size={36} />
          ) : (
            <File size={36} />
          )}
        </div>

        <h2 className="binary-file-name" title={fileInfo.name}>
          {fileInfo.name}
        </h2>

        <div className="binary-file-meta">
          <span className="file-type-badge">
            {getFileCategoryLabel(fileInfo.category, fileInfo.extension)}
          </span>
          {fileInfo.extension && <span>.{fileInfo.extension}</span>}
          <span>{formatFileSize(fileInfo.size)}</span>
        </div>

        <p className="binary-file-title">{title}</p>
        <p className="binary-file-description">{description}</p>

        <button
          type="button"
          className="btn btn-primary binary-open-btn"
          onClick={() => onOpenExternal(fileInfo.path)}
        >
          {isExecutable ? <FolderOpen size={16} /> : <ExternalLink size={16} />}
          {isExecutable ? "Klasörde Göster" : "Varsayılan Uygulamayla Aç"}
        </button>
      </div>
    </div>
  );
});
