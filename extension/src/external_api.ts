import { getEdaVersion, safeAsync } from './env';
import type { CaptureOptions, EdaHost, FormattedContextBundle, MenuRegistrationReport } from './types';

export const EXTERNAL_API_NAMESPACE = 'jlcedaCopyForAi';

export interface HighlightParams {
  markers?: Array<{
    type?: 'point' | 'circle' | 'line' | 'arc' | 'rectangle';
    x?: number;
    y?: number;
    r?: number;
    left?: number;
    right?: number;
    top?: number;
    bottom?: number;
    startX?: number;
    startY?: number;
    endX?: number;
    endY?: number;
  }>;
  bbox?: [number, number, number, number];
  x?: number;
  y?: number;
  radius?: number;
  color?: { r: number; g: number; b: number; alpha: number };
  lineWidth?: number;
  zoom?: boolean;
  tabId?: string;
}

export interface LocateParams {
  components?: string[];
  pins?: string[];
  nets?: string[];
  primitiveIds?: string[];
  domain?: 'sch' | 'pcb' | 'auto';
  highlight?: boolean;
  select?: boolean;
  zoom?: boolean;
}

export interface ExternalApiHandlers {
  captureCurrent: (options?: CaptureOptions) => Promise<FormattedContextBundle>;
  getStatus: () => {
    version: string;
    edaVersion: string;
    mode: string;
    hasV5RightClickApi: boolean;
    lastContextUri?: string;
    menuReport?: MenuRegistrationReport;
  };
}

