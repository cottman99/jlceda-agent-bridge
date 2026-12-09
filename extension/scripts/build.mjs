import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

/**
 * Minimal standards-compliant ZIP writer with guaranteed POSIX forward-slash
 * entry paths (required by JLCEDA Pro's .eext IndexedDB / JSZip loader).
 */
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear()) - 1980;
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  return {
    dosTime: (hours << 11) | (minutes << 5) | seconds,
    dosDate: (year << 9) | (month << 5) | day,
  };
}

function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const { dosTime, dosDate } = dosDateTime(new Date());

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.zipPath.replace(/\\/g, '/'), 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed, { level: 9 });
    const useDeflate = compressed.length < uncompressed.length;
    const payload = useDeflate ? compressed : uncompressed;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBytes, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

async function main() {
  const manifestPath = path.join(ROOT, 'extension.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  if (!manifest.name || !manifest.version || !manifest.uuid) {
    throw new Error('extension.json is missing required name/version/uuid fields');
  }
  if (!/^[0-9a-f]{32}$/i.test(manifest.uuid)) {
    throw new Error(`extension.json uuid must be 32 hex chars, got: ${manifest.uuid}`);
  }

  const distDir = path.join(ROOT, 'dist');
  const buildDir = path.join(ROOT, 'build');
  fs.mkdirSync(distDir, { recursive: true });
  fs.mkdirSync(buildDir, { recursive: true });

  // Official JLCEDA Pro / EasyEDA Pro extension bundle contract:
  // IIFE bundle exposing exported command functions via globalName `edaEsbuildExportName`.
  await esbuild.build({
    entryPoints: { index: path.join(ROOT, 'src', 'index.ts') },
    bundle: true,
    minify: false,
    outdir: distDir,
    platform: 'browser',
    target: 'es2020',
    format: 'iife',
    globalName: 'edaEsbuildExportName',
    treeShaking: true,
    ignoreAnnotations: true,
    sourcemap: false,
    charset: 'utf8',
    logLevel: 'info',
  });

  const requiredFiles = [
    'extension.json',
    'dist/index.js',
    'iframe/hud.html',
    'images/logo.png',
    'README.md',
    'CHANGELOG.md',
  ];

  const zipEntries = [];
  for (const relPath of requiredFiles) {
    const absPath = path.join(ROOT, relPath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Missing required package asset: ${relPath}`);
    }
    zipEntries.push({
      zipPath: relPath,
      data: fs.readFileSync(absPath),
    });
  }

  const eextName = `${manifest.name}-${manifest.version}.eext`;
  const eextPath = path.join(buildDir, eextName);
  const zipBuf = createZipBuffer(zipEntries);
  fs.writeFileSync(eextPath, zipBuf);

  console.log(`Built bundle: ${path.join(distDir, 'index.js')}`);
  console.log(`Packaged .eext: ${eextPath} (${zipBuf.length} bytes, ${zipEntries.length} files)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
