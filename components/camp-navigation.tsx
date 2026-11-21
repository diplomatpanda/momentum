"use client";

import { useRouter } from "next/navigation";
import { CampIcon } from "./art";

const destinations = [
  ["quests", "Quests", "Projects & tasks"],
  ["crew", "Crew", "Companion profiles"],
  ["library", "Library", "Notes & saved links"],
] as const;

export function CampNavigation({
  onNavigate,
  onOpenWorkshop,
}: {
  onNavigate?: (destination: (typeof destinations)[number][0]) => void;
  onOpenWorkshop?: () => void;
}) {
  const router = useRouter();
  return (
    <section className="camp-actions" aria-label="Camp navigation">
      {destinations.map(([route, title, detail]) => (
        <button
          key={route}
          className="camp-button"
          type="button"
          onClick={() =>
            onNavigate ? onNavigate(route) : router.push(`/${route}`)
          }
        >
          <CampIcon name={route} />
          <span>
            <strong>{title}</strong>
            <small>{detail}</small>
          </span>
          <span className="chevron" aria-hidden="true">
            ›
          </span>
        </button>
      ))}
      <button className="camp-button" type="button" onClick={onOpenWorkshop}>
        <CampIcon name="workshop" />
        <span>
          <strong>Workshop</strong>
          <small>Tools & permissions</small>
        </span>
        <span className="chevron" aria-hidden="true">
          ›
        </span>
      </button>
    </section>
  );
}
