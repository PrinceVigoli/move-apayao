/**
 * The single source of the legal document versions. The API server, both
 * apps and the website all import these. Bump a version when its document
 * changes in a way users must agree to again; apps ask again when the stored
 * version is older than the bundled one (stored < bundled).
 */
export const TERMS_VERSION = "2026-12-15";
export const PRIVACY_VERSION = "2026-12-15";
