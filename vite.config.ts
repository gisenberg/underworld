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
        manualChunks(id) {
          if (id.includes("/node_modules/fflate/")) return "archive";
          if (id.includes("/node_modules/three/")) return "three";
          if (
            id.endsWith("/src/uw/activation.ts") ||
            id.endsWith("/src/uw/interaction.ts") ||
            id.endsWith("/src/uw/objects.ts")
          ) return "world";
          return undefined;
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 4173,
  },
});
