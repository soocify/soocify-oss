/**
 * Structured data for search engines.
 *
 * `<` is escaped so text from a post (a title, a summary) can never close the
 * script tag early, whatever it contains.
 *
 * A JSON-LD block is data, not script, so the Content Security Policy does not
 * block it and it needs no nonce.
 */
export function JsonLd({ data }: { data: object | object[] }) {
  const payload = Array.isArray(data)
    ? { '@context': 'https://schema.org', '@graph': data }
    : { '@context': 'https://schema.org', ...data };
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(payload).replace(/</g, '\\u003c') }}
    />
  );
}
