import { getEdaVersion, safeAsync, safeCall } from '../env';
import type { EdaHost, ExtractedContext, LibraryExtractedData } from '../types';

const LIBRARY_PROP_ALLOWLIST = [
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
  'Operating Temperature',
  'JLCPCB Part Class',
  'LCSC Part',
  'LCSC Part Name',
  'Standard/Extend',
  'Stock',
  'Price',
];

function extractJlcCategory(
  otherProperty: Record<string, boolean | number | string | undefined> | undefined,
): string | undefined {
  if (!otherProperty) return undefined;
  const candidate =
    otherProperty['JLCPCB Part Class'] ??
    otherProperty['jlcLibraryCategory'] ??
    otherProperty['Standard/Extend'] ??
    otherProperty['立创贴片库类别'];
  if (candidate === undefined || candidate === null || candidate === '') {
    return undefined;
  }
  const str = String(candidate).trim();
  if (/^standard$/i.test(str) || str.includes('基础')) return 'JLC Standard (基础库)';
  if (/^extend$/i.test(str) || str.includes('扩展')) return 'JLC Extend (扩展库)';
  return str;
}

function curateProperties(
  raw: Record<string, boolean | number | string | undefined> | undefined,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of LIBRARY_PROP_ALLOWLIST) {
    const val = raw[key];
    if (val !== undefined && val !== null && val !== '') {
      out[key] = val;
    }
  }
  if (Object.keys(out).length === 0) {
    let count = 0;
    for (const [k, v] of Object.entries(raw)) {
      if (v === undefined || v === null || v === '') continue;
      out[k] = v;
      count += 1;
      if (count >= 6) break;
    }
  }
  return out;
}

export async function extractLibraryContext(
  host: EdaHost,
  projectMeta?: { projectUuid?: string; projectName?: string },
): Promise<ExtractedContext | undefined> {
  const row = await safeAsync(
    () => host.lib_SelectControl?.getSelectedLibraryRowInfo?.() ?? Promise.resolve(undefined),
    undefined,
  );
  if (!row || typeof row.uuid !== 'string' || !row.uuid.trim()) {
    return undefined;
  }

  const warnings: string[] = [];
  const edaVersion = getEdaVersion(host);
  const libTypeCode = String(row.libraryType ?? '');
  let libData: LibraryExtractedData;

  if (libTypeCode === '3') {
    // ELIB_LibraryType.DEVICE
    const device = await safeAsync(
      () => host.lib_Device?.get?.(row.uuid, row.libraryUuid) ?? Promise.resolve(undefined),
      undefined,
    );
    const props = device?.property;
    const otherProps = props?.otherProperty;
    const assoc: any = device?.association;
    const footprintName =
      assoc?.footprint?.name ??
      (Array.isArray(assoc?.footprints) && assoc.footprints[0]?.name) ??
      (otherProps?.Package ? String(otherProps.Package) : undefined);
    const symbolName = assoc?.symbol?.name;

    libData = {
      kind: 'library_item',
      libraryType: 'device',
      uuid: row.uuid,
      libraryUuid: row.libraryUuid ?? device?.libraryUuid,
      name: device?.name || props?.name || row.uuid,
      description: device?.description,
      manufacturer: props?.manufacturer,
      manufacturerId: props?.manufacturerId,
      supplier: props?.supplier,
      supplierId: props?.supplierId,
      footprintName,
      symbolName,
      jlcCategory: extractJlcCategory(otherProps),
      properties: curateProperties(otherProps),
    };
  } else if (libTypeCode === '2') {
    // ELIB_LibraryType.SYMBOL
    const sym = await safeAsync(
      () => host.lib_Symbol?.get?.(row.uuid, row.libraryUuid) ?? Promise.resolve(undefined),
      undefined,
    );
    libData = {
      kind: 'library_item',
      libraryType: 'symbol',
      uuid: row.uuid,
      libraryUuid: row.libraryUuid ?? sym?.libraryUuid,
      name: sym?.name || row.uuid,
      description: sym?.description,
      properties: curateProperties(sym?.otherProperty),
    };
  } else if (libTypeCode === '4') {
    // ELIB_LibraryType.FOOTPRINT
    const fp = await safeAsync(
      () => host.lib_Footprint?.get?.(row.uuid, row.libraryUuid) ?? Promise.resolve(undefined),
      undefined,
    );
    libData = {
      kind: 'library_item',
      libraryType: 'footprint',
      uuid: row.uuid,
      libraryUuid: row.libraryUuid ?? fp?.libraryUuid,
      name: fp?.name || row.uuid,
      description: fp?.description,
      footprintName: fp?.name,
      properties: curateProperties(fp?.otherProperty),
    };
  } else {
    libData = {
      kind: 'library_item',
      libraryType: 'other',
      uuid: row.uuid,
      libraryUuid: row.libraryUuid,
      name: row.uuid,
      properties: {},
    };
  }

  return {
    scope: 'selection',
    target: {
      project_uuid: projectMeta?.projectUuid,
      project_name: projectMeta?.projectName,
      document_uuid: libData.uuid,
      document_name: libData.name,
      document_type: `library:${libData.libraryType}`,
      editor_domain: 'library',
      eda_version: edaVersion,
      is_client: safeCall(() => Boolean(host.sys_Environment?.isClient?.()), false),
    },
    selection: {
      kind: `library_${libData.libraryType}`,
      count: 1,
      primitive_ids: [libData.uuid],
      designators: [],
      nets: [],
      items_summary: libData.supplierId
        ? `${libData.name} (${libData.supplierId})`
        : libData.name,
    },
    library: libData,
    warnings,
  };
}
