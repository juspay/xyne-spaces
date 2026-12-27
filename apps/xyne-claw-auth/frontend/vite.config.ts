import { defineConfig, type PreviewServer, type ViteDevServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

function sandboxPreviewPage(server: Pick<ViteDevServer | PreviewServer, "middlewares">): void {
  server.middlewares.use("/claw/preview.html", (_req, res, next) => {
    res.setHeader("Content-Security-Policy", "sandbox allow-scripts allow-forms allow-modals; frame-ancestors 'self'");
    next();
  });
}

export default defineConfig({
  base: "/claw/",
  plugins: [
    react(),
    tailwindcss(),
    {
      // As nginx.default.conf: the preview page is always sandboxed.
      name: "preview-page-sandbox",
      configureServer: sandboxPreviewPage,
      configurePreviewServer: sandboxPreviewPage,
    },
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      // The shared Claw browser code (packages/xyne-claw-shared/browser) uses this app's zod.
      zod: path.resolve(__dirname, "node_modules/zod"),
    },
  },
  server: {
    port: 5174,
    proxy: {
      "/claw/api/auth": {
        target: "http://localhost:3001",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/claw/, ""),
      },
      "/api/auth": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
      "/claw/api/v1": {
        target: "http://localhost:3003",
        changeOrigin: true,
      },
    },
  },
});
