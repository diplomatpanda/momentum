import { StandaloneCapture } from "../../components/standalone-capture";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Capture" };

export default async function CapturePage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string | string[] }>;
}) {
  const { type } = await searchParams;
  return (
    <StandaloneCapture
      initialReview={type === "review"}
      initialTask={type === "task"}
    />
  );
}
