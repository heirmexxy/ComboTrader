import { marked } from 'marked';

/** Raw HTML inside Markdown (blog posts, page text, newsletters; some written by AI agents) is shown as text when it
 * contains anything that can run code or load a page: script/iframe/object/embed/link/meta/base/form/style/svg tags,
 * on…= event attributes or javascript: links. Ordinary formatting and plain HTML (b, i, br, img, table…) pass through.
 * The Content Security Policy already blocks inline scripts; this also closes scripts loaded from allowed CDNs. */
const DANGEROUS = /<\s*\/?\s*(script|iframe|frame|object|embed|applet|link|meta|base|form|style|svg|math)\b|\son[a-z]+\s*=|javascript\s*:/i;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const unsafeHtml = (s: string) => DANGEROUS.test(s);
marked.use({ renderer: { html(token: { text: string }) { return unsafeHtml(token.text) ? esc(token.text) : token.text; } } });

export { marked };
