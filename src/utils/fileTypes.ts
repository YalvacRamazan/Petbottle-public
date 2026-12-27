import type { FileCategory, FileNode } from "../types";

export const MAX_HIGHLIGHT_CHARS = 50_000;

export function normalizeLineEndings(text: string): {
  normalized: string;
  usesCrlf: boolean;
} {
  const usesCrlf = text.includes("\r\n");
  if (!usesCrlf && !text.includes("\r")) {
    return { normalized: text, usesCrlf: false };
  }
  return {
    normalized: text.replace(/\r\n?/g, "\n"),
    usesCrlf,
  };
}

export function restoreLineEndings(text: string, usesCrlf: boolean): string {
  if (!usesCrlf) return text;
  return text.replace(/\n/g, "\r\n");
}

const EDITABLE_CATEGORIES = new Set<FileCategory>(["markdown", "code", "text"]);

// Maps lowercase file extensions to `lowlight` (`common`) grammar names.
const EXTENSION_TO_LOWLIGHT = new Map<string, string>([
  ["md", "markdown"],
  ["markdown", "markdown"],
  ["mdx", "markdown"],
  ["mkd", "markdown"],
  ["js", "javascript"],
  ["jsx", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["ts", "typescript"],
  ["tsx", "typescript"],
  ["mts", "typescript"],
  ["cts", "typescript"],
  ["py", "python"],
  ["pyw", "python"],
  ["pyi", "python"],
  ["rs", "rust"],
  ["go", "go"],
  ["java", "java"],
  ["kt", "kotlin"],
  ["kts", "kotlin"],
  ["c", "c"],
  ["h", "c"],
  ["cpp", "cpp"],
  ["cc", "cpp"],
  ["cxx", "cpp"],
  ["hpp", "cpp"],
  ["hh", "cpp"],
  ["cs", "csharp"],
  ["rb", "ruby"],
  ["php", "php"],
  ["swift", "swift"],
  ["lua", "lua"],
  ["pl", "perl"],
  ["pm", "perl"],
  ["r", "r"],
  ["sh", "bash"],
  ["bash", "bash"],
  ["zsh", "bash"],
  ["html", "xml"],
  ["htm", "xml"],
  ["xhtml", "xml"],
  ["xml", "xml"],
  ["xsl", "xml"],
  ["xsd", "xml"],
  ["svg", "xml"],
  ["vue", "xml"],
  ["svelte", "xml"],
  ["css", "css"],
  ["scss", "scss"],
  ["less", "less"],
  ["json", "json"],
  ["jsonc", "json"],
  ["json5", "json"],
  ["yaml", "yaml"],
  ["yml", "yaml"],
  ["toml", "ini"],
  ["ini", "ini"],
  ["cfg", "ini"],
  ["conf", "ini"],
  ["env", "bash"],
  ["sql", "sql"],
  ["graphql", "graphql"],
  ["gql", "graphql"],
  ["diff", "diff"],
  ["patch", "diff"],
  ["makefile", "makefile"],
  ["dockerfile", "dockerfile"],
]);

const SPECIAL_FILENAME_TO_LOWLIGHT = new Map<string, string>([
  ["makefile", "makefile"],
  ["gnumakefile", "makefile"],
  ["dockerfile", "dockerfile"],
  ["containerfile", "dockerfile"],
]);

const SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

export function getLowlightLanguage(
  extension: string | null | undefined,
  fileName?: string
): string | null {
  if (extension) {
    const normalized = extension.replace(/^\./, "").toLowerCase();
    const mapped = EXTENSION_TO_LOWLIGHT.get(normalized);
    if (mapped) return mapped;
  }

  if (fileName) {
    const mapped = SPECIAL_FILENAME_TO_LOWLIGHT.get(fileName.toLowerCase());
    if (mapped) return mapped;
  }

  return null;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }

  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < SIZE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  if (unitIndex === 0) {
    return `${Math.round(value)} B`;
  }
  return `${value.toFixed(1)} ${SIZE_UNITS[unitIndex]}`;
}

export function getDisplayFileName(name: string): { stem: string; ext: string } {
  const lastDot = name.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === name.length - 1) {
    return { stem: name, ext: "" };
  }
  return {
    stem: name.slice(0, lastDot),
    ext: name.slice(lastDot),
  };
}

export function getFileCategoryLabel(
  category: FileCategory,
  extension?: string | null
): string {
  switch (category) {
    case "markdown":
      return "Markdown";
    case "code":
      return extension ? extension.toUpperCase() : "Kod";
    case "text":
      return "Metin";
    case "image":
      return "Görsel";
    case "pdf":
      return "PDF";
    case "audio":
      return "Ses";
    case "video":
      return "Video";
    case "binary":
      return "Dosya";
  }
}

export function findPreferredInitialFile(nodes: FileNode[]): FileNode | null {
  let firstEditable: FileNode | null = null;
  let firstAny: FileNode | null = null;

  const stack: FileNode[] = [];
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    stack.push(nodes[i]);
  }

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!node.is_dir) {
      if (node.name === "Hosgeldin.md") {
        return node;
      }
      if (!firstAny) {
        firstAny = node;
      }
      if (!firstEditable && node.category && EDITABLE_CATEGORIES.has(node.category)) {
        firstEditable = node;
      }
    } else if (node.children && node.children.length > 0) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        stack.push(node.children[i]);
      }
    }
  }

  return firstEditable ?? firstAny;
}
