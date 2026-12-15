import React from "react";

export interface BlockTypeOption {
  type: string;
  label: string;
  icon: React.ReactNode;
  depth?: number;
  description?: string;
}

export type ThemeName = "light" | "dark" | "forest" | "ocean" | "sunset";

export interface FileNode {
  name: string;
  path: string;
  is_dir: boolean;
  children?: FileNode[];
}
