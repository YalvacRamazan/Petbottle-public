export const MAX_SHARE_TEXT_CHARS = 2000;
export const MAX_SHARE_ENCODED_LENGTH = 3500;
const MAX_SHARE_TITLE_CHARS = 200;
const MAX_SHARE_TITLE_ENCODED_LENGTH = 400;

export type SharePlatformId =
  | "whatsapp"
  | "telegram"
  | "signal"
  | "discord"
  | "x"
  | "bluesky"
  | "reddit"
  | "email";

export interface SharePayloadInput {
  fileName?: string | null;
  content?: string | null;
  isTextFile?: boolean;
}

export interface SharePayload {
  title: string;
  text: string;
  fullText: string;
  hasText: boolean;
  truncated: boolean;
}

export interface ShareTarget {
  id: SharePlatformId;
  label: string;
  description: string;
  url: string;
  copyBeforeOpen: boolean;
}

const ELLIPSIS = "…";
const ELLIPSIS_ENCODED_LENGTH = 9; // encodeURIComponent("…") === "%E2%80%A6"

function isUnescapedUriComponentChar(cp: number): boolean {
  return (
    (cp >= 0x41 && cp <= 0x5a) || // A-Z
    (cp >= 0x61 && cp <= 0x7a) || // a-z
    (cp >= 0x30 && cp <= 0x39) || // 0-9
    cp === 0x2d || // -
    cp === 0x5f || // _
    cp === 0x2e || // .
    cp === 0x21 || // !
    cp === 0x7e || // ~
    cp === 0x2a || // *
    cp === 0x27 || // '
    cp === 0x28 || // (
    cp === 0x29 // )
  );
}

function getEncodedCodePointLength(cp: number): number {
  if (cp <= 0x7f) {
    return isUnescapedUriComponentChar(cp) ? 1 : 3;
  }
  if (cp <= 0x7ff) {
    return 6;
  }
  // Lone UTF-16 surrogates (0xD800..0xDFFF) are sanitized to U+FFFD (3 UTF-8 bytes = 9 encoded chars)
  if (cp <= 0xffff) {
    return 9;
  }
  return 12;
}

function toWellFormedString(value: string): string {
  const withWellFormed = value as string & { toWellFormed?: () => string };
  if (typeof withWellFormed.toWellFormed === "function") {
    return withWellFormed.toWellFormed();
  }

  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value.slice(i, i + 2);
        i++;
      } else {
        out += "\uFFFD";
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += "\uFFFD";
    } else {
      out += value[i];
    }
  }
  return out;
}

function safeEncodeURIComponent(value: string): string {
  return encodeURIComponent(toWellFormedString(value));
}

export function truncateForShareUrl(
  text: string,
  maxChars: number = MAX_SHARE_TEXT_CHARS,
  maxEncodedLength: number = MAX_SHARE_ENCODED_LENGTH
): { text: string; truncated: boolean } {
  if (!text) {
    return { text: "", truncated: false };
  }

  const safeMaxChars = Number.isFinite(maxChars) ? Math.floor(maxChars) : 0;
  const safeMaxEncoded = Number.isFinite(maxEncodedLength)
    ? Math.floor(maxEncodedLength)
    : 0;

  if (safeMaxChars <= 0 || safeMaxEncoded < ELLIPSIS_ENCODED_LENGTH) {
    return { text: "", truncated: true };
  }

  let i = 0;
  let cpCount = 0;
  let encLen = 0;
  let lastCutIndex = 0;
  let hasLoneSurrogate = false;
  let truncated = false;

  while (i < text.length) {
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    if (cp >= 0xd800 && cp <= 0xdfff) {
      hasLoneSurrogate = true;
    }

    const nextCpCount = cpCount + 1;
    const nextEncLen = encLen + getEncodedCodePointLength(cp);

    if (nextCpCount > safeMaxChars || nextEncLen > safeMaxEncoded) {
      truncated = true;
      break;
    }

    i += step;
    cpCount = nextCpCount;
    encLen = nextEncLen;

    if (
      cpCount <= safeMaxChars - 1 &&
      encLen + ELLIPSIS_ENCODED_LENGTH <= safeMaxEncoded
    ) {
      lastCutIndex = i;
    }
  }

  if (!truncated) {
    return {
      text: hasLoneSurrogate ? toWellFormedString(text) : text,
      truncated: false,
    };
  }

  const rawPrefix = text.slice(0, lastCutIndex).trimEnd();
  const safePrefix = hasLoneSurrogate ? toWellFormedString(rawPrefix) : rawPrefix;
  return {
    text: `${safePrefix}${ELLIPSIS}`,
    truncated: true,
  };
}

export function prepareSharePayload(input: SharePayloadInput): SharePayload {
  const title = toWellFormedString((input.fileName ?? "").trim());
  if (!input.isTextFile || typeof input.content !== "string") {
    return {
      title,
      text: "",
      fullText: "",
      hasText: false,
      truncated: false,
    };
  }

  const normalizedContent = input.content.includes("\r")
    ? input.content.replace(/\r\n?/g, "\n")
    : input.content;
  const fullText = normalizedContent.trim();
  if (!fullText) {
    return {
      title,
      text: "",
      fullText: "",
      hasText: false,
      truncated: false,
    };
  }

  const { text, truncated } = truncateForShareUrl(fullText);
  return {
    title,
    text,
    fullText,
    hasText: true,
    truncated,
  };
}

