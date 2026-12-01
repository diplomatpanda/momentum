"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, RotateCcw, Plus, Search } from "lucide-react";
import { dataForScenario, defaultFixtureData } from "../lib/gallery-data";
import {
  galleryScenarios,
  scenarioChecks,
  type PreviewScreen,
  type Scenario,
} from "../lib/gallery-scenarios";
import { FixtureDataContext } from "./fixture-data";
import { CampProvider, useCamp, useSearchShortcut } from "./camp";
import {
  HideoutScreen,
  QuestsScreen,
  CrewScreen,
  LibraryScreen,
} from "./screens";
import { RunExample, type ApprovalDecision } from "./gallery-runs";

export function GalleryExample({ scenario }: { scenario: Scenario }) {
  const router = useRouter();
  const start = useRef<HTMLSelectElement>(null);
  const siblings = galleryScenarios.filter(
    (item) => item.group === scenario.group,
  );
  const position = siblings.findIndex((item) => item.slug === scenario.slug);
  const check = scenarioChecks[scenario.slug];
  const [variant, setVariant] = useState<
    "scenario" | "full" | "empty" | "error"
  >("scenario");
  const [reset, setReset] = useState(0);
  return (
    <main className="fixture-gallery">
      <div className="gallery-breadcrumb">
        <Link className="fixture-back" href="/fixtures">
          <ArrowLeft size={16} aria-hidden="true" />
          Fixture gallery
        </Link>
        <Link className="fixture-back" href="/">
          Back to Hideout
        </Link>
      </div>
      <header className="fixture-heading">
        <h1>{scenario.title}</h1>
        <p>{scenario.description}</p>
      </header>
      <div className="fixture-controls">
        <label>
          Scenario
          <select
            ref={start}
            value={scenario.slug}
            onChange={(e) => router.push(`/fixtures/${e.target.value}`)}
          >
            {galleryScenarios.map((s) => (
              <option key={s.slug} value={s.slug}>
                {s.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          Surface state
          <select
            value={variant}
            onChange={(event) =>
              setVariant(event.target.value as typeof variant)
            }
          >
            <option value="scenario">Original example</option>
            <option value="full">Populated</option>
            <option value="empty">Empty</option>
            <option value="error">Failed</option>
          </select>
        </label>
        <button
          className="secondary-button"
          onClick={() => {
            setVariant("scenario");
            setReset((n) => n + 1);
            start.current?.focus();
          }}
        >
          <RotateCcw size={15} aria-hidden="true" />
          Reset example
        </button>
      </div>
      <span className="sr-only" aria-live="polite">
        {reset > 0 ? `Example reset (${reset}).` : ""}
      </span>
      <nav aria-label="Examples in this group">
        {position > 0 && (
          <Link href={"/fixtures/" + siblings[position - 1].slug}>
            Previous · {siblings[position - 1].title}
          </Link>
        )}{" "}
        {position < siblings.length - 1 && (
          <Link href={"/fixtures/" + siblings[position + 1].slug}>
            Next · {siblings[position + 1].title}
          </Link>
        )}
      </nav>
      <section id="criterion">
        <h2>Acceptance criterion</h2>
        <p>{check.expected}</p>
        <details>
          <summary>Keyboard walkthrough and checklist</summary>
          <p>{check.keyboard}</p>
          <label>
            <input type="checkbox" key={reset} />
            Verified · {check.expected}
          </label>
        </details>
      </section>
      {variant === "error" ? (
        <section role="alert" className="example-panel">
          <h2>{scenario.screen} unavailable</h2>
          <p>The demo {scenario.screen} could not load.</p>
          <button onClick={() => setVariant("full")}>Retry example</button>
        </section>
      ) : (
        <ExampleSession
          key={scenario.slug + reset + variant}
          scenario={
            variant === "scenario" ? scenario : { ...scenario, slug: variant }
          }
        />
      )}
    </main>
  );
}

type SurfaceScenario = Pick<
  Scenario,
  "slug" | "group" | "screen" | "title" | "description"
>;
function ExampleSession({ scenario }: { scenario: SurfaceScenario }) {
  const [createdProject, setCreatedProject] = useState(false);
  const [available, setAvailable] = useState(false);
  const [decision, setDecision] = useState<ApprovalDecision | null>(null);
  const [accepted, setAccepted] = useState(false);
  const data = useMemo(() => {
    const source = dataForScenario(scenario.slug);
    if (
      !available &&
      (scenario.slug === "loading" || scenario.slug === "error")
    )
      return { ...source, libraryItems: [] };
    if (createdProject)
      return { ...source, projects: [defaultFixtureData.projects[0]] };
    if (accepted)
      return {
        ...source,
        attention: source.attention.filter(
          (item) => item.id !== "video-compare",
        ),
        quests: source.quests.map((q) =>
          q.id === "video-compare" ? { ...q, status: "Done" as const } : q,
        ),
      };
    if (decision)
      return {
        ...source,
        attention: source.attention.filter(
          (item) => item.priority !== "approval",
        ),
      };
    return source;
  }, [accepted, available, createdProject, decision, scenario.slug]);
  return (
    <FixtureDataContext.Provider value={data}>
      <CampProvider
        offlineDemo={scenario.slug === "offline-capture"}
        blockedTool={data.blockedTool}
      >
        <ExamplePreview
          scenario={scenario}
          decision={decision}
          onDecision={setDecision}
          available={available}
          onReveal={() => setAvailable(true)}
          accepted={accepted}
          onAccept={() => setAccepted(true)}
          onCreateProject={() => setCreatedProject(true)}
        />
      </CampProvider>
    </FixtureDataContext.Provider>
  );
}

function ExamplePreview({
  scenario,
  decision,
  onDecision,
  available,
  onReveal,
  onCreateProject,
  accepted,
  onAccept,
}: {
  scenario: SurfaceScenario;
  decision: ApprovalDecision | null;
  onDecision: (decision: ApprovalDecision) => void;
  available: boolean;
  onReveal: () => void;
  onCreateProject: () => void;
  accepted: boolean;
  onAccept: () => void;
}) {
  const [screen, setScreen] = useState<PreviewScreen>(scenario.screen);
  const { openCapture, openSearch, showRecord, openWorkshop, captures } =
    useCamp();
  useSearchShortcut(openSearch);
  const waiting =
    !available && (scenario.slug === "loading" || scenario.slug === "error");
  const screenNames = ["Hideout", "Quests", "Crew", "Library"] as const;
  return (
    <>
      <div className="preview-tools">
        <div role="group" aria-label="Preview screen" className="preview-pages">
          {screenNames.map((name) => (
            <button
              key={name}
              aria-pressed={screen === name}
              onClick={() => setScreen(name)}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="preview-commands">
          <button className="secondary-button" onClick={() => openSearch()}>
            <Search size={15} aria-hidden="true" />
            Search
          </button>
          <button className="primary-button" onClick={openCapture}>
            <Plus size={16} aria-hidden="true" />
            Capture
          </button>
        </div>
      </div>
      <div className="preview-surface">
        {screen === "Hideout" && (
          <HideoutScreen
            onNavigate={(name) =>
              setScreen(
                name === "quests"
                  ? "Quests"
                  : name === "crew"
                    ? "Crew"
                    : "Library",
              )
            }
            onRecord={showRecord}
            onAttention={(item) => {
              if (item.action === "approval") setScreen("Quests");
              else openWorkshop();
            }}
            onEmptyProject={() => {
              onCreateProject();
              showRecord("project", defaultFixtureData.projects[0].id);
            }}
            onOpenWorkshop={openWorkshop}
            onCapture={openCapture}
          />
        )}
        <div hidden={screen !== "Quests"}>
          <RunExample
            slug={scenario.slug}
            decision={decision}
            onDecision={onDecision}
            accepted={accepted}
            onAccept={onAccept}
          />
        </div>
        {screen === "Quests" && (
          <QuestsScreen
            onCapture={openCapture}
            onOpenQuest={(q) => showRecord("quest", q.id)}
          />
        )}
        {screen === "Crew" && (
          <CrewScreen onSelectAgent={(a) => showRecord("agent", a.id)} />
        )}
        {screen === "Library" &&
          (waiting ? (
            <section className="example-panel" aria-label="Library status">
              <span className="eyebrow">Simulated Library state</span>
              <h2>Library</h2>
              <p role={scenario.slug === "error" ? "alert" : "status"}>
                {scenario.slug === "loading"
                  ? "Loading saved items…"
                  : "The demo Library could not load."}
              </p>
              <button className="secondary-button" onClick={onReveal}>
                {scenario.slug === "loading"
                  ? "Show demo Library"
                  : "Retry demo load"}
              </button>
            </section>
          ) : (
            <LibraryScreen
              onCapture={openCapture}
              captures={captures}
              onOpenItem={(item) => showRecord("item", item.id)}
            />
          ))}
      </div>
    </>
  );
}
