import { defineConfig } from "vite";

const browserNodeStub = new URL("./src/node-stub.ts", import.meta.url).pathname;

export default defineConfig({
  base: "/underworld/",
  publicDir: "original/UW",
  resolve: {
    alias: {
      fs: browserNodeStub,
      path: browserNodeStub,
    },
  },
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