export function buildShareUrl(
  platform: SharePlatformId,
  payload: Pick<SharePayload, "title" | "text" | "hasText">
): string {
  switch (platform) {
    case "whatsapp":
      return payload.hasText && payload.text
        ? `https://wa.me/?text=${safeEncodeURIComponent(payload.text)}`
        : "https://web.whatsapp.com/";

    case "telegram":
      return payload.hasText && payload.text
        ? `https://t.me/share/url?url=%20&text=${safeEncodeURIComponent(payload.text)}`
        : "https://web.telegram.org/";

    case "signal":
      return "https://signal.org/";

    case "discord":
      return "https://discord.com/channels/@me";

    case "x":
      return payload.hasText && payload.text
        ? `https://x.com/intent/tweet?text=${safeEncodeURIComponent(payload.text)}`
        : "https://x.com/intent/tweet";

    case "bluesky":
      return payload.hasText && payload.text
        ? `https://bsky.app/intent/compose?text=${safeEncodeURIComponent(payload.text)}`
        : "https://bsky.app/intent/compose";

    case "reddit": {
      const params: string[] = [];
      const trimmedTitle = payload.title.trim();
      if (trimmedTitle) {
        const safeTitle = truncateForShareUrl(
          trimmedTitle,
          MAX_SHARE_TITLE_CHARS,
          MAX_SHARE_TITLE_ENCODED_LENGTH
        ).text;
        params.push(`title=${safeEncodeURIComponent(safeTitle)}`);
      }
      if (payload.hasText && payload.text) {
        params.push(`text=${safeEncodeURIComponent(payload.text)}`);
      }
      return params.length > 0
        ? `https://www.reddit.com/submit?type=TEXT&${params.join("&")}`
        : "https://www.reddit.com/submit";
    }

    case "email": {
      const params: string[] = [];
      const trimmedTitle = payload.title.trim();
      if (trimmedTitle) {
        const safeTitle = truncateForShareUrl(
          trimmedTitle,
          MAX_SHARE_TITLE_CHARS,
          MAX_SHARE_TITLE_ENCODED_LENGTH
        ).text;
        params.push(`subject=${safeEncodeURIComponent(safeTitle)}`);
      }
      if (payload.hasText && payload.text) {
        params.push(`body=${safeEncodeURIComponent(payload.text)}`);
      }
      return params.length > 0 ? `mailto:?${params.join("&")}` : "mailto:";
    }
  }
}

export function buildShareTargets(payload: SharePayload): ShareTarget[] {
  return [
    {
      id: "whatsapp",
      label: "WhatsApp",
      description: payload.hasText
        ? "Tarayıcıda mesaj olarak paylaş"
        : "WhatsApp Web'i aç",
      url: buildShareUrl("whatsapp", payload),
      copyBeforeOpen: false,
    },
    {
      id: "telegram",
      label: "Telegram",
      description: payload.hasText
        ? "Tarayıcıda Telegram ile paylaş"
        : "Telegram Web'i aç",
      url: buildShareUrl("telegram", payload),
      copyBeforeOpen: false,
    },
    {
      id: "signal",
      label: "Signal",
      description: payload.hasText
        ? "Metni kopyalar ve Signal'ı açar"
        : "Signal sayfasını aç",
      url: buildShareUrl("signal", payload),
      copyBeforeOpen: true,
    },
    {
      id: "discord",
      label: "Discord",
      description: payload.hasText
        ? "Metni kopyalar ve Discord'u açar"
        : "Discord Web'i aç",
      url: buildShareUrl("discord", payload),
      copyBeforeOpen: true,
    },
    {
      id: "x",
      label: "X",
      description: payload.hasText
        ? "Tarayıcıda X gönderisi oluştur"
        : "X gönderi ekranını aç",
      url: buildShareUrl("x", payload),
      copyBeforeOpen: false,
    },
    {
      id: "bluesky",
      label: "Bluesky",
      description: payload.hasText
        ? "Tarayıcıda Bluesky gönderisi oluştur"
        : "Bluesky paylaşım ekranını aç",
      url: buildShareUrl("bluesky", payload),
      copyBeforeOpen: false,
    },
    {
      id: "reddit",
      label: "Reddit",
      description: payload.hasText
        ? "Tarayıcıda Reddit gönderisi oluştur"
        : "Reddit gönderi ekranını aç",
      url: buildShareUrl("reddit", payload),
      copyBeforeOpen: false,
    },
    {
      id: "email",
      label: "E-posta",
      description: payload.hasText
        ? "Varsayılan posta uygulamasıyla paylaş"
        : "Yeni e-posta oluştur",
      url: buildShareUrl("email", payload),
      copyBeforeOpen: false,
    },
  ];
}

export function isAllowedShareUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "mailto:";
  } catch {
    return false;
  }
}
