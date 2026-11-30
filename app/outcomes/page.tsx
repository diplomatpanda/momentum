import { ProductWorkflow } from "../../components/product-workflow";
export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Outcome scorecard" };
export default function OutcomesPage() {
  return <ProductWorkflow kind="outcomes" />;
}
