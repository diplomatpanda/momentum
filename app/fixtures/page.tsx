import Link from "next/link";
import { ArrowLeft, ArrowUpRight, BookOpen, Tent, Users } from "lucide-react";
import { galleryScenarios } from "../../lib/gallery-scenarios";

export const metadata = { title: "Fixture gallery · Momentum" };

const groups = [
  { title: "Workspace", icon: Tent },
  { title: "Capture and Library", icon: BookOpen },
  { title: "Companion work", icon: Users },
] as const;

export default function GalleryIndex() {
  return (
    <main className="fixture-gallery">
      <Link href="/" className="fixture-back">
        <ArrowLeft size={16} aria-hidden="true" />
        Back to Hideout
      </Link>
      <header className="fixture-heading">
        <h1>Fixture gallery</h1>
        <p>
          Choose an example. Changes stay in the example and clear on reset or
          reload.
        </p>
      </header>
      {groups.map(({ title, icon: Icon }) => (
        <section key={title} className="fixture-group" aria-label={title}>
          <h2>
            <Icon size={20} aria-hidden="true" />
            {title}
          </h2>
          <div className="fixture-cards">
            {galleryScenarios
              .filter((s) => s.group === title)
              .map((s) => (
                <Link
                  key={s.slug}
                  href={`/fixtures/${s.slug}`}
                  className="fixture-card"
                >
                  <strong>{s.title}</strong>
                  <ArrowUpRight size={17} aria-hidden="true" />
                  <span>{s.description}</span>
                </Link>
              ))}
          </div>
        </section>
      ))}
    </main>
  );
}
