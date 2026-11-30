"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { DueReviewDigest } from "./due-review-digest";
import { AppChrome, CampProvider } from "./camp";

export function WorkspaceShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/presentation") return children;
  return (
    <CampProvider workspaceOnly>
      {pathname !== "/offline" && (
        <DueReviewDigest onDigestPage={pathname === "/review-digest"} />
      )}
      {pathname === "/offline" ? children : <AppChrome>{children}</AppChrome>}
    </CampProvider>
  );
}
