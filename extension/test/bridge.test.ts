import { buildSync } from 'esbuild';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUS_TOPIC_PAYLOAD,
  HUD_HTML_PATH,
  deliverContext,
  discoverRuntimeConfig,
  saveBridgeSettings,
} from '../src/bridge';
import { setEdaOverrideForTesting } from '../src/env';
import { formatContextBundle } from '../src/formatter';
import {
  activate,
  copyForAi,
  copyForAiWithImage,
  resetRuntimeStateForTesting,
} from '../src/index';
import type { ExtractedContext } from '../src/types';
import { DEFAULT_BRIDGE_SETTINGS } from '../src/types';
import { createMockEda } from './mock_eda';

it('activates when Pro injects eda as a lexical binding only', () => {
  const { eda, calls } = createMockEda({ mode: 'v4.1' });
  const bundle = buildSync({
    entryPoints: ['src/index.ts'],
    format: 'iife',
    globalName: 'extension',
    bundle: true,
    write: false,
  }).outputFiles[0].text;
  const code = 'const eda = injected;\n' + bundle + '\nextension.activate();';
  runInNewContext(code, { injected: eda, setTimeout, clearTimeout });
  expect(calls.externalApis.has('jlcedaCopyForAi.captureCurrent')).toBe(true);
});

afterEach(() => {
  setEdaOverrideForTesting(null);
  resetRuntimeStateForTesting();
});

function sampleBundle() {
  const extracted: ExtractedContext = {
    scope: 'selection',
    target: {
      project_uuid: 'proj-99',
      project_name: 'AudioAmp',
      document_uuid: 'sheet-99',
      document_name: 'InputStage',
      document_type: 'schematic(1)',
      editor_domain: 'sch',
      tab_id: 'tab-99',
      eda_version: '4.1.126',
      is_client: true,
    },
    selection: {
      kind: 'sch_selection',
      count: 1,
      primitive_ids: ['u1_id'],
      designators: ['U1'],
      nets: ['IN_L', 'GND'],
      bbox: { min_x: 100, min_y: 100, max_x: 200, max_y: 200, unit: '10mil' },
      items_summary: '1 comp, 2 net',
    },
    sch: {
      kind: 'sch_selection',
      components: [
        {
          primitiveId: 'u1_id',
          designator: 'U1',
          name: 'OPA1656IDR',
          supplierId: 'C2682590',
          footprint: 'SOIC-8',
          x: 150,
          y: 150,
          pins: [
            { pinNumber: '1', pinName: 'OUTA', net: 'IN_L' },
            { pinNumber: '4', pinName: 'V-', net: 'GND' },
          ],
        },
      ],
      wires: [],
      nets: ['IN_L', 'GND'],
      neighbors: [],
      symbolPins: [],
      drcErrors: [],
    },
    warnings: [],
  };
  return formatContextBundle(extracted, '2026-12-09T08:30:00.000Z');
}

