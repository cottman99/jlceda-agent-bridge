import type { EdaHost } from '../src/types';

export interface MockEdaOptions {
  version?: string;
  mode?: 'v4.1' | 'v4.2' | 'v5';
  externalPermissionEnabled?: boolean;
  documentType?: number;
  documentUuid?: string;
  tabId?: string;
  projectName?: string;
  projectUuid?: string;
  sheetName?: string;
  pcbName?: string;
}

export interface RecordedCalls {
  clientUrlRequests: Array<{ url: string; method?: string; data?: string; options?: any }>;
  messageBusPublished: Array<{ topic: string; message: any }>;
  iframesOpened: Array<{ htmlFileName: string; width?: number; height?: number; id?: string; props?: any }>;
  shortcutsV41: Array<{ keys: string[]; title: string }>;
  shortcutsV42: Array<{ id: string; props: any }>;
  schMenuInserts: string[];
  pcbMenuInserts: string[];
  sysMenuInserts: string[];
  sysChangeMenus: Array<{ menuId: string; count: number }>;
  toasts: Array<{ message: string; level?: string }>;
  externalApis: Map<string, (...args: any[]) => any>;
  markersGenerated: Array<{ shapes: any[]; color: any; lineWidth?: number; zoom?: boolean }>;
  markersCleared: number;
  zoomRegions: Array<[number, number, number, number]>;
  zoomSelectedCount: number;
  crossProbeCalls: Array<{ domain: 'sch' | 'pcb'; components?: string[]; pins?: string[]; nets?: string[] }>;
  savedFiles: Array<{ uri: string; fileName?: string }>;
}

