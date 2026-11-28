"use client";

import { LayoutGrid, List } from "lucide-react";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";

export type WorkspaceView = "board" | "list";

export function WorkspaceViewToggle({
  label,
  view,
  onChange,
  iconOnly = true,
}: {
  label: string;
  view: WorkspaceView;
  onChange: (view: WorkspaceView) => void;
  iconOnly?: boolean;
}) {
  return (
    <div className="view-toggle" role="group" aria-label={label}>
      {(
        [
          ["board", "Board", LayoutGrid],
          ["list", "List", List],
        ] as const
      ).map(([value, name, Icon]) => (
        <button
          key={value}
          type="button"
          className={view === value ? "active" : ""}
          aria-pressed={view === value}
          onClick={() => onChange(value)}
          aria-label={name}
          title={name}
        >
          {iconOnly ? <Icon size={17} aria-hidden="true" /> : name}
        </button>
      ))}
    </div>
  );
}

export function WorkspaceCard({
  title,
  href,
  children,
}: {
  title: string;
  href: string;
  children?: ReactNode;
}) {
  return (
    <Link className="workspace-quest-card" href={href}>
      <strong>{title}</strong>
      {children}
    </Link>
  );
}

export function WorkspaceBoard<Item extends { id: string }>({
  lanes,
  renderCard,
}: {
  lanes: { id: string; label: string; items: Item[] }[];
  renderCard: (item: Item) => ReactNode;
}) {
  return (
    <div
      className="workspace-board"
      style={
        {
          "--workspace-board-columns": Math.min(lanes.length, 4),
        } as CSSProperties
      }
    >
      {lanes.map(({ id, label, items }) => (
        <section className="workspace-lane" key={id} aria-label={label}>
          <div className="workspace-lane-title">
            <h2>{label}</h2>
            <span>{items.length}</span>
          </div>
          <ul>
            {items.map((item) => (
              <li key={item.id}>{renderCard(item)}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
