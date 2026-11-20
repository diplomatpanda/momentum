import { notFound } from "next/navigation";
import { findScenario, galleryScenarios } from "../../../lib/gallery-scenarios";
import { GalleryExample } from "../../../components/gallery-example";

type Props = { params: Promise<{ scenario: string }> };
export const dynamicParams = false;

export function generateStaticParams() {
  return galleryScenarios.map(({ slug }) => ({ scenario: slug }));
}

export async function generateMetadata({ params }: Props) {
  const scenario = findScenario((await params).scenario);
  return {
    title: scenario
      ? `${scenario.title} · Momentum fixtures`
      : "Example unavailable",
  };
}

export default async function ScenarioPage({ params }: Props) {
  const scenario = findScenario((await params).scenario);
  if (!scenario) notFound();
  return <GalleryExample key={scenario.slug} scenario={scenario} />;
}