describe('Bridge delivery (Connected vs Standalone) & External API', () => {
  it('reads fresh loopback credentials on each copy and never switches servers on pairing failure', async () => {
    const { eda } = createMockEda({ mode: 'v4.1', externalPermissionEnabled: true });
    const runtimeStateFile = '/home/demo/.eda-bridge-runtime/jlceda-codex.json';
    const settings = { ...DEFAULT_BRIDGE_SETTINGS, runtimeStateFile, runtimeToken: 'old' };
    let url = 'http://127.0.0.1:44123';
    let token = 'first';
    eda.sys_FileSystem = {
      readFileFromFileSystem: async (path: string) =>
        path === runtimeStateFile ? { text: async () => JSON.stringify({ url, token }) } : undefined,
    } as any;
    expect(await discoverRuntimeConfig(eda, settings)).toMatchObject({ url, token });
    url = 'http://127.0.0.1:55123';
    token = 'second';
    expect(await discoverRuntimeConfig(eda, settings)).toMatchObject({ url, token });
    url = 'https://example.org';
    expect(await discoverRuntimeConfig(eda, settings)).toBeUndefined();
  });

  it.each([{}, { clipboard_copied: false }, { id: 'wrong', clipboard_copied: true }])(
    'does not silently copy text without confirmation of the current selection %o', async (reply) => {
      const { eda } = createMockEda({ mode: 'v4.1', externalPermissionEnabled: true });
      const bundle = sampleBundle();
      eda.sys_ClientUrl = {
        request: async () => ({ ok: true, json: async () => ({ ...bundle.contextRef, ...reply }) }),
      } as any;
      const { hudPayload } = await deliverContext(eda, bundle, {
        ...DEFAULT_BRIDGE_SETTINGS, outputMode: 'connected', runtimeToken: 'test',
      });
      expect(hudPayload.clipboardCopied).toBe(false);
      expect(hudPayload.autoCopy).toBe(false);
    },
  );

  it('dispatches in Connected Mode to POST /v1/contexts with Bearer token, full schema, and copy_to_clipboard: true', async () => {
    const { eda, calls } = createMockEda({ mode: 'v4.1', externalPermissionEnabled: true });
    const settings = await saveBridgeSettings(eda, {
      outputMode: 'connected',
      runtimeUrl: 'http://127.0.0.1:18765/',
      runtimeToken: 'secret-token-xyz',
      atomicBackupPath: '/tmp/jlceda-backup',
    });

    const bundle = sampleBundle();
    const { result } = await deliverContext(eda, bundle, settings);

    expect(result.mode).toBe('connected');
    expect(result.deliveredToRuntime).toBe(true);
    expect(result.clipboardCopied).toBe(true);
    expect(result.backupWritten).toBe(true);
    expect(calls.savedFiles).toHaveLength(1);
    expect(calls.clientUrlRequests).toHaveLength(1);

    const req = calls.clientUrlRequests[0];
    expect(req.url).toBe('http://127.0.0.1:18765/v1/contexts');
    expect(req.method).toBe('POST');
    expect(req.options.headers.Authorization).toBe('Bearer secret-token-xyz');

    const sentBody = JSON.parse(req.data!);
    expect(sentBody.schema).toBe('eda.context-ref/v1');
    expect(sentBody.copy_to_clipboard).toBe(true);
    expect(sentBody.id).toBe(bundle.contextRef.id);
    expect(sentBody.uri).toBe(`eda://c/${bundle.contextRef.id}`);
    expect(sentBody.markdown).toBe(`[${sentBody.label}](${sentBody.uri})`);
    expect(sentBody.eda).toBe('jlceda-sch');
    expect(sentBody.hostname).toBe('localhost');
    expect(sentBody.workspace_or_project).toBe('AudioAmp');
    expect(sentBody.design_or_cellview).toBe('InputStage');
    expect(sentBody.editor).toBe('schematic');
    expect(Array.isArray(sentBody.selection)).toBe(true);
    expect(Array.isArray(sentBody.branch_items)).toBe(true);
    expect(sentBody.bbox_uu).toEqual([100, 100, 200, 200]);
    expect(sentBody.summary).toContain('OPA1656IDR');
    expect(sentBody.details).toBeDefined();
  });

  it('auto-discovers runtime URL & token from ~/.eda-bridge-runtime/vnext-server.json when opted in', async () => {
    const { eda } = createMockEda({ mode: 'v4.1', externalPermissionEnabled: true });
    eda.sys_FileSystem = {
      readFileFromFileSystem: async (uri: string) => {
        if (uri === '~/.eda-bridge-runtime/vnext-server.json') {
          return {
            text: async () =>
              JSON.stringify({ url: 'http://127.0.0.1:19999', token: 'auto-token-999' }),
          };
        }
        return undefined;
      },
    } as any;

    const discovered = await discoverRuntimeConfig(eda, {
      ...DEFAULT_BRIDGE_SETTINGS,
      runtimeToken: '',
      autoDiscoverRuntime: true,
    });
    expect(discovered).toEqual({
      url: 'http://127.0.0.1:19999',
      token: 'auto-token-999',
      source: 'vnext-server.json',
    });
  });

  it('operates in zero-permission Standalone Mode by default via MessageBus + modeless Mini-HUD IFrame', async () => {
    const { eda, calls } = createMockEda({ mode: 'v4.1', externalPermissionEnabled: false });
    const bundle = sampleBundle();

    const { result, hudPayload } = await deliverContext(eda, bundle, DEFAULT_BRIDGE_SETTINGS);

    expect(result.mode).toBe('standalone');
    expect(result.deliveredToRuntime).toBe(false);
    expect(result.hudOpened).toBe(true);
    expect(calls.clientUrlRequests).toHaveLength(0);
    expect(calls.iframesOpened).toHaveLength(1);
    expect(calls.iframesOpened[0].htmlFileName).toBe(HUD_HTML_PATH);
    expect(calls.iframesOpened[0].props.grayscaleMask).toBe(false);
    expect(calls.iframesOpened[0].props.minimizeButton).toBe(true);

    const busPub = calls.messageBusPublished.find((m) => m.topic === BUS_TOPIC_PAYLOAD);
    expect(busPub).toBeDefined();
    expect(busPub!.message.mode).toBe('standalone');
    expect(hudPayload.autoCopy).toBe(true);
  });

  it('falls back cleanly to Standalone HUD when External Interaction Permission is blocked in Connected Mode', async () => {
    const { eda, calls } = createMockEda({ mode: 'v4.1', externalPermissionEnabled: false });
    const settings = {
      ...DEFAULT_BRIDGE_SETTINGS,
      outputMode: 'connected' as const,
      runtimeToken: 'tok-1',
    };

    const { result } = await deliverContext(eda, sampleBundle(), settings);
    expect(result.mode).toBe('standalone');
    expect(result.hudOpened).toBe(true);
    expect(result.note).toContain('外部交互权限');
    expect(calls.iframesOpened).toHaveLength(1);
  });

  it('activates cleanly, wires jlcedaCopyForAi External API (captureCurrent, highlight, locate, clearMarkers, status), and captures viewport PNG', async () => {
    const { eda, calls } = createMockEda({ mode: 'v4.1', documentType: 3, pcbName: 'RfBoard' });
    setEdaOverrideForTesting(eda);

    activate('onStartupFinished');

    expect(calls.externalApis.has('jlcedaCopyForAi.captureCurrent')).toBe(true);
    expect(calls.externalApis.has('jlcedaCopyForAi.highlight')).toBe(true);
    expect(calls.externalApis.has('jlcedaCopyForAi.locate')).toBe(true);
    expect(calls.externalApis.has('jlcedaCopyForAi.clearMarkers')).toBe(true);
    expect(calls.externalApis.has('jlcedaCopyForAi.status')).toBe(true);

    const status = calls.externalApis.get('jlcedaCopyForAi.status')!();
    expect(status.version).toBe('0.6.3');
    expect(status.edaVersion).toBe('4.1.126');

    const highlightRes = await calls.externalApis.get('jlcedaCopyForAi.highlight')!({
      bbox: [100, 200, 500, 600],
      zoom: true,
    });
    expect(highlightRes.ok).toBe(true);
    expect(calls.markersGenerated).toHaveLength(1);
    expect(calls.zoomRegions).toHaveLength(1);

    const locateRes = await calls.externalApis.get('jlcedaCopyForAi.locate')!({
      components: ['U1'],
      nets: ['RF_OUT'],
    });
    expect(locateRes.ok).toBe(true);
    expect(calls.crossProbeCalls).toHaveLength(1);
    expect(calls.crossProbeCalls[0].domain).toBe('pcb');
    expect(calls.zoomSelectedCount).toBe(1);

    const clearRes = await calls.externalApis.get('jlcedaCopyForAi.clearMarkers')!();
    expect(clearRes.ok).toBe(true);
    expect(calls.markersCleared).toBe(1);

    // End-to-end copyForAi & copyForAiWithImage
    const res1 = await copyForAi();
    expect(res1.contextRef.schema).toBe('eda.context-ref/v1');

    const resImg = await copyForAiWithImage();
    expect(typeof resImg.contextRef.details.image_png_base64).toBe('string');
    expect((resImg.contextRef.details.image_png_base64 as string).length).toBeGreaterThan(8);
  });
});
