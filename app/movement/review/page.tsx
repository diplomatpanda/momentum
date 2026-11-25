import Link from "next/link";
import { ScreenHeading } from "../../../components/screens";
import { MovementReviewWorkspace } from "../../../components/movement-review";

export const dynamic = "force-dynamic";

export default async function MovementReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ item?: string | string[] }>;
}) {
  const params = await searchParams;
  const item = Array.isArray(params.item) ? params.item[0] : params.item;
  return (
    <section
      className="movement-review-page"
      aria-labelledby="movement-review-page-title"
    >
      <Link className="back-link" href="/movement">
        ← Back to Movement
      </Link>
      <ScreenHeading
        eyebrow="Movement"
        title="Review imported records"
        titleId="movement-review-page-title"
        description="A calm, one-at-a-time pass through the records copied into Momentum."
      />
      <MovementReviewWorkspace initialItemId={item} />
    </section>
  );
}
