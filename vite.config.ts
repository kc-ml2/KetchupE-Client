import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";
import electron from "vite-plugin-electron";

// Electron 39의 Node 22에서는 node:sqlite가 아직 experimental 이라 실행마다 경고를 stderr로 출력한다.
if (!(process.env.NODE_OPTIONS ?? "").includes("--disable-warning")) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --disable-warning=ExperimentalWarning`.trim();
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tsconfigPaths(),
      electron([
        {
          entry: "electron/main.ts",
          vite: {
            build: {
              outDir: "dist-electron",
              rollupOptions: {
                external: ["electron", "node:sqlite"],
              },
            },
          },
        },
        {
          entry: "electron/preload.js",
          onstart(options) {
            options.reload();
          },
          vite: {
            build: {
              outDir: "dist-electron",
              rollupOptions: {
                external: ["electron"],
                output: {
                  format: "cjs",
                },
              },
            },
          },
        },
      ]),
    ],
    build: {
      outDir: "dist",
      target: ["es2019", "safari13"],
    },
  };
});