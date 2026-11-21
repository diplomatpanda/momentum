"use client";

import Link from "next/link";
import { ScreenHeading } from "../components/screens";
import { useCamp } from "../components/camp";
import { CampNavigation } from "../components/camp-navigation";

export default function HomePage() {
  const { openCapture, openWorkshop } = useCamp();
  return (
    <>
      <ScreenHeading title="Hideout" />
      <CampNavigation onOpenWorkshop={openWorkshop} />
      <section className="section-block" aria-labelledby="camp-workspace-title">
        <div className="section-title">
          <h2 id="camp-workspace-title">At camp</h2>
        </div>
        <div className="next-quest-card empty-state">
          <div className="dialog-actions">
            <button className="primary-button" onClick={openCapture}>
              Capture an idea
            </button>
            <Link className="secondary-button" href="/quests?new=project">
              Create project
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
