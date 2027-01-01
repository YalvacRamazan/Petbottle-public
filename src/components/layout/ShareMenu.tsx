import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Cloud,
  Copy,
  ExternalLink,
  Mail,
  MessageCircle,
  MessageSquareText,
  MessagesSquare,
  Send,
  Share2,
  Shield,
} from "lucide-react";
import {
  type SharePayload,
  type SharePayloadInput,
  type SharePlatformId,
  type ShareTarget,
  buildShareTargets,
  isAllowedShareUrl,
  prepareSharePayload,
} from "../../utils/shareLinks";

export interface ShareMenuProps {
  getShareInput: () => SharePayloadInput;
  onNotify: (message: string, type?: "success" | "error" | "info") => void;
  openExternalUrl?: (url: string) => Promise<void>;
  copyToClipboard?: (text: string) => Promise<void>;
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function defaultOpenExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    await openUrl(url);
    return;
  }

  if (url.startsWith("mailto:")) {
    window.location.href = url;
    return;
  }

  window.open(url, "_blank", "noopener,noreferrer");
}

async function defaultCopyToClipboard(text: string): Promise<void> {
  if (!navigator.clipboard?.writeText) {
    throw new Error("Pano erişimi kullanılamıyor");
  }
  await navigator.clipboard.writeText(text);
}

function renderPlatformIcon(id: SharePlatformId) {
  switch (id) {
    case "whatsapp":
      return <MessageCircle size={16} aria-hidden="true" />;
    case "telegram":
      return <Send size={16} aria-hidden="true" />;
    case "signal":
      return <Shield size={16} aria-hidden="true" />;
    case "discord":
      return <MessagesSquare size={16} aria-hidden="true" />;
    case "x":
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
        </svg>
      );
    case "bluesky":
      return <Cloud size={16} aria-hidden="true" />;
    case "reddit":
      return <MessageSquareText size={16} aria-hidden="true" />;
    case "email":
      return <Mail size={16} aria-hidden="true" />;
  }
}

function getTargetHint(target: ShareTarget, hasText: boolean): string {
  if (target.copyBeforeOpen) {
    return hasText ? "Kopyala + aç" : "Tarayıcıda aç";
  }
  if (target.id === "email") {
    return hasText ? "Postayla gönder" : "Posta aç";
  }
  return hasText ? "Metinle paylaş" : "Tarayıcıda aç";
}

function detectGridColumns(items: HTMLButtonElement[]): number {
  if (items.length < 2) return 1;
  const firstTop = items[0].getBoundingClientRect().top;
  const secondTop = items[1].getBoundingClientRect().top;
  return Math.abs(firstTop - secondTop) < 4 ? 2 : 1;
}

