// Live helper: consumed ONLY via the subpath import
// `import { formatDate } from 'my-addon-v2/utils/format-date'` from test-app.
export function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

// PLANTED DEAD inside a live file.
export function deadFormatHelper() {
  return 'never';
}
