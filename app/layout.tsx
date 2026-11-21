import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AppChrome, CampProvider } from "../components/camp";
import "./globals.css";
import "../styles/screens.css";
import "../styles/search.css";
import "./quests/workspace.css";
import "../styles/workspace-library.css";
import "../styles/hideout.css";
import "../styles/simulation-run.css";

export const metadata: Metadata = {
  title: "Momentum · Hideout",
  description:
    "A calm personal workspace for projects, saved things, and quests.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <CampProvider workspaceOnly>
          <AppChrome>{children}</AppChrome>
        </CampProvider>
      </body>
    </html>
  );
}
