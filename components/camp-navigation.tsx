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
}: {
  onNavigate?: (destination: (typeof destinations)[number][0]) => void;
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
    </section>
  );
}
