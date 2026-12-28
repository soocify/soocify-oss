/**
 * An HTTP response header as plain text. Axios types a header value as
 * string | number | boolean | string[] | AxiosHeaders, which differs between
 * versions; callers here only ever want the text, or nothing.
 */
export function headerText(value: unknown): string | undefined {
  if (value === undefined || value === null || value === false) return undefined;
  if (Array.isArray(value)) return value.length ? String(value[0]) : undefined;
  return String(value);
}
