import { describe, expect, it } from 'vitest';
import {
  PCB_RIGHT_CLICK_TARGETS,
  SCH_RIGHT_CLICK_TARGETS,
  SYS_RIGHT_CLICK_TARGETS,
  registerCopyShortcut,
  registerNativeRightClickMenus,
} from '../src/menus';
import { createMockEda } from './mock_eda';

describe('Dual-version shortcut & feature-detected right-click menu registration', () => {
  it('registers all 46 native right-click targets (24 SCH + 15 PCB + 7 SYS) + V4.2+ shortcut on EDA V5', async () => {
    const { eda, calls } = createMockEda({ mode: 'v5', externalPermissionEnabled: true });

    expect(SCH_RIGHT_CLICK_TARGETS).toHaveLength(24);
    expect(PCB_RIGHT_CLICK_TARGETS).toHaveLength(15);
    expect(SYS_RIGHT_CLICK_TARGETS).toHaveLength(7);

    const shortcut = await registerCopyShortcut(eda, () => {});
    expect(shortcut.ok).toBe(true);
    expect(shortcut.api).toBe('v4.2-register');
    expect(calls.shortcutsV42).toHaveLength(1);
    expect(calls.shortcutsV42[0].props.shortcutKey).toEqual(['CONTROL', 'SHIFT', 'C']);

    const menuRes = await registerNativeRightClickMenus(eda);
    expect(menuRes.v5Supported).toBe(true);
    expect(menuRes.permissionBlocked).toBe(false);
    expect(menuRes.schHooksRegistered).toBe(24);
    expect(menuRes.pcbHooksRegistered).toBe(15);
    expect(menuRes.sysHooksRegistered).toBe(7);
    expect(menuRes.totalRightClickHooks).toBe(46);
    // Each target gets 2 insertions: primary 1-click Copy for AI (mode:'start') + More submenu (mode:'end')
    expect(calls.schMenuInserts).toHaveLength(48);
    expect(calls.pcbMenuInserts).toHaveLength(30);
    expect(calls.sysMenuInserts).toHaveLength(14);
  });

  it('has zero crashes on EDA V4.1 where sch_RightClickMenu & pcb_RightClickMenu are undefined', async () => {
    const { eda, calls } = createMockEda({ mode: 'v4.1', externalPermissionEnabled: true });

    expect(eda.sch_RightClickMenu).toBeUndefined();
    expect(eda.pcb_RightClickMenu).toBeUndefined();

    const shortcut = await registerCopyShortcut(eda, () => {});
    expect(shortcut.ok).toBe(true);
    expect(shortcut.api).toBe('v4.1-registerShortcutKey');
    expect(calls.shortcutsV41).toHaveLength(1);
    expect(calls.shortcutsV41[0].keys).toEqual(['CONTROL', 'SHIFT', 'C']);

    // Default (opt-in disabled): zero external-permission calls, zero errors
    const defaultRes = await registerNativeRightClickMenus(eda);
    expect(defaultRes.v5Supported).toBe(false);
    expect(defaultRes.totalRightClickHooks).toBe(0);
    expect(defaultRes.errors).toEqual([]);
    expect(calls.sysChangeMenus).toHaveLength(0);

    // Opt-in enabled: hooks V4.1 bottom-library device list via changeMenu
    const optInRes = await registerNativeRightClickMenus(eda, {
      enableV4BottomLibraryMenu: true,
    });
    expect(optInRes.v4BottomLibraryHooked).toBe(true);
    expect(optInRes.totalRightClickHooks).toBe(1);
    expect(calls.sysChangeMenus).toHaveLength(1);
    expect(calls.sysChangeMenus[0].menuId).toBe(
      'componentLidTableContextMenuIdMenu_device_personal',
    );
  });

  it('catches External Interaction Permission denial cleanly without throwing or spamming', async () => {
    const { eda, calls } = createMockEda({ mode: 'v5', externalPermissionEnabled: false });

    const menuRes = await registerNativeRightClickMenus(eda);
    expect(menuRes.v5Supported).toBe(true);
    expect(menuRes.permissionBlocked).toBe(true);
    expect(menuRes.totalRightClickHooks).toBe(0);
    // Stops immediately after first permission denial instead of hammering 46 times!
    expect(menuRes.errors).toHaveLength(1);
    expect(calls.schMenuInserts).toHaveLength(0);
    expect(calls.pcbMenuInserts).toHaveLength(0);
    expect(calls.sysMenuInserts).toHaveLength(0);
  });
});
