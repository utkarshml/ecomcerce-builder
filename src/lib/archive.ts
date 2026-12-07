import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync, inflateRawSync } from 'node:zlib';

/**
 * Reads the release archives developers upload: gzip-compressed tar files made by the
 * pack scripts (GNU tar or bsdtar), or .zip files (e.g. Windows "Compress to ZIP").
 * Only regular files are kept; directories and links are skipped. Long tar paths are
 * supported in both the GNU and the POSIX (pax) forms.
 */

export interface ArchiveFile {
  /** Path inside the repository, with forward slashes and no leading `./`. */
  path: string;
  data: Buffer;
}

function text(block: Buffer, start: number, length: number): string {
  const raw = block.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? raw.length : end).toString('utf8');
}

function octal(block: Buffer, start: number, length: number): number {
  const value = text(block, start, length).trim();
  return value ? Number.parseInt(value, 8) : 0;
}

/** pax records look like `27 path=apps/x/very/long/name\n`. */
function paxPath(data: Buffer): string | undefined {
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) break;
    const length = Number.parseInt(data.subarray(offset, space).toString('utf8'), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const record = data.subarray(space + 1, offset + length - 1).toString('utf8');
    const equals = record.indexOf('=');
    if (equals !== -1 && record.slice(0, equals) === 'path') return record.slice(equals + 1);
    offset += length;
  }
  return undefined;
}

export function readTarGz(archive: Buffer): ArchiveFile[] {
  let tar: Buffer;
  try {
    tar = gunzipSync(archive);
  } catch {
    throw new Error(
      'The file is not a gzip-compressed tar archive. Create it with `pnpm release:pack`.',
    );
  }

  const files: ArchiveFile[] = [];
  let offset = 0;
  let nextPath: string | undefined;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;

    const size = octal(header, 124, 12);
    const type = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const start = offset + 512;
    const data = tar.subarray(start, start + size);
    offset = start + Math.ceil(size / 512) * 512;

    if (type === 'L') {
      nextPath = text(data, 0, data.length);
      continue;
    }
    if (type === 'x') {
      nextPath = paxPath(data) ?? nextPath;
      continue;
    }
    if (type === 'g') continue;

    const name = text(header, 0, 100);
    const prefix = text(header, 257, 6).startsWith('ustar') ? text(header, 345, 155) : '';
    const path = (nextPath ?? (prefix ? `${prefix}/${name}` : name))
      .replace(/\\/g, '/')
      .replace(/^\.\//, '');
    nextPath = undefined;

    if ((type === '0' || type === '7') && path && !path.endsWith('/')) {
      files.push({ path, data: Buffer.from(data) });
    }
  }
  return files;
}

export const sha1 = (data: Buffer): string => createHash('sha1').update(data).digest('hex');

/** Reads a .zip archive (stored or deflated entries, as every common zip tool writes). */
export function readZip(archive: Buffer): ArchiveFile[] {
  // The central directory, listed at the end, is the reliable index of entries.
  let end = -1;
  for (
    let offset = archive.length - 22;
    offset >= Math.max(0, archive.length - 65_557);
    offset -= 1
  ) {
    if (archive.readUInt32LE(offset) === 0x06054b50) {
      end = offset;
      break;
    }
  }
  if (end === -1) throw new Error('The file is not a valid zip archive.');
  const count = archive.readUInt16LE(end + 10);
  let offset = archive.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff)
    throw new Error('Zip64 archives are not supported; use the pack script instead.');

  const files: ArchiveFile[] = [];
  for (let index = 0; index < count; index += 1) {
    if (archive.readUInt32LE(offset) !== 0x02014b50) throw new Error('The zip archive is damaged.');
    const method = archive.readUInt16LE(offset + 10);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const localOffset = archive.readUInt32LE(offset + 42);
    const path = archive
      .subarray(offset + 46, offset + 46 + nameLength)
      .toString('utf8')
      .replace(/\\/g, '/')
      .replace(/^\.\//, '');
    offset += 46 + nameLength + extraLength + commentLength;
    if (!path || path.endsWith('/')) continue;

    const localNameLength = archive.readUInt16LE(localOffset + 26);
    const localExtraLength = archive.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const raw = archive.subarray(start, start + compressedSize);
    if (method === 0) files.push({ path, data: Buffer.from(raw) });
    else if (method === 8) files.push({ path, data: inflateRawSync(raw) });
    else
      throw new Error(`${path} uses a zip compression method the builder cannot read (${method}).`);
  }
  return files;
}

