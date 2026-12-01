"use client";
import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight, BookOpen, Tent, Users } from "lucide-react";
import { galleryScenarios, scenarioChecks } from "../lib/gallery-scenarios";

const groups = [
  { title: "Workspace", icon: Tent },
  { title: "Capture and Library", icon: BookOpen },
  { title: "Companion work", icon: Users },
] as const;

export default function GalleryIndex() {
  const [area, setArea] = useState("");
  const [state, setState] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [copyStatus, setCopyStatus] = useState("");
  const visible = galleryScenarios.filter(
    (s) =>
      (!area || s.group === area) &&
      (!state || scenarioChecks[s.slug].state === state),
  );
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
      <div className="fixture-controls">
        <label>
          Product area
          <select value={area} onChange={(e) => setArea(e.target.value)}>
            <option value="">All areas</option>
            {groups.map((group) => (
              <option key={group.title}>{group.title}</option>
            ))}
          </select>
        </label>
        <label>
          State
          <select value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">All states</option>
            {[...new Set(Object.values(scenarioChecks).map((s) => s.state))]
              .sort()
              .map((value) => (
                <option key={value}>{value}</option>
              ))}
          </select>
        </label>
        <button
          type="button"
          disabled={!picked.length}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(
                picked
                  .map(
                    (slug) =>
                      new URL("/fixtures/" + slug, location.origin).href,
                  )
                  .join("\n"),
              );
              setCopyStatus("Links copied in selection order.");
            } catch {
              setCopyStatus(
                "Clipboard unavailable. Select and copy the links below.",
              );
            }
          }}
        >
          Copy {picked.length} selected links
        </button>
        <span role="status">{copyStatus}</span>
        {copyStatus.startsWith("Clipboard unavailable") && (
          <textarea
            readOnly
            aria-label="Selected fixture links"
            value={picked
              .map((slug) => new URL("/fixtures/" + slug, location.origin).href)
              .join("\n")}
          />
        )}
      </div>
      {!visible.length && <p role="status">No examples match these filters.</p>}
      {groups
        .filter((group) => visible.some((s) => s.group === group.title))
        .map(({ title, icon: Icon }) => (
          <section key={title} className="fixture-group" aria-label={title}>
            <h2>
              <Icon size={20} aria-hidden="true" />
              {title}
            </h2>
            <div className="fixture-cards">
              {visible
                .filter((s) => s.group === title)
                .map((s) => (
                  <article key={s.slug}>
                    <Link href={`/fixtures/${s.slug}`} className="fixture-card">
                      <strong>{s.title}</strong>
                      <ArrowUpRight size={17} aria-hidden="true" />
                      <span>{s.description}</span>
                    </Link>
                    <p>
                      Product screen ·{" "}
                      <Link href={scenarioChecks[s.slug].route}>
                        {scenarioChecks[s.slug].route}
                      </Link>
                    </p>
                    <p>
                      {[
                        scenarioChecks[s.slug].mobile && "Mobile layout",
                        scenarioChecks[s.slug].keyboardCheck &&
                          "Keyboard interaction",
                        scenarioChecks[s.slug].offline && "Offline recovery",
                      ]
                        .filter(Boolean)
                        .join(" · ") || "Read-only state"}
                    </p>
                    <Link href={"/fixtures/" + s.slug + "#criterion"}>
                      Acceptance criterion
                    </Link>
                    <label>
                      <input
                        type="checkbox"
                        checked={picked.includes(s.slug)}
                        onChange={() => {
                          setCopyStatus("");
                          setPicked((ids) =>
                            ids.includes(s.slug)
                              ? ids.filter((id) => id !== s.slug)
                              : [...ids, s.slug],
                          );
                        }}
                      />
                      Select {s.title}
                    </label>
                  </article>
                ))}
            </div>
          </section>
        ))}
    </main>
  );
}
