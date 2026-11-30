export type LibraryReference = {
  id: string;
  title: string;
  kind: string;
  status: "active" | "archived";
  excerpt?: string;
};

export type WorkspaceLibrary = {
  source: LibraryReference | null;
  items: LibraryReference[];
};

export type LibraryDestinationProject = {
  id: string;
  title: string;
  archived: boolean;
};

export type LibraryDestinationQuest = {
  id: string;
  title: string;
  archived: boolean;
  source: boolean;
};

export type LibraryDestinationCollection = {
  id: string;
  title: string;
  archived: boolean;
};

export type LibraryDestinations = {
  projects: LibraryDestinationProject[];
  quests: LibraryDestinationQuest[];
  collections: LibraryDestinationCollection[];
};
