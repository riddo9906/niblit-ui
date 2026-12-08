/**
 * Skill-mirror parity contract shared with `measure_skill_mirror_parity` in
 * `src-tauri/src/lib.rs`.
 *
 * The counts are an *operator-declared* expectation, not a live measurement:
 * the console prints them beside the observed doctor count and labels the panel
 * "DECLARED". Everything else here mirrors the Rust command exactly — the same
 * four D:\ mirror roots, in the same order, the same `SKILL.md`-only rule and
 * the same sorted-path digest — so the label the console renders and the
 * command it invokes cannot describe parity over different files.
 *
 * TODO(operator): cite the source of record for the declared counts and replace
 * this comment with that citation. Until then `citation` stays null.
 */

/** Rust filters on `file_name == "SKILL.md"`, so only that exact basename counts. */
export const SKILL_MD_FILENAME = 'SKILL.md';

export type SkillMirrorId = 'core' | 'cloud' | 'lean' | 'gemini';

export interface SkillMirrorRoot {
  id: SkillMirrorId;
  /** Key used by the Rust `source_counts` map. */
  label: string;
  /** Live mirror root, identical to the Rust `PathBuf`. */
  root: string;
  declaredCount: number;
}

/** Same four roots, in the same order, as the Rust `sources` array. */
export const skillMirrorRoots: readonly SkillMirrorRoot[] = [
  {
    id: 'core',
    label: '.freebuff/skills',
    root: 'D:\\BountyForge\\.freebuff\\skills',
    declaredCount: 24,
  },
  {
    id: 'cloud',
    label: '.claude/skills',
    root: 'D:\\BountyForge\\.claude\\skills',
    declaredCount: 24,
  },
  {
    id: 'lean',
    label: 'integrations/freebuff/skills',
    root: 'D:\\NiblitAIOS\\integrations\\freebuff\\skills',
    declaredCount: 24,
  },
  {
    id: 'gemini',
    label: '.agents/skills',
    root: 'D:\\BountyForge\\.agents\\skills',
    declaredCount: 27,
  },
];

const declaredCounts = Object.fromEntries(
  skillMirrorRoots.map((entry) => [entry.id, entry.declaredCount]),
) as Record<SkillMirrorId, number>;

export const skillMirrorParity = {
  ...declaredCounts,
  source: 'operator-declared',
  citation: null,
  roots: skillMirrorRoots,
};

/** Rendered label, derived so it cannot drift from the declared counts. */
export function skillMirrorParityLabel(): string {
  const [core, cloud, lean, gemini] = skillMirrorRoots.map((entry) => entry.declaredCount);
  return `DECLARED ${core}/${cloud}/${lean} + ${gemini}`;
}

/**
 * Rust compares the file *name* against `SKILL.md` after walking each root
 * recursively, so nested `SKILL.md` files count and nothing else does.
 */
export function isSkillMarkdownPath(path: string): boolean {
  const segments = path.split(/[\\/]/);
  return segments[segments.length - 1] === SKILL_MD_FILENAME;
}

export interface SkillMirrorFile {
  path: string;
  bytes: Uint8Array | ArrayBuffer;
}

/**
 * Reproduces the command's digest rule: keep only `SKILL.md` files, sort by
 * full path (`Vec<String>::sort`), concatenate the raw bytes, SHA-256.
 */
export async function hashSkillMirrorFiles(files: readonly SkillMirrorFile[]): Promise<string> {
  const ordered = files
    .filter((file) => isSkillMarkdownPath(file.path))
    .map((file) => ({
      path: file.path,
      bytes: file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes),
    }))
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));

  const size = ordered.reduce((total, file) => total + file.bytes.length, 0);
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const file of ordered) {
    joined.set(file.bytes, offset);
    offset += file.bytes.length;
  }

  const digest = await globalThis.crypto.subtle.digest('SHA-256', joined);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
