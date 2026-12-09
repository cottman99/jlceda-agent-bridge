import { getEdaVersion, safeAsync, safeCall } from '../env';
import type {
  CaptureOptions,
  ContextBBox,
  EdaHost,
  ExtractedContext,
  SchComponentSummary,
  SchDrcSummary,
  SchExtractedData,
  SchNeighborSummary,
  SchPinSummary,
  SchSheetOverview,
  SchWireSummary,
} from '../types';

const POWER_NET_PATTERN =
  /^(A?D?P?GND\d*|VSS\d*|VCC\d*|VDD[A-Z0-9_]*|VBUS|VBAT|VSYS|VREF|VIN|VOUT|[+-]?\d+V\d*|\d+V\d+|[+-]?\d+\.\d+V|3V3|5V|12V|24V|1V8|1V2|2V5)$/i;

const INTERESTING_PROP_KEYS = [
  'Value',
  'Resistance',
  'Capacitance',
  'Inductance',
  'Voltage',
  'Voltage Rating',
  'Current',
  'Power',
  'Tolerance',
  'Package',
  'LCSC Part',
  'LCSC Part Name',
  'JLCPCB Part Class',
  'Comment',
  'Model',
];

function isPowerLikeNet(net: string): boolean {
  const trimmed = net.trim();
  if (!trimmed) return false;
  return POWER_NET_PATTERN.test(trimmed);
}

function getPrimitiveType(prim: any): string {
  return safeCall(() => String(prim?.getState_PrimitiveType?.() ?? prim?.primitiveType ?? ''), '');
}

function getPrimitiveId(prim: any): string {
  return safeCall(() => String(prim?.getState_PrimitiveId?.() ?? prim?.primitiveId ?? ''), '');
}

interface WireSegment {
  net: string;
  points: Array<[number, number]>;
}

interface ParsedNetlistComp {
  uniqueId: string;
  designator?: string;
  resolvedName?: string;
  footprintName?: string;
  supplierPart?: string;
  knownPinNumbers: Set<string>;
  pinNetByNumber: Map<string, string>;
  pinNetByName: Map<string, string>;
}

interface ParsedSchNetlist {
  byUniqueId: Map<string, ParsedNetlistComp>;
  byDesignator: Map<string, ParsedNetlistComp>;
  allNets: Set<string>;
}

function isUnresolvedTemplate(val: string | undefined): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  return !trimmed || /^=\{[^}]+\}$/.test(trimmed);
}

