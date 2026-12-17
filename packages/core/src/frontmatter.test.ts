import { describe, expect, it } from 'vitest';
import { NoteParseError } from './errors.js';
import { joinFrontmatter, splitFrontmatter } from './frontmatter.js';

describe('splitFrontmatter', () => {
  it('splits a header from the body', () => {
    const { data, body } = splitFrontmatter('---\ntitle: Hi\ntags:\n  - a\n---\n\n# Heading\n');
    expect(data).toEqual({ title: 'Hi', tags: ['a'] });
    expect(body).toBe('# Heading\n');
  });

  it('treats a file with no header as all body', () => {
    const text = '# Just Markdown\n\nSome text.\n';
    expect(splitFrontmatter(text)).toEqual({ data: {}, body: text });
  });

  it('stops at the first closing fence when the header is empty', () => {
    expect(splitFrontmatter('---\n---\n\nNotes\n---\nDetails')).toEqual({
      data: {},
      body: 'Notes\n---\nDetails',
    });
  });

  it('does not mistake a horizontal rule mid-document for a header', () => {
    const text = 'Intro\n\n---\n\nMore\n';
    expect(splitFrontmatter(text).data).toEqual({});
    expect(splitFrontmatter(text).body).toBe(text);
  });

  it('treats an unterminated fence as body', () => {
    const text = '---\ntitle: Hi\n\nbody without a closing fence\n';
    expect(splitFrontmatter(text)).toEqual({ data: {}, body: text });
  });

  it('accepts an empty header', () => {
    expect(splitFrontmatter('---\n---\nbody\n')).toEqual({ data: {}, body: 'body\n' });
  });

  it('handles CRLF line endings', () => {
    const { data, body } = splitFrontmatter('---\r\ntitle: Hi\r\n---\r\n\r\nbody\r\n');
    expect(data).toEqual({ title: 'Hi' });
    expect(body).toBe('body\r\n');
  });

  it('keeps ISO timestamps as strings', () => {
    const { data } = splitFrontmatter('---\ncreated: 2026-07-07T09:30:00Z\n---\n\nx\n');
    expect(data.created).toBe('2026-07-07T09:30:00Z');
  });

  it('preserves unknown keys verbatim', () => {
    const { data } = splitFrontmatter('---\naliases:\n  - Old Name\ncssclass: wide\n---\n\nx\n');
    expect(data).toEqual({ aliases: ['Old Name'], cssclass: 'wide' });
  });

  it('throws on malformed YAML rather than swallowing the header as prose', () => {
    expect(() => splitFrontmatter('---\ntitle: "unclosed\n---\n\nbody\n')).toThrow(NoteParseError);
  });

  it('throws when the header is not a mapping', () => {
    expect(() => splitFrontmatter('---\n- just\n- a list\n---\n\nbody\n')).toThrow(NoteParseError);
  });
});

describe('joinFrontmatter', () => {
  it('round-trips data and body', () => {
    const data = { title: 'Hi', tags: ['a', 'b'] };
    const text = joinFrontmatter(data, '# Heading\n');
    expect(splitFrontmatter(text)).toEqual({ data, body: '# Heading\n' });
  });

  it('omits the header entirely when there is no data', () => {
    expect(joinFrontmatter({}, 'body')).toBe('body\n');
  });

  it('ends with exactly one newline', () => {
    expect(joinFrontmatter({ title: 'X' }, 'body\n\n\n')).toBe('---\ntitle: X\n---\n\nbody\n');
  });

  it('handles an empty body', () => {
    expect(joinFrontmatter({ title: 'X' }, '')).toBe('---\ntitle: X\n---\n');
  });

  it('does not fold long values', () => {
    const long = 'x'.repeat(200);
    const text = joinFrontmatter({ title: long }, 'body');
    expect(text).toContain(`title: ${long}\n`);
    expect(splitFrontmatter(text).data.title).toBe(long);
  });

  it('is stable across a second round-trip', () => {
    const once = joinFrontmatter({ version: 1, title: 'Hi', tags: ['a'] }, 'body\n');
    const { data, body } = splitFrontmatter(once);
    expect(joinFrontmatter(data, body)).toBe(once);
  });
});
