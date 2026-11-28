export type WeeklyWorkContext = {
  projects: { id: string; name: string }[];
  area: { id: string; name: string } | null;
  notes: { id: string; title: string; source: boolean }[];
};
