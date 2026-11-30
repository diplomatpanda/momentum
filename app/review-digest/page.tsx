import { ProductWorkflow } from "../../components/product-workflow";
export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Review digest" };
export default function ReviewDigestPage() {
  return <ProductWorkflow kind="review-digest" />;
}
