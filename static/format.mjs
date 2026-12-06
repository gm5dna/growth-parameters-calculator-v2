/**
 * Shared clinical value formatting.
 *
 * Single source of truth for how centiles and SDS are rendered so the on-screen
 * cards, the clipboard export, and the chart tooltips can never drift apart.
 */

/** Format a centile as "46.4%". Null/undefined -> "N/A". */
export function formatCentile(centile) {
  if (centile === null || centile === undefined) return 'N/A';
  return centile.toFixed(1) + '%';
}

/** Format an SDS with an explicit sign, e.g. "+0.16" / "-0.39". Null/undefined -> "N/A". */
export function formatSds(sds) {
  if (sds === null || sds === undefined) return 'N/A';
  const sign = sds >= 0 ? '+' : '';
  return sign + sds.toFixed(2);
}

/** Display names for reference slugs — mirrors REFERENCE_NAMES in pdf_utils.py. */
const REFERENCE_NAMES = {
  'uk-who': 'UK-WHO',
  'turners-syndrome': 'Turner Syndrome',
  'trisomy-21': 'Trisomy 21',
  'cdc': 'CDC (US)',
  'who': 'WHO',
  'trisomy-21-aap': 'Trisomy 21 (AAP, US)',
};

/** Human-readable name for a growth reference slug; unknown slugs are upper-cased. */
export function formatReferenceName(slug) {
  const key = slug || 'uk-who';
  return REFERENCE_NAMES[key] || key.toUpperCase();
}

// Local calendar date as YYYY-MM-DD. Must NOT use toISOString(), which returns
// the UTC date — for a clinician east of UTC just after midnight that is
// yesterday, shifting the default measurement date (and thus age/centile) by a
// day. Built from local getFullYear/getMonth/getDate instead.
export function localDateString(d) {
  var date = d || new Date();
  var y = date.getFullYear();
  var m = String(date.getMonth() + 1).padStart(2, '0');
  var day = String(date.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

/** Scroll behaviour that honours prefers-reduced-motion. */
export function scrollBehavior() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

/**
 * Format an age_calendar dict, omitting zero parts ("3 months", "2 years, 5 days").
 * Mirrors GrowthReportPDF._format_calendar_age in pdf_utils.py.
 */
export function formatCalendarAge(ageCal) {
  if (!ageCal) return '';
  const unit = (n, name) => n + ' ' + name + (n === 1 ? '' : 's');
  const parts = [];
  if (ageCal.years) parts.push(unit(ageCal.years, 'year'));
  if (ageCal.months) parts.push(unit(ageCal.months, 'month'));
  if (ageCal.days || !parts.length) parts.push(unit(ageCal.days || 0, 'day'));
  return parts.join(', ');
}
