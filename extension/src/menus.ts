import { formatError, isExternalPermissionError } from './env';
import type { EdaHost, MenuRegistrationReport } from './types';

/**
 * All 24 ESCH_RightClickMenuTarget values verified in @jlceda/pro-api-types@0.4.33.
 */
export const SCH_RIGHT_CLICK_TARGETS: ReadonlyArray<ESCH_RightClickMenuTarget> = [
  'canvas',
  'symbol',
  'blockSymbol',
  'pin',
  'wire',
  'bus',
  'busEntry',
  'netLabel',
  'netPort',
  'netFlag',
  'noConnect',
  'offPageConnector',
  'diffPairsFlag',
  'shortSymbol',
  'harnessConnector',
  'harnessEntry',
  'signalHarness',
  'text',
  'name',
  'property',
  'table',
  'tableCell',
  'controlDot',
  'others',
] as unknown as ReadonlyArray<ESCH_RightClickMenuTarget>;

/**
 * All 15 EPCB_RightClickMenuTarget values verified in @jlceda/pro-api-types@0.4.33.
 */
export const PCB_RIGHT_CLICK_TARGETS: ReadonlyArray<EPCB_RightClickMenuTarget> = [
  'canvasBlank',
  'selectComponent',
  'selectPad',
  'selectTrack',
  'selectVia',
  'selectRatline',
  'select2DLine',
  'selectText',
  'selectImage',
  'selectBlend',
  'drawTrack',
  'drawPolygon',
  'drawVia',
  'drawPad',
  'modifyPolygon',
] as unknown as ReadonlyArray<EPCB_RightClickMenuTarget>;

/**
 * All 7 live bottom-panel library ESYS_RightClickMenuTarget values (omitting the 3
 * unimplemented leftTree* placeholders noted as returning false/empty in SDK docs).
 */
export const SYS_RIGHT_CLICK_TARGETS: ReadonlyArray<ESYS_RightClickMenuTarget> = [
  'bottomPanelDeviceListItem',
  'bottomPanelSymbolListItem',
  'bottomPanelFootprintListItem',
  'bottomPanelCbbListItem',
  'bottomPanel3DModelListItem',
  'bottomPanelPanelLibraryListItem',
  'bottomPanelSimulationModelListItem',
] as unknown as ReadonlyArray<ESYS_RightClickMenuTarget>;

export const SHORTCUT_EDITOR_RANGES: Array<ESYS_ShortcutKeyEffectiveEditorRange> = [
  2, // SCHEMATIC_PAGE
  3, // SYMBOL
  4, // PCB
  5, // FOOTPRINT
  7, // PCB_3D_PREVIEW
  8, // PCB_2D_PREVIEW
  12, // SIMULATION_SCHEMATIC_PAGE_NGSPICE
  13, // SIMULATION_SCHEMATIC_PAGE_SIMULIDE
] as unknown as Array<ESYS_ShortcutKeyEffectiveEditorRange>;

export const SHORTCUT_EDITOR_SCENES: Array<ESYS_ShortcutKeyEffectiveEditorScene> = [
  1, // EDITOR
  2, // CANVAS_SELECTED
  3, // CANVAS_NOT_SELECT
] as unknown as Array<ESYS_ShortcutKeyEffectiveEditorScene>;

export function hasV5RightClickSupport(host: EdaHost): boolean {
  return (
    typeof host.sch_RightClickMenu?.insertMenuItem === 'function' ||
    typeof host.pcb_RightClickMenu?.insertMenuItem === 'function' ||
    typeof host.sys_RightClickMenu?.insertMenuItem === 'function'
  );
}