/** Reads either format, told apart by the file's first bytes. */
export function readArchive(archive: Buffer): ArchiveFile[] {
  if (archive[0] === 0x1f && archive[1] === 0x8b) return readTarGz(archive);
  if (archive.readUInt32LE(0) === 0x04034b50) return readZip(archive);
  throw new Error('Upload a .tar.gz (made by the pack script) or a .zip file.');
}

const SKIPPED_DIRS = new Set([
  'node_modules',
  '.next',
  '.medusa',
  '.turbo',
  '.vercel',
  '.git',
  'coverage',
  '.cache',
]);
const skippedFile = (name: string) =>
  (name.startsWith('.env') && name !== '.env.example' && name !== '.env.template') ||
  name.endsWith('.tsbuildinfo') ||
  name === '.DS_Store' ||
  name === 'Thumbs.db' ||
  name.startsWith('__MACOSX');

/**
 * Makes an archive's paths relative to the project: a zip of a folder holds everything
 * under that folder's name, which is dropped. Dependencies, build output and secrets
 * that ended up in the archive are left out.
 */
export function normalizeProject(files: ArchiveFile[]): ArchiveFile[] {
  let kept = files.filter((file) => {
    const parts = file.path.split('/');
    return (
      !parts.some((part) => SKIPPED_DIRS.has(part) || part === '__MACOSX') &&
      !skippedFile(parts[parts.length - 1])
    );
  });
  if (!kept.some((file) => file.path === 'package.json')) {
    const tops = new Set(kept.map((file) => file.path.split('/')[0]));
    if (tops.size === 1) {
      const [top] = tops;
      kept = kept
        .map((file) => ({ ...file, path: file.path.slice(top.length + 1) }))
        .filter((file) => file.path);
    }
  }
  return kept;
}

/** Writes files as a gzip-compressed tar (POSIX ustar, with pax headers for long paths). */
export function writeTarGz(files: ArchiveFile[]): Buffer {
  const blocks: Buffer[] = [];
  const header = (name: string, size: number, type: string) => {
    const block = Buffer.alloc(512);
    block.write(name.slice(0, 100), 0, 'utf8');
    block.write('0000644\0', 100);
    block.write('0000000\0', 108);
    block.write('0000000\0', 116);
    block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
    block.write(
      `${Math.floor(Date.now() / 1000)
        .toString(8)
        .padStart(11, '0')}\0`,
      136,
    );
    block.write('        ', 148);
    block.write(type, 156);
    block.write('ustar\0', 257);
    block.write('00', 263);
    let sum = 0;
    for (const byte of block) sum += byte;
    block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    return block;
  };
  const pad = (size: number) => Buffer.alloc((512 - (size % 512)) % 512);
  for (const file of files) {
    if (Buffer.byteLength(file.path) > 100) {
      // A pax record carries the full path; its own length is part of the record.
      const body = ` path=${file.path}\n`;
      let length = Buffer.byteLength(body) + 1;
      while (String(length).length + Buffer.byteLength(body) !== length)
        length = String(length).length + Buffer.byteLength(body);
      const record = Buffer.from(`${length}${body}`);
      blocks.push(header('PaxHeader', record.length, 'x'), record, pad(record.length));
    }
    blocks.push(header(file.path, file.data.length, '0'), file.data, pad(file.data.length));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}
