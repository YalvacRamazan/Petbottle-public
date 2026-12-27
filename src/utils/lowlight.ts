import { createLowlight } from "lowlight";
import type { LanguageFn } from "highlight.js";

// Register only the core languages eagerly so startup doesn't parse/compile
// all 37 `common` grammars twice. Remaining languages load on demand.
import plaintext from "highlight.js/lib/languages/plaintext";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import json from "highlight.js/lib/languages/json";
import bash from "highlight.js/lib/languages/bash";
import markdown from "highlight.js/lib/languages/markdown";

export const lowlight = createLowlight({
  plaintext,
  javascript,
  typescript,
  python,
  rust,
  xml,
  css,
  json,
  bash,
  markdown,
});

const LAZY_LANGUAGE_LOADERS: Record<string, () => Promise<{ default: LanguageFn }>> = {
  c: () => import("highlight.js/lib/languages/c"),
  cpp: () => import("highlight.js/lib/languages/cpp"),
  csharp: () => import("highlight.js/lib/languages/csharp"),
  diff: () => import("highlight.js/lib/languages/diff"),
  dockerfile: () => import("highlight.js/lib/languages/dockerfile"),
  go: () => import("highlight.js/lib/languages/go"),
  graphql: () => import("highlight.js/lib/languages/graphql"),
  ini: () => import("highlight.js/lib/languages/ini"),
  java: () => import("highlight.js/lib/languages/java"),
  kotlin: () => import("highlight.js/lib/languages/kotlin"),
  less: () => import("highlight.js/lib/languages/less"),
  lua: () => import("highlight.js/lib/languages/lua"),
  makefile: () => import("highlight.js/lib/languages/makefile"),
  perl: () => import("highlight.js/lib/languages/perl"),
  php: () => import("highlight.js/lib/languages/php"),
  r: () => import("highlight.js/lib/languages/r"),
  ruby: () => import("highlight.js/lib/languages/ruby"),
  scss: () => import("highlight.js/lib/languages/scss"),
  sql: () => import("highlight.js/lib/languages/sql"),
  swift: () => import("highlight.js/lib/languages/swift"),
  yaml: () => import("highlight.js/lib/languages/yaml"),
};

const inFlightLoads = new Map<string, Promise<boolean>>();

/**
 * Ensures a language grammar is registered on the shared lowlight instance.
 * Returns true if the language is ready for highlighting.
 */
export function ensureLowlightLanguage(language: string | null): Promise<boolean> {
  if (!language) return Promise.resolve(false);
  if (lowlight.registered(language)) return Promise.resolve(true);

  const existing = inFlightLoads.get(language);
  if (existing) return existing;

  const loader = LAZY_LANGUAGE_LOADERS[language];
  if (!loader) return Promise.resolve(false);

  const promise = loader()
    .then((mod) => {
      if (!lowlight.registered(language)) {
        lowlight.register(language, mod.default);
      }
      return true;
    })
    .catch(() => false)
    .finally(() => {
      inFlightLoads.delete(language);
    });

  inFlightLoads.set(language, promise);
  return promise;
}
