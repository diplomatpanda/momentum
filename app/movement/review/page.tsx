import { MovementReviewWorkspace } from "../../../components/movement-review";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Movement Review" };

export default async function MovementReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ item?: string | string[] }>;
}) {
  const params = await searchParams;
  const item = Array.isArray(params.item) ? params.item[0] : params.item;
  return (
    <section aria-labelledby="movement-review-page-title">
      <h1 className="sr-only" id="movement-review-page-title">
        Movement Review
      </h1>
      <MovementReviewWorkspace key={item} initialItemId={item} />
    </section>
  );
}
