export const retiredOfflineWorkflowMessage =
  "This workflow was retired. Download the draft or discard it.";

export function isRetiredOfflineWorkflow(kind: string) {
  return kind === "workflow" || kind === "product_workflow";
}
