/**
 * The Quick help tours plugin (RFC 0126) — remembers which guided tours each person has seen, so a
 * tour finished on one device isn't replayed on another.
 *
 *   tourProgress   the table (`tour_progress`), one row per person and tour
 *
 * The browser half is the kit's `TourHost` (`@internal/components`), which reads and writes
 * `/tours/progress` itself. Apps don't write the table; they may read it, e.g. for a report on
 * where people stop.
 */
export { tourProgress, TOUR_PROGRESS_STATUSES, TOUR_VARIANTS, type TourProgressRow } from './schema'
