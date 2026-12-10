import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    // Sends /api/... requests from the app to our token server
    proxy: { "/api": "http://localhost:3001" },
  },
});
