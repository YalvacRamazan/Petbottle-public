import { memo, useEffect, useState, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ExternalLink,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Music,
  Loader2,
  AlertCircle,
} from "lucide-react";
import type { FileInfo } from "../../types";
import { formatFileSize, getFileCategoryLabel } from "../../utils/fileTypes";
import { BinaryFileCard } from "./BinaryFileCard";

interface MediaPreviewProps {
  fileInfo: FileInfo;
  onOpenExternal: (path: string) => void;
}

const MIN_ZOOM = 25;
const MAX_ZOOM = 400;
const ZOOM_STEP = 25;

export const MediaPreview = memo(({ fileInfo, onOpenExternal }: MediaPreviewProps) => {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    setZoom("fit");
    setNaturalSize(null);
    if (fileInfo.too_large) {
      setBlobUrl(null);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;

    setLoading(true);
    setError(null);
    setBlobUrl(null);

    invoke<ArrayBuffer>("read_file_binary", { path: fileInfo.path })
      .then((buffer) => {
        if (cancelled) return;
        const blob = new Blob([buffer], { type: fileInfo.mime_type });
        createdUrl = URL.createObjectURL(blob);
        setBlobUrl(createdUrl);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(String(err));
        setLoading(false);
      });

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [fileInfo.path, fileInfo.mime_type, fileInfo.too_large]);

  const handleZoomIn = useCallback(() => {
    setZoom((prev) => {
      const current = prev === "fit" ? 100 : prev;
      return Math.min(MAX_ZOOM, current + ZOOM_STEP);
    });
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoom((prev) => {
      const current = prev === "fit" ? 100 : prev;
      return Math.max(MIN_ZOOM, current - ZOOM_STEP);
    });
  }, []);

  if (fileInfo.too_large) {
    return (
      <BinaryFileCard
        fileInfo={fileInfo}
        reason="too-large-preview"
        onOpenExternal={onOpenExternal}
      />
    );
  }

  return (
    <div className="media-preview-shell">
      <div className="media-preview-toolbar">
        <div className="media-preview-meta">
          <span className="file-type-badge">
            {getFileCategoryLabel(fileInfo.category, fileInfo.extension)}
          </span>
          <span className="media-preview-filename" title={fileInfo.name}>
            {fileInfo.name}
          </span>
          <span className="media-preview-size">{formatFileSize(fileInfo.size)}</span>
        </div>

        <div className="media-preview-actions">
          {fileInfo.category === "image" && blobUrl && (
            <div className="media-zoom-controls">
              <button
                type="button"
                className="btn btn-icon btn-secondary"
                onClick={handleZoomOut}
                title="Uzaklaştır"
              >
                <ZoomOut size={14} />
              </button>
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={() => setZoom("fit")}
                title="Ekrana Sığdır"
              >
                <Maximize2 size={13} />
                {zoom === "fit" ? "Sığdır" : `${zoom}%`}
              </button>
              <button
                type="button"
                className="btn btn-icon btn-secondary"
                onClick={handleZoomIn}
                title="Yakınlaştır"
              >
                <ZoomIn size={14} />
              </button>
            </div>
          )}

          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={() => onOpenExternal(fileInfo.path)}
          >
            <ExternalLink size={14} />
            Sistem Uygulamasıyla Aç
          </button>
        </div>
      </div>

      <div className="media-preview-body">
        {loading && (
          <div className="media-preview-state">
            <Loader2 size={28} className="media-spinner" />
            <span>Önizleme yükleniyor...</span>
          </div>
        )}

        {!loading && error && (
          <div className="media-preview-state">
            <AlertCircle size={28} />
            <span>Önizleme yüklenemedi: {error}</span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onOpenExternal(fileInfo.path)}
            >
              Varsayılan Uygulamayla Aç
            </button>
          </div>
        )}

        {!loading && !error && blobUrl && fileInfo.category === "image" && (
          <div className={`media-image-stage ${zoom === "fit" ? "is-fit" : "is-zoomed"}`}>
            <img
              src={blobUrl}
              alt={fileInfo.name}
              className={`media-image ${zoom === "fit" ? "is-fit" : ""}`}
              style={
                zoom === "fit"
                  ? undefined
                  : naturalSize && naturalSize.width > 0 && naturalSize.height > 0
                    ? {
                        width: `${Math.round((naturalSize.width * zoom) / 100)}px`,
                        height: `${Math.round((naturalSize.height * zoom) / 100)}px`,
                        maxWidth: "none",
                        maxHeight: "none",
                      }
                    : {
                        width: `${zoom}%`,
                        maxWidth: "none",
                        maxHeight: "none",
                      }
              }
              onLoad={(e) => {
                setNaturalSize({
                  width: e.currentTarget.naturalWidth,
                  height: e.currentTarget.naturalHeight,
                });
              }}
              onError={() =>
                setError("Bu görsel biçimi uygulama içi görüntüleyici tarafından desteklenmiyor")
              }
            />
          </div>
        )}

        {!loading && !error && blobUrl && fileInfo.category === "pdf" && (
          <iframe
            className="media-pdf-frame"
            src={blobUrl}
            title={fileInfo.name}
          />
        )}

        {!loading && !error && blobUrl && fileInfo.category === "audio" && (
          <div className="media-audio-card">
            <div className="media-audio-icon">
              <Music size={40} />
            </div>
            <div className="media-audio-title">{fileInfo.name}</div>
            <audio
              className="media-audio-player"
              controls
              src={blobUrl}
              onError={() =>
                setError("Bu ses biçimi uygulama içi oynatıcı tarafından desteklenmiyor")
              }
            />
          </div>
        )}

        {!loading && !error && blobUrl && fileInfo.category === "video" && (
          <div className="media-video-stage">
            <video
              className="media-video-player"
              controls
              src={blobUrl}
              onError={() =>
                setError("Bu video biçimi uygulama içi oynatıcı tarafından desteklenmiyor")
              }
            />
          </div>
        )}
      </div>
    </div>
  );
});
