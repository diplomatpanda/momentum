import { ProductWorkflow } from "../../components/product-workflow";
export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Timeboxed session" };
export default function WorkSessionPage() {
  return <ProductWorkflow kind="work-session" />;
}
