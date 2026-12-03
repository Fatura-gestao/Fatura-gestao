import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// Painel estático: código em ./panel, saída em ./dist (Cloudflare Pages / Netlify: build "npm run build:panel", saída "dist").
export default defineConfig({
  root: "panel",
  envDir: fileURLToPath(new URL("./", import.meta.url)), // lê .env.production da raiz do repositório
  plugins: [react()],
  resolve: { alias: { "@": fileURLToPath(new URL("./", import.meta.url)) } },
  build: { outDir: "../dist", emptyOutDir: true, sourcemap: false },
  server: { port: 5173 },
});
