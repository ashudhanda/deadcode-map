export function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function deadFormatInLiveFile(date: Date): string {
  return date.toISOString();
}
