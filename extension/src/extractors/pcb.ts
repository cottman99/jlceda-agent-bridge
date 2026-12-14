import { getEdaVersion, milToMm, roundNum, safeAsync, safeCall } from '../env';
import type {
  CaptureOptions,
  ContextBBox,
  EdaHost,
  ExtractedContext,
  PcbBoardOverview,
  PcbComponentSummary,
  PcbDiffPairSummary,
  PcbDrcSummary,
  PcbEqualLengthGroupSummary,
  PcbExtractedData,
  PcbPadSummary,
  PcbPourOrRegionSummary,
  PcbStackupSummary,
  PcbTrackSummary,
  PcbViaSummary,
} from '../types';

const LAYER_LABELS: Record<number, string> = {
  1: 'Top',
  2: 'Bot',
  3: 'TopSilk',
  4: 'BotSilk',
  5: 'TopMask',
  6: 'BotMask',
  7: 'TopPaste',
  8: 'BotPaste',
  9: 'TopAssy',
  10: 'BotAssy',
  11: 'Outline',
  12: 'Multi',
  13: 'Doc',
  14: 'Mech',
  15: 'In1',
  16: 'In2',
  17: 'In3',
  18: 'In4',
  19: 'In5',
  20: 'In6',
};

function layerLabel(layerId: unknown, layerMap: Map<number, string>): string {
  const num = Number(layerId);
  if (!Number.isNaN(num)) {
    const mapped = layerMap.get(num);
    if (mapped) return mapped;
    if (LAYER_LABELS[num]) return LAYER_LABELS[num];
    return `L${num}`;
  }
  return String(layerId ?? 'Unknown');
}

function getPrimitiveType(prim: any): string {
  return safeCall(() => String(prim?.getState_PrimitiveType?.() ?? prim?.primitiveType ?? ''), '');
}

function getPrimitiveId(prim: any): string {
  return safeCall(() => String(prim?.getState_PrimitiveId?.() ?? prim?.primitiveId ?? ''), '');
}

function updateBBox(bbox: ContextBBox | undefined, xMil: number | undefined, yMil: number | undefined): ContextBBox | undefined {
  if (typeof xMil !== 'number' || typeof yMil !== 'number' || Number.isNaN(xMil) || Number.isNaN(yMil)) {
    return bbox;
  }
  if (!bbox) {
    return { min_x: xMil, min_y: yMil, max_x: xMil, max_y: yMil, unit: 'mil' };
  }
  return {
    min_x: Math.min(bbox.min_x, xMil),
    min_y: Math.min(bbox.min_y, yMil),
    max_x: Math.max(bbox.max_x, xMil),
    max_y: Math.max(bbox.max_y, yMil),
    unit: 'mil',
  };
}

function computeArcLengthMil(arc: any): number {
  const sx = safeCall(() => Number(arc?.getState_StartX?.() ?? 0), 0);
  const sy = safeCall(() => Number(arc?.getState_StartY?.() ?? 0), 0);
  const ex = safeCall(() => Number(arc?.getState_EndX?.() ?? 0), 0);
  const ey = safeCall(() => Number(arc?.getState_EndY?.() ?? 0), 0);
  const angleDeg = safeCall(() => Math.abs(Number(arc?.getState_ArcAngle?.() ?? 0)), 0);
  const chord = Math.hypot(ex - sx, ey - sy);
  if (chord <= 1e-6) return 0;
  if (angleDeg <= 0.1 || angleDeg >= 359.9) {
    return chord;
  }
  const rad = (angleDeg * Math.PI) / 180;
  const sinHalf = Math.sin(rad / 2);
  if (Math.abs(sinHalf) <= 1e-6) return chord;
  const radius = chord / (2 * sinHalf);
  return radius * rad;
}

function computeLineLengthMil(line: any): number {
  const sx = safeCall(() => Number(line?.getState_StartX?.() ?? 0), 0);
  const sy = safeCall(() => Number(line?.getState_StartY?.() ?? 0), 0);
  const ex = safeCall(() => Number(line?.getState_EndX?.() ?? 0), 0);
  const ey = safeCall(() => Number(line?.getState_EndY?.() ?? 0), 0);
  return Math.hypot(ex - sx, ey - sy);
}

