"use client";

import { useState } from "react";

export function MemoryTargetPicker({
  name,
  label,
  value,
  options,
}: {
  name: "project" | "quest";
  label: string;
  value: string;
  options: { id: string; label: string }[];
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(value);
  const term = query.trim().toLocaleLowerCase();
  const matching = options.filter((option) =>
    option.label.toLocaleLowerCase().includes(term),
  );
  const matchesSelection = matching.some((option) => option.id === selected);
  const selectedOption = options.find((option) => option.id === selected);
  return (
    <div className="memory-target-picker">
      <label>
        Find a {name}
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <label>
        {label}
        <select
          name={name}
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
        >
          <option value="">Any {name}</option>
          {selected && !matchesSelection && (
            <option value={selected}>
              {selectedOption?.label ?? "Unavailable selection"}
            </option>
          )}
          {matching.map((option) => (
            <option value={option.id} key={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      {term && !matching.length && (
        <p className="form-note" role="status">
          No matching {name}s.
        </p>
      )}
    </div>
  );
}
