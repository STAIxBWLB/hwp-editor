import { HwpEngineError } from "./errors.js";
import type { Capabilities, ImageAsset } from "./engine.js";
import type { EditOp } from "./ops.js";

export const MAX_IMAGE_ASSETS = 8;
/** A paper carries all its figures in one build, so it takes more images than one edit batch. */
export const MAX_PAPER_IMAGES = 32;
export const MAX_IMAGE_ASSET_BYTES = 10 * 1024 * 1024;
/**
 * The per-image bound in the unit the strings say it in. Derived rather than
 * written twice: a message table that hardcoded "10 MiB" kept saying ten after
 * the byte bound moved.
 */
export const MAX_IMAGE_ASSET_MIB = MAX_IMAGE_ASSET_BYTES / (1024 * 1024);
export const MAX_IMAGE_ASSETS_TOTAL_BYTES = 40 * 1024 * 1024;
/**
 * How many image paths one document may name, and how many bytes staging may
 * copy for them.
 *
 * The upload bounds above limit what a caller sends, not what is written: one
 * upload may be referenced from any number of spec paths (a logo in every
 * header), and each reference is staged as its own file. Without these two
 * bounds a bounded request could ask a host to write unbounded bytes to disk.
 * 64 placements leave room for repeated figures beside the 8 uploads, and
 * 80 MiB allow the full 40 MiB upload set to be staged twice before the
 * second reference of a large image is refused.
 */
export const MAX_COMPOSE_ASSET_PLACEMENTS = 64;
export const MAX_COMPOSE_STAGED_BYTES = 80 * 1024 * 1024;

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const IMAGE_EXTENSION = /[.](png|jpe?g)$/i;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** Identify an image by its bytes, never by a caller supplied MIME header. */
export function imageAssetMediaType(data: Uint8Array): "image/png" | "image/jpeg" | null {
  if (data.length >= PNG.length && PNG.every((byte, i) => data[i] === byte)) return "image/png";
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  return null;
}

function invalid(message: string): never {
  throw new HwpEngineError("bad_request", `${message}; upload PNG/JPEG images with safe unique filenames within the size limits.`);
}

/** Whether a name is a safe PNG/JPEG basename that an upload may use. */
export function isImageAssetName(name: string): boolean {
  return SAFE_NAME.test(name) && !name.includes("..") && IMAGE_EXTENSION.test(name);
}

/** Validate a bounded set of safely named, signature-checked image assets. */
export function validateImageAssets(assets: readonly ImageAsset[], maxCount: number = MAX_IMAGE_ASSETS): void {
  if (!Array.isArray(assets)) invalid("image assets must be an array");
  if (assets.length > maxCount) invalid(`at most ${maxCount} image assets are allowed`);
  let total = 0;
  const names = new Set<string>();
  for (const asset of assets) {
    if (asset === null || typeof asset !== "object" || typeof asset.name !== "string" || !(asset.data instanceof Uint8Array)) {
      invalid("each image asset requires a name and Uint8Array data");
    }
    if (!SAFE_NAME.test(asset.name) || asset.name.includes("..")) {
      invalid("image asset name must be a safe basename of at most 128 ASCII characters");
    }
    if (names.has(asset.name)) invalid("duplicate image asset names are not allowed");
    names.add(asset.name);
    if (!IMAGE_EXTENSION.test(asset.name)) invalid("image asset extension must be png, jpg or jpeg");
    if (asset.data.length === 0) invalid("image asset data must not be empty");
    if (asset.data.length > MAX_IMAGE_ASSET_BYTES) invalid(`image asset exceeds ${MAX_IMAGE_ASSET_BYTES} bytes`);
    total += asset.data.length;
    if (total > MAX_IMAGE_ASSETS_TOTAL_BYTES) invalid(`image assets exceed ${MAX_IMAGE_ASSETS_TOTAL_BYTES} bytes total`);
    const mediaType = imageAssetMediaType(asset.data);
    if (mediaType === null) invalid("image asset data is not PNG or JPEG");
    if ((asset.name.toLowerCase().endsWith(".png")) !== (mediaType === "image/png")) {
      invalid("image asset extension does not match its contents");
    }
  }
}

