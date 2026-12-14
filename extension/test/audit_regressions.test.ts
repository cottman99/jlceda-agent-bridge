import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { discoverRuntimeConfig, openHudIFrame, saveBridgeSettings } from '../src/bridge';
import { extractPcbContext } from '../src/extractors/pcb';
import { extractSchematicContext } from '../src/extractors/schematic';
import { formatContextBundle } from '../src/formatter';
import {
  activate,
  captureCurrentContext,
  resetRuntimeStateForTesting,
  runCopyWorkflow,
} from '../src/index';
import { setEdaOverrideForTesting } from '../src/env';
import { DEFAULT_BRIDGE_SETTINGS } from '../src/types';
import { createMockEda } from './mock_eda';

describe('Audit regressions verified against live JLCEDA Pro V4.1.126', () => {
  it('resolves direct NetFlag pin nets, unresolved template names, and C? designators via sch_Netlist', async () => {
    const { eda } = createMockEda({ documentType: 1, sheetName: 'Sheet1' });

    const comp = {
      getState_PrimitiveType: () => 'Component',
      getState_PrimitiveId: () => 'bb396cf198b82722',
      getState_UniqueId: () => 'gge1',
      getState_Designator: () => 'C?',
      getState_Name: () => '={Manufacturer Part}',
      getState_ComponentType: () => 'part',
      getState_Footprint: () => ({ libraryUuid: 'lib1', uuid: 'fp1' }), // missing .name!
      getState_X: () => 500,
      getState_Y: () => 500,
      getState_OtherProperty: () => ({
        'LCSC Part Name': '0603',
        'Supplier Footprint': 'C0603',
      }),
    };
    const pins = [
      {
        getState_PrimitiveType: () => 'ComponentPin',
        getState_PrimitiveId: () => 'p1',
        getState_PinNumber: () => '1',
        getState_PinName: () => '1',
        getState_X: () => 480,
        getState_Y: () => 500,
      },
      {
        getState_PrimitiveType: () => 'ComponentPin',
        getState_PrimitiveId: () => 'p2',
        getState_PinNumber: () => '2',
        getState_PinName: () => '2',
        getState_X: () => 520,
        getState_Y: () => 500,
      },
    ];

    eda.sch_SelectControl = {
      getAllSelectedPrimitives: async () => [comp],
      getAllSelectedPrimitives_PrimitiveId: async () => ['bb396cf198b82722'],
    } as any;
    eda.sch_PrimitiveComponent = {
      getAll: async () => [comp],
      getAllPinsByPrimitiveId: async () => pins,
    } as any;
    eda.sch_PrimitiveWire = { getAll: async () => [] } as any;
    eda.sch_Netlist = {
      getNetlist: async () =>
        JSON.stringify({
          version: '2.0.0',
          components: {
            gge1: {
              props: {
                'Unique ID': 'gge1',
                Designator: 'C1',
                DeviceName: '0603',
                FootprintName: 'C0603',
                'Supplier Part': 'C9900021180',
                Name: '={Manufacturer Part}',
              },
              pinInfoMap: {
                '1': { name: '1', number: '1', net: 'SIG_ALPHA' },
                '2': { name: '2', number: '2', net: 'VCC_TEST' },
              },
            },
          },
          designRule: { netRule: { SIG_ALPHA: {}, VCC_TEST: {} } },
        }),
    } as any;

    const ctx = await extractSchematicContext(eda, {
      documentType: 'schematic(1)',
      name: 'Sheet1',
      isSymbolEditor: false,
    });

    expect(ctx.sch?.components).toHaveLength(1);
    const c = ctx.sch!.components[0];
    expect(c.designator).toBe('C1');
    expect(c.name).toBe('0603');
    expect(c.footprint).toBe('C0603');
    expect(c.supplierId).toBe('C9900021180');
    expect(c.pins.map((p) => p.net)).toEqual(['SIG_ALPHA', 'VCC_TEST']);
    expect(ctx.selection.nets).toEqual(['SIG_ALPHA', 'VCC_TEST']);
  });

  it('resolves parent component designator for selected ComponentPad and avoids short-net DRC false positives', async () => {
    const { eda } = createMockEda({ documentType: 3, pcbName: 'Board1' });
    const pad = {
      getState_PrimitiveType: () => 'ComponentPad',
      getState_PrimitiveId: () => 'pad_5',
      getState_PadNumber: () => '5',
      getState_ParentComponentPrimitiveId: () => 'comp_u3',
      getState_Net: () => 'A',
      getState_Layer: () => 1,
      getState_X: () => 1000,
      getState_Y: () => 2000,
    };

    eda.pcb_SelectControl = {
      getAllSelectedPrimitives: async () => [pad],
      getAllSelectedPrimitives_PrimitiveId: async () => ['pad_5'],
    } as any;
    eda.pcb_PrimitiveComponent = {
      get: async (id: string) =>
        id === 'comp_u3' ? { getState_Designator: () => 'U3' } : undefined,
      getAll: async () => [],
    } as any;
    eda.pcb_Drc = {
      getDrcResult: async () => ({
        state: 'checked',
        violations: [
          {
            ruleName: 'Clearance',
            errorType: 'TrackToPad',
            explanation: 'PAD clearance violation between VBAT and GND', // contains 'A' inside PAD/VBAT!
            obj1: 'VBAT',
            obj2: 'GND',
            position: { x: 9000, y: 9000 },
          },
          {
            ruleName: 'Width',
            errorType: 'MinWidth',
            explanation: 'Net A width below 4mil',
            obj1: 'other',
            obj2: 'other2',
            position: { x: 9000, y: 9000 },
          },
        ],
      }),
    } as any;

    const ctx = await extractPcbContext(eda, {
      documentType: 'pcb(3)',
      name: 'Board1',
      isFootprintEditor: false,
    });

    expect(ctx.pcb?.pads[0].parentDesignator).toBe('U3');
    expect(ctx.selection.designators).toContain('U3');
    expect(ctx.pcb?.drcViolations).toHaveLength(1);
    expect(ctx.pcb?.drcViolations[0].ruleName).toBe('Width');

    const bundle = formatContextBundle(ctx);
    expect(bundle.standaloneText).toContain('U3.5(');
  });

  it('discovers Windows vnext-server.json using api_url and parent of getDocumentsPath without failing on ~', async () => {
    const { eda } = createMockEda({ externalPermissionEnabled: true });
    const attempted: string[] = [];
    eda.sys_FileSystem = {
      getDocumentsPath: async () => 'C:\\Users\\alice\\Documents',
      readFileFromFileSystem: async (uri: string) => {
        attempted.push(uri);
        if (uri === 'C:\\Users\\alice\\.eda-bridge-runtime\\vnext-server.json') {
          return {
            text: async () =>
              JSON.stringify({
                api_url: 'http://127.0.0.1:56599',
                token: 'secret-token',
              }),
          };
        }
        throw new Error('ENOENT');
      },
    } as any;

    const discovered = await discoverRuntimeConfig(eda, {
      ...DEFAULT_BRIDGE_SETTINGS,
      autoDiscoverRuntime: true,
    });
    expect(discovered).toEqual({
      url: 'http://127.0.0.1:56599',
      token: 'secret-token',
      source: 'vnext-server.json',
    });
    expect(attempted[0]).toBe('C:\\Users\\alice\\.eda-bridge-runtime\\vnext-server.json');
  });

  it('reuses existing HUD iframe via showIFrame and never subscribes to mouse move events', async () => {
    resetRuntimeStateForTesting();
    const { eda } = createMockEda({ mode: 'v4.1' });
    const schEvTypes: string[] = [];
    const pcbEvTypes: string[] = [];
    let showCalls = 0;
    let openCalls = 0;

    eda.sch_Event = {
      addMouseEventListener: (_id: string, type: string) => {
        schEvTypes.push(type);
      },
    } as any;
    eda.pcb_Event = {
      addMouseEventListener: (_id: string, type: string) => {
        pcbEvTypes.push(type);
      },
    } as any;
    eda.sys_IFrame = {
      isIFrameAlreadyExist: async () => true,
      showIFrame: async () => {
        showCalls += 1;
        return true;
      },
      openIFrame: async () => {
        openCalls += 1;
        return true;
      },
    } as any;

    setEdaOverrideForTesting(eda);
    try {
      activate('onStartupFinished');
      expect(schEvTypes).toEqual(['selected', 'clearSelected']);
      expect(pcbEvTypes).toEqual(['selected', 'clearSelected']);
      expect(pcbEvTypes).not.toContain('all');
      expect(pcbEvTypes).not.toContain('move');

      const ok = await openHudIFrame(eda);
      expect(ok).toBe(true);
      expect(showCalls).toBe(1);
      expect(openCalls).toBe(0);
    } finally {
      setEdaOverrideForTesting(null);
      resetRuntimeStateForTesting();
    }
  });

  it('routes PCB 3D/2D preview tabs away from editable PCB primitive APIs', async () => {
    const { eda } = createMockEda({ documentType: 15, pcbName: 'Board3D' });
    let pcbSelCalled = false;
    eda.pcb_SelectControl = {
      getAllSelectedPrimitives: async () => {
        pcbSelCalled = true;
        throw new Error('Forbidden in 3D preview');
      },
    } as any;

    const bundle = await captureCurrentContext(eda);
    expect(pcbSelCalled).toBe(false);
    expect(bundle.contextRef.editor).toBe('project');
    expect(bundle.contextRef.eda).toBe('jlceda');
  });

  it('never fabricates nets for unconnected pins sharing a duplicate pin name', async () => {
    const { eda } = createMockEda({ documentType: 1, sheetName: 'PowerSheet' });
    const comp = {
      getState_PrimitiveType: () => 'Component',
      getState_PrimitiveId: () => 'comp_u1',
      getState_UniqueId: () => 'gge_u1',
      getState_Designator: () => 'U1',
      getState_Name: () => 'LDO_DUAL_VDD',
      getState_ComponentType: () => 'part',
      getState_X: () => 100,
      getState_Y: () => 100,
    };
    const pins = [
      {
        getState_PrimitiveType: () => 'ComponentPin',
        getState_PrimitiveId: () => 'p1',
        getState_PinNumber: () => '1',
        getState_PinName: () => 'VDD',
        getState_X: () => 80,
        getState_Y: () => 100,
      },
      {
        getState_PrimitiveType: () => 'ComponentPin',
        getState_PrimitiveId: () => 'p2',
        getState_PinNumber: () => '2',
        getState_PinName: () => 'VDD',
        getState_X: () => 120,
        getState_Y: () => 100,
      },
    ];
    eda.sch_SelectControl = {
      getAllSelectedPrimitives: async () => [comp],
      getAllSelectedPrimitives_PrimitiveId: async () => ['comp_u1'],
    } as any;
    eda.sch_PrimitiveComponent = {
      getAll: async () => [comp],
      getAllPinsByPrimitiveId: async () => pins,
    } as any;
    eda.sch_PrimitiveWire = { getAll: async () => [] } as any;
    eda.sch_Netlist = {
      getNetlist: async () =>
        JSON.stringify({
          version: '2.0.0',
          components: {
            gge_u1: {
              props: { 'Unique ID': 'gge_u1', Designator: 'U1', DeviceName: 'LDO_DUAL_VDD' },
              pinInfoMap: {
                '1': { name: 'VDD', number: '1', net: 'VCC' },
                '2': { name: 'VDD', number: '2', net: '' },
              },
            },
          },
          designRule: { netRule: { VCC: {} } },
        }),
    } as any;

    const ctx = await extractSchematicContext(eda, {
      documentType: 'schematic(1)',
      name: 'PowerSheet',
      isSymbolEditor: false,
    });

    const u1 = ctx.sch!.components[0];
    expect(u1.pins.find((p) => p.pinNumber === '1')?.net).toBe('VCC');
    expect(u1.pins.find((p) => p.pinNumber === '2')?.net).toBeUndefined();

    const bundle = formatContextBundle(ctx);
    expect(bundle.standaloneText).toContain('1:VDD=VCC');
    expect(bundle.standaloneText).not.toContain('2:VDD=VCC');
  });

  it('opens HUD fallback and warns instead of reporting copied when runtime clipboard write fails', async () => {
    resetRuntimeStateForTesting();
    const { eda, calls } = createMockEda({ externalPermissionEnabled: true });
    let iframeOpens = 0;

    await saveBridgeSettings(eda, {
      outputMode: 'connected',
      runtimeUrl: 'http://127.0.0.1:18765',
      runtimeToken: 'tok-123',
      autoDiscoverRuntime: false,
    });
    eda.sys_IFrame = {
      isIFrameAlreadyExist: async () => false,
      openIFrame: async () => {
        iframeOpens += 1;
        return true;
      },
    } as any;
    eda.sys_ClientUrl = {
      request: async (_url: string, _method: string, data: string) => ({
        ok: true,
        status: 200,
        json: async () => ({
          ...JSON.parse(data),
          clipboard_copied: false,
          copy_link: '[JLCEDA · Sheet1](eda://c/abc123)',
        }),
      }),
    } as any;

    try {
      const result = await runCopyWorkflow(eda);
      expect(result.mode).toBe('connected');
      expect(result.deliveredToRuntime).toBe(true);
      expect(result.clipboardCopied).toBe(false);
      expect(result.hudOpened).toBe(true);
      expect(iframeOpens).toBe(1);
      expect(
        calls.toasts.some((t) => t.level === 'warn' && t.message.includes('未复制卡片')),
      ).toBe(true);
      expect(calls.toasts.some((t) => t.message.startsWith('已复制'))).toBe(false);
      expect(
        calls.messageBusPublished.some(
          (p) => p.topic.endsWith('payload') && p.message?.autoCopy === false,
        ),
      ).toBe(true);
    } finally {
      resetRuntimeStateForTesting();
    }
  });

  it('preserves dirty HUD settings inputs across state refreshes', () => {
    const hudHtml = fs.readFileSync(
      path.resolve(__dirname, '..', 'iframe', 'hud.html'),
      'utf8',
    );
    expect(hudHtml).toContain('let settingsDirty = false;');
    expect(hudHtml).toContain('if (!settingsDirty && (!settingsOpen || !settingsHydrated))');
    expect(hudHtml).toContain('settingsDirty = false;');
  });
});

it.each([undefined, {}, { uuid: '   ' }])('stops the library command on an invalid row %j', async (row) => {
  const { eda, calls } = createMockEda({ documentType: 3 });
  Object.assign(eda, { lib_SelectControl: { getSelectedLibraryRowInfo: async () => row } });
  await expect(runCopyWorkflow(eda, { preferLibrary: true })).rejects.toThrow('底部库');
  expect(calls.clientUrlRequests).toHaveLength(0);
  expect(calls.iframesOpened).toHaveLength(0);
});
