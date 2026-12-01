"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { ConnectivityShell } from "./connectivity-shell";
import { AppChrome, CampProvider } from "./camp";

export function WorkspaceShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <CampProvider workspaceOnly>
      {pathname === "/offline" ? (
        children
      ) : (
        <ConnectivityShell>
          <AppChrome>{children}</AppChrome>
        </ConnectivityShell>
      )}
    </CampProvider>
  );
}
