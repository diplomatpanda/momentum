export type ReviewCollectionStatus = "active" | "archived";
export type ReviewCollectionDecision =
  "pending" | "accepted" | "deferred" | "dismissed";
export type ReviewCollectionMemberStatus = "active" | "removed";
export type ReviewCollectionMemberOrigin = "manual" | "generated";
export type ReviewCollectionManaged = "movement" | null;
export type ReviewCollectionKind = "manual" | "managed";

export type ReviewCollectionItem = {
  id: string;
  title: string;
  kind: string;
  status: "active" | "archived";
  version: number;
};

export type ReviewCollectionMemberView = {
  id: string;
  itemId: string;
  position: number;
  itemVersion: number;
  itemStatus: "active" | "archived";
  memberStatus: ReviewCollectionMemberStatus;
  origin: ReviewCollectionMemberOrigin;
  decision: ReviewCollectionDecision;
  decisionAt: string | null;
  version: number;
  item: ReviewCollectionItem;
};

export type ReviewCollectionView = {
  id: string;
  name: string;
  managed: ReviewCollectionManaged;
  kind: ReviewCollectionKind;
  status: ReviewCollectionStatus;
  version: number;
  updatedAt: string;
  itemCount: number;
  archivedItemCount: number;
  pendingCount: number;
  members: ReviewCollectionMemberView[];
};

export type ReviewCollectionSummary = Omit<ReviewCollectionView, "members">;

export type ReviewCollectionCandidate = {
  id: string;
  title: string;
  kind: string;
  status: "active" | "archived";
  version: number;
};

export type ReviewCollectionActionResult = {
  collection: ReviewCollectionView;
};