/**
 * Which way one edit batch's uploads and its insert-image paths disagree.
 *
 * The two directions are two different mistakes with two different answers: an
 * insert-image path no upload supplied asks a host to read a local path, and
 * an upload no op references involves no path at all. Transports keep their
 * own sentences and wire codes for each; this decides only which one it is, so
 * the split cannot drift between them (#105 item 3).
 */
export type ImageAssetsMismatch = "op_without_upload" | "upload_without_op";

/**
 * The mismatch between a batch's uploads and its insert-image paths, or null
 * when every upload is named once and every named path was uploaded.
 *
 * A path case is reported first whenever both hold, which is the precedence
 * both transports already used: it is the direction that can send a host
 * looking outside its staging directory (server `path_traversal`).
 */
export function imageAssetsMismatch(
  ops: readonly EditOp[],
  assets: readonly Pick<ImageAsset, "name">[],
): ImageAssetsMismatch | null {
  const refs = new Set(ops.filter(op => op?.kind === "insert-image").map(op => op.path));
  const names = new Set(assets.map(asset => asset.name));
  if (refs.size === assets.length && [...refs].every(name => names.has(name))) return null;
  return [...refs].some(name => !names.has(name)) ? "op_without_upload" : "upload_without_op";
}

/** Every uploaded name must be referenced, and every insertion must name an upload. */
export function imageAssetsMatchOps(ops: readonly EditOp[], assets: readonly Pick<ImageAsset, "name">[]): boolean {
  return imageAssetsMismatch(ops, assets) === null;
}

/**
 * Stable agent-hwp releases at or above this version resolve a compose spec's
 * images from files staged beside the spec. Verified against the released
 * 2.7.0 binary and no other; an older host answers such a spec with
 * `asset_snapshot_base_unavailable` or `asset_snapshot_missing` instead, so a
 * request carrying assets is refused before it is sent.
 */
export const COMPOSE_ASSETS_MIN_VERSION = "2.7.0";

/** A compose request may carry uploaded image assets at or above the floor. */
export function composeAssetsVersionSupported(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (match === null || match[4] !== undefined) return false;
  const actual = [Number(match[1]), Number(match[2]), Number(match[3])];
  const required = COMPOSE_ASSETS_MIN_VERSION.split(".").map(Number);
  for (let index = 0; index < required.length; index += 1) {
    const difference = actual[index]! - required[index]!;
    if (difference !== 0) return difference > 0;
  }
  return true;
}

/**
 * Refuse an asset-bearing compose on a host that does not advertise
 * `composeAssets v1`. One sentence for every transport, so a host's answer and
 * the remedy read the same whether the caller is on HTTP or the desktop
 * bridge; a compose without assets is not gated and keeps working there.
 */
export function requireComposeAssets(capabilities: Capabilities): void {
  if (capabilities.composeAssets === "v1") return;
  throw new HwpEngineError(
    "unavailable",
    `the configured host does not support compose assets v1; upgrade agent-hwp to ${COMPOSE_ASSETS_MIN_VERSION} or newer, or configure a host that advertises composeAssets v1, then retry.`,
  );
}

/**
 * The document spec's asset-path bound, in both units it states it in: 4096
 * Unicode scalars and 4096 UTF-8 bytes. The byte bound is the one a filesystem
 * refuses, so a path of 4096 two-byte characters passes the scalar count and
 * fails the write; refusing it here keeps that a typed refusal.
 */
