import { ProductWorkflow } from "../../components/product-workflow";
export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Project handoff" };
export default function HandoffPage() {
  return <ProductWorkflow kind="handoff" />;
}
