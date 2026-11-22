"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AppChrome, CampProvider } from "./camp";

export function WorkspaceShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/offline") return children;

  return (
    <CampProvider workspaceOnly>
      <AppChrome>{children}</AppChrome>
    </CampProvider>
  );
}
