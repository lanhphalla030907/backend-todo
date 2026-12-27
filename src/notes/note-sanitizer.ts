import sanitizeHtml from 'sanitize-html';

export const MAX_TAGS_PER_NOTE = 10;
export const MAX_TAG_LENGTH = 30;

const ALLOWED_TAGS = [
  'p',
  'br',
  'h1',
  'h2',
  'h3',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'hr',
  'a',
  'input',
  'label',
  'div',
  'span',
];

export function sanitizeNoteContent(raw: string): string {
  return sanitizeHtml(raw, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: {
      a: ['href', 'target', 'rel'],
      code: ['class'],
      pre: ['class'],
      ul: ['data-type'],
      li: ['data-type', 'data-checked'],
      input: ['type', 'checked', 'disabled'],
      div: ['class'],
      span: ['class'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: {
      a: ['http', 'https', 'mailto'],
    },
    allowedClasses: {
      code: [/^language-[a-z0-9_+-]+$/i],
      pre: [/^language-[a-z0-9_+-]+$/i],
    },
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: {
          ...attribs,
          target: '_blank',
          rel: 'noopener noreferrer nofollow',
        },
      }),
      input: (tagName, attribs) => ({
        tagName,
        attribs: {
          type: 'checkbox',
          ...(attribs.checked !== undefined ? { checked: 'checked' } : {}),
          disabled: 'disabled',
        },
      }),
    },
  }).trim();
}

export function hasMeaningfulContent(sanitizedHtml: string): boolean {
  const plainText = sanitizeHtml(sanitizedHtml, {
    allowedTags: [],
    allowedAttributes: {},
  })
    .replace(/&nbsp;/gi, ' ')
    .trim();

  if (plainText.length > 0) {
    return true;
  }

  return /<hr\b/i.test(sanitizedHtml);
}

export function normalizeTags(tags?: string[]): string[] {
  if (!Array.isArray(tags)) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const tag = raw.trim().toLowerCase().slice(0, MAX_TAG_LENGTH);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    normalized.push(tag);
    if (normalized.length >= MAX_TAGS_PER_NOTE) break;
  }

  return normalized;
}
