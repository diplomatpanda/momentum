import type { LibraryContentKind } from "./library-kinds";

export type LibraryCard = {
  id: string;
  title: string;
  kind: LibraryContentKind;
  status: "active" | "archived";
  updatedAt: string;
  excerpt: string;
  tags: string[];
  source?: string;
};

export type LibraryCardPage = {
  items: LibraryCard[];
  nextCursor: string | null;
};
