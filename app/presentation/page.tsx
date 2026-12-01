import { ProductWorkflow } from "../../components/product-workflow";
export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Presentation mode" };
export default function PresentationPage() {
  return <ProductWorkflow kind="presentation" />;
}
