export const M16_REPETITIONS = 3;

export const M16_FRICTION_THRESHOLDS = {
  capture: {
    maxP95DurationMs: 15_000,
    maxTaps: 4,
    maxKeyboardActivations: 0,
    maxFieldsEntered: 1,
    maxNavigationChanges: 0,
    offlineRecoveries: 1,
    conflictRecoveries: 0,
  },
  resume: {
    maxP95DurationMs: 10_000,
    maxTaps: 2,
    maxKeyboardActivations: 0,
    maxFieldsEntered: 0,
    maxNavigationChanges: 1,
    offlineRecoveries: 0,
    conflictRecoveries: 0,
  },
  questBlocker: {
    maxP95DurationMs: 10_000,
    maxTaps: 3,
    maxKeyboardActivations: 0,
    maxFieldsEntered: 0,
    maxNavigationChanges: 1,
    offlineRecoveries: 0,
    conflictRecoveries: 0,
  },
  libraryProvenance: {
    maxP95DurationMs: 10_000,
    maxTaps: 1,
    maxKeyboardActivations: 0,
    maxFieldsEntered: 0,
    maxNavigationChanges: 1,
    offlineRecoveries: 0,
    conflictRecoveries: 0,
  },
  runReview: {
    maxP95DurationMs: 30_000,
    maxTaps: 7,
    maxKeyboardActivations: 1,
    maxFieldsEntered: 1,
    maxNavigationChanges: 2,
    offlineRecoveries: 0,
    conflictRecoveries: 0,
  },
} as const;

export type M16Journey = keyof typeof M16_FRICTION_THRESHOLDS;
