// Live helper: reached via the src/index.js re-export.
export function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

// PLANTED DEAD inside a live file.
export function deadFormatHelper() {
  return 'never';
}
