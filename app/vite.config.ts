import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  clearScreen: false, // keep Tauri CLI output visible
  server: {
    port: 5173,
    strictPort: true,
  },
});
