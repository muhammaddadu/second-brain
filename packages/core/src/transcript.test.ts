import { describe, expect, it } from 'vitest';
import { isWorthCapturing, renderSkeleton, sessionSkeleton } from './transcript.js';

/** A transcript in the shape Claude Code writes: one JSON object per line, message nested under `message`. */
const CLAUDE_CODE_JSONL = [
  JSON.stringify({
    type: 'user',
    message: { role: 'user', content: 'Fix the failing search test' },
  }),
  JSON.stringify({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Looking now.' },
        { type: 'tool_use', name: 'Read', input: { file_path: 'packages/core/src/search.ts' } },
      ],
    },
  }),
  JSON.stringify({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', name: 'Bash', input: { command: 'pnpm test' } }],
    },
  }),
  // A tool result comes back as a `user` entry — it must not be mistaken for an owner prompt.
  JSON.stringify({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', content: '3 passed' }] },
  }),
].join('\n');

describe('sessionSkeleton', () => {
  it('extracts owner prompts, files, and commands from a nested transcript', () => {
    const skeleton = sessionSkeleton(CLAUDE_CODE_JSONL);
    expect(skeleton.prompts).toEqual(['Fix the failing search test']);
    expect(skeleton.files).toEqual(['packages/core/src/search.ts']);
    expect(skeleton.commands).toEqual(['pnpm test']);
  });

  it('reads a flat {role, content} shape too, so one adapter covers both client layouts', () => {
    const flat = [
      JSON.stringify({ role: 'user', content: 'hello' }),
      JSON.stringify({
        role: 'assistant',
        content: [{ type: 'tool_call', arguments: { path: 'Notes/a.md' } }],
      }),
    ].join('\n');
    const skeleton = sessionSkeleton(flat);
    expect(skeleton.prompts).toEqual(['hello']);
    expect(skeleton.files).toEqual(['Notes/a.md']);
  });

  it('skips unparseable lines instead of failing the read', () => {
    // A session still being written ends in a truncated line; that must not lose the earlier turns.
    const truncated = `${CLAUDE_CODE_JSONL}\n{"type":"assistant","mess`;
    expect(sessionSkeleton(truncated).prompts).toEqual(['Fix the failing search test']);
  });

  it('returns an empty skeleton for empty or garbage input rather than throwing', () => {
    expect(sessionSkeleton('')).toEqual({ prompts: [], files: [], commands: [] });
    expect(sessionSkeleton('not json at all')).toEqual({ prompts: [], files: [], commands: [] });
  });

  it('de-duplicates repeated files and commands, preserving first-seen order', () => {
    const repeated = [
      JSON.stringify({ role: 'user', content: 'go' }),
      JSON.stringify({
        role: 'assistant',
        content: [{ type: 'tool_use', input: { file_path: 'b.ts' } }],
      }),
      JSON.stringify({
        role: 'assistant',
        content: [{ type: 'tool_use', input: { file_path: 'a.ts' } }],
      }),
      JSON.stringify({
        role: 'assistant',
        content: [{ type: 'tool_use', input: { file_path: 'b.ts' } }],
      }),
    ].join('\n');
    expect(sessionSkeleton(repeated).files).toEqual(['b.ts', 'a.ts']);
  });

  it('clips a huge pasted prompt so one turn cannot dominate the directive', () => {
    const huge = JSON.stringify({ role: 'user', content: 'x'.repeat(5000) });
    const { prompts } = sessionSkeleton(huge);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.length).toBeLessThan(400);
    expect(prompts[0]?.endsWith('…')).toBe(true);
  });

  it('bounds each category so a long session cannot produce an unbounded skeleton', () => {
    const many = Array.from({ length: 200 }, (_, i) =>
      JSON.stringify({
        role: 'assistant',
        content: [{ type: 'tool_use', input: { file_path: `f${i}.ts` } }],
      }),
    ).join('\n');
    expect(sessionSkeleton(many).files.length).toBeLessThanOrEqual(40);
  });
});

describe('sessionSkeleton — shapes found in real transcripts', () => {
  it('ignores sidechain (subagent) entries, whose "user" turn is not the owner speaking', () => {
    // Real sessions interleave subagent turns into the same file with isSidechain: true. Counting
    // them would report an orchestrator's prompt to a subagent as something the owner asked for.
    const withSidechain = [
      JSON.stringify({
        type: 'user',
        isSidechain: false,
        message: { role: 'user', content: 'owner ask' },
      }),
      JSON.stringify({
        type: 'user',
        isSidechain: true,
        message: { role: 'user', content: 'Search the codebase for X and report back' },
      }),
      JSON.stringify({
        type: 'assistant',
        isSidechain: true,
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', input: { file_path: 'sub.ts' } }],
        },
      }),
    ].join('\n');
    const skeleton = sessionSkeleton(withSidechain);
    expect(skeleton.prompts).toEqual(['owner ask']);
    expect(skeleton.files).toEqual([]);
  });

  it('ignores thinking parts — the model reasoning is not the owner asking', () => {
    const thinking = JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'thinking', thinking: 'internal' },
          { type: 'text', text: 'real ask' },
        ],
      },
    });
    expect(sessionSkeleton(thinking).prompts).toEqual(['real ask']);
  });

  it('ignores the many non-message entry types a real transcript carries', () => {
    // Observed in real files: last-prompt, ai-title, attachment, mode, permission-mode,
    // file-history-snapshot, queue-operation, system, pr-link. None are turns.
    const noise = [
      'last-prompt',
      'ai-title',
      'attachment',
      'mode',
      'permission-mode',
      'file-history-snapshot',
      'queue-operation',
      'system',
      'pr-link',
    ]
      .map((type) => JSON.stringify({ type, content: 'should not be read as a prompt' }))
      .join('\n');
    expect(sessionSkeleton(noise)).toEqual({ prompts: [], files: [], commands: [] });
  });

  it('reads an edit tool call, whose input carries file_path alongside old/new strings', () => {
    const edit = JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            name: 'Edit',
            input: { file_path: 'a.ts', old_string: 'x', new_string: 'y', replace_all: false },
          },
        ],
      },
    });
    expect(sessionSkeleton(edit).files).toEqual(['a.ts']);
  });
});

describe('isWorthCapturing', () => {
  it('is true when the owner directed work that touched something', () => {
    expect(isWorthCapturing(sessionSkeleton(CLAUDE_CODE_JSONL))).toBe(true);
  });

  it('is false with no owner prompt — an automated or aborted run earns no capture pass', () => {
    const noPrompt = JSON.stringify({
      role: 'assistant',
      content: [{ type: 'tool_use', input: { command: 'ls' } }],
    });
    expect(isWorthCapturing(sessionSkeleton(noPrompt))).toBe(false);
  });

  it('is false for conversation that changed nothing', () => {
    const chatOnly = JSON.stringify({ role: 'user', content: 'what does this repo do?' });
    expect(isWorthCapturing(sessionSkeleton(chatOnly))).toBe(false);
  });

  it('is false for an empty transcript', () => {
    expect(isWorthCapturing(sessionSkeleton(''))).toBe(false);
  });
});

describe('renderSkeleton', () => {
  it('renders only the sections that have content', () => {
    const rendered = renderSkeleton(sessionSkeleton(CLAUDE_CODE_JSONL));
    expect(rendered).toContain('What the owner asked');
    expect(rendered).toContain('- pnpm test');
    expect(rendered).toContain('packages/core/src/search.ts');
  });

  it('never renders an empty block', () => {
    expect(renderSkeleton({ prompts: [], files: [], commands: [] })).toBe('(nothing recorded)');
  });
});
