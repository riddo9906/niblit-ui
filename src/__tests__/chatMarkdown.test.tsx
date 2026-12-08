import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ChatMarkdown from '../components/chat/ChatMarkdown';

const html = (text: string) => renderToStaticMarkup(<ChatMarkdown text={text} />);

describe('ChatMarkdown', () => {
  it('renders paragraphs, headings and lists', () => {
    const out = html('## Result\nFirst paragraph.\n\n- one\n- two\n\n1. step');
    expect(out).toContain('<h4');
    expect(out).toContain('First paragraph.');
    expect(out.match(/<ul/g)?.length).toBe(1);
    expect(out).toContain('<li>one</li>');
    expect(out).toContain('<ol');
  });

  it('renders fenced code without interpreting its contents', () => {
    const out = html('before\n```js\nconst x = 1 < 2 && 3 > 2;\n```\nafter');
    expect(out).toContain('chat-md__code');
    expect(out).toContain('&amp;&amp;');
  });

  it('renders inline code, bold, italic and links', () => {
    const out = html('Use `npm run build` and **never** *guess*. See [docs](https://example.com/x).');
    expect(out).toContain('<code>npm run build</code>');
    expect(out).toContain('<strong>never</strong>');
    expect(out).toContain('<em>guess</em>');
    expect(out).toContain('href="https://example.com/x"');
    expect(out).toContain('rel="noreferrer noopener"');
  });

  it('never emits raw HTML from model output', () => {
    const out = html('<img src=x onerror=alert(1)> and <script>alert(2)</script>');
    expect(out).not.toContain('<img');
    expect(out).not.toContain('<script');
    expect(out).toContain('&lt;img');
  });

  it('rejects a javascript: link instead of rendering it', () => {
    const out = html('[click](javascript:alert(1))');
    // The text may remain visible, but it is never turned into a link.
    expect(out).not.toContain('<a ');
  });
});
