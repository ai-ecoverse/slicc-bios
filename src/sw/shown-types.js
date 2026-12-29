export const SHOWN = '/__slicc/shown/';
export const PDF = 'application/pdf';

const PAGES = ['text/html', 'application/xhtml+xml', 'image/svg+xml'];
const XML = /^(?:text\/xml|application\/xml|[^/]+\/[^/]+\+xml)$/;
const TEXT = /^(?:text\/.+|application\/(?:.+\+json|json|javascript|yaml|toml|x-sh))$/;
const PICTURE = /^image\/(?:png|apng|jpeg|gif|webp|avif|bmp|x-icon)$/;
const MEDIA = /^(?:audio\/(?:mpeg|mp4|aac|wav|ogg|webm|flac)|video\/(?:mp4|webm|ogg))$/;

export const plays = (type) => MEDIA.test(type);

export function shownAs(type) {
  if (PAGES.includes(type) || PICTURE.test(type) || plays(type) || type === PDF) return type;
  if (XML.test(type)) return 'application/xml';
  return TEXT.test(type) ? 'text/plain' : null;
}
