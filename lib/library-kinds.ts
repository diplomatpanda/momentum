export type LibraryContentKind = "Note" | "Link" | "Review";

export {
  LIBRARY_NOTE_SUBTYPES,
  libraryNoteSubtype,
  libraryNoteSubtypes,
  normalizeLibraryNoteSubtype,
  tagsWithLibraryNoteSubtype,
} from "./library-note";
export type { LibraryNoteSubtype, LibraryNoteSubtypes } from "./library-note";

export const scratchTag = "scratch";

export type CaptureKind = "Review" | "Scratch";
