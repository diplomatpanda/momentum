"use client";

import { createContext, useContext } from "react";
import { defaultFixtureData, FixtureData } from "../lib/gallery-data";

const FixtureDataContext = createContext<FixtureData>(defaultFixtureData);

export function useFixtureData() {
  return useContext(FixtureDataContext);
}

export { FixtureDataContext };