function formatPadShape(padShape: unknown): string | undefined {
  if (!padShape) return undefined;
  if (Array.isArray(padShape) && padShape.length > 0) {
    const kind = String(padShape[0]);
    const dims = padShape
      .slice(1)
      .filter((v): v is number => typeof v === 'number')
      .map((v) => `${roundNum(milToMm(v), 2)}`);
    return dims.length > 0 ? `${kind}(${dims.join('x')}mm)` : kind;
  }
  if (typeof padShape === 'object') {
    const obj = padShape as Record<string, unknown>;
    const kind = String(obj.type ?? obj.shape ?? 'PAD');
    const w = typeof obj.width === 'number' ? roundNum(milToMm(obj.width), 2) : undefined;
    const h = typeof obj.height === 'number' ? roundNum(milToMm(obj.height), 2) : undefined;
    if (w !== undefined && h !== undefined) return `${kind}(${w}x${h}mm)`;
    return kind;
  }
  return String(padShape);
}

function formatPadHole(hole: unknown): string | undefined {
  if (!hole) return undefined;
  if (Array.isArray(hole) && hole.length > 0) {
    const kind = String(hole[0]);
    const dims = hole
      .slice(1)
      .filter((v): v is number => typeof v === 'number')
      .map((v) => `${roundNum(milToMm(v), 2)}`);
    return dims.length > 0 ? `${kind}(${dims.join('x')}mm)` : kind;
  }
  if (typeof hole === 'object') {
    const obj = hole as Record<string, unknown>;
    const kind = String(obj.type ?? 'HOLE');
    const d = typeof obj.diameter === 'number' ? roundNum(milToMm(obj.diameter), 2) : undefined;
    return d !== undefined ? `${kind}(Ø${d}mm)` : kind;
  }
  return String(hole);
}

function formatMaskExpansion(mask: any): string | undefined {
  if (!mask || typeof mask !== 'object') return undefined;
  const parts: string[] = [];
  if (typeof mask.solderMaskExpansion === 'number') {
    parts.push(`SM:${roundNum(milToMm(mask.solderMaskExpansion), 3)}mm`);
  }
  if (typeof mask.pasteMaskExpansion === 'number') {
    parts.push(`PM:${roundNum(milToMm(mask.pasteMaskExpansion), 3)}mm`);
  }
  return parts.length > 0 ? parts.join('/') : undefined;
}

