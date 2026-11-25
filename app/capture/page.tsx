import { StandaloneCapture } from "../../components/standalone-capture";

export const dynamic = "force-dynamic";

export default async function CapturePage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string | string[] }>;
}) {
  const { type } = await searchParams;
  return <StandaloneCapture initialReview={type === "review"} />;
}
