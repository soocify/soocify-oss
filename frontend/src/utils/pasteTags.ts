import type React from 'react';

/**
 * Paste handler for a comma-separated tag field: `#abc #bcd` (or tags on separate
 * lines) lands as `#abc, #bcd`. A hashtag never contains whitespace, so any run of
 * spaces, newlines or commas in what was pasted is a boundary between tags.
 */
export function pasteTags(
  event: React.ClipboardEvent<HTMLInputElement>,
  setValue: (value: string) => void,
) {
  const pasted = event.clipboardData.getData('text');
  const tags = pasted.split(/[\s,]+/).filter(Boolean);
  if (tags.length === 0) return;

  event.preventDefault();
  const input = event.currentTarget;
  const before = input.value.slice(0, input.selectionStart ?? input.value.length).replace(/[\s,]+$/, '');
  const after = input.value.slice(input.selectionEnd ?? input.value.length).replace(/^[\s,]+/, '');
  setValue([before, tags.join(', '), after].filter(Boolean).join(', '));
}