export async function registerCopyShortcut(
  host: EdaHost,
  onTrigger: () => void | Promise<void>,
): Promise<{ ok: boolean; api: 'v4.2-register' | 'v4.1-registerShortcutKey' | 'unavailable'; error?: string }> {
  const keys: TSYS_ShortcutKeys = ['CONTROL', 'SHIFT', 'C'];
  const api = host.sys_ShortcutKey;
  if (!api) {
    return { ok: false, api: 'unavailable', error: 'sys_ShortcutKey is unavailable' };
  }

  // EDA V4.2+ path: synchronous `register(id, props)`
  if (typeof api.register === 'function') {
    try {
      const ok = Boolean(
        api.register('copyForAi', {
          shortcutKey: keys,
          title: 'Copy for AI (当前选区)',
          remark: '将当前选区提取为高密度 AI 上下文或 eda://c/<id> 胶囊',
          range: SHORTCUT_EDITOR_RANGES,
          scene: SHORTCUT_EDITOR_SCENES,
          callFn: onTrigger,
        }),
      );
      return { ok, api: 'v4.2-register' };
    } catch (err) {
      // Fall through to V4.1 legacy API if V4.2 register failed unexpectedly.
      if (typeof api.registerShortcutKey !== 'function') {
        return { ok: false, api: 'v4.2-register', error: formatError(err) };
      }
    }
  }

  // EDA V4.1.x path: async `registerShortcutKey(keys, title, cb, docTypes, scenes)`
  if (typeof api.registerShortcutKey === 'function') {
    try {
      const ok = Boolean(
        await api.registerShortcutKey(
          keys,
          'Copy for AI (当前选区)',
          () => onTrigger(),
          SHORTCUT_EDITOR_RANGES,
          SHORTCUT_EDITOR_SCENES,
        ),
      );
      return { ok, api: 'v4.1-registerShortcutKey' };
    } catch (err) {
      return { ok: false, api: 'v4.1-registerShortcutKey', error: formatError(err) };
    }
  }

  return { ok: false, api: 'unavailable', error: 'No shortcut registration method available' };
}

function buildV5PrimaryMenuItem(idPrefix: string, isLibraryPanel: boolean): ISYS_RightClickMenuItem {
  return {
    id: `${idPrefix}_copyForAi`,
    title: isLibraryPanel ? 'Copy for AI (当前器件/库项)' : 'Copy for AI',
    hotkeyText: isLibraryPanel ? undefined : 'Ctrl+Shift+C',
    action: {
      type: 'extensionCommand',
      registerFn: isLibraryPanel ? 'copyForAiLibrary' : 'copyForAi',
    },
  };
}

function buildV5MoreMenuItem(idPrefix: string, isLibraryPanel: boolean): ISYS_RightClickMenuItem {
  return {
    id: `${idPrefix}_copyForAiMore`,
    title: 'Copy for AI 更多',
    menuItems: [
      {
        id: `${idPrefix}_copyForAiWithImage`,
        title: 'Copy for AI (+局部截图)',
        action: {
          type: 'extensionCommand',
          registerFn: 'copyForAiWithImage',
        },
      },
      {
        id: `${idPrefix}_copyForAiWithDrc`,
        title: 'Copy for AI (+关联 DRC/ERC)',
        action: {
          type: 'extensionCommand',
          registerFn: 'copyForAiWithDrc',
        },
      },
      ...(isLibraryPanel
        ? []
        : [
            {
              id: `${idPrefix}_copyForAiLibrary`,
              title: 'Copy for AI (底部库选中项)',
              action: {
                type: 'extensionCommand' as const,
                registerFn: 'copyForAiLibrary',
              },
            },
          ]),
      null,
      {
        id: `${idPrefix}_openHud`,
        title: '打开 Copy for AI 悬浮胶囊 (HUD)',
        action: {
          type: 'extensionCommand',
          registerFn: 'openHud',
        },
      },
    ],
  };
}

/**
 * Default built-in item IDs for the V4.1/V4.2 personal device list bottom-panel menu
 * documented in `@jlceda/pro-api-types` `SYS_RightClickMenu.changeMenu`.
 */
const V4_DEVICE_LIST_BASE_MENU_ITEMS: Array<ISYS_RightClickMenuItem | null> = [
  { id: 'refresh' },
  null,
  { id: 'editDevice' },
  { id: 'easyEditDevice' },
  { id: 'editSymbol' },
  { id: 'linkSymbol' },
  { id: 'editFootprint' },
  { id: 'linkFootprint' },
  { id: 'link3DModel' },
  null,
  { id: 'modifyCategory' },
  null,
  { id: 'libDelete' },
  null,
  { id: 'saveAs' },
  { id: 'symbolSaveAs' },
  { id: 'footprintSaveAs' },
  { id: 'saveAsLocal' },
  { id: 'model3DSaveAs' },
  null,
  { id: 'viewProductDetail' },
  { id: 'viewDatasheet' },
  null,
  { id: 'addOrRemoveFavorite' },
  { id: 'addIntoBasicLibrary' },
];

