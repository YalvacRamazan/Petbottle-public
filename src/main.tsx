import React from "react";
import ReactDOM from "react-dom/client";
// Import only latin + latin-ext subsets (covers English + Turkish glyphs)
// instead of all Unicode ranges (cyrillic/greek/vietnamese).
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-ext-400.css";
import "@fontsource/inter/latin-400-italic.css";
import "@fontsource/inter/latin-ext-400-italic.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-ext-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-ext-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/inter/latin-ext-700.css";
import "@fontsource/plus-jakarta-sans/latin-600.css";
import "@fontsource/plus-jakarta-sans/latin-ext-600.css";
import "@fontsource/plus-jakarta-sans/latin-700.css";
import "@fontsource/plus-jakarta-sans/latin-ext-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-ext-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "@fontsource/jetbrains-mono/latin-ext-500.css";
import App from "./App";

// Ensure saved theme is applied synchronously before React renders
// (reinforces the inline boot script in index.html).
try {
  const savedTheme = localStorage.getItem("theme");
  const validThemes = new Set(["light", "dark", "forest", "ocean", "sunset"]);
  const initialTheme = savedTheme && validThemes.has(savedTheme) ? savedTheme : "light";
  document.documentElement.dataset.theme = initialTheme;
  if (document.body) {
    document.body.dataset.theme = initialTheme;
  }
} catch {
  // Ignore storage access errors in restricted contexts
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