export function createMockEda(opts: MockEdaOptions = {}): {
  eda: EdaHost;
  calls: RecordedCalls;
  storage: Record<string, any>;
  busListeners: Map<string, Array<(msg: any) => void>>;
} {
  const mode = opts.mode ?? 'v4.1';
  const version =
    opts.version ?? (mode === 'v5' ? '5.0.12' : mode === 'v4.2' ? '4.2.10' : '4.1.126');
  const permOk = opts.externalPermissionEnabled ?? true;

  const storage: Record<string, any> = {};
  const busListeners = new Map<string, Array<(msg: any) => void>>();
  const calls: RecordedCalls = {
    clientUrlRequests: [],
    messageBusPublished: [],
    iframesOpened: [],
    shortcutsV41: [],
    shortcutsV42: [],
    schMenuInserts: [],
    pcbMenuInserts: [],
    sysMenuInserts: [],
    sysChangeMenus: [],
    toasts: [],
    externalApis: new Map(),
    markersGenerated: [],
    markersCleared: 0,
    zoomRegions: [],
    zoomSelectedCount: 0,
    crossProbeCalls: [],
    savedFiles: [],
  };

  const assertPerm = () => {
    if (!permOk) {
      throw new Error('需要使用者启用扩展的外部交互权限 (External Interaction Permission required)');
    }
  };

  const eda: EdaHost = {
    sys_Environment: {
      getEditorCurrentVersion: () => version,
      isClient: () => true,
      isWeb: () => false,
    } as any,

    sys_Storage: {
      getExtensionAllUserConfigs: () => ({ ...storage }),
      setExtensionAllUserConfigs: async (cfg: Record<string, any>) => {
        Object.assign(storage, cfg);
        return true;
      },
      clearExtensionAllUserConfigs: async () => {
        for (const k of Object.keys(storage)) delete storage[k];
        return true;
      },
    } as any,

    sys_Message: {
      showToastMessage: (message: string, level?: string) => {
        calls.toasts.push({ message, level });
      },
    } as any,

    sys_MessageBus: {
      publish: (topic: string, message: any) => {
        calls.messageBusPublished.push({ topic, message });
        const subs = busListeners.get(topic) ?? [];
        for (const cb of subs) cb(message);
      },
      subscribe: (topic: string, cb: (msg: any) => void) => {
        const list = busListeners.get(topic) ?? [];
        list.push(cb);
        busListeners.set(topic, list);
        return {
          cancel: () => {},
          running: () => true,
          execute: async (msg: any) => cb(msg),
        };
      },
    } as any,

    sys_IFrame: {
      openIFrame: async (
        htmlFileName: string,
        width?: number,
        height?: number,
        id?: string,
        props?: any,
      ) => {
        calls.iframesOpened.push({ htmlFileName, width, height, id, props });
        return true;
      },
      closeIFrame: async () => true,
    } as any,

    sys_ClientUrl: {
      request: async (url: string, method?: string, data?: string, options?: any) => {
        assertPerm();
        calls.clientUrlRequests.push({ url, method, data, options });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...(data ? JSON.parse(data) : {}),
            ok: true,
            clipboard_copied: true,
            copy_link: '[JLCEDA Mock](eda://c/abc123)',
          }),
          text: async () =>
            JSON.stringify({
              ok: true,
              clipboard_copied: true,
              copy_link: '[JLCEDA Mock](eda://c/abc123)',
            }),
        } as any;
      },
    } as any,

    sys_FileSystem: {
      readFileFromFileSystem: async (_uri: string) => {
        assertPerm();
        return undefined;
      },
      saveFileToFileSystem: async (uri: string, _data: any, fileName?: string) => {
        assertPerm();
        calls.savedFiles.push({ uri, fileName });
        return true;
      },
    } as any,

    sys_ExternalApi: {
      register: (ns: string, name: string, fn: (...args: any[]) => any) => {
        calls.externalApis.set(`${ns}.${name}`, fn);
      },
      unregister: (ns: string, name: string) => calls.externalApis.delete(`${ns}.${name}`),
    } as any,

    sys_ShortcutKey:
      mode === 'v4.1'
        ? ({
            registerShortcutKey: async (keys: string[], title: string) => {
              calls.shortcutsV41.push({ keys, title });
              return true;
            },
          } as any)
        : ({
            register: (id: string, props: any) => {
              calls.shortcutsV42.push({ id, props });
              return true;
            },
            registerShortcutKey: async (keys: string[], title: string) => {
              calls.shortcutsV41.push({ keys, title });
              return true;
            },
          } as any),

    // Strictly reproduce V4.1 ground-truth: sch_RightClickMenu & pcb_RightClickMenu are undefined in V4.1/V4.2!
    sch_RightClickMenu:
      mode === 'v5'
        ? ({
            insertMenuItem: async (target: string) => {
              assertPerm();
              calls.schMenuInserts.push(target);
              return true;
            },
          } as any)
        : undefined,

    pcb_RightClickMenu:
      mode === 'v5'
        ? ({
            insertMenuItem: async (target: string) => {
              assertPerm();
              calls.pcbMenuInserts.push(target);
              return true;
            },
          } as any)
        : undefined,

    sys_RightClickMenu:
      mode === 'v5'
        ? ({
            insertMenuItem: async (target: string) => {
              assertPerm();
              calls.sysMenuInserts.push(target);
              return true;
            },
            changeMenu: async (menuId: string, items: any[]) => {
              assertPerm();
              calls.sysChangeMenus.push({ menuId, count: items.length });
            },
          } as any)
        : ({
            changeMenu: async (menuId: string, items: any[]) => {
              assertPerm();
              calls.sysChangeMenus.push({ menuId, count: items.length });
            },
          } as any),

    dmt_SelectControl: {
      getCurrentDocumentInfo: async () => ({
        documentType: opts.documentType ?? 1,
        uuid: opts.documentUuid ?? 'doc-uuid-001',
        tabId: opts.tabId ?? 'tab-001',
        parentProjectUuid: opts.projectUuid ?? 'proj-uuid-001',
      }),
    } as any,

    dmt_Project: {
      getCurrentProjectInfo: async () => ({
        uuid: opts.projectUuid ?? 'proj-uuid-001',
        friendlyName: opts.projectName ?? 'USB-PD-Controller',
        name: opts.projectName ?? 'USB-PD-Controller',
      }),
    } as any,

    dmt_Schematic: {
      getCurrentSchematicPageInfo: async () => ({
        uuid: opts.documentUuid ?? 'doc-uuid-001',
        name: opts.sheetName ?? 'MainSheet',
        parentSchematicUuid: 'sch-uuid-001',
      }),
      getCurrentSchematicInfo: async () => ({
        uuid: 'sch-uuid-001',
        name: opts.sheetName ?? 'MainSheet',
      }),
    } as any,

    dmt_Pcb: {
      getCurrentPcbInfo: async () => ({
        uuid: opts.documentUuid ?? 'pcb-uuid-001',
        name: opts.pcbName ?? 'MainBoard',
        parentBoardName: opts.pcbName ?? 'MainBoard',
      }),
    } as any,

    dmt_EditorControl: {
      getCurrentRenderedAreaImage: async () => new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' }),
      generateIndicatorMarkers: async (shapes: any[], color: any, lineWidth?: number, zoom?: boolean) => {
        calls.markersGenerated.push({ shapes, color, lineWidth, zoom });
        return true;
      },
      removeIndicatorMarkers: async () => {
        calls.markersCleared += 1;
        return true;
      },
      zoomToRegion: async (left: number, right: number, top: number, bottom: number) => {
        calls.zoomRegions.push([left, right, top, bottom]);
        return true;
      },
      zoomToSelectedPrimitives: async () => {
        calls.zoomSelectedCount += 1;
        return { left: 0, right: 100, top: 100, bottom: 0 };
      },
    } as any,

    sch_SelectControl: {
      getAllSelectedPrimitives: async () => [],
      getAllSelectedPrimitives_PrimitiveId: async () => [],
      doSelectPrimitives: async () => true,
      doCrossProbeSelect: (components?: string[], pins?: string[], nets?: string[]) => {
        calls.crossProbeCalls.push({ domain: 'sch', components, pins, nets });
        return true;
      },
    } as any,

    pcb_SelectControl: {
      getAllSelectedPrimitives: async () => [],
      getAllSelectedPrimitives_PrimitiveId: async () => [],
      doSelectPrimitives: async () => true,
      doCrossProbeSelect: async (components?: string[], pins?: string[], nets?: string[]) => {
        calls.crossProbeCalls.push({ domain: 'pcb', components, pins, nets });
        return true;
      },
    } as any,

    sch_Event: {
      addMouseEventListener: () => {},
    } as any,

    pcb_Event: {
      addMouseEventListener: () => {},
    } as any,

    dmt_Event: {
      addEditorTabEventListener: () => {},
    } as any,
  };

  return { eda, calls, storage, busListeners };
}
