import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ServiceWorkerRegistration } from "../components/service-worker-registration";
import { WorkspaceShell } from "../components/workspace-shell";
import "./globals.css";
import "../styles/screens.css";
import "../styles/search.css";
import "./quests/workspace.css";
import "../styles/workspace-library.css";
import "../styles/hideout.css";
import "../styles/simulation-run.css";
import "../styles/library-preview.css";
import "../styles/review-collections.css";
import "../styles/library-media-gallery.css";
import "../styles/runs.css";
import "../styles/vault-library.css";
import "../styles/movement-review.css";
import "../styles/product-workflows.css";

export const metadata: Metadata = {
  title: "Momentum · Hideout",
  description:
    "A calm personal workspace for projects, saved things, and quests.",
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  themeColor: "#0c0f20",
  interactiveWidget: "resizes-content",
};

export default function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <ServiceWorkerRegistration />
        <WorkspaceShell>{children}</WorkspaceShell>
      </body>
    </html>
  );
}