const MAX_ASSET_PATH_CHARS = 4096;
const MAX_ASSET_PATH_BYTES = 4096;
/**
 * The per-name bound, in the unit a directory entry counts it in: 255 UTF-8
 * bytes. A whole path inside the bound above can still hold one component the
 * filesystem refuses, and staging then fails with ENAMETOOLONG: an internal
 * failure instead of a refusal the caller can act on.
 *
 * The byte unit is the portable one, and the resulting narrowing is deliberate:
 * NTFS counts a name in 255 UTF-16 code units, so a non-ASCII component it
 * accepts can exceed 255 UTF-8 bytes. A spec is host-independent, so the bound
 * is the strictest host's rather than any one host's.
 */
const MAX_ASSET_COMPONENT_BYTES = 255;

/** UTF-8 length without a TextEncoder, so this module stays isomorphic. */
function utf8Length(value: string): number {
  let bytes = 0;
  for (const char of value) {
    const point = char.codePointAt(0)!;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function* blocksIn(value: unknown): Generator<Record<string, unknown>> {
  if (!Array.isArray(value)) return;
  for (const block of value) {
    if (typeof block !== "object" || block === null) continue;
    const entry = block as Record<string, unknown>;
    yield entry;
    if (Array.isArray(entry.rows)) {
      for (const row of entry.rows) {
        if (typeof row !== "object" || row === null) continue;
        const cells = (row as Record<string, unknown>).cells;
        if (!Array.isArray(cells)) continue;
        for (const cell of cells) {
          if (typeof cell !== "object" || cell === null) continue;
          yield* blocksIn((cell as Record<string, unknown>).blocks);
        }
      }
    }
  }
}

function* rasterPathsInBlocks(value: unknown): Generator<string> {
  for (const block of blocksIn(value)) {
    if (block.type === "image" && typeof block.path === "string" && block.path !== "") yield block.path;
    if (block.type !== "paragraph" || !Array.isArray(block.runs)) continue;
    for (const run of block.runs) {
      if (typeof run !== "object" || run === null) continue;
      const entry = run as Record<string, unknown>;
      if (entry.type === "image" && typeof entry.path === "string" && entry.path !== "") yield entry.path;
    }
  }
}

/**
 * Every local raster image the spec names, in document order and deduplicated:
 * a run image, a block image, a visual's image content, and the blocks of a
 * section's header and footer, nested table cells included.
 *
 * Defensive on purpose: a malformed spec yields the paths it can read, and the
 * engine refuses the spec itself. Only the paths found here are matched, so a
 * spec this walker cannot fully read never passes silently — it fails at the
 * unreferenced-upload side if the caller uploaded that image.
 */
export function composeImagePaths(spec: unknown): string[] {
  const paths = new Set<string>();
  const root = typeof spec === "object" && spec !== null ? (spec as Record<string, unknown>) : {};
  const document = typeof root.document === "object" && root.document !== null ? (root.document as Record<string, unknown>) : {};
  for (const section of Array.isArray(document.sections) ? document.sections : []) {
    if (typeof section !== "object" || section === null) continue;
    const entry = section as Record<string, unknown>;
    for (const part of [entry.header, entry.footer]) {
      if (typeof part !== "object" || part === null) continue;
      for (const blocks of Object.values(part as Record<string, unknown>)) {
        for (const path of rasterPathsInBlocks(blocks)) paths.add(path);
      }
    }
    for (const path of rasterPathsInBlocks(entry.blocks)) paths.add(path);
  }
  for (const visual of Array.isArray(root.visuals) ? root.visuals : []) {
    if (typeof visual !== "object" || visual === null) continue;
    const content = (visual as Record<string, unknown>).content;
    if (typeof content !== "object" || content === null) continue;
    const entry = content as Record<string, unknown>;
    if (entry.type === "image" && typeof entry.path === "string" && entry.path !== "") paths.add(entry.path);
  }
  return [...paths];
}

/** Every `svg` visual content path the spec names. Not a raster asset an upload can carry. */
export function composeSvgPaths(spec: unknown): string[] {
  const paths = new Set<string>();
  const root = typeof spec === "object" && spec !== null ? (spec as Record<string, unknown>) : {};
  for (const visual of Array.isArray(root.visuals) ? root.visuals : []) {
    if (typeof visual !== "object" || visual === null) continue;
    const content = (visual as Record<string, unknown>).content;
    if (typeof content !== "object" || content === null) continue;
    const entry = content as Record<string, unknown>;
    if (entry.type === "svg" && typeof entry.path === "string" && entry.path !== "") paths.add(entry.path);
  }
  return [...paths];
}

/** One image path the spec names, and the uploaded file that supplies it. */
export interface ComposeAssetPlacement {
  /** The spec's own relative path, e.g. "assets/photo.png". */
  path: string;
  asset: ImageAsset;
}

function unsafeAssetPath(path: string): never {
  throw new HwpEngineError(
    "bad_request",
    `compose image path "${path}" must be a relative path of normal components with no ".." or absolute root; name the image below the spec directory and upload it, then retry.`,
  );
}

function overlongAssetComponent(path: string, bytes: number): never {
  throw new HwpEngineError(
    "bad_request",
    `compose image path "${path}" names a component of ${bytes} UTF-8 bytes, over the 255-byte limit a directory entry accepts; shorten that component, then retry.`,
  );
}

/**
 * The spec file the caller writes beside the staged images. A path that
 * reaches it as a directory would be created first and then block that write,
 * which the route answers as an internal failure rather than as the caller's
 * mistake.
 */
const RESERVED_STAGED_NAME = "spec.json";

function collidingAssetPath(path: string, cause: string): never {
  throw new HwpEngineError(
    "bad_request",
    `compose image path "${path}" collides with ${cause} in the staged directory; rename the image or move it to another directory, then retry.`,
  );
}

/**
 * Check a spec's image paths against the uploaded assets and pair them one to
 * one, ready for staging.
 *
 * Matching is by basename, because an upload's name is a safe basename while
 * the spec's path may sit in a subdirectory (`assets/photo.png`); the caller
 * stages each asset at its placement's path, so a nested reference still
 * resolves. Every reference must name exactly one upload and every upload must
 * be named. An `.svg` visual content is refused: an upload cannot be an SVG,
 * and the engine would read that path from the spec directory instead.
 *
 * Each path is bounded as a whole, at 4096 Unicode scalars and 4096 UTF-8
 * bytes, and each of its components is bounded on its own at 255 UTF-8 bytes:
 * the limit a directory entry accepts. Bytes are the portable unit, because a
 * filesystem that counts characters instead (NTFS, 255 UTF-16 code units)
 * accepts a name this bound refuses, while the reverse never happens; a spec
 * has to mean the same thing on every host, so the strictest count wins.
 *
 * The placements are also bounded and free of collisions: `MAX_COMPOSE_ASSET_PLACEMENTS`
 * paths and `MAX_COMPOSE_STAGED_BYTES` copied bytes, no two paths that differ
 * only by letter case, no path that is both a file and a directory of another,
 * and nothing that reaches the spec file's own name or the composed document's.
 *
 * `outputName` is the file name the caller will have written into the same
 * directory. A path below it would turn the document's own output path into a
 * directory, so the engine could not write its result at all.
 *
 * Throws `HwpEngineError("bad_request")`; asset problems are reported before
 * path problems, matching the order the server checks them in.
 */
export function composeAssetPlacements(
  spec: unknown,
  assets: readonly ImageAsset[],
  options: { maxCount?: number; outputName?: string } = {},
): ComposeAssetPlacement[] {
  validateImageAssets(assets, options.maxCount ?? MAX_IMAGE_ASSETS);
  const svgs = composeSvgPaths(spec);
  if (svgs.length > 0 && assets.length > 0) {
    throw new HwpEngineError(
      "bad_request",
      `compose cannot supply the svg visual content "${svgs[0]}" as an uploaded asset; inline the drawing or name a PNG/JPEG instead, then retry.`,
    );
  }
  const paths = composeImagePaths(spec);
  for (const path of paths) {
    const unsafe =
      path.length > MAX_ASSET_PATH_CHARS ||
      utf8Length(path) > MAX_ASSET_PATH_BYTES ||
      path.includes("\u0000") ||
      path.includes("\\") ||
      path.startsWith("/") ||
      /^[A-Za-z]:/.test(path) ||
      path.split("/").some(part => part === "" || part === "." || part === "..");
    if (unsafe) unsafeAssetPath(path);
    // An uploaded basename cannot reach this one: `SAFE_NAME` bounds it at 128
    // ASCII characters. A spec path's own components can, and staging a
    // directory entry of that length fails with ENAMETOOLONG.
    for (const part of path.split("/")) {
      const bytes = utf8Length(part);
      if (bytes > MAX_ASSET_COMPONENT_BYTES) overlongAssetComponent(path, bytes);
    }
  }
  if (paths.length > MAX_COMPOSE_ASSET_PLACEMENTS) {
    throw new HwpEngineError(
      "bad_request",
      `compose names ${paths.length} image paths, more than the ${MAX_COMPOSE_ASSET_PLACEMENTS} allowed; reference each image from fewer places, or compose the document in parts, then retry.`,
    );
  }
  // Staged paths are compared case-folded because the private directory may
  // sit on a case-insensitive filesystem, where two spellings are one file:
  // `Photo.png` and `photo.png` from two uploads would otherwise be written
  // over each other, and the second silently wins.
  const byPath = new Map<string, string>();
  const outputRoot = options.outputName?.toLowerCase();
  for (const path of paths) {
    const key = path.toLowerCase();
    const separator = key.indexOf("/");
    const root = separator === -1 ? key : key.slice(0, separator);
    if (root === RESERVED_STAGED_NAME) collidingAssetPath(path, `the staged spec file "${RESERVED_STAGED_NAME}"`);
    if (outputRoot !== undefined && root === outputRoot) {
      collidingAssetPath(path, `the composed document "${options.outputName}"`);
    }
    const earlier = byPath.get(key);
    if (earlier !== undefined) collidingAssetPath(path, `"${earlier}", which differs only by letter case`);
    byPath.set(key, path);
  }
  const directories = new Set<string>();
  for (const key of byPath.keys()) {
    for (let index = key.indexOf("/"); index !== -1; index = key.indexOf("/", index + 1)) {
      directories.add(key.slice(0, index));
    }
  }
  for (const [key, path] of byPath) {
    if (directories.has(key)) collidingAssetPath(path, `another image path staged below "${path}"`);
  }
  const byName = new Map(assets.map(asset => [asset.name, asset]));
  const placements: ComposeAssetPlacement[] = [];
  const used = new Set<string>();
  for (const path of paths) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const asset = byName.get(name);
    if (asset === undefined) {
      throw new HwpEngineError(
        "bad_request",
        `compose image path "${path}" names no uploaded asset; upload the PNG/JPEG file "${name}", or compose without uploaded assets, then retry.`,
      );
    }
    placements.push({ path, asset });
    used.add(name);
  }
  const unreferenced = assets.map(asset => asset.name).filter(name => !used.has(name));
  if (unreferenced.length > 0) {
    throw new HwpEngineError(
      "bad_request",
      `uploaded image "${unreferenced[0]}" is not referenced by the spec; remove the upload, or add the image that uses it, then retry.`,
    );
  }
  // Every placement copies its upload's bytes, so the byte bound above is not
  // what staging writes: one 10 MiB upload referenced from many paths stages
  // 10 MiB each time.
  const staged = placements.reduce((total, placement) => total + placement.asset.data.length, 0);
  if (staged > MAX_COMPOSE_STAGED_BYTES) {
    throw new HwpEngineError(
      "bad_request",
      `compose would stage ${staged} bytes of images, more than the ${MAX_COMPOSE_STAGED_BYTES} allowed; reference large images from fewer places, or upload smaller files, then retry.`,
    );
  }
  return placements;
}