export async function registerNativeRightClickMenus(
  host: EdaHost,
  options: { enableV4BottomLibraryMenu?: boolean } = {},
): Promise<Omit<MenuRegistrationReport, 'shortcutRegistered' | 'shortcutApi'>> {
  const v5Supported = hasV5RightClickSupport(host);
  let schHooksRegistered = 0;
  let pcbHooksRegistered = 0;
  let sysHooksRegistered = 0;
  let v4BottomLibraryHooked = false;
  let permissionBlocked = false;
  const errors: string[] = [];

  const primaryInsertPos: ISYS_RightClickMenuItemPosition = { mode: 'start' };
  const moreInsertPos: ISYS_RightClickMenuItemPosition = { mode: 'end' };

  if (v5Supported) {
    // 1. SCH domain (24 targets) — 1-click Copy for AI at top + secondary submenu at end
    if (typeof host.sch_RightClickMenu?.insertMenuItem === 'function') {
      for (const target of SCH_RIGHT_CLICK_TARGETS) {
        if (permissionBlocked) break;
        try {
          const okPrimary = await host.sch_RightClickMenu.insertMenuItem(
            target,
            buildV5PrimaryMenuItem(`sch_${String(target)}`, false),
            primaryInsertPos,
          );
          await host.sch_RightClickMenu.insertMenuItem(
            target,
            buildV5MoreMenuItem(`sch_${String(target)}`, false),
            moreInsertPos,
          );
          if (okPrimary) schHooksRegistered += 1;
        } catch (err) {
          if (isExternalPermissionError(err)) {
            permissionBlocked = true;
          }
          errors.push(`sch:${String(target)}: ${formatError(err)}`);
        }
      }
    }

    // 2. PCB domain (15 targets)
    if (!permissionBlocked && typeof host.pcb_RightClickMenu?.insertMenuItem === 'function') {
      for (const target of PCB_RIGHT_CLICK_TARGETS) {
        if (permissionBlocked) break;
        try {
          const okPrimary = await host.pcb_RightClickMenu.insertMenuItem(
            target,
            buildV5PrimaryMenuItem(`pcb_${String(target)}`, false),
            primaryInsertPos,
          );
          await host.pcb_RightClickMenu.insertMenuItem(
            target,
            buildV5MoreMenuItem(`pcb_${String(target)}`, false),
            moreInsertPos,
          );
          if (okPrimary) pcbHooksRegistered += 1;
        } catch (err) {
          if (isExternalPermissionError(err)) {
            permissionBlocked = true;
          }
          errors.push(`pcb:${String(target)}: ${formatError(err)}`);
        }
      }
    }

    // 3. SYS bottom-library domain (7 live targets)
    if (!permissionBlocked && typeof host.sys_RightClickMenu?.insertMenuItem === 'function') {
      for (const target of SYS_RIGHT_CLICK_TARGETS) {
        if (permissionBlocked) break;
        try {
          const okPrimary = await host.sys_RightClickMenu.insertMenuItem(
            target,
            buildV5PrimaryMenuItem(`sys_${String(target)}`, true),
            primaryInsertPos,
          );
          await host.sys_RightClickMenu.insertMenuItem(
            target,
            buildV5MoreMenuItem(`sys_${String(target)}`, true),
            moreInsertPos,
          );
          if (okPrimary) sysHooksRegistered += 1;
        } catch (err) {
          if (isExternalPermissionError(err)) {
            permissionBlocked = true;
          }
          errors.push(`sys:${String(target)}: ${formatError(err)}`);
        }
      }
    }
  } else if (
    options.enableV4BottomLibraryMenu &&
    typeof host.sys_RightClickMenu?.changeMenu === 'function'
  ) {
    // EDA V4.1/V4.2 opt-in bottom library right-click hook via legacy changeMenu
    try {
      await host.sys_RightClickMenu.changeMenu('componentLidTableContextMenuIdMenu_device_personal', [
        ...V4_DEVICE_LIST_BASE_MENU_ITEMS,
        null,
        {
          id: 'copyForAiLibraryItem',
          title: 'Copy for AI (器件参数)',
          registerFn: 'copyForAiLibrary',
        },
      ]);
      v4BottomLibraryHooked = true;
    } catch (err) {
      if (isExternalPermissionError(err)) {
        permissionBlocked = true;
      }
      errors.push(`v4:changeMenu: ${formatError(err)}`);
    }
  }

  return {
    v5Supported,
    schHooksRegistered,
    pcbHooksRegistered,
    sysHooksRegistered,
    v4BottomLibraryHooked,
    totalRightClickHooks:
      schHooksRegistered +
      pcbHooksRegistered +
      sysHooksRegistered +
      (v4BottomLibraryHooked ? 1 : 0),
    permissionBlocked,
    errors,
  };
}
