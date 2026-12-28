import React from "react";

export interface BlockTypeOption {
  type: string;
  label: string;
  icon: React.ReactNode;
  depth?: number;
  description?: string;
}

export type ThemeName = "light" | "dark" | "forest" | "ocean" | "sunset";

export type FileCategory =
  | "markdown"
  | "code"
  | "text"
  | "image"
  | "pdf"
  | "audio"
  | "video"
  | "binary";

export interface FileNode {
  name: string;
  path: string;
  is_dir: boolean;
  extension?: string | null;
  category?: FileCategory | null;
  children?: FileNode[];
}

export interface FileInfo {
  path: string;
  name: string;
  extension: string | null;
  category: FileCategory;
  mime_type: string;
  size: number;
  modified_ms?: number;
  is_editable: boolean;
  can_preview: boolean;
  too_large: boolean;
  is_executable: boolean;
}

export interface OpenFileResult {
  info: FileInfo;
  content: string | null;
}

export interface BootstrapResult {
  workspacePath: string;
  files: FileNode[];
  initialFile: OpenFileResult | null;
}
