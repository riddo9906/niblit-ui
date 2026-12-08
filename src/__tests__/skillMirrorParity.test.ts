import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  SKILL_MD_FILENAME,
  hashSkillMirrorFiles,
  isSkillMarkdownPath,
  skillMirrorParity,
  skillMirrorParityLabel,
  skillMirrorRoots,
  type SkillMirrorFile,
} from '../config/skillMirrorParity';

const rustCommandSource = readFileSync(
  new URL('../../src-tauri/src/lib.rs', import.meta.url),
  'utf8',
);

const sha256 = (chunks: Uint8Array[]): string => {
  const hash = createHash('sha256');
  for (const chunk of chunks) hash.update(chunk);
  return hash.digest('hex');
};

describe('skill mirror parity declaration', () => {
  it('declares the expected mirror counts', () => {
    expect(skillMirrorParity).toMatchObject({ core: 24, cloud: 24, lean: 24, gemini: 27 });
    expect(skillMirrorParityLabel()).toBe('DECLARED 24/24/24 + 27');
  });

  it('labels the counts as a declaration, never as measured parity (no live SKILL.md)', () => {
    expect(skillMirrorParity.source).toBe('operator-declared');
    expect(skillMirrorParity.citation).toBeNull();
    expect(skillMirrorParityLabel()).not.toMatch(/live|measured|verified|observed/i);
    expect(skillMirrorParityLabel()).toMatch(/DECLARED/);
  });
});

describe('skill mirror parity contract', () => {
  it('declares the four live D:\\ mirror roots in the command order', () => {
    expect(skillMirrorRoots.map((entry) => entry.root)).toEqual([
      'D:\\BountyForge\\.freebuff\\skills',
      'D:\\BountyForge\\.claude\\skills',
      'D:\\NiblitAIOS\\integrations\\freebuff\\skills',
      'D:\\BountyForge\\.agents\\skills',
    ]);
    expect(skillMirrorRoots.map((entry) => entry.label)).toEqual([
      '.freebuff/skills',
      '.claude/skills',
      'integrations/freebuff/skills',
      '.agents/skills',
    ]);
    expect(skillMirrorRoots.map((entry) => entry.id)).toEqual(['core', 'cloud', 'lean', 'gemini']);
  });

  it('matches the roots, labels and SKILL.md rule in the Rust command source', () => {
    expect(rustCommandSource).toContain(`const SKILL_MD: &str = "${SKILL_MD_FILENAME}";`);
    expect(rustCommandSource).toContain('all_paths.sort();');

    let cursor = -1;
    for (const entry of skillMirrorRoots) {
      const rootIndex = rustCommandSource.indexOf(`PathBuf::from(r"${entry.root}")`);
      expect(rootIndex, `${entry.root} is missing from the Rust command`).toBeGreaterThan(-1);
      expect(rootIndex, `${entry.root} is out of order in the Rust command`).toBeGreaterThan(cursor);
      cursor = rootIndex;
      expect(rustCommandSource).toContain(`r"${entry.label}"`);
    }
  });

  it('counts only the exact SKILL.md basename', () => {
    expect(isSkillMarkdownPath('D:\\BountyForge\\.agents\\skills\\rust\\SKILL.md')).toBe(true);
    expect(isSkillMarkdownPath('D:/NiblitAIOS/integrations/freebuff/skills/a/SKILL.md')).toBe(
      true,
    );
    expect(isSkillMarkdownPath('D:\\BountyForge\\.agents\\skills\\rust\\skill.md')).toBe(false);
    expect(isSkillMarkdownPath('D:\\BountyForge\\.agents\\skills\\rust\\SKILL.md.bak')).toBe(false);
    expect(isSkillMarkdownPath('D:\\BountyForge\\.agents\\skills\\rust\\README.md')).toBe(false);
    expect(isSkillMarkdownPath('D:\\BountyForge\\.agents\\skills\\SKILL.md\\notes.txt')).toBe(false);
  });

  it('hashes SKILL.md bytes in sorted path order, independent of input order', async () => {
    const encoder = new TextEncoder();
    const files: SkillMirrorFile[] = [
      { path: 'D:\\mirror\\b\\SKILL.md', bytes: encoder.encode('beta') },
      { path: 'D:\\mirror\\a\\SKILL.md', bytes: encoder.encode('alpha') },
      { path: 'D:\\mirror\\a\\README.md', bytes: encoder.encode('ignored') },
    ];
    const expected = sha256([encoder.encode('alphabeta')]);

    expect(expected).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashSkillMirrorFiles(files)).toBe(expected);
    expect(await hashSkillMirrorFiles([...files].reverse())).toBe(expected);
  });
});