async function parseSchNetlist(host: EdaHost): Promise<ParsedSchNetlist> {
  const empty: ParsedSchNetlist = {
    byUniqueId: new Map(),
    byDesignator: new Map(),
    allNets: new Set(),
  };
  const raw = await safeAsync(
    () => host.sch_Netlist?.getNetlist?.() ?? Promise.resolve(undefined),
    undefined,
  );
  if (typeof raw !== 'string' || !raw.trim()) {
    return empty;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, any>;
    const designRule = parsed?.designRule;
    if (designRule?.netRule && typeof designRule.netRule === 'object') {
      for (const netName of Object.keys(designRule.netRule)) {
        if (netName && netName.trim()) empty.allNets.add(netName.trim());
      }
    }
    const comps = parsed?.components;
    if (comps && typeof comps === 'object') {
      for (const [uid, entry] of Object.entries<any>(comps)) {
        if (!entry || typeof entry !== 'object') continue;
        const props = (entry.props && typeof entry.props === 'object' ? entry.props : {}) as Record<
          string,
          unknown
        >;
        const designator = typeof props.Designator === 'string' ? props.Designator.trim() : undefined;
        const candidateNames = [
          props.DeviceName,
          props['Manufacturer Part'],
          props['LCSC Part Name'],
          props.Value,
          props.Name,
        ];
        let resolvedName: string | undefined;
        for (const cand of candidateNames) {
          if (typeof cand === 'string' && !isUnresolvedTemplate(cand)) {
            resolvedName = cand.trim();
            break;
          }
        }
        const footprintName =
          typeof props.FootprintName === 'string' && props.FootprintName.trim()
            ? props.FootprintName.trim()
            : typeof props['Supplier Footprint'] === 'string' && props['Supplier Footprint'].trim()
              ? props['Supplier Footprint'].trim()
              : undefined;
        const supplierPart =
          typeof props['Supplier Part'] === 'string' && props['Supplier Part'].trim()
            ? props['Supplier Part'].trim()
            : undefined;

        const knownPinNumbers = new Set<string>();
        const pinNetByNumber = new Map<string, string>();
        const pinNetByName = new Map<string, string>();
        const pinNameCounts = new Map<string, number>();
        const pinInfoMap = entry.pinInfoMap;
        if (pinInfoMap && typeof pinInfoMap === 'object') {
          for (const [pinKey, pinObj] of Object.entries<any>(pinInfoMap)) {
            const rawNum = typeof pinObj?.number === 'string' ? pinObj.number.trim() : '';
            const pNum = rawNum || pinKey.trim();
            const pName = typeof pinObj?.name === 'string' ? pinObj.name.trim() : '';
            const net = typeof pinObj?.net === 'string' ? pinObj.net.trim() : '';
            if (pNum) knownPinNumbers.add(pNum);
            if (pName) pinNameCounts.set(pName, (pinNameCounts.get(pName) ?? 0) + 1);
            if (!net) continue;
            empty.allNets.add(net);
            if (pNum) pinNetByNumber.set(pNum, net);
            if (pName) pinNetByName.set(pName, net);
          }
          for (const [pName, count] of pinNameCounts.entries()) {
            if (count > 1) {
              pinNetByName.delete(pName);
            }
          }
        }

        const uniqueId =
          typeof props['Unique ID'] === 'string' && props['Unique ID'].trim()
            ? props['Unique ID'].trim()
            : uid;
        const info: ParsedNetlistComp = {
          uniqueId,
          designator,
          resolvedName,
          footprintName,
          supplierPart,
          knownPinNumbers,
          pinNetByNumber,
          pinNetByName,
        };
        empty.byUniqueId.set(uniqueId, info);
        if (designator && !designator.endsWith('?')) {
          empty.byDesignator.set(designator, info);
        }
      }
    }
  } catch {
    // Non-JSON netlist formats (e.g. SPICE/Protel) fall back cleanly to coordinate wire matching.
  }
  return empty;
}

function resolveComponentName(
  rawName: string | undefined,
  rawOther: Record<string, string | number | boolean> | undefined,
  nlComp: ParsedNetlistComp | undefined,
): string | undefined {
  if (!isUnresolvedTemplate(rawName)) {
    return rawName!.trim();
  }
  if (nlComp?.resolvedName) {
    return nlComp.resolvedName;
  }
  if (rawOther) {
    for (const key of ['Manufacturer Part', 'LCSC Part Name', 'Value', 'Comment']) {
      const val = rawOther[key];
      if (typeof val === 'string' && !isUnresolvedTemplate(val)) {
        return val.trim();
      }
    }
  }
  return rawName ? rawName.trim() : undefined;
}

function extractWirePoints(lineData: unknown): Array<[number, number]> {
  const points: Array<[number, number]> = [];
  if (!Array.isArray(lineData) || lineData.length === 0) {
    return points;
  }
  if (typeof lineData[0] === 'number') {
    const flat = lineData as number[];
    for (let i = 0; i + 1 < flat.length; i += 2) {
      points.push([flat[i], flat[i + 1]]);
    }
    return points;
  }
  for (const sub of lineData) {
    if (Array.isArray(sub)) {
      if (sub.length >= 2 && typeof sub[0] === 'number' && typeof sub[1] === 'number') {
        for (let i = 0; i + 1 < sub.length; i += 2) {
          points.push([sub[i], sub[i + 1]]);
        }
      }
    }
  }
  return points;
}

function pointNearSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  tol = 2.5,
): boolean {
  const minX = Math.min(ax, bx) - tol;
  const maxX = Math.max(ax, bx) + tol;
  const minY = Math.min(ay, by) - tol;
  const maxY = Math.max(ay, by) + tol;
  if (px < minX || px > maxX || py < minY || py > maxY) {
    return false;
  }
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) {
    return Math.hypot(px - ax, py - ay) <= tol;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy) <= tol;
}

