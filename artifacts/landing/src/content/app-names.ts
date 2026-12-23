/**
 * The public app names and driver audiences (contract §5). Kept free of
 * `import.meta.env` so tests and link helpers can import them with plain Node.
 */

export const APP_NAMES = {
  passenger: "MOVE Apayao",
  lguDriver: "MOVE LGU Driver",
  ctrikeDriver: "MOVE C-trike Driver",
} as const;

export const APP_AUDIENCES = {
  lguDriver: "LGU e-jeep and e-trike drivers",
  ctrikeDriver: "Private c-trike drivers",
} as const;
