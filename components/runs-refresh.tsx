"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

export function RunsRefresh() {
  const router = useRouter();

  useEffect(() => {
    const refresh = () => router.refresh();
    window.addEventListener("pageshow", refresh);
    return () => window.removeEventListener("pageshow", refresh);
  }, [router]);

  return null;
}
