import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/auth": "http://localhost:3001",
      "/generate": "http://localhost:3001",
      "/media": "http://localhost:3001",
      "/programs": "http://localhost:3001",
      "/settings": "http://localhost:3001",
      "/uploads": "http://localhost:3001",
      "/v2": "http://localhost:3001"
    }
  },
  test: {
    environment: "jsdom",
    setupFiles: "./src/test/setup.ts"
  }
});
