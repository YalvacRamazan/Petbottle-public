import { memo } from "react";
import { NodeViewWrapper, NodeViewContent, type NodeViewProps } from "@tiptap/react";

const CODE_LANGUAGES = [
  { value: "plaintext", label: "Plain Text" },
  { value: "javascript", label: "JavaScript" },
  { value: "typescript", label: "TypeScript" },
  { value: "python", label: "Python" },
  { value: "rust", label: "Rust" },
  { value: "xml", label: "HTML / XML" },
  { value: "css", label: "CSS" },
  { value: "json", label: "JSON" },
  { value: "bash", label: "Bash" },
  { value: "markdown", label: "Markdown" },
];

export const CodeBlockComponent = memo(({ node, updateAttributes }: NodeViewProps) => {
  const language = (node.attrs.language as string) || "plaintext";

  return (
    <NodeViewWrapper className="block-code-wrapper" data-language={language}>
      <div className="code-block-header" contentEditable={false}>
        <select
          className="code-language-select"
          value={language}
          onChange={(e) => updateAttributes({ language: e.target.value })}
          aria-label="Kod dili"
        >
          {CODE_LANGUAGES.map((lang) => (
            <option key={lang.value} value={lang.value}>
              {lang.label}
            </option>
          ))}
        </select>
      </div>
      <pre spellCheck={false}>
        <NodeViewContent as={"code" as "div"} className={`language-${language}`} />
      </pre>
    </NodeViewWrapper>
  );
});
