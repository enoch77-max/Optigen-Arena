import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { preload } from "react-dom";
import { PwaRegister } from "@/components/pwa-register";
import "./globals.css";

export const metadata: Metadata = {
  title: "Optigen",
  description: "Generate optical prompts and keep your workspace in sync with Optigen.",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Optigen", statusBarStyle: "default" },
  icons: {
    icon: [
      { url: "/icons/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon.svg", sizes: "any", type: "image/svg+xml" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

// Standalone display colour: matches the app's light background so the installed
// window and the browser chrome blend into one surface.
export const viewport: Viewport = { themeColor: "#f4f6fb", viewportFit: "cover" };

export default function RootLayout({ children }: { children: ReactNode }) {
  // Self-hosted fonts: ask the browser for the Latin faces while the page HTML is still
  // arriving, so the first paint uses the real typeface instead of a fallback.
  preload("/fonts/inter-latin.woff2", { as: "font", type: "font/woff2", crossOrigin: "anonymous" });
  preload("/fonts/roboto-mono-latin.woff2", { as: "font", type: "font/woff2", crossOrigin: "anonymous" });

  return (
    <html lang="en">
      <body>
        {children}
        {/* Client-only: registers public/sw.js for the installable, offline-capable app. */}
        <PwaRegister />
      </body>
    </html>
  );
}
