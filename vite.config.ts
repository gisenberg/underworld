import { defineConfig } from "vite";

export default defineConfig({
  base: "/underworld/",
  publicDir: "original/UW",
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          three: ["three"],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 4173,
  },
});