function findNetAtCoord(x: number | undefined, y: number | undefined, segments: WireSegment[]): string | undefined {
  if (x === undefined || y === undefined) {
    return undefined;
  }
  for (const seg of segments) {
    if (!seg.net) continue;
    for (let i = 0; i < seg.points.length; i += 1) {
      const [ax, ay] = seg.points[i];
      if (Math.hypot(x - ax, y - ay) <= 2.5) {
        return seg.net;
      }
      if (i + 1 < seg.points.length) {
        const [bx, by] = seg.points[i + 1];
        if (pointNearSegment(x, y, ax, ay, bx, by, 2.5)) {
          return seg.net;
        }
      }
    }
  }
  return undefined;
}

function curateOtherProps(
  raw: Record<string, string | number | boolean> | undefined,
): Record<string, string | number | boolean> | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const result: Record<string, string | number | boolean> = {};
  for (const key of INTERESTING_PROP_KEYS) {
    const val = raw[key];
    if (val !== undefined && val !== '' && val !== null) {
      result[key] = val;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function extractPinSummary(
  pin: any,
  wireSegments: WireSegment[],
  nlComp?: ParsedNetlistComp,
): SchPinSummary {
  const pinNumber = safeCall(() => String(pin?.getState_PinNumber?.() ?? ''), '');
  const pinName = safeCall(() => String(pin?.getState_PinName?.() ?? ''), '');
  const pinType = safeCall(() => {
    const val = pin?.getState_pinType?.() ?? pin?.getState_PinType?.();
    return val ? String(val) : undefined;
  }, undefined);
  const noConnected = safeCall(() => Boolean(pin?.getState_NoConnected?.()), false);
  const x = safeCall(() => {
    const v = pin?.getState_X?.();
    return typeof v === 'number' ? v : undefined;
  }, undefined);
  const y = safeCall(() => {
    const v = pin?.getState_Y?.();
    return typeof v === 'number' ? v : undefined;
  }, undefined);

  const hasKnownPinNumber = Boolean(pinNumber && nlComp?.knownPinNumbers.has(pinNumber));
  let net: string | undefined = pinNumber ? nlComp?.pinNetByNumber.get(pinNumber) : undefined;
  if (!net && !hasKnownPinNumber && pinName) {
    net = nlComp?.pinNetByName.get(pinName);
  }

  if (!net) {
    net = safeCall(() => {
      const direct = pin?.getState_Net?.();
      if (typeof direct === 'string' && direct.trim()) {
        return direct.trim();
      }
      const other = pin?.getState_OtherProperty?.();
      const otherNet = other?.net ?? other?.Net ?? other?.NET;
      if (typeof otherNet === 'string' && otherNet.trim()) {
        return otherNet.trim();
      }
      return undefined;
    }, undefined);
  }

  if (!net && wireSegments.length > 0) {
    net = findNetAtCoord(x, y, wireSegments);
  }

  return {
    pinNumber,
    pinName,
    net,
    pinType,
    noConnected: noConnected || undefined,
    x,
    y,
  };
}

function updateBBox(bbox: ContextBBox | undefined, x: number | undefined, y: number | undefined): ContextBBox | undefined {
  if (typeof x !== 'number' || typeof y !== 'number' || Number.isNaN(x) || Number.isNaN(y)) {
    return bbox;
  }
  if (!bbox) {
    return { min_x: x, min_y: y, max_x: x, max_y: y, unit: '10mil' };
  }
  return {
    min_x: Math.min(bbox.min_x, x),
    min_y: Math.min(bbox.min_y, y),
    max_x: Math.max(bbox.max_x, x),
    max_y: Math.max(bbox.max_y, y),
    unit: '10mil',
  };
}

async function buildComponentSummary(
  host: EdaHost,
  comp: any,
  wireSegments: WireSegment[],
  netlist: ParsedSchNetlist,
  includePins: boolean,
): Promise<SchComponentSummary> {
  const primitiveId = getPrimitiveId(comp);
  const uniqueId = safeCall(() => {
    const u = comp?.getState_UniqueId?.();
    return typeof u === 'string' && u.trim() ? u.trim() : undefined;
  }, undefined);
  const rawDesignator = safeCall(() => String(comp?.getState_Designator?.() ?? ''), '');
  const nlComp =
    (uniqueId ? netlist.byUniqueId.get(uniqueId) : undefined) ??
    (rawDesignator && !rawDesignator.endsWith('?') ? netlist.byDesignator.get(rawDesignator) : undefined);
  const designator =
    rawDesignator && !rawDesignator.endsWith('?')
      ? rawDesignator
      : nlComp?.designator || rawDesignator;

  const rawOther = safeCall(() => comp?.getState_OtherProperty?.(), undefined);
  const rawName = safeCall(() => {
    const v = comp?.getState_Name?.();
    return v ? String(v) : undefined;
  }, undefined);
  const name = resolveComponentName(rawName, rawOther, nlComp);
  const componentType = safeCall(() => {
    const v = comp?.getState_ComponentType?.();
    return v ? String(v) : undefined;
  }, undefined);
  const manufacturer = safeCall(() => {
    const v = comp?.getState_Manufacturer?.();
    return v ? String(v) : undefined;
  }, undefined);
  const manufacturerId = safeCall(() => {
    const v = comp?.getState_ManufacturerId?.();
    return v ? String(v) : undefined;
  }, undefined);
  const supplier = safeCall(() => {
    const v = comp?.getState_Supplier?.();
    return v ? String(v) : undefined;
  }, undefined);
  const supplierId =
    safeCall(() => {
      const v = comp?.getState_SupplierId?.();
      return v ? String(v) : undefined;
    }, undefined) ?? nlComp?.supplierPart;
  const footprint =
    safeCall(() => {
      const fp = comp?.getState_Footprint?.();
      return fp?.name ? String(fp.name) : undefined;
    }, undefined) ??
    nlComp?.footprintName ??
    (typeof rawOther?.['Supplier Footprint'] === 'string' && rawOther['Supplier Footprint'].trim()
      ? rawOther['Supplier Footprint'].trim()
      : undefined);
  const x = safeCall(() => Number(comp?.getState_X?.() ?? 0), 0);
  const y = safeCall(() => Number(comp?.getState_Y?.() ?? 0), 0);
  const net = safeCall(() => {
    const v = comp?.getState_Net?.();
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  }, undefined);
  const otherProperty = curateOtherProps(rawOther);

  let pins: SchPinSummary[] = [];
  if (includePins && primitiveId && host.sch_PrimitiveComponent?.getAllPinsByPrimitiveId) {
    const rawPins = await safeAsync(
      () => host.sch_PrimitiveComponent!.getAllPinsByPrimitiveId(primitiveId),
      undefined,
    );
    if (Array.isArray(rawPins)) {
      pins = rawPins.map((p) => extractPinSummary(p, wireSegments, nlComp));
    }
  }

  return {
    primitiveId,
    designator: designator || (net ? `[${componentType || 'flag'}:${net}]` : primitiveId),
    name,
    componentType,
    manufacturer,
    manufacturerId,
    supplier,
    supplierId,
    footprint,
    x,
    y,
    net,
    otherProperty,
    pins,
  };
}

export async function extractSchematicContext(
  host: EdaHost,
  docInfo: {
    uuid?: string;
    name?: string;
    documentType: string;
    projectUuid?: string;
    projectName?: string;
    boardName?: string;
    tabId?: string;
    isSymbolEditor: boolean;
  },
  options: CaptureOptions = {},
): Promise<ExtractedContext> {
  const warnings: string[] = [];
  const edaVersion = getEdaVersion(host);

  const target = {
    project_uuid: docInfo.projectUuid,
    project_name: docInfo.projectName,
    document_uuid: docInfo.uuid,
    document_name: docInfo.name || (docInfo.isSymbolEditor ? 'Symbol' : 'Schematic'),
    document_type: docInfo.documentType,
    editor_domain: docInfo.isSymbolEditor ? ('symbol' as const) : ('sch' as const),
    board_name: docInfo.boardName,
    tab_id: docInfo.tabId,
    eda_version: edaVersion,
    is_client: safeCall(() => Boolean(host.sys_Environment?.isClient?.()), false),
  };

  // ---------- Symbol Editor Mode ----------
  if (docInfo.isSymbolEditor) {
    const selected = await safeAsync(
      () => host.sch_SelectControl?.getAllSelectedPrimitives?.() ?? Promise.resolve([]),
      [] as any[],
    );
    const selectedPins = selected.filter((p) => {
      const t = getPrimitiveType(p);
      return t === 'Pin' || t === 'ComponentPin';
    });

    const rawPins =
      selectedPins.length > 0
        ? selectedPins
        : await safeAsync(
            () => host.sch_PrimitivePin?.getAll?.() ?? Promise.resolve([]),
            [] as any[],
          );

    let bbox: ContextBBox | undefined;
    const symbolPins: SchPinSummary[] = rawPins.map((p) => {
      const s = extractPinSummary(p, []);
      bbox = updateBBox(bbox, s.x, s.y);
      return s;
    });

    const primitiveIds = rawPins.map(getPrimitiveId).filter(Boolean);
    const schData: SchExtractedData = {
      kind: 'symbol_editor',
      components: [],
      wires: [],
      nets: [],
      neighbors: [],
      symbolPins,
      drcErrors: [],
      bbox,
    };

    return {
      scope: selectedPins.length > 0 ? 'selection' : 'design',
      target,
      selection: {
        kind: 'symbol_pins',
        count: symbolPins.length,
        primitive_ids: primitiveIds,
        designators: [],
        nets: [],
        bbox,
        items_summary: `${symbolPins.length} symbol pins`,
      },
      sch: schData,
      warnings,
    };
  }

  // ---------- Schematic Page Mode ----------
  const selectedPrimitives = await safeAsync(
    () => host.sch_SelectControl?.getAllSelectedPrimitives?.() ?? Promise.resolve([]),
    [] as any[],
  );

  // Load live schematic netlist (authoritative pin->net mapping including direct NetFlags/Ports)
  // plus sheet wires as coordinate fallback.
  const [netlist, allSheetWires] = await Promise.all([
    parseSchNetlist(host),
    safeAsync(() => host.sch_PrimitiveWire?.getAll?.() ?? Promise.resolve([]), [] as any[]),
  ]);
  const wireSegments: WireSegment[] = allSheetWires
    .map((w) => ({
      net: safeCall(() => String(w?.getState_Net?.() ?? '').trim(), ''),
      points: extractWirePoints(safeCall(() => w?.getState_Line?.(), [])),
    }))
    .filter((w) => w.net.length > 0 && w.points.length > 0);

  const selectedIds = new Set<string>();
  const selectedComponents: SchComponentSummary[] = [];
  const selectedWires: SchWireSummary[] = [];
  const selectedNetSet = new Set<string>();
  let bbox: ContextBBox | undefined;

  for (const prim of selectedPrimitives) {
    const id = getPrimitiveId(prim);
    if (id) selectedIds.add(id);
    const pType = getPrimitiveType(prim);

    if (pType === 'Component') {
      const comp = await buildComponentSummary(host, prim, wireSegments, netlist, true);
      selectedComponents.push(comp);
      bbox = updateBBox(bbox, comp.x, comp.y);
      if (comp.net) {
        selectedNetSet.add(comp.net);
      }
      for (const pin of comp.pins) {
        if (pin.net) {
          selectedNetSet.add(pin.net);
        }
        bbox = updateBBox(bbox, pin.x, pin.y);
      }
    } else if (pType === 'Wire') {
      const net = safeCall(() => String(prim?.getState_Net?.() ?? '').trim(), '');
      selectedWires.push({ primitiveId: id, net });
      if (net) selectedNetSet.add(net);
      for (const [wx, wy] of extractWirePoints(safeCall(() => prim?.getState_Line?.(), []))) {
        bbox = updateBBox(bbox, wx, wy);
      }
    } else if (pType === 'ComponentPin' || pType === 'Pin') {
      const pin = extractPinSummary(prim, wireSegments);
      if (pin.net) selectedNetSet.add(pin.net);
      bbox = updateBBox(bbox, pin.x, pin.y);
    } else {
      const maybeNet = safeCall(() => {
        const v = prim?.getState_Net?.() ?? prim?.getState_Text?.();
        return typeof v === 'string' && v.trim() ? v.trim() : undefined;
      }, undefined);
      if (maybeNet && (pType === 'GenericPort' || pType === 'Bus')) {
        selectedNetSet.add(maybeNet);
      }
    }
  }

  const allSheetComponents = await safeAsync(
    () => host.sch_PrimitiveComponent?.getAll?.(undefined, false) ?? Promise.resolve([]),
    [] as any[],
  );

  // ---------- Empty Selection -> Sheet Overview ----------
  if (selectedPrimitives.length === 0) {
    const allNetNames = await safeAsync(
      () => host.sch_Net?.getAllNetsName?.() ?? Promise.resolve([]),
      [] as string[],
    );
    const derivedNets = new Set<string>(allNetNames.filter(Boolean));
    for (const nlNet of netlist.allNets) {
      derivedNets.add(nlNet);
    }
    for (const seg of wireSegments) {
      if (seg.net) derivedNets.add(seg.net);
    }

    const icList: Array<{ designator: string; name?: string; supplierId?: string }> = [];
    let partCount = 0;

    for (const comp of allSheetComponents) {
      const cType = safeCall(() => String(comp?.getState_ComponentType?.() ?? 'part'), 'part');
      const netFlag = safeCall(() => String(comp?.getState_Net?.() ?? '').trim(), '');
      if (netFlag) derivedNets.add(netFlag);
      if (cType !== 'part') continue;
      partCount += 1;

      const uniqueId = safeCall(() => comp?.getState_UniqueId?.(), undefined);
      const rawDesignator = safeCall(() => String(comp?.getState_Designator?.() ?? ''), '');
      const nlComp =
        (typeof uniqueId === 'string' ? netlist.byUniqueId.get(uniqueId) : undefined) ??
        (rawDesignator ? netlist.byDesignator.get(rawDesignator) : undefined);
      const designator =
        rawDesignator && !rawDesignator.endsWith('?')
          ? rawDesignator
          : nlComp?.designator || rawDesignator;
      const name = resolveComponentName(
        safeCall(() => comp?.getState_Name?.(), undefined),
        safeCall(() => comp?.getState_OtherProperty?.(), undefined),
        nlComp,
      );
      const supplierId =
        safeCall(() => comp?.getState_SupplierId?.(), undefined) ?? nlComp?.supplierPart;
      if (/^(U|IC|MCU|MOD|J)\d+/i.test(designator)) {
        icList.push({ designator, name, supplierId });
      }
    }

    const powerNets = Array.from(derivedNets).filter(isPowerLikeNet).sort();
    const overview: SchSheetOverview = {
      totalComponents: partCount,
      totalNets: derivedNets.size,
      icList: icList.slice(0, 12),
      powerNets: powerNets.slice(0, 12),
    };

    const drcErrors = options.includeDrc
      ? await extractSchDrc(host, undefined, undefined, undefined, warnings)
      : [];

    const schData: SchExtractedData = {
      kind: 'sch_overview',
      components: [],
      wires: [],
      nets: Array.from(derivedNets).sort().slice(0, 20),
      neighbors: [],
      symbolPins: [],
      drcErrors,
      overview,
    };

    return {
      scope: 'design',
      target,
      selection: {
        kind: 'sheet_overview',
        count: 0,
        primitive_ids: [],
        designators: icList.slice(0, 8).map((c) => c.designator),
        nets: powerNets.slice(0, 8),
        items_summary: `${partCount} components, ${derivedNets.size} nets`,
      },
      sch: schData,
      warnings,
    };
  }

  // ---------- 1-Hop Neighbor Discovery on Shared Nets ----------
  const selectedDesignators = new Set(
    selectedComponents
      .filter((c) => c.componentType === undefined || c.componentType === 'part')
      .map((c) => c.designator)
      .filter(Boolean),
  );
  const selectedNets = Array.from(selectedNetSet);
  const signalNetsForNeighbors = selectedNets.filter((n) => !isPowerLikeNet(n));
  const targetNeighborNets = new Set(
    signalNetsForNeighbors.length > 0 ? signalNetsForNeighbors : selectedNets,
  );

  const neighbors: SchNeighborSummary[] = [];
  if (targetNeighborNets.size > 0 && allSheetComponents.length > 0) {
    for (const rawComp of allSheetComponents) {
      const compId = getPrimitiveId(rawComp);
      if (!compId || selectedIds.has(compId)) continue;
      const cType = safeCall(() => String(rawComp?.getState_ComponentType?.() ?? 'part'), 'part');
      if (cType !== 'part') continue;

      const uniqueId = safeCall(() => rawComp?.getState_UniqueId?.(), undefined);
      const rawDes = safeCall(() => String(rawComp?.getState_Designator?.() ?? ''), '');
      const nlComp =
        (typeof uniqueId === 'string' ? netlist.byUniqueId.get(uniqueId) : undefined) ??
        (rawDes ? netlist.byDesignator.get(rawDes) : undefined);
      const designator =
        rawDes && !rawDes.endsWith('?') ? rawDes : nlComp?.designator || rawDes;
      if (!designator || selectedDesignators.has(designator)) continue;

      const sharedNets = new Set<string>();
      const pinConnections: string[] = [];

      if (nlComp && nlComp.pinNetByNumber.size > 0) {
        for (const [pNum, pNet] of nlComp.pinNetByNumber.entries()) {
          if (targetNeighborNets.has(pNet)) {
            sharedNets.add(pNet);
            pinConnections.push(`${designator}.${pNum}(${pNet})`);
          }
        }
      } else {
        const rawPins = await safeAsync(
          () => host.sch_PrimitiveComponent?.getAllPinsByPrimitiveId?.(compId) ?? Promise.resolve(undefined),
          undefined,
        );
        if (!Array.isArray(rawPins) || rawPins.length === 0) continue;

        for (const pin of rawPins) {
          const p = extractPinSummary(pin, wireSegments, nlComp);
          if (p.net && targetNeighborNets.has(p.net)) {
            sharedNets.add(p.net);
            pinConnections.push(`${designator}.${p.pinNumber || p.pinName}(${p.net})`);
          }
        }
      }

      if (sharedNets.size > 0) {
        neighbors.push({
          designator,
          name: resolveComponentName(
            safeCall(() => rawComp?.getState_Name?.(), undefined),
            safeCall(() => rawComp?.getState_OtherProperty?.(), undefined),
            nlComp,
          ),
          sharedNets: Array.from(sharedNets),
          pinConnections: pinConnections.slice(0, 6),
        });
      }
      if (neighbors.length >= 12) {
        break;
      }
    }
  }

  const drcErrors = options.includeDrc
    ? await extractSchDrc(host, selectedIds, selectedDesignators, selectedNetSet, warnings)
    : [];

  const partDesignators = Array.from(selectedDesignators);
  const schData: SchExtractedData = {
    kind: 'sch_selection',
    components: selectedComponents,
    wires: selectedWires,
    nets: selectedNets,
    neighbors,
    symbolPins: [],
    drcErrors,
    bbox,
  };

  const summaryParts: string[] = [];
  if (selectedComponents.length > 0) summaryParts.push(`${selectedComponents.length} comp`);
  if (selectedWires.length > 0) summaryParts.push(`${selectedWires.length} wire`);
  if (selectedNets.length > 0) summaryParts.push(`${selectedNets.length} net`);

  return {
    scope: 'selection',
    target,
    selection: {
      kind: 'sch_selection',
      count: selectedPrimitives.length,
      primitive_ids: Array.from(selectedIds),
      designators: partDesignators,
      nets: selectedNets,
      bbox,
      items_summary: summaryParts.join(', ') || `${selectedPrimitives.length} primitives`,
    },
    sch: schData,
    warnings,
  };
}

async function extractSchDrc(
  host: EdaHost,
  selectedIds: Set<string> | undefined,
  selectedDesignators: Set<string> | undefined,
  selectedNets: Set<string> | undefined,
  warnings: string[],
): Promise<SchDrcSummary[]> {
  if (!host.sch_Drc?.check) {
    warnings.push('sch_Drc.check is unavailable in this runtime.');
    return [];
  }
  try {
    const verboseErrors = await host.sch_Drc.check(true, false, true);
    if (!Array.isArray(verboseErrors)) {
      return [];
    }
    const filtered = verboseErrors.filter((err) => {
      if (!selectedIds && !selectedDesignators && !selectedNets) {
        return true;
      }
      if (err.net && selectedNets?.has(err.net)) {
        return true;
      }
      for (const p of err.primitives ?? []) {
        if (p.primitiveId && selectedIds?.has(p.primitiveId)) return true;
        if (p.designator && selectedDesignators?.has(p.designator)) return true;
      }
      return false;
    });
    return filtered.slice(0, 8).map((err) => ({
      type: String(err.type),
      rule: String(err.rule),
      net: err.net,
      primitives: (err.primitives ?? [])
        .map((p) => p.designator || p.name || p.primitiveId)
        .filter(Boolean)
        .slice(0, 4),
    }));
  } catch (err) {
    warnings.push(`SCH ERC/DRC check skipped: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}
