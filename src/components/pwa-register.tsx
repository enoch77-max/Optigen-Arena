"use client";

import { useEffect } from "react";
import { registerServiceWorker } from "@/lib/pwa";

/** Mounts once in the root layout so the Next.js build registers the service worker. */
export function PwaRegister() {
  useEffect(() => {
    registerServiceWorker();
  }, []);
  return null;
}
