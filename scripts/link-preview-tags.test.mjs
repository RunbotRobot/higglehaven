// #5319: a link to higglehaven.com shows a title, a description and a picture in a chat, a post or a message. Previews read the HTML as
// the server sends it (no scripts run), so the tags are in index.html and public/about.html themselves, and the picture is a plain file
// served from our own origin with no session: 1200 x 630 and small.
import { describe, it, expect } from 'vitest';
import indexHtml from '../index.html?raw';
import aboutHtml from '../public/about.html?raw';
import termsHtml from '../public/terms.html?raw';
import privacyHtml from '../public/privacy.html?raw';
import pictureDataUrl from '../public/og-image.jpg?inline'; // the file's own bytes, as a data URL (the tests run without a disk)

const content = (html, attr, name) => html.match(new RegExp(`<meta ${attr}="${name}" content="([^"]*)"`))?.[1];

describe.each([['/', indexHtml, 'https://higglehaven.com/'], ['/about', aboutHtml, 'https://higglehaven.com/about']])('link preview tags on %s', (_path, html, url) => {
  it('has a description, the Open Graph set and the Twitter card, with the picture on our own origin', () => {
    expect(content(html, 'name', 'description')).toMatch(/3D world for shopping/);
    expect(content(html, 'property', 'og:type')).toBe('website');
    expect(content(html, 'property', 'og:site_name')).toBe('higglehaven');
    expect(content(html, 'property', 'og:title')).toBeTruthy();
    expect(content(html, 'property', 'og:description')).toBe(content(html, 'name', 'description'));
    expect(content(html, 'property', 'og:url')).toBe(url);
    expect(content(html, 'property', 'og:image')).toBe('https://higglehaven.com/og-image.jpg');
    expect(content(html, 'property', 'og:image:width')).toBe('1200');
    expect(content(html, 'property', 'og:image:height')).toBe('630');
    expect(content(html, 'property', 'og:image:alt')).toBeTruthy();
    expect(content(html, 'name', 'twitter:card')).toBe('summary_large_image');
    expect(content(html, 'name', 'twitter:image')).toBe('https://higglehaven.com/og-image.jpg');
  });
  it('says the age requirement and nothing a person inside would find untrue', () => {
    const description = content(html, 'name', 'description');
    expect(description).toMatch(/18 or older/);
    expect(description).toMatch(/l&aacute;ndlets/); // the word is lándlet, always
    expect(description).not.toMatch(/\bland\b|\bplot\b|\blot\b|\bitem/i);
  });
});

describe('the preview picture', () => {
  const file = Uint8Array.from(atob(pictureDataUrl.split(',')[1]), (c) => c.charCodeAt(0));
  const view = new DataView(file.buffer);
  it('is a 1200 x 630 JPEG under 300 KB', () => {
    expect(file[0]).toBe(0xff);
    expect(file[1]).toBe(0xd8);
    // the first SOF marker carries the height then the width
    let offset = 2;
    let size = null;
    while (offset < file.length) {
      if (file[offset] !== 0xff) { offset += 1; continue; }
      const marker = file[offset + 1];
      if (marker >= 0xc0 && marker <= 0xc3) { size = { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) }; break; }
      offset += 2 + view.getUint16(offset + 2);
    }
    expect(size).toEqual({ width: 1200, height: 630 });
    expect(file.length).toBeLessThan(300 * 1024);
  });
});

describe('the legal pages stay out of search results', () => {
  it('terms and privacy keep noindex', () => {
    expect(termsHtml).toMatch(/noindex/);
    expect(privacyHtml).toMatch(/noindex/);
  });
});
