import type { Metadata } from "next";
import type { ReactNode } from "react";
import { preload } from "react-dom";
import "./globals.css";

export const metadata: Metadata = {
  title: "Prompt Gen",
  description: "Minimal optical prompt generator",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  // Self-hosted fonts: ask the browser for the Latin faces while the page HTML is still
  // arriving, so the first paint uses the real typeface instead of a fallback.
  preload("/fonts/inter-latin.woff2", { as: "font", type: "font/woff2", crossOrigin: "anonymous" });
  preload("/fonts/roboto-mono-latin.woff2", { as: "font", type: "font/woff2", crossOrigin: "anonymous" });

  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