function matchesIdentifierToken(text: string, token: string): boolean {
  const clean = token.trim();
  if (!clean || !text) return false;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`);
  return pattern.test(text);
}

function pcbCoordinates(origin?: { offsetX: number; offsetY: number }) {
  const valid = origin && Number.isFinite(origin.offsetX) && Number.isFinite(origin.offsetY);
  const offsetX = valid ? origin.offsetX : 0;
  const offsetY = valid ? origin.offsetY : 0;
  return {
    frame: valid ? 'canvas' as const : 'data' as const,
    x: (mil: number) => roundNum(milToMm(mil - offsetX), 3),
    y: (mil: number) => roundNum(milToMm(mil - offsetY), 3),
  };
}

function extractPad(pad: any, layerMap: Map<number, string>, coords: ReturnType<typeof pcbCoordinates>): { summary: PcbPadSummary; xMil: number; yMil: number } {
  const xMil = safeCall(() => Number(pad?.getState_X?.() ?? 0), 0);
  const yMil = safeCall(() => Number(pad?.getState_Y?.() ?? 0), 0);
  const parentComponentId = safeCall(() => {
    const pid = pad?.getState_ParentComponentPrimitiveId?.();
    return typeof pid === 'string' && pid.trim() ? pid.trim() : undefined;
  }, undefined);
  return {
    xMil,
    yMil,
    summary: {
      primitiveId: getPrimitiveId(pad),
      padNumber: safeCall(() => String(pad?.getState_PadNumber?.() ?? ''), ''),
      parentComponentId,
      net: safeCall(() => {
        const n = pad?.getState_Net?.();
        return typeof n === 'string' && n.trim() ? n.trim() : undefined;
      }, undefined),
      layer: layerLabel(safeCall(() => pad?.getState_Layer?.(), 1), layerMap),
      xMm: coords.x(xMil),
      yMm: coords.y(yMil),
      shape: formatPadShape(safeCall(() => pad?.getState_Pad?.(), undefined)),
      hole: formatPadHole(safeCall(() => pad?.getState_Hole?.(), undefined)),
      maskExpansion: formatMaskExpansion(
        safeCall(() => pad?.getState_SolderMaskAndPasteMaskExpansion?.(), undefined),
      ),
    },
  };
}

async function extractStackup(host: EdaHost): Promise<{
  stackup?: PcbStackupSummary;
  layerMap: Map<number, string>;
}> {
  const layerMap = new Map<number, string>();
  const allLayers = await safeAsync(
    () => host.pcb_Layer?.getAllLayers?.() ?? Promise.resolve([]),
    [] as any[],
  );
  for (const item of allLayers) {
    if (item && typeof item.id === 'number' && item.name) {
      layerMap.set(item.id, String(item.name));
    }
  }

  const configName = await safeAsync(
    () => host.pcb_Layer?.getCurrentPhysicalStackingConfigurationName?.() ?? Promise.resolve(undefined),
    undefined,
  );
  const rawStackup = await safeAsync(
    () => host.pcb_Layer?.getStackup?.() ?? Promise.resolve(undefined),
    undefined,
  );

  if (rawStackup && Array.isArray(rawStackup.layers)) {
    const copperLayers = rawStackup.layers
      .filter((l: any) => l?.kind === 'copper')
      .sort((a: any, b: any) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
    const unit = String(rawStackup.unit ?? 'mm').toLowerCase();
    const rawTotal = typeof rawStackup.totalThickness === 'number' ? rawStackup.totalThickness : undefined;
    const totalThicknessMm =
      rawTotal === undefined
        ? undefined
        : unit === 'mil'
          ? roundNum(milToMm(rawTotal), 3)
          : roundNum(rawTotal, 3);

    return {
      layerMap,
      stackup: {
        configName: configName || undefined,
        copperLayers: copperLayers.length || (await safeAsync(() => host.pcb_Layer?.getTheNumberOfCopperLayers?.() ?? Promise.resolve(2), 2)),
        totalThicknessMm,
        layerOrder: copperLayers.map((l: any) => String(l.layerName || layerLabel(l.layerId, layerMap))),
      },
    };
  }

  const numCopper = await safeAsync(
    () => host.pcb_Layer?.getTheNumberOfCopperLayers?.() ?? Promise.resolve(0),
    0,
  );
  if (numCopper > 0 || configName) {
    return {
      layerMap,
      stackup: {
        configName: configName || undefined,
        copperLayers: numCopper || 2,
        layerOrder: [],
      },
    };
  }
  return { layerMap };
}

function normalizeDiffPairs(raw: unknown): Array<{ name: string; positiveNet: string; negativeNet: string }> {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .filter((item) => item && item.positiveNet && item.negativeNet)
      .map((item) => ({
        name: String(item.name ?? `${item.positiveNet}/${item.negativeNet}`),
        positiveNet: String(item.positiveNet),
        negativeNet: String(item.negativeNet),
      }));
  }
  if (typeof raw === 'object') {
    const out: Array<{ name: string; positiveNet: string; negativeNet: string }> = [];
    for (const [key, value] of Object.entries(raw as Record<string, any>)) {
      if (value && typeof value === 'object') {
        const pos = value.positiveNet ?? value.pos ?? value.P;
        const neg = value.negativeNet ?? value.neg ?? value.N;
        if (pos && neg) {
          out.push({
            name: String(value.name ?? key),
            positiveNet: String(pos),
            negativeNet: String(neg),
          });
        }
      }
    }
    return out;
  }
  return [];
}

async function getNetLengthMm(host: EdaHost, net: string, cache: Map<string, number | undefined>): Promise<number | undefined> {
  if (cache.has(net)) {
    return cache.get(net);
  }
  const lenMil = await safeAsync(
    () => host.pcb_Net?.getNetLength?.(net) ?? Promise.resolve(undefined),
    undefined,
  );
  const lenMm = typeof lenMil === 'number' && !Number.isNaN(lenMil) ? roundNum(milToMm(lenMil), 2) : undefined;
  cache.set(net, lenMm);
  return lenMm;
}

export async function extractPcbContext(
  host: EdaHost,
  docInfo: {
    uuid?: string;
    name?: string;
    documentType: string;
    projectUuid?: string;
    projectName?: string;
    boardName?: string;
    tabId?: string;
    isFootprintEditor: boolean;
  },
  options: CaptureOptions = {},
): Promise<ExtractedContext> {
  const warnings: string[] = [];
  const edaVersion = getEdaVersion(host);
  const { stackup, layerMap } = await extractStackup(host);
  // Match the properties pane. Keep bbox and DRC proximity in native data mils.
  const coords = pcbCoordinates(await safeAsync(
    () => host.pcb_Document!.getCanvasOrigin(), undefined,
  ));

  const target = {
    project_uuid: docInfo.projectUuid,
    project_name: docInfo.projectName,
    document_uuid: docInfo.uuid,
    document_name: docInfo.name || (docInfo.isFootprintEditor ? 'Footprint' : 'PCB'),
    document_type: docInfo.documentType,
    editor_domain: docInfo.isFootprintEditor ? ('footprint' as const) : ('pcb' as const),
    board_name: docInfo.boardName,
    tab_id: docInfo.tabId,
    eda_version: edaVersion,
    is_client: safeCall(() => Boolean(host.sys_Environment?.isClient?.()), false),
  };

  // ---------- Footprint Editor Mode ----------
  if (docInfo.isFootprintEditor) {
    const selected = await safeAsync(
      () => host.pcb_SelectControl?.getAllSelectedPrimitives?.() ?? Promise.resolve([]),
      [] as any[],
    );
    const selectedPads = selected.filter((p) => {
      const t = getPrimitiveType(p);
      return t === 'Pad' || t === 'ComponentPad';
    });
    const rawPads =
      selectedPads.length > 0
        ? selectedPads
        : await safeAsync(
            () => host.pcb_PrimitivePad?.getAll?.() ?? Promise.resolve([]),
            [] as any[],
          );

    let bbox: ContextBBox | undefined;
    const pads: PcbPadSummary[] = rawPads.map((p) => {
      const parsed = extractPad(p, layerMap, coords);
      bbox = updateBBox(bbox, parsed.xMil, parsed.yMil);
      return parsed.summary;
    });

    const pcbData: PcbExtractedData = {
      kind: 'footprint_editor',
      positionFrame: coords.frame,
      bboxFrame: 'data',
      components: [],
      pads,
      tracks: [],
      vias: [],
      poursAndRegions: [],
      nets: [],
      diffPairs: [],
      equalLengthGroups: [],
      drcViolations: [],
      bbox,
    };

    return {
      scope: selectedPads.length > 0 ? 'selection' : 'design',
      target,
      selection: {
        kind: 'footprint_pads',
        count: pads.length,
        primitive_ids: pads.map((p) => p.primitiveId).filter(Boolean),
        designators: [],
        nets: [],
        bbox,
        items_summary: `${pads.length} footprint pads`,
      },
      pcb: pcbData,
      warnings,
    };
  }

  // ---------- PCB Editor Mode ----------
  const selectedPrimitives = await safeAsync(
    () => host.pcb_SelectControl?.getAllSelectedPrimitives?.() ?? Promise.resolve([]),
    [] as any[],
  );

  // ---------- Empty Selection -> Board Overview ----------
  if (selectedPrimitives.length === 0) {
    const [allCompIds, allNetNames, drcRes] = await Promise.all([
      safeAsync(() => host.pcb_PrimitiveComponent?.getAllPrimitiveId?.() ?? Promise.resolve([]), [] as string[]),
      safeAsync(() => host.pcb_Net?.getAllNetsName?.() ?? Promise.resolve([]), [] as string[]),
      safeAsync(() => host.pcb_Drc?.getDrcResult?.() ?? Promise.resolve(undefined), undefined),
    ]);

    const overview: PcbBoardOverview = {
      copperLayers: stackup?.copperLayers ?? 2,
      componentCount: allCompIds.length,
      netCount: allNetNames.length,
      drcState: drcRes?.state,
      drcTotalCount: drcRes?.totalCount,
    };

    const drcViolations: PcbDrcSummary[] =
      options.includeDrc && Array.isArray(drcRes?.violations)
        ? drcRes.violations.slice(0, 8).map((v: any) => ({
            ruleName: String(v.ruleName ?? ''),
            errorType: String(v.errorType ?? ''),
            explanation: v.explanation ? String(v.explanation) : undefined,
            xMm: typeof v.position?.x === 'number' ? coords.x(v.position.x) : undefined,
            yMm: typeof v.position?.y === 'number' ? coords.y(v.position.y) : undefined,
            obj1: v.obj1,
            obj2: v.obj2,
          }))
        : [];

    const pcbData: PcbExtractedData = {
      kind: 'pcb_overview',
      positionFrame: coords.frame,
      components: [],
      pads: [],
      tracks: [],
      vias: [],
      poursAndRegions: [],
      nets: allNetNames.slice(0, 20),
      diffPairs: [],
      equalLengthGroups: [],
      stackup,
      drcState: drcRes?.state,
      drcViolations,
      overview,
    };

    return {
      scope: 'design',
      target,
      selection: {
        kind: 'board_overview',
        count: 0,
        primitive_ids: [],
        designators: [],
        nets: allNetNames.slice(0, 10),
        items_summary: `${overview.copperLayers}L, ${overview.componentCount} comp, ${overview.netCount} nets`,
      },
      pcb: pcbData,
      warnings,
    };
  }

  // ---------- Selected Primitives Extraction ----------
  const selectedIds = new Set<string>();
  const selectedDesignators = new Set<string>();
  const selectedNetSet = new Set<string>();
  const components: PcbComponentSummary[] = [];
  const componentIds: string[] = [];
  const pads: PcbPadSummary[] = [];
  const tracks: PcbTrackSummary[] = [];
  const vias: PcbViaSummary[] = [];
  const poursAndRegions: PcbPourOrRegionSummary[] = [];
  const netLengthCache = new Map<string, number | undefined>();
  let bbox: ContextBBox | undefined;

  for (const prim of selectedPrimitives) {
    const id = getPrimitiveId(prim);
    if (id) selectedIds.add(id);
    const pType = getPrimitiveType(prim);

    if (pType === 'Component') {
      const designator = safeCall(() => String(prim?.getState_Designator?.() ?? ''), '') || id;
      const xMil = safeCall(() => Number(prim?.getState_X?.() ?? 0), 0);
      const yMil = safeCall(() => Number(prim?.getState_Y?.() ?? 0), 0);
      bbox = updateBBox(bbox, xMil, yMil);

      const rawPads = safeCall(() => prim?.getState_Pads?.(), undefined);
      const padNets = new Set<string>();
      let padCount = 0;
      if (Array.isArray(rawPads) && rawPads.length > 0) {
        padCount = rawPads.length;
        for (const p of rawPads) {
          if (p?.net) {
            padNets.add(String(p.net));
            selectedNetSet.add(String(p.net));
          }
        }
      } else if (id && host.pcb_PrimitiveComponent?.getAllPinsByPrimitiveId) {
        const compPads = await safeAsync(
          () => host.pcb_PrimitiveComponent!.getAllPinsByPrimitiveId(id),
          undefined,
        );
        if (Array.isArray(compPads)) {
          padCount = compPads.length;
          for (const cp of compPads) {
            const n = safeCall(() => cp?.getState_Net?.(), undefined);
            if (n) {
              padNets.add(String(n));
              selectedNetSet.add(String(n));
            }
          }
        }
      }

      if (designator) selectedDesignators.add(designator);
      if (id) componentIds.push(id);

      components.push({
        primitiveId: id,
        designator,
        name: safeCall(() => prim?.getState_Name?.(), undefined),
        footprint: safeCall(() => prim?.getState_Footprint?.()?.name, undefined),
        layer: layerLabel(safeCall(() => prim?.getState_Layer?.(), 1), layerMap),
        xMm: coords.x(xMil),
        yMm: coords.y(yMil),
        rotation: safeCall(() => Number(prim?.getState_Rotation?.() ?? 0), 0),
        manufacturerId: safeCall(() => prim?.getState_ManufacturerId?.(), undefined),
        supplierId: safeCall(() => prim?.getState_SupplierId?.(), undefined),
        padCount,
        nets: Array.from(padNets),
      });
    } else if (pType === 'Pad' || pType === 'ComponentPad') {
      const parsed = extractPad(prim, layerMap, coords);
      bbox = updateBBox(bbox, parsed.xMil, parsed.yMil);
      if (parsed.summary.net) selectedNetSet.add(parsed.summary.net);
      if (parsed.summary.parentComponentId && host.pcb_PrimitiveComponent?.get) {
        const parentComp = await safeAsync(
          () => host.pcb_PrimitiveComponent!.get(parsed.summary.parentComponentId!),
          undefined,
        );
        const parentDes = safeCall(() => String(parentComp?.getState_Designator?.() ?? '').trim(), '');
        if (parentDes) {
          parsed.summary.parentDesignator = parentDes;
          selectedDesignators.add(parentDes);
        }
      }
      pads.push(parsed.summary);
    } else if (pType === 'Line' || pType === 'Arc') {
      const net = safeCall(() => String(prim?.getState_Net?.() ?? '').trim(), '');
      if (net) selectedNetSet.add(net);
      const sx = safeCall(() => Number(prim?.getState_StartX?.() ?? 0), 0);
      const sy = safeCall(() => Number(prim?.getState_StartY?.() ?? 0), 0);
      const ex = safeCall(() => Number(prim?.getState_EndX?.() ?? 0), 0);
      const ey = safeCall(() => Number(prim?.getState_EndY?.() ?? 0), 0);
      bbox = updateBBox(bbox, sx, sy);
      bbox = updateBBox(bbox, ex, ey);

      const widthMil = safeCall(() => Number(prim?.getState_LineWidth?.() ?? 0), 0);
      const segLenMil = pType === 'Arc' ? computeArcLengthMil(prim) : computeLineLengthMil(prim);

      let entireTrackLengthMm: number | undefined;
      let entireTrackVias: number | undefined;
      if (typeof prim?.getEntireTrack === 'function') {
        const entire = await safeAsync<any[] | undefined>(() => prim.getEntireTrack(true), undefined);
        if (Array.isArray(entire) && entire.length > 0) {
          let totalMil = 0;
          let viaCount = 0;
          for (const elem of entire) {
            const et = getPrimitiveType(elem);
            if (et === 'Via') {
              viaCount += 1;
            } else if (et === 'Arc') {
              totalMil += computeArcLengthMil(elem);
            } else {
              totalMil += computeLineLengthMil(elem);
            }
          }
          entireTrackLengthMm = roundNum(milToMm(totalMil), 2);
          entireTrackVias = viaCount;
        }
      }

      const netTotalLengthMm = net ? await getNetLengthMm(host, net, netLengthCache) : undefined;
      tracks.push({
        primitiveId: id,
        net,
        layer: layerLabel(safeCall(() => prim?.getState_Layer?.(), 1), layerMap),
        widthMm: roundNum(milToMm(widthMil), 3),
        segmentLengthMm: roundNum(milToMm(segLenMil), 2),
        entireTrackLengthMm,
        entireTrackVias,
        netTotalLengthMm,
      });
    } else if (pType === 'Via') {
      const net = safeCall(() => String(prim?.getState_Net?.() ?? '').trim(), '');
      if (net) selectedNetSet.add(net);
      const xMil = safeCall(() => Number(prim?.getState_X?.() ?? 0), 0);
      const yMil = safeCall(() => Number(prim?.getState_Y?.() ?? 0), 0);
      bbox = updateBBox(bbox, xMil, yMil);
      vias.push({
        primitiveId: id,
        net,
        xMm: coords.x(xMil),
        yMm: coords.y(yMil),
        diameterMm: roundNum(milToMm(safeCall(() => Number(prim?.getState_Diameter?.() ?? 0), 0)), 3),
        holeDiameterMm: roundNum(
          milToMm(safeCall(() => Number(prim?.getState_HoleDiameter?.() ?? 0), 0)),
          3,
        ),
        viaType: safeCall(() => {
          const vt = prim?.getState_ViaType?.();
          return vt ? String(vt) : undefined;
        }, undefined),
      });
    } else if (pType === 'Pour' || pType === 'Poured') {
      const net = safeCall(() => String(prim?.getState_Net?.() ?? '').trim(), '');
      if (net) selectedNetSet.add(net);
      poursAndRegions.push({
        primitiveId: id,
        kind: 'pour',
        name: safeCall(() => prim?.getState_PourName?.(), undefined),
        net: net || undefined,
        layer: layerLabel(safeCall(() => prim?.getState_Layer?.(), 1), layerMap),
      });
    } else if (pType === 'Region') {
      const ruleTypes = safeCall(() => prim?.getState_RuleType?.(), undefined);
      poursAndRegions.push({
        primitiveId: id,
        kind: 'region',
        name: safeCall(() => prim?.getState_RegionName?.(), undefined),
        layer: layerLabel(safeCall(() => prim?.getState_Layer?.(), 1), layerMap),
        ruleTypes: Array.isArray(ruleTypes) ? ruleTypes.map(String) : undefined,
      });
    }
  }

  // Enrich selected components with 3D model BBoxes when available.
  if (componentIds.length > 0 && host.pcb_PrimitiveComponent?.get3DModelBBoxes) {
    const bboxes = await safeAsync(
      () => host.pcb_PrimitiveComponent!.get3DModelBBoxes(componentIds.slice(0, 8)),
      [] as any[],
    );
    const bboxById = new Map<string, any>();
    for (const b of bboxes) {
      if (b?.primitiveId) bboxById.set(String(b.primitiveId), b);
    }
    for (const comp of components) {
      const b = bboxById.get(comp.primitiveId);
      if (b && typeof b.maxX === 'number' && typeof b.minX === 'number') {
        comp.bbox3dMm = {
          dx: roundNum(milToMm(Math.abs(b.maxX - b.minX)), 2),
          dy: roundNum(milToMm(Math.abs(b.maxY - b.minY)), 2),
          dz: roundNum(milToMm(Math.abs(b.maxZ - b.minZ)), 2),
        };
      }
    }
  }

  // Differential pairs & Equal-length net groups for selected nets.
  const diffPairs: PcbDiffPairSummary[] = [];
  const equalLengthGroups: PcbEqualLengthGroupSummary[] = [];
  if (selectedNetSet.size > 0) {
    const rawDiffPairs = await safeAsync(
      () => host.pcb_Drc?.getAllDifferentialPairs?.() ?? Promise.resolve([]),
      [],
    );
    for (const dp of normalizeDiffPairs(rawDiffPairs)) {
      if (selectedNetSet.has(dp.positiveNet) || selectedNetSet.has(dp.negativeNet)) {
        const posMm = await getNetLengthMm(host, dp.positiveNet, netLengthCache);
        const negMm = await getNetLengthMm(host, dp.negativeNet, netLengthCache);
        const deltaMm =
          posMm !== undefined && negMm !== undefined ? roundNum(Math.abs(posMm - negMm), 2) : undefined;
        diffPairs.push({
          name: dp.name,
          positiveNet: dp.positiveNet,
          negativeNet: dp.negativeNet,
          positiveLengthMm: posMm,
          negativeLengthMm: negMm,
          deltaLengthMm: deltaMm,
        });
      }
    }

    const rawEqGroups = await safeAsync(
      () => host.pcb_Drc?.getAllEqualLengthNetGroups?.() ?? Promise.resolve([]),
      [] as any[],
    );
    if (Array.isArray(rawEqGroups)) {
      for (const grp of rawEqGroups) {
        const grpNets: string[] = Array.isArray(grp?.nets) ? grp.nets.map(String) : [];
        if (grpNets.some((n) => selectedNetSet.has(n))) {
          const entries: Array<{ net: string; lengthMm?: number }> = [];
          const lengths: number[] = [];
          for (const netName of grpNets.slice(0, 8)) {
            const lm = await getNetLengthMm(host, netName, netLengthCache);
            entries.push({ net: netName, lengthMm: lm });
            if (lm !== undefined) lengths.push(lm);
          }
          const deltaMm =
            lengths.length >= 2
              ? roundNum(Math.max(...lengths) - Math.min(...lengths), 2)
              : undefined;
          equalLengthGroups.push({
            name: String(grp?.name ?? 'EqualLength'),
            nets: entries,
            deltaLengthMm: deltaMm,
          });
        }
      }
    }
  }

  // Nearby DRC violations (from cached result, or full checkDetailed when includeDrc=true & notChecked).
  let drcState: string | undefined;
  const drcViolations: PcbDrcSummary[] = [];
  const drcRes = await safeAsync(
    () => host.pcb_Drc?.getDrcResult?.() ?? Promise.resolve(undefined),
    undefined,
  );
  let effectiveDrc = drcRes;
  if (
    options.includeDrc &&
    (!effectiveDrc || effectiveDrc.state === 'notChecked') &&
    host.pcb_Drc?.checkDetailed
  ) {
    effectiveDrc = await safeAsync(
      () => host.pcb_Drc!.checkDetailed({ includeGroups: false }),
      effectiveDrc,
    );
  }
  if (effectiveDrc) {
    drcState = effectiveDrc.state;
    const rawViolations = Array.isArray(effectiveDrc.violations) ? effectiveDrc.violations : [];
    const proxMarginMil = 200; // ~5 mm radius around selection bbox
    for (const v of rawViolations) {
      const obj1 = String(v.obj1 ?? '');
      const obj2 = String(v.obj2 ?? '');
      const expl = String(v.explanation ?? '');
      const directHit =
        selectedIds.has(obj1) ||
        selectedIds.has(obj2) ||
        selectedDesignators.has(obj1) ||
        selectedDesignators.has(obj2) ||
        selectedNetSet.has(obj1) ||
        selectedNetSet.has(obj2) ||
        Array.from(selectedNetSet).some((n) => matchesIdentifierToken(expl, n)) ||
        Array.from(selectedDesignators).some((d) => matchesIdentifierToken(expl, d));

      let nearHit = false;
      if (!directHit && bbox && typeof v.position?.x === 'number' && typeof v.position?.y === 'number') {
        nearHit =
          v.position.x >= bbox.min_x - proxMarginMil &&
          v.position.x <= bbox.max_x + proxMarginMil &&
          v.position.y >= bbox.min_y - proxMarginMil &&
          v.position.y <= bbox.max_y + proxMarginMil;
      }

      if (directHit || (options.includeDrc && nearHit)) {
        drcViolations.push({
          ruleName: String(v.ruleName ?? ''),
          errorType: String(v.errorType ?? ''),
          explanation: v.explanation ? String(v.explanation) : undefined,
          xMm: typeof v.position?.x === 'number' ? coords.x(v.position.x) : undefined,
          yMm: typeof v.position?.y === 'number' ? coords.y(v.position.y) : undefined,
          obj1: obj1 || undefined,
          obj2: obj2 || undefined,
        });
      }
      if (drcViolations.length >= 6) break;
    }
  }

  const nets = Array.from(selectedNetSet);
  const designators = Array.from(selectedDesignators);
  const summaryParts: string[] = [];
  if (components.length > 0) summaryParts.push(`${components.length} comp`);
  if (tracks.length > 0) summaryParts.push(`${tracks.length} track`);
  if (pads.length > 0) summaryParts.push(`${pads.length} pad`);
  if (vias.length > 0) summaryParts.push(`${vias.length} via`);
  if (poursAndRegions.length > 0) summaryParts.push(`${poursAndRegions.length} region`);

  const pcbData: PcbExtractedData = {
    kind: 'pcb_selection',
    positionFrame: coords.frame,
    bboxFrame: 'data',
    components,
    pads,
    tracks,
    vias,
    poursAndRegions,
    nets,
    diffPairs,
    equalLengthGroups,
    stackup,
    drcState,
    drcViolations,
    bbox,
  };

  return {
    scope: 'selection',
    target,
    selection: {
      kind: 'pcb_selection',
      count: selectedPrimitives.length,
      primitive_ids: Array.from(selectedIds),
      designators,
      nets,
      bbox,
      items_summary: summaryParts.join(', ') || `${selectedPrimitives.length} primitives`,
    },
    pcb: pcbData,
    warnings,
  };
}
