import { utf8ToBytes } from './env';
import type {
  ContextSelectionItem,
  EdaContextRefV1,
  EdaPlatformId,
  EditorDomain,
  ExtractedContext,
  FormattedContextBundle,
  LibraryExtractedData,
  PcbExtractedData,
  SchExtractedData,
} from './types';

const MAX_SUMMARY_TOKENS = 340;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * Pure-JS SHA-256 implementation (works inside JLCEDA Pro's main sandbox
 * where `window`, `crypto.subtle`, and Node `node:crypto` are unavailable).
 */
export function sha256Hex(input: string): string {
  const bytes = utf8ToBytes(input);
  const bitLen = bytes.length * 8;
  const paddedLen = (((bytes.length + 9 + 63) >> 6) << 6);
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

/**
 * Conservative token estimator (~1 token per 4 ASCII chars or per CJK char)
 * used to guarantee summaries stay strictly under 350 tokens.
 */
export function estimateTokens(text: string): number {
  let cjk = 0;
  let asciiLen = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) {
      cjk += 1;
    } else {
      asciiLen += 1;
    }
  }
  return cjk + Math.ceil(asciiLen / 3.8);
}

function clampToTokenBudget(lines: string[], maxTokens = MAX_SUMMARY_TOKENS): string {
  const kept: string[] = [];
  for (const line of lines) {
    const candidate = [...kept, line].join('\n');
    if (estimateTokens(candidate) <= maxTokens) {
      kept.push(line);
    } else {
      const omitted = lines.length - kept.length;
      const tail = `- ... (+${omitted} more lines truncated for token budget)`;
      if (estimateTokens([...kept, tail].join('\n')) <= maxTokens) {
        kept.push(tail);
      }
      break;
    }
  }
  return kept.join('\n');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildCodexResourceMentionHtml(
  contextRef: EdaContextRefV1,
  serverName = 'eda-bridge-runtime',
): string {
  const uri = escapeHtml(contextRef.uri);
  const server = escapeHtml(serverName);
  const title = escapeHtml(contextRef.label);
  const inner = escapeHtml(contextRef.markdown);
  return `<span resource-mention-resource-uri="${uri}" resource-mention-server="${server}" resource-mention-title="${title}">${inner}</span>`;
}

function mapDomainToEdaId(domain: EditorDomain): EdaPlatformId {
  if (domain === 'sch' || domain === 'symbol') return 'jlceda-sch';
  if (domain === 'pcb' || domain === 'footprint') return 'jlceda-pcb';
  if (domain === 'library') return 'jlceda-lib';
  return 'jlceda';
}

function mapDomainToEditor(domain: EditorDomain): string {
  switch (domain) {
    case 'sch':
      return 'schematic';
    case 'symbol':
      return 'symbol';
    case 'pcb':
      return 'pcb';
    case 'footprint':
      return 'footprint';
    case 'library':
      return 'library';
    default:
      return 'project';
  }
}

function buildLabel(extracted: ExtractedContext): string {
  const docName = extracted.target.document_name || extracted.target.board_name || 'Design';
  if (extracted.library) {
    const lib = extracted.library;
    const partSuffix = lib.supplierId ? ` (${lib.supplierId})` : '';
    return `JLCEDA LIB · ${lib.name}${partSuffix}`;
  }
  if (extracted.sch) {
    if (extracted.sch.kind === 'symbol_editor') {
      return `JLCEDA SYM · ${docName} · ${extracted.sch.symbolPins.length} pins`;
    }
    if (extracted.sch.kind === 'sch_overview') {
      return `JLCEDA SCH · ${docName} · Overview`;
    }
    const items =
      extracted.selection.designators.length > 0
        ? extracted.selection.designators.slice(0, 3).join(',')
        : extracted.selection.nets.slice(0, 3).join(',') || extracted.selection.items_summary;
    return `JLCEDA SCH · ${docName} · ${items}`;
  }
  if (extracted.pcb) {
    if (extracted.pcb.kind === 'footprint_editor') {
      return `JLCEDA FP · ${docName} · ${extracted.pcb.pads.length} pads`;
    }
    if (extracted.pcb.kind === 'pcb_overview') {
      return `JLCEDA PCB · ${docName} · Overview`;
    }
    const items =
      extracted.selection.designators.length > 0
        ? extracted.selection.designators.slice(0, 3).join(',')
        : extracted.selection.nets.slice(0, 3).join(',') || extracted.selection.items_summary;
    return `JLCEDA PCB · ${docName} · ${items}`;
  }
  return `JLCEDA · ${docName}`;
}

function formatSchLines(docName: string, sch: SchExtractedData): string[] {
  const lines: string[] = [];

  if (sch.kind === 'symbol_editor') {
    lines.push(`[JLCEDA:SYM | ${docName} | ${sch.symbolPins.length} pins]`);
    const pinStrs = sch.symbolPins.slice(0, 20).map((p) => {
      const kind = p.pinType ? `/${p.pinType}` : '';
      return `${p.pinNumber}:${p.pinName}${kind}`;
    });
    if (pinStrs.length > 0) {
      lines.push(`- Pins: ${pinStrs.join(', ')}`);
    }
    return lines;
  }

  if (sch.kind === 'sch_overview' && sch.overview) {
    const ov = sch.overview;
    lines.push(`[JLCEDA:SCH | ${docName} | Sheet Overview]`);
    lines.push(`- Stats: ${ov.totalComponents} components, ${ov.totalNets} nets`);
    if (ov.icList.length > 0) {
      const ics = ov.icList
        .slice(0, 8)
        .map((c) => `${c.designator}${c.name ? `(${c.name})` : ''}${c.supplierId ? `[${c.supplierId}]` : ''}`);
      lines.push(`- Key ICs: ${ics.join(', ')}`);
    }
    if (ov.powerNets.length > 0) {
      lines.push(`- Power Nets: ${ov.powerNets.slice(0, 10).join(', ')}`);
    }
    if (sch.drcErrors.length > 0) {
      lines.push(`- ERC (${sch.drcErrors.length}): ${sch.drcErrors.slice(0, 3).map((e) => `${e.type}:${e.rule}`).join('; ')}`);
    }
    return lines;
  }

  const headTarget =
    sch.components.length > 0
      ? sch.components.slice(0, 3).map((c) => c.designator).join(',')
      : sch.nets.slice(0, 3).join(',') || 'Selection';
  lines.push(`[JLCEDA:SCH | ${docName} | ${headTarget}]`);

  for (const comp of sch.components.slice(0, 6)) {
    const meta: string[] = [];
    if (comp.name) meta.push(comp.name);
    if (comp.supplierId) meta.push(`LCSC:${comp.supplierId}`);
    if (comp.manufacturerId && comp.manufacturerId !== comp.name) meta.push(`MPN:${comp.manufacturerId}`);
    if (comp.footprint) meta.push(`FP:${comp.footprint}`);
    lines.push(`- ${comp.designator}: ${meta.join(' | ') || comp.componentType || 'Component'}`);

    if (comp.pins.length > 0) {
      const pinList = comp.pins.slice(0, 12).map((p) => {
        const netTag = p.noConnected ? 'NC' : p.net || '?';
        return `${p.pinNumber}:${p.pinName || '-'}=${netTag}`;
      });
      const extra = comp.pins.length > 12 ? ` (+${comp.pins.length - 12})` : '';
      lines.push(`  Pins: ${pinList.join(', ')}${extra}`);
    }
  }

  if (sch.wires.length > 0 && sch.components.length === 0) {
    lines.push(`- Wires (${sch.wires.length}): nets=${sch.nets.slice(0, 10).join(', ') || 'unassigned'}`);
  } else if (sch.nets.length > 0) {
    lines.push(`- Nets (${sch.nets.length}): ${sch.nets.slice(0, 12).join(', ')}`);
  }

  if (sch.neighbors.length > 0) {
    const nb = sch.neighbors
      .slice(0, 8)
      .map((n) => `${n.designator}${n.name ? `(${n.name})` : ''}[${n.sharedNets.slice(0, 3).join(',')}]`);
    lines.push(`- 1-Hop Neighbors: ${nb.join(', ')}`);
  }

  if (sch.drcErrors.length > 0) {
    const errs = sch.drcErrors
      .slice(0, 4)
      .map((e) => `${e.type}:${e.rule}${e.net ? `(${e.net})` : ''}`);
    lines.push(`- ERC/DRC (${sch.drcErrors.length}): ${errs.join('; ')}`);
  }

  return lines;
}

function formatPcbLines(docName: string, pcb: PcbExtractedData): string[] {
  const lines: string[] = [];
  if (pcb.positionFrame === 'data') lines.push('XY: data origin (canvas origin unavailable)');

  if (pcb.kind === 'footprint_editor') {
    lines.push(`[JLCEDA:FP | ${docName} | ${pcb.pads.length} pads]`);
    for (const pad of pcb.pads.slice(0, 12)) {
      const attrs = [
        pad.layer,
        `(${pad.xMm},${pad.yMm})mm`,
        pad.shape,
        pad.hole,
        pad.maskExpansion,
      ].filter(Boolean);
      lines.push(`- Pad ${pad.padNumber}: ${attrs.join(' ')}`);
    }
    return lines;
  }

  if (pcb.kind === 'pcb_overview' && pcb.overview) {
    const ov = pcb.overview;
    lines.push(`[JLCEDA:PCB | ${docName} | Board Overview]`);
    lines.push(
      `- Board: ${ov.copperLayers}L, ${ov.componentCount} components, ${ov.netCount} nets, DRC=${ov.drcState ?? 'unknown'}${ov.drcTotalCount !== undefined ? `(${ov.drcTotalCount})` : ''}`,
    );
    if (pcb.stackup) {
      const stk = [
        pcb.stackup.configName,
        pcb.stackup.totalThicknessMm !== undefined ? `${pcb.stackup.totalThicknessMm}mm` : undefined,
        pcb.stackup.layerOrder.length > 0 ? pcb.stackup.layerOrder.join('/') : undefined,
      ].filter(Boolean);
      if (stk.length > 0) lines.push(`- Stackup: ${stk.join(' | ')}`);
    }
    if (pcb.drcViolations.length > 0) {
      lines.push(
        `- DRC (${pcb.drcViolations.length}): ${pcb.drcViolations
          .slice(0, 3)
          .map((v) => `${v.ruleName}:${v.explanation || v.errorType}`)
          .join('; ')}`,
      );
    }
    return lines;
  }

  const headTarget =
    pcb.components.length > 0
      ? pcb.components.slice(0, 3).map((c) => c.designator).join(',')
      : pcb.nets.slice(0, 3).join(',') || 'Selection';
  lines.push(`[JLCEDA:PCB | ${docName} | ${headTarget}]`);

  for (const comp of pcb.components.slice(0, 5)) {
    const parts = [
      comp.name,
      comp.footprint ? `FP:${comp.footprint}` : undefined,
      `${comp.layer}@(${comp.xMm},${comp.yMm})mm`,
      comp.supplierId ? `LCSC:${comp.supplierId}` : undefined,
      comp.bbox3dMm ? `3D:${comp.bbox3dMm.dx}x${comp.bbox3dMm.dy}x${comp.bbox3dMm.dz}mm` : undefined,
    ].filter(Boolean);
    lines.push(`- ${comp.designator}: ${parts.join(' | ')}`);
  }

  for (const tr of pcb.tracks.slice(0, 5)) {
    const lenParts: string[] = [];
    if (tr.entireTrackLengthMm !== undefined) {
      lenParts.push(`track=${tr.entireTrackLengthMm}mm/${tr.entireTrackVias ?? 0}vias`);
    } else {
      lenParts.push(`seg=${tr.segmentLengthMm}mm`);
    }
    if (tr.netTotalLengthMm !== undefined) {
      lenParts.push(`netLen=${tr.netTotalLengthMm}mm`);
    }
    lines.push(
      `- Track ${tr.net || '(no-net)'}: ${tr.layer} W=${tr.widthMm}mm ${lenParts.join(' ')}`,
    );
  }

  if (pcb.diffPairs.length > 0) {
    for (const dp of pcb.diffPairs.slice(0, 4)) {
      const pLen = dp.positiveLengthMm !== undefined ? `${dp.positiveLengthMm}mm` : '?';
      const nLen = dp.negativeLengthMm !== undefined ? `${dp.negativeLengthMm}mm` : '?';
      const delta = dp.deltaLengthMm !== undefined ? ` ΔL=${dp.deltaLengthMm}mm` : '';
      lines.push(`- DiffPair ${dp.name}: ${dp.positiveNet}(${pLen}) / ${dp.negativeNet}(${nLen})${delta}`);
    }
  }

  if (pcb.equalLengthGroups.length > 0) {
    for (const grp of pcb.equalLengthGroups.slice(0, 3)) {
      const delta = grp.deltaLengthMm !== undefined ? ` ΔL=${grp.deltaLengthMm}mm` : '';
      const members = grp.nets
        .slice(0, 5)
        .map((m) => `${m.net}${m.lengthMm !== undefined ? `:${m.lengthMm}mm` : ''}`)
        .join(', ');
      lines.push(`- EqLen ${grp.name}${delta}: ${members}`);
    }
  }

  if (pcb.pads.length > 0) {
    const padStr = pcb.pads
      .slice(0, 6)
      .map((p) => {
        const padTag = p.parentDesignator ? `${p.parentDesignator}.${p.padNumber}` : p.padNumber;
        return `${padTag}(${p.net || '-'},${p.layer}${p.shape ? `,${p.shape}` : ''})`;
      })
      .join(', ');
    lines.push(`- Pads (${pcb.pads.length}): ${padStr}`);
  }

  if (pcb.vias.length > 0) {
    const viaStr = pcb.vias
      .slice(0, 5)
      .map((v) => `${v.net || '-'}(${v.diameterMm}/${v.holeDiameterMm}mm@(${v.xMm},${v.yMm}))`)
      .join(', ');
    lines.push(`- Vias (${pcb.vias.length}): ${viaStr}`);
  }

  if (pcb.poursAndRegions.length > 0) {
    const pr = pcb.poursAndRegions
      .slice(0, 4)
      .map((r) => `${r.kind}:${r.name || r.net || r.primitiveId}@${r.layer}`)
      .join(', ');
    lines.push(`- Copper/Region: ${pr}`);
  }

  if (pcb.stackup) {
    const stk = [
      `${pcb.stackup.copperLayers}L`,
      pcb.stackup.configName,
      pcb.stackup.totalThicknessMm !== undefined ? `${pcb.stackup.totalThicknessMm}mm` : undefined,
      pcb.stackup.layerOrder.length > 0 ? `[${pcb.stackup.layerOrder.join('/')}]` : undefined,
    ].filter(Boolean);
    lines.push(`- Stackup: ${stk.join(' ')}`);
  }

  if (pcb.drcViolations.length > 0) {
    const drcStr = pcb.drcViolations
      .slice(0, 4)
      .map((v) => `${v.ruleName}:${v.explanation || v.errorType}`)
      .join('; ');
    lines.push(`- Nearby DRC (${pcb.drcViolations.length}): ${drcStr}`);
  }

  return lines;
}

function formatLibraryLines(lib: LibraryExtractedData): string[] {
  const headerTag = lib.supplierId ? `${lib.name} (${lib.supplierId})` : lib.name;
  const lines: string[] = [`[JLCEDA:LIB | ${lib.libraryType.toUpperCase()} | ${headerTag}]`];

  const ids = [
    lib.manufacturer ? `Mfr:${lib.manufacturer}` : undefined,
    lib.manufacturerId ? `MPN:${lib.manufacturerId}` : undefined,
    lib.supplierId ? `LCSC:${lib.supplierId}` : undefined,
    lib.jlcCategory,
  ].filter(Boolean);
  if (ids.length > 0) {
    lines.push(`- Part: ${ids.join(' | ')}`);
  }

  const assoc = [
    lib.footprintName ? `Footprint:${lib.footprintName}` : undefined,
    lib.symbolName ? `Symbol:${lib.symbolName}` : undefined,
  ].filter(Boolean);
  if (assoc.length > 0) {
    lines.push(`- Package/Symbol: ${assoc.join(' | ')}`);
  }

  if (lib.description) {
    lines.push(`- Desc: ${lib.description.slice(0, 140)}`);
  }

  const propEntries = Object.entries(lib.properties)
    .slice(0, 8)
    .map(([k, v]) => `${k}=${v}`);
  if (propEntries.length > 0) {
    lines.push(`- Specs: ${propEntries.join(', ')}`);
  }

  return lines;
}

function buildSelectionItems(extracted: ExtractedContext): ContextSelectionItem[] {
  const items: ContextSelectionItem[] = [];

  if (extracted.library) {
    const lib = extracted.library;
    items.push({
      kind: `library_${lib.libraryType}`,
      id: lib.uuid,
      name: lib.name,
      supplier_id: lib.supplierId ?? null,
      manufacturer_id: lib.manufacturerId ?? null,
      footprint: lib.footprintName ?? null,
    });
    return items;
  }

  if (extracted.sch) {
    for (const c of extracted.sch.components) {
      items.push({
        kind: 'component',
        id: c.primitiveId,
        name: c.designator,
        part_name: c.name ?? null,
        supplier_id: c.supplierId ?? null,
        footprint: c.footprint ?? null,
      });
    }
    for (const w of extracted.sch.wires) {
      items.push({
        kind: 'wire',
        id: w.primitiveId,
        name: w.net || w.primitiveId,
        net: w.net || null,
      });
    }
    for (const p of extracted.sch.symbolPins) {
      items.push({
        kind: 'symbol_pin',
        id: p.pinNumber || p.pinName,
        name: `${p.pinNumber}:${p.pinName}`,
        pin_type: p.pinType ?? null,
      });
    }
    return items;
  }

  if (extracted.pcb) {
    for (const c of extracted.pcb.components) {
      items.push({
        kind: 'component',
        id: c.primitiveId,
        name: c.designator,
        footprint: c.footprint ?? null,
        layer: c.layer,
      });
    }
    for (const t of extracted.pcb.tracks) {
      items.push({
        kind: 'track',
        id: t.primitiveId,
        name: t.net || t.primitiveId,
        layer: t.layer,
        width_mm: t.widthMm,
        entire_length_mm: t.entireTrackLengthMm ?? null,
      });
    }
    for (const p of extracted.pcb.pads) {
      items.push({
        kind: 'pad',
        id: p.primitiveId || p.padNumber,
        name: p.padNumber,
        net: p.net ?? null,
        layer: p.layer,
      });
    }
    for (const v of extracted.pcb.vias) {
      items.push({
        kind: 'via',
        id: v.primitiveId,
        name: v.net || v.primitiveId,
        diameter_mm: v.diameterMm,
      });
    }
    for (const r of extracted.pcb.poursAndRegions) {
      items.push({
        kind: r.kind,
        id: r.primitiveId,
        name: r.name || r.net || r.primitiveId,
        layer: r.layer,
      });
    }
  }

  return items;
}

export function formatContextBundle(
  extracted: ExtractedContext,
  capturedAt = new Date().toISOString(),
): FormattedContextBundle {
  const docName = extracted.target.document_name || extracted.target.board_name || 'Design';

  let rawLines: string[];
  if (extracted.library) {
    rawLines = formatLibraryLines(extracted.library);
  } else if (extracted.sch) {
    rawLines = formatSchLines(docName, extracted.sch);
  } else if (extracted.pcb) {
    rawLines = formatPcbLines(docName, extracted.pcb);
  } else {
    rawLines = [
      `[JLCEDA:PROJECT | ${extracted.target.project_name || docName}]`,
      `- Summary: ${extracted.selection.items_summary}`,
    ];
  }

  if (extracted.imagePngBase64) {
    rawLines.push(`- Viewport Snapshot: attached PNG (${Math.round((extracted.imagePngBase64.length * 3) / 4 / 1024)} KB)`);
  }

  const summary = clampToTokenBudget(rawLines, MAX_SUMMARY_TOKENS);
  const label = buildLabel(extracted);

  const canonicalSeed = JSON.stringify({
    eda: mapDomainToEdaId(extracted.target.editor_domain),
    doc: extracted.target.document_uuid || extracted.target.document_name || '',
    project: extracted.target.project_uuid || extracted.target.project_name || '',
    scope: extracted.scope,
    ids: [...extracted.selection.primitive_ids].sort(),
    designators: [...extracted.selection.designators].sort(),
    positionFrame: extracted.pcb?.positionFrame,
    nets: [...extracted.selection.nets].sort(),
    summary,
  });

  const fingerprint = sha256Hex(canonicalSeed);
  const id = fingerprint.slice(0, 6);
  const uri = `eda://c/${id}`;
  const markdown = `[${label}](${uri})`;

  const bbox = extracted.selection.bbox;
  const bboxUu: [number, number, number, number] | null = bbox
    ? [bbox.min_x, bbox.min_y, bbox.max_x, bbox.max_y]
    : null;

  const edaVersion =
    extracted.target.eda_version && extracted.target.eda_version !== 'unknown'
      ? extracted.target.eda_version
      : null;

  const details: Record<string, unknown> = {
    fingerprint,
    editor_domain: extracted.target.editor_domain,
    items_summary: extracted.selection.items_summary,
    designators: extracted.selection.designators,
    nets: extracted.selection.nets,
    warnings: extracted.warnings,
  };
  if (extracted.sch) details.sch = extracted.sch;
  if (extracted.pcb) details.pcb = extracted.pcb;
  if (extracted.library) details.library = extracted.library;
  if (extracted.imagePngBase64) details.image_png_base64 = extracted.imagePngBase64;

  const contextRef: EdaContextRefV1 = {
    schema: 'eda.context-ref/v1',
    id,
    uri,
    label,
    markdown,
    eda: mapDomainToEdaId(extracted.target.editor_domain),
    eda_version: edaVersion,
    hostname: 'localhost',
    captured_at: capturedAt,
    scope: extracted.scope,
    workspace_or_project: extracted.target.project_name || extracted.target.project_uuid || '',
    design_or_cellview: extracted.target.document_name || extracted.target.board_name || '',
    editor: mapDomainToEditor(extracted.target.editor_domain),
    session: {
      document_uuid: extracted.target.document_uuid ?? null,
      tab_id: extracted.target.tab_id ?? null,
      document_type: extracted.target.document_type,
      board_name: extracted.target.board_name ?? null,
      is_client: Boolean(extracted.target.is_client),
    },
    selection: buildSelectionItems(extracted),
    branch_items: [],
    bbox_uu: bboxUu,
    revision: {
      document_uuid: extracted.target.document_uuid ?? null,
      selection_ids: extracted.selection.primitive_ids,
      eda_version: edaVersion,
      fingerprint,
    },
    summary,
    details,
  };

  return {
    contextRef,
    fingerprint,
    standaloneText: summary,
    codexMentionHtml: buildCodexResourceMentionHtml(contextRef),
    estimatedTokens: estimateTokens(summary),
  };
}
