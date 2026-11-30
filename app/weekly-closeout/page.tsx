import { ProductWorkflow } from "../../components/product-workflow";
export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Weekly closeout" };
export default function WeeklyCloseoutPage() {
  return <ProductWorkflow kind="weekly-closeout" />;
}
