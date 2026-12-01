import Image from "next/image";
import {
  BookMarked,
  ClipboardList,
  Flag,
  Hammer,
  Plus,
  Search,
  Sparkles,
  Trophy,
  Users,
} from "lucide-react";

const icons = {
  quests: ClipboardList,
  crew: Users,
  library: BookMarked,
  workshop: Hammer,
  search: Search,
  capture: Plus,
  flag: Flag,
  spark: Sparkles,
  journey: Trophy,
};

export function CampIcon({ name }: { name: keyof typeof icons }) {
  const Icon = icons[name];
  return <Icon className="camp-icon" aria-hidden="true" strokeWidth={1.7} />;
}

export function Avatar({
  agent = "scout",
  size = "md",
}: {
  agent?: string;
  size?: "sm" | "md" | "lg";
}) {
  const assetAgent =
    agent === "sage" || agent.startsWith("custom-")
      ? "scout"
      : agent === "pip"
        ? "muse"
        : agent;
  return (
    <Image
      src={`/crew/${assetAgent}.svg`}
      className={`avatar avatar-${size}`}
      width={46}
      height={50}
      alt=""
      unoptimized
    />
  );
}
