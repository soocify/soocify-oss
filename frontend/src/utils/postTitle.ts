/**
 * A post's title, only if somebody wrote one.
 *
 * Scheduling used to store "Untitled Post" when the title was left empty, so older posts carry
 * that placeholder as if it were a title. Treated as no title wherever one is displayed.
 */
export function postTitle(title?: string | null): string | null {
  const trimmed = title?.trim();
  return trimmed && trimmed.toLowerCase() !== 'untitled post' ? trimmed : null;
}