export function registerExternalApis(
  host: EdaHost,
  handlers: ExternalApiHandlers,
): { registered: string[]; available: boolean } {
  const api = host.sys_ExternalApi;
  if (!api || typeof api.register !== 'function') {
    return { registered: [], available: false };
  }

  const registered: string[] = [];

  const safeRegister = (
    name: string,
    fn: (...args: any[]) => any,
    help: ISYS_ExternalApiHelp,
  ) => {
    try {
      api.register(EXTERNAL_API_NAMESPACE, name, fn, help);
      registered.push(name);
    } catch {
      // Ignore duplicate registration or sandbox restrictions.
    }
  };

  safeRegister(
    'captureCurrent',
    async (options?: CaptureOptions) => {
      const bundle = await handlers.captureCurrent({
        ...options,
        source: 'external_api',
      });
      return {
        contextRef: bundle.contextRef,
        standaloneText: bundle.standaloneText,
        estimatedTokens: bundle.estimatedTokens,
      };
    },
    {
      title: 'Capture current JLCEDA selection for AI',
      description: 'Extracts the active schematic, PCB, symbol, footprint, or library selection into eda.context-ref/v1.',
      params: [{ name: 'options', type: 'CaptureOptions', required: false }],
      returns: { type: 'object', description: '{ contextRef, standaloneText, estimatedTokens }' },
    },
  );

  safeRegister(
    'highlight',
    async (params: HighlightParams = {}) => {
      const ctrl = host.dmt_EditorControl;
      if (!ctrl?.generateIndicatorMarkers) {
        return { ok: false, reason: 'dmt_EditorControl.generateIndicatorMarkers unavailable' };
      }

      const shapes: Array<IDMT_IndicatorMarkerShape> = [];
      if (Array.isArray(params.markers) && params.markers.length > 0) {
        for (const m of params.markers) {
          shapes.push({
            type: (m.type ?? 'circle') as EDMT_IndicatorMarkerType,
            x: m.x,
            y: m.y,
            r: m.r,
            left: m.left,
            right: m.right,
            top: m.top,
            bottom: m.bottom,
            startX: m.startX,
            startY: m.startY,
            endX: m.endX,
            endY: m.endY,
          });
        }
      } else if (Array.isArray(params.bbox) && params.bbox.length === 4) {
        const [minX, minY, maxX, maxY] = params.bbox;
        shapes.push({
          type: 'rectangle' as EDMT_IndicatorMarkerType,
          left: minX,
          right: maxX,
          bottom: minY,
          top: maxY,
        });
      } else if (typeof params.x === 'number' && typeof params.y === 'number') {
        shapes.push({
          type: 'circle' as EDMT_IndicatorMarkerType,
          x: params.x,
          y: params.y,
          r: params.radius ?? 80,
        });
      }

      if (shapes.length === 0) {
        return { ok: false, reason: 'No valid markers, bbox, or (x,y) coordinates provided' };
      }

      const color = params.color ?? { r: 56, g: 206, b: 242, alpha: 0.92 };
      const lineWidth = params.lineWidth ?? 3;
      const shouldZoom = params.zoom ?? true;

      const ok = await safeAsync(
        () => ctrl.generateIndicatorMarkers(shapes, color, lineWidth, shouldZoom, params.tabId),
        false,
      );

      if (shouldZoom && Array.isArray(params.bbox) && params.bbox.length === 4 && ctrl.zoomToRegion) {
        const [minX, minY, maxX, maxY] = params.bbox;
        const padX = Math.max(80, (maxX - minX) * 0.25);
        const padY = Math.max(80, (maxY - minY) * 0.25);
        await safeAsync(
          () => ctrl.zoomToRegion(minX - padX, maxX + padX, maxY + padY, minY - padY, params.tabId),
          false,
        );
      }

      return { ok, markerCount: shapes.length };
    },
    {
      title: 'Highlight markers on active canvas',
      description: 'Draws indicator markers using dmt_EditorControl.generateIndicatorMarkers and optionally zooms to region.',
      params: [{ name: 'params', type: 'HighlightParams', required: true }],
      returns: { type: 'object', description: '{ ok, markerCount }' },
    },
  );

  safeRegister(
    'locate',
    async (params: LocateParams = {}) => {
      const doc = await safeAsync(
        () => host.dmt_SelectControl?.getCurrentDocumentInfo?.() ?? Promise.resolve(undefined),
        undefined,
      );
      const isPcbDoc =
        params.domain === 'pcb' ||
        (params.domain !== 'sch' && (doc?.documentType === 3 || doc?.documentType === 4));

      const highlight = params.highlight ?? true;
      const select = params.select ?? true;
      let ok = false;

      if (Array.isArray(params.primitiveIds) && params.primitiveIds.length > 0) {
        if (isPcbDoc && host.pcb_SelectControl?.doSelectPrimitives) {
          ok = await safeAsync(
            () => host.pcb_SelectControl!.doSelectPrimitives(params.primitiveIds!),
            false,
          );
        } else if (host.sch_SelectControl?.doSelectPrimitives) {
          ok = await safeAsync(
            () => host.sch_SelectControl!.doSelectPrimitives(params.primitiveIds!),
            false,
          );
        }
      } else if (isPcbDoc && host.pcb_SelectControl?.doCrossProbeSelect) {
        ok = await safeAsync(
          () =>
            host.pcb_SelectControl!.doCrossProbeSelect(
              params.components,
              params.pins,
              params.nets,
              highlight,
              select,
            ),
          false,
        );
      } else if (host.sch_SelectControl?.doCrossProbeSelect) {
        ok = Boolean(
          host.sch_SelectControl.doCrossProbeSelect(
            params.components,
            params.pins,
            params.nets,
            highlight,
            select,
          ),
        );
      }

      if (ok && (params.zoom ?? true) && host.dmt_EditorControl?.zoomToSelectedPrimitives) {
        await safeAsync(() => host.dmt_EditorControl!.zoomToSelectedPrimitives(), false);
      }

      return { ok, domain: isPcbDoc ? 'pcb' : 'sch' };
    },
    {
      title: 'Locate and cross-probe select design objects',
      description: 'Selects/cross-probes components, pins, nets, or primitive IDs and zooms viewport.',
      params: [{ name: 'params', type: 'LocateParams', required: true }],
      returns: { type: 'object', description: '{ ok, domain }' },
    },
  );

  safeRegister(
    'clearMarkers',
    async (tabId?: string) => {
      if (!host.dmt_EditorControl?.removeIndicatorMarkers) {
        return { ok: false };
      }
      const ok = await safeAsync(
        () => host.dmt_EditorControl!.removeIndicatorMarkers(tabId),
        false,
      );
      return { ok };
    },
    {
      title: 'Clear canvas indicator markers',
      description: 'Removes all indicator markers on the specified or active tab.',
      params: [{ name: 'tabId', type: 'string', required: false }],
      returns: { type: 'object', description: '{ ok }' },
    },
  );

  safeRegister(
    'status',
    () => ({
      ...handlers.getStatus(),
      edaVersion: getEdaVersion(host),
    }),
    {
      title: 'Inspect Copy for AI extension status',
      description: 'Returns extension version, detected EDA version, mode, and menu registration summary.',
      returns: { type: 'object', description: 'Status snapshot' },
    },
  );

  return { registered, available: true };
}