export const ShareMenu = memo(function ShareMenu({
  getShareInput,
  onNotify,
  openExternalUrl = defaultOpenExternalUrl,
  copyToClipboard = defaultCopyToClipboard,
}: ShareMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [payload, setPayload] = useState<SharePayload>(() =>
    prepareSharePayload({})
  );

  const menuId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const focusRafRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);

  const cancelPendingFocus = useCallback(() => {
    if (focusRafRef.current !== null) {
      cancelAnimationFrame(focusRafRef.current);
      focusRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      cancelPendingFocus();
    };
  }, [cancelPendingFocus]);

  const refreshPayload = useCallback((): SharePayload => {
    const next = prepareSharePayload(getShareInput());
    setPayload(next);
    return next;
  }, [getShareInput]);

  const closeMenu = useCallback(
    (restoreFocus: boolean) => {
      cancelPendingFocus();
      setIsOpen(false);
      if (restoreFocus) {
        triggerRef.current?.focus();
      }
    },
    [cancelPendingFocus]
  );

  const handleToggle = useCallback(() => {
    if (isOpen) {
      closeMenu(false);
      return;
    }
    refreshPayload();
    setIsOpen(true);
  }, [isOpen, closeMenu, refreshPayload]);

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        closeMenu(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu(true);
        return;
      }

      if (event.key === "Tab") {
        closeMenu(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, closeMenu]);

  const handleMenuKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const menuEl = menuRef.current;
      if (!menuEl) return;

      const items = Array.from(
        menuEl.querySelectorAll<HTMLButtonElement>(
          '[role="menuitem"]:not(:disabled)'
        )
      );
      if (items.length === 0) return;

      const active = document.activeElement;
      const currentIndex =
        active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
      const cols = detectGridColumns(items);

      if (event.key === "ArrowRight") {
        event.preventDefault();
        const nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
        items[nextIndex].focus();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        const prevIndex =
          currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
        items[prevIndex].focus();
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        if (currentIndex < 0) {
          items[0].focus();
          return;
        }
        const candidate = currentIndex + cols;
        const nextIndex =
          candidate < items.length
            ? candidate
            : currentIndex < items.length - 1
              ? items.length - 1
              : 0;
        items[nextIndex].focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        if (currentIndex < 0) {
          items[items.length - 1].focus();
          return;
        }
        const candidate = currentIndex - cols;
        const prevIndex =
          candidate >= 0
            ? candidate
            : currentIndex > 0
              ? 0
              : items.length - 1;
        items[prevIndex].focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        items[0].focus();
      } else if (event.key === "End") {
        event.preventDefault();
        items[items.length - 1].focus();
      }
    },
    []
  );

  const handleTriggerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === "ArrowDown" && !isOpen) {
        event.preventDefault();
        refreshPayload();
        setIsOpen(true);
        cancelPendingFocus();
        focusRafRef.current = requestAnimationFrame(() => {
          focusRafRef.current = null;
          const firstItem = menuRef.current?.querySelector<HTMLButtonElement>(
            '[role="menuitem"]:not(:disabled)'
          );
          firstItem?.focus();
        });
      }
    },
    [isOpen, refreshPayload, cancelPendingFocus]
  );

  const handleShareTarget = useCallback(
    async (target: ShareTarget, currentPayload: SharePayload) => {
      closeMenu(false);

      if (!isAllowedShareUrl(target.url)) {
        if (isMountedRef.current) {
          onNotify("Geçersiz paylaşım bağlantısı", "error");
        }
        return;
      }

      const shouldCopy =
        currentPayload.hasText &&
        (target.copyBeforeOpen || currentPayload.truncated);

      let copied = false;
      if (shouldCopy) {
        try {
          await copyToClipboard(currentPayload.fullText);
          copied = true;
        } catch (err) {
          console.warn("Paylaşım öncesi panoya kopyalama başarısız:", err);
          copied = false;
        }
      }

      try {
        await openExternalUrl(target.url);
      } catch (err) {
        if (isMountedRef.current) {
          onNotify(`Bağlantı açılamadı: ${err}`, "error");
        }
        return;
      }

      if (!isMountedRef.current) return;

      if (target.copyBeforeOpen) {
        if (currentPayload.hasText && copied) {
          onNotify(
            `Metin panoya kopyalandı, ${target.label}'da yapıştırabilirsiniz`,
            "info"
          );
        } else if (currentPayload.hasText) {
          onNotify(`${target.label} açıldı (metin panoya kopyalanamadı)`, "info");
        } else {
          onNotify(`${target.label} tarayıcıda açıldı`, "info");
        }
        return;
      }

      if (currentPayload.truncated) {
        onNotify(
          copied
            ? "Metin URL sınırı için kısaltıldı; tamamı panoya kopyalandı"
            : "Metin URL sınırı için kısaltıldı",
          "info"
        );
      }
    },
    [closeMenu, copyToClipboard, onNotify, openExternalUrl]
  );

  const handleCopyContent = useCallback(
    async (currentPayload: SharePayload) => {
      if (!currentPayload.hasText) return;
      closeMenu(false);
      try {
        await copyToClipboard(currentPayload.fullText);
        if (isMountedRef.current) {
          onNotify("İçerik panoya kopyalandı ✓", "success");
        }
      } catch (err) {
        if (isMountedRef.current) {
          onNotify(`Panoya kopyalanamadı: ${err}`, "error");
        }
      }
    },
    [closeMenu, copyToClipboard, onNotify]
  );

  const targets = useMemo(
    () => (isOpen ? buildShareTargets(payload) : []),
    [isOpen, payload]
  );

  const headerTitle = payload.title
    ? payload.title
    : "Tarayıcı üzerinden paylaş";
  const headerSubtitle = payload.hasText
    ? payload.truncated
      ? "Uzun metin: bağlantılar kısaltılır, tamamı panoya kopyalanır"
      : "Belge içeriği seçilen platforma aktarılır"
    : payload.title
      ? "Metin içeriği yok — platformlar doğrudan açılır"
      : "Açık belge yok — platformlar doğrudan açılır";

  return (
    <div className="share-menu-anchor" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`btn btn-sm ${isOpen ? "btn-primary" : "btn-secondary"}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        onClick={handleToggle}
        onKeyDown={handleTriggerKeyDown}
        title="Tarayıcı üzerinden paylaş"
      >
        <Share2 size={16} aria-hidden="true" />
        Share
      </button>

      {isOpen && (
        <div
          id={menuId}
          ref={menuRef}
          className="share-menu-popover"
          role="menu"
          aria-label="Paylaşım platformları"
          onKeyDown={handleMenuKeyDown}
        >
          <div className="share-menu-header">
            <div className="share-menu-title" title={headerTitle}>
              {headerTitle}
            </div>
            <div className="share-menu-subtitle">{headerSubtitle}</div>
          </div>

          <div className="share-menu-grid">
            {targets.map((target) => (
              <button
                key={target.id}
                type="button"
                role="menuitem"
                className="share-menu-item share-menu-tile"
                title={target.description}
                onClick={() => void handleShareTarget(target, payload)}
              >
                <span
                  className={`share-menu-badge share-badge-${target.id}`}
                  aria-hidden="true"
                >
                  {renderPlatformIcon(target.id)}
                </span>
                <span className="share-menu-item-body">
                  <span className="share-menu-item-label">{target.label}</span>
                  <span className="share-menu-item-desc">
                    {getTargetHint(target, payload.hasText)}
                  </span>
                </span>
                <span className="share-menu-item-trailing" aria-hidden="true">
                  <ExternalLink size={12} />
                </span>
              </button>
            ))}
          </div>

          <div className="share-menu-divider" role="separator" />

          <button
            type="button"
            role="menuitem"
            className="share-menu-item"
            disabled={!payload.hasText}
            onClick={() => void handleCopyContent(payload)}
          >
            <span
              className="share-menu-badge share-badge-copy"
              aria-hidden="true"
            >
              <Copy size={16} />
            </span>
            <span className="share-menu-item-body">
              <span className="share-menu-item-label">İçeriği Kopyala</span>
              <span className="share-menu-item-desc">
                {payload.hasText
                  ? "Tüm metni panoya kopyala"
                  : "Kopyalanacak metin yok"}
              </span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
});
