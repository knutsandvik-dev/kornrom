import { defineConfig } from "vite";

// Tauri forventer fast port; TAURI_DEV_HOST brukes kun ved mobil/fjernutvikling.
const host = process.env.TAURI_DEV_HOST;

export default defineConfig(({ command }) => ({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: {
    target: "es2021",
    sourcemap: command !== "build",
    rollupOptions: {
      input: {
        main: "index.html",
        secondary: "secondary.html",
      },
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) return "vendor";
          if (id.includes("/src/i18n")) return "i18n";
          if (id.includes("/src/layout/")) return "layout";
          if (id.includes("/src/negative/")) return "negative";
          if (id.includes("/src/import/")) return "import";
          return undefined;
        },
      },
    },
  },
}));
