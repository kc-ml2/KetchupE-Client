import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";
import { webAgent } from "./electron/webAgent.js";

// No Electron plugin or desktop process in this development host.
export default defineConfig({
  plugins: [webAgent(), react(), tsconfigPaths()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    cors: false,
    fs: { deny: ["**/config.json", ".env", ".env.*", "**/*.{crt,pem,key,ketchup}", "**/.git/**", "**/private/**"] },
    watch: { ignored: ["**/private/**"] },
  },
});
